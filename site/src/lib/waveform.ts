// Imperative WaveSurfer + Minimap + RecordPlugin controller decoupled from Preact render closures.

import WaveSurfer from "wavesurfer.js";
import MinimapPlugin from "wavesurfer.js/dist/plugins/minimap.esm.js";
import RecordPlugin from "wavesurfer.js/dist/plugins/record.esm.js";
import {
	computeWindowSpectrum,
	copyMonoSlice,
	ensureAudio,
	readCalibratedDb,
	setPlaybackNoise,
	tapMediaElement
} from "./audio.ts";
import { formatDbfs, formatElapsed, LIVE_WINDOW_SEC, rmsDbfs } from "./format.ts";
import { MicSession } from "./mic.ts";
import {
	activeWindow,
	analysisRate,
	avgSpectrum,
	durationSec,
	elapsedText,
	fileName,
	liveSpectrum,
	liveWindowSec,
	markResultsStale,
	nextSelectionGen,
	noiseSnrDb,
	phase,
	playing,
	resetClip,
	resetStore,
	rmsText,
	selection,
	statusText
} from "./store.ts";
import type { Theme } from "./theme.ts";

export interface WaveformHandle {
	loadFile(file: File): void;
	togglePlay(): void;
	toggleMic(): void;
	applyPreset(sec: number): void;
	clear(): void;
}

type MinimapInstance = ReturnType<typeof MinimapPlugin.create>;

const MIN_WAVE_HEIGHT = 96;
const RULER_HEIGHT = 24;
const MINIMAP_HEIGHT = 44;
const DEFAULT_SPAN_SEC = 5;

function waveColors(isDark: boolean) {
	return {
		wave: isDark ? "rgba(255,250,250,0.82)" : "rgba(18,18,18,0.84)",
		progress: isDark ? "rgba(255,250,250,0.95)" : "rgba(18,18,18,0.96)",
		accent: isDark ? "#7d88ff" : "#2a35ff"
	};
}

export class WaveformController implements WaveformHandle {
	private readonly ws: WaveSurfer;
	private readonly rec: RecordPlugin;
	private readonly ro: ResizeObserver;
	private readonly mic = new MicSession();
	private rafId = 0;
	private specTimer = 0;
	private engineTimer = 0;
	private windowGen = 0;
	private targetSpan = DEFAULT_SPAN_SEC;
	private windowRms = 0;
	private isFileLoad = false;

	constructor(
		plotEl: HTMLDivElement,
		container: HTMLDivElement,
		minimapEl: HTMLDivElement,
		initialTheme: Theme
	) {
		const pal = waveColors(initialTheme === "dark");
		const measureHeight = () =>
			Math.max(MIN_WAVE_HEIGHT, Math.floor(plotEl.clientHeight) - RULER_HEIGHT);

		const minimap = MinimapPlugin.create({
			container: minimapEl,
			height: MINIMAP_HEIGHT,
			waveColor: "rgba(140,140,140,0.52)",
			progressColor: "rgba(140,140,140,0.52)",
			overlayColor: "rgba(90,104,255,0.16)",
			cursorColor: "rgba(140,140,140,0.85)",
			cursorWidth: 1
		});

		this.ws = WaveSurfer.create({
			container,
			height: measureHeight(),
			sampleRate: 48_000,
			waveColor: pal.wave,
			progressColor: pal.progress,
			cursorColor: pal.accent,
			cursorWidth: 0,
			interact: false,
			hideScrollbar: true,
			autoScroll: false,
			autoCenter: false,
			dragToSeek: true,
			plugins: [minimap]
		});

		this.rec = this.ws.registerPlugin(
			RecordPlugin.create({
				scrollingWaveform: true,
				scrollingWaveformWindow: LIVE_WINDOW_SEC,
				renderRecordedAudio: false
			})
		);

		this.bindEvents(minimap);
		this.ro = this.observeResize(plotEl, measureHeight);
	}

	private observeResize(plotEl: HTMLDivElement, measureHeight: () => number): ResizeObserver {
		let lastH = measureHeight();
		let lastW = Math.floor(plotEl.clientWidth);
		const ro = new ResizeObserver(() => {
			const prevCenter = (activeWindow.value.startSec + activeWindow.value.endSec) / 2;
			const nextH = measureHeight();
			const nextW = Math.floor(plotEl.clientWidth);
			const hChanged = Math.abs(nextH - lastH) > 2;
			const wChanged = Math.abs(nextW - lastW) > 2;
			if (hChanged) {
				lastH = nextH;
				this.ws.setOptions({ height: nextH });
			}
			if (wChanged) lastW = nextW;
			if ((hChanged || wChanged) && phase.value === "clip" && this.ws.getDuration() > 0) {
				this.applyZoomWindow(this.targetSpan, prevCenter);
			}
		});
		ro.observe(plotEl);
		return ro;
	}

	private bindEvents(minimap: MinimapInstance): void {
		minimap.on("click", (relX) => this.centerOnRel(relX));
		minimap.on("drag", (relX) => this.centerOnRel(relX));

		// "ready" (not "decode") fires after the first render, so zoom + scroll can take effect
		this.ws.on("ready", (dur) => {
			if (phase.value === "listening" || !this.isFileLoad) return;
			this.isFileLoad = false;
			this.ws.setOptions({ cursorWidth: 2, interact: true });
			durationSec.value = dur;
			statusText.value = null;
			phase.value = "clip";
			const initialSpan = Math.min(dur, DEFAULT_SPAN_SEC);
			const center = Math.min(dur - initialSpan / 2, dur * 0.25 + initialSpan / 2);
			this.applyZoomWindow(initialSpan, center);
		});

		this.ws.on("scroll", (startSec, endSec) => {
			if (phase.value === "clip" && this.ws.getDuration() > 0) {
				this.syncWindow(startSec, endSec);
			}
		});

		this.ws.on("play", () => this.startPlayLoop());

		const onStopPlay = () => {
			this.stopPlayLoop();
			playing.value = false;
			liveSpectrum.value = null;
		};
		this.ws.on("pause", onStopPlay);
		this.ws.on("finish", onStopPlay);

		this.ws.on("error", () => {
			if (phase.value === "listening" || !this.isFileLoad) return;
			this.ws.setOptions({ cursorWidth: 0, interact: false });
			this.ws.empty();
			statusText.value = "Could not decode audio file.";
			phase.value = "stopped";
		});
	}

	private stopPlayLoop(): void {
		setPlaybackNoise(0, null);
		if (this.rafId) {
			cancelAnimationFrame(this.rafId);
			this.rafId = 0;
		}
	}

	private startPlayLoop(): void {
		this.stopPlayLoop();
		playing.value = true;
		const tapped = tapMediaElement(this.ws.getMediaElement());
		if (!tapped) return;
		const { ctx, analyser } = tapped;
		const raw = new Float32Array(analyser.frequencyBinCount);
		const db = new Float32Array(analyser.frequencyBinCount);
		const tick = () => {
			if (!this.ws.isPlaying()) return;
			setPlaybackNoise(this.windowRms, noiseSnrDb.peek());
			readCalibratedDb(analyser, raw, db);
			liveSpectrum.value = { db: db.slice(), sampleRate: ctx.sampleRate };
			this.rafId = requestAnimationFrame(tick);
		};
		this.rafId = requestAnimationFrame(tick);
	}

	private cancelPendingWork(): void {
		this.windowGen += 1;
		if (this.specTimer) {
			window.clearTimeout(this.specTimer);
			this.specTimer = 0;
		}
		if (this.engineTimer) {
			window.clearTimeout(this.engineTimer);
			this.engineTimer = 0;
		}
	}

	private centerOnRel(relX: number): void {
		const dur = this.ws.getDuration();
		if (dur <= 0 || phase.value !== "clip") return;
		if (this.ws.isPlaying()) this.ws.pause();
		const span = Math.max(0.5, activeWindow.value.endSec - activeWindow.value.startSec);
		const targetStart = Math.max(0, Math.min(dur - span, relX * dur - span / 2));
		this.ws.setScrollTime(targetStart);
		this.syncWindow(targetStart, targetStart + span);
	}

	private syncWindow(startSec: number, endSec: number): void {
		const dur = this.ws.getDuration();
		if (dur <= 0 || phase.value === "listening") return;
		const s = Math.max(0, startSec);
		const e = Math.min(dur, Math.max(s + 0.1, endSec));
		activeWindow.value = { startSec: s, endSec: e };
		elapsedText.value = formatElapsed(e - s);

		const buf = this.ws.getDecodedData();
		if (!buf) return;
		const sr = buf.sampleRate;
		const mono = copyMonoSlice(buf, s, e);
		let sumSq = 0;
		for (let i = 0; i < mono.length; i++) {
			const v = mono[i] ?? 0;
			sumSq += v * v;
		}
		this.windowRms = mono.length > 0 ? Math.sqrt(sumSq / mono.length) : 0;
		rmsText.value = formatDbfs(rmsDbfs(mono));
		analysisRate.value = sr;

		this.cancelPendingWork();
		const gen = this.windowGen;

		this.specTimer = window.setTimeout(() => {
			if (gen !== this.windowGen || phase.value !== "clip") return;
			markResultsStale();
			computeWindowSpectrum(mono, sr)
				.then((db) => {
					if (gen !== this.windowGen || phase.value !== "clip") return;
					avgSpectrum.value = db ? { db, sampleRate: sr } : null;
				})
				.catch(() => undefined);
		}, 90);

		// Debounce downstream engine runs (250 ms) with copied mono PCM safe for Worker transfer
		this.engineTimer = window.setTimeout(() => {
			if (gen !== this.windowGen || phase.value !== "clip") return;
			selection.value = { gen: nextSelectionGen(), sampleRate: sr, mono, startSec: s, endSec: e };
		}, 250);
	}

	private applyZoomWindow(spanSec: number, centerSec?: number): void {
		const dur = this.ws.getDuration();
		if (dur <= 0) return;
		const c = centerSec ?? (activeWindow.value.startSec + activeWindow.value.endSec) / 2;
		const clamped = Math.min(dur, Math.max(0.5, spanSec));
		this.targetSpan = clamped;
		const width = Math.max(200, this.ws.getWidth());
		this.ws.zoom(width / clamped);
		const targetStart = Math.max(0, Math.min(dur - clamped, c - clamped / 2));
		this.ws.setScrollTime(targetStart);
		this.syncWindow(targetStart, targetStart + clamped);
	}

	setTheme(next: Theme): void {
		const pal = waveColors(next === "dark");
		this.ws.setOptions({
			waveColor: pal.wave,
			progressColor: pal.progress,
			cursorColor: pal.accent
		});
	}

	loadFile = (file: File): void => {
		this.mic.stop(false);
		this.cancelPendingWork();
		this.stopPlayLoop();
		this.ws.pause();
		// Decode at the live AudioContext sample rate so gray avg & blue live spectra share one frequency axis
		const { ctx } = ensureAudio();
		this.ws.setOptions({ sampleRate: ctx.sampleRate, cursorWidth: 0, interact: false });
		this.isFileLoad = true;
		markResultsStale();
		resetClip();
		fileName.value = file.name;
		statusText.value = "Decoding...";
		phase.value = "clip";
		this.ws.loadBlob(file).catch(() => undefined);
	};

	togglePlay(): void {
		if (phase.value !== "clip" || durationSec.value <= 0) return;
		ensureAudio();
		if (this.ws.isPlaying()) {
			this.ws.pause();
			return;
		}
		const { startSec, endSec } = activeWindow.value;
		const cur = this.ws.getCurrentTime();
		const startFrom = cur > startSec + 0.05 && cur < endSec - 0.1 ? cur : startSec;
		this.ws.play(startFrom, endSec).catch(() => undefined);
	}

	toggleMic(): void {
		if (phase.value === "listening") {
			this.mic.stop(true);
			return;
		}
		this.cancelPendingWork();
		this.stopPlayLoop();
		this.ws.pause();
		if (this.ws.getDuration() > 0) this.ws.zoom(0);
		this.isFileLoad = false;
		resetClip();
		fileName.value = null;
		this.mic.start(this.rec, this.loadFile);
	}

	applyPreset(sec: number): void {
		if (phase.value === "clip" && durationSec.value > 0) {
			this.applyZoomWindow(sec);
			return;
		}
		liveWindowSec.value = sec;
		if (phase.value === "listening") {
			this.mic.triggerMatchNow();
		}
	}

	clear(): void {
		this.cancelPendingWork();
		this.stopPlayLoop();
		this.mic.stop(false);
		this.isFileLoad = false;
		this.ws.pause();
		this.ws.setOptions({ cursorWidth: 0, interact: false });
		this.ws.empty();
		resetStore();
	}

	destroy(): void {
		this.ro.disconnect();
		this.cancelPendingWork();
		this.stopPlayLoop();
		this.mic.stop(false);
		this.ws.destroy();
	}
}
