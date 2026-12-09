// Live microphone capture, live FFT/RMS rAF loop, and MediaRecorder clip export on Stop.

import type RecordPlugin from "wavesurfer.js/dist/plugins/record.esm.js";
import { ensureAudio, readCalibratedDb, tapMicStream } from "./audio.ts";
import { FFT_SIZE, formatDbfs, formatElapsed, rmsDbfs } from "./format.ts";
import {
	analysisRate,
	avgSpectrum,
	elapsedText,
	liveSpectrum,
	liveWindowSec,
	markResultsStale,
	nextSelectionGen,
	phase,
	rmsText,
	selection,
	statusText
} from "./store.ts";

const LIVE_MATCH_MAX_SEC = 10;
const LIVE_MATCH_MIN_SEC = 1;
const LIVE_MATCH_INTERVAL_MS = 400;

/** Rolling mono PCM ring buffer for real-time live fingerprinting while the mic is active. */
class PcmRing {
	private readonly buf: Float32Array;
	private writePos = 0;
	private totalSamples = 0;

	constructor(capacitySamples: number) {
		this.buf = new Float32Array(Math.max(1, capacitySamples));
	}

	push(chunk: Float32Array): void {
		const cap = this.buf.length;
		const n = chunk.length;
		if (n >= cap) {
			this.buf.set(chunk.subarray(n - cap));
			this.writePos = 0;
		} else {
			const first = Math.min(n, cap - this.writePos);
			this.buf.set(chunk.subarray(0, first), this.writePos);
			if (first < n) this.buf.set(chunk.subarray(first), 0);
			this.writePos = (this.writePos + n) % cap;
		}
		this.totalSamples += n;
	}

	get length(): number {
		return Math.min(this.totalSamples, this.buf.length);
	}

	get capturedSamples(): number {
		return this.totalSamples;
	}

	snapshot(maxSamples?: number): Float32Array<ArrayBuffer> {
		const avail = this.length;
		const len = maxSamples === undefined ? avail : Math.min(avail, Math.max(1, maxSamples));
		const out = new Float32Array(len);
		const startOffset = avail - len;
		if (this.totalSamples < this.buf.length) {
			out.set(this.buf.subarray(startOffset, avail));
		} else {
			const startIdx = (this.writePos + startOffset) % this.buf.length;
			const first = Math.min(len, this.buf.length - startIdx);
			out.set(this.buf.subarray(startIdx, startIdx + first), 0);
			if (first < len) out.set(this.buf.subarray(0, len - first), first);
		}
		return out;
	}
}

function extFromMime(mime: string): string {
	const m = mime.toLowerCase();
	if (m.includes("mp4") || m.includes("m4a")) return "m4a";
	if (m.includes("ogg")) return "ogg";
	if (m.includes("wav")) return "wav";
	return "webm";
}

function stopStream(stream: MediaStream): void {
	for (const t of stream.getTracks()) t.stop();
}

function markStopped(text: string): void {
	phase.value = "stopped";
	statusText.value = text;
}

function startRecorder(stream: MediaStream, chunks: Blob[]): MediaRecorder | null {
	if (typeof MediaRecorder === "undefined") return null;
	try {
		const recorder = new MediaRecorder(stream);
		recorder.addEventListener("dataavailable", (e) => {
			if (e.data.size > 0) chunks.push(e.data);
		});
		recorder.start();
		return recorder;
	} catch {
		return null;
	}
}

export class MicSession {
	private gen = 0;
	private rafId = 0;
	private matchTimer = 0;
	private emitSnapshot: (() => void) | null = null;
	private cleanup: ((saveRecording: boolean) => void) | null = null;

	triggerMatchNow(): void {
		this.emitSnapshot?.();
	}

	start(rec: RecordPlugin, onRecorded: (file: File) => void): void {
		this.stop(false);
		const myGen = ++this.gen;
		ensureAudio();
		markResultsStale();
		phase.value = "listening";
		statusText.value = null;
		avgSpectrum.value = null;

		if (!navigator.mediaDevices?.getUserMedia) {
			markStopped("No microphone available.");
			return;
		}

		navigator.mediaDevices
			.getUserMedia({
				audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
			})
			.then(
				(stream) => {
					// Stop/Clear/Upload happened while the permission prompt was pending
					if (myGen !== this.gen || phase.value !== "listening") {
						stopStream(stream);
						return;
					}
					try {
						this.attach(stream, rec, myGen, onRecorded);
					} catch {
						stopStream(stream);
						if (myGen === this.gen) markStopped("Microphone unavailable.");
					}
				},
				() => {
					if (myGen === this.gen) markStopped("Microphone access blocked.");
				}
			);
	}

	private startMeterLoop(
		ctx: AudioContext,
		analyser: AnalyserNode,
		sr: number,
		myGen: number
	): void {
		const startTime = ctx.currentTime;
		const timeBuf = new Float32Array(FFT_SIZE);
		const raw = new Float32Array(analyser.frequencyBinCount);
		const db = new Float32Array(analyser.frequencyBinCount);
		let lastUi = 0;

		const tick = (now: number) => {
			if (myGen !== this.gen || phase.value !== "listening") return;
			readCalibratedDb(analyser, raw, db);
			analyser.getFloatTimeDomainData(timeBuf);
			liveSpectrum.value = { db: db.slice(), sampleRate: sr };
			if (now - lastUi >= 125) {
				lastUi = now;
				elapsedText.value = formatElapsed(ctx.currentTime - startTime);
				rmsText.value = formatDbfs(rmsDbfs(timeBuf));
			}
			this.rafId = requestAnimationFrame(tick);
		};
		this.rafId = requestAnimationFrame(tick);
	}

	private attach(
		stream: MediaStream,
		rec: RecordPlugin,
		myGen: number,
		onRecorded: (file: File) => void
	): void {
		const micRender = rec.renderMicStream(stream);
		const { ctx } = ensureAudio();
		const sr = ctx.sampleRate;
		const ring = new PcmRing(Math.round(LIVE_MATCH_MAX_SEC * sr));
		const tap = tapMicStream(stream, (chunk) => ring.push(chunk));
		analysisRate.value = sr;

		const chunks: Blob[] = [];
		const recorder = startRecorder(stream, chunks);

		const emit = () => {
			if (myGen !== this.gen || phase.value !== "listening") return;
			const minSamples = Math.min(LIVE_MATCH_MIN_SEC, liveWindowSec.peek()) * sr;
			if (ring.length < minSamples) return;
			const mono = ring.snapshot(Math.round(liveWindowSec.peek() * sr));
			const endSec = ring.capturedSamples / sr;
			const startSec = Math.max(0, endSec - mono.length / sr);
			selection.value = { gen: nextSelectionGen(), sampleRate: sr, mono, startSec, endSec };
		};
		this.emitSnapshot = emit;
		this.matchTimer = window.setInterval(emit, LIVE_MATCH_INTERVAL_MS);

		this.cleanup = (saveRecording: boolean) => {
			micRender.onDestroy();
			// renderMicStream() overrides cursor/interact/normalize options; stopMic() restores them
			rec.stopMic();
			tap.disconnect();
			this.finalizeRecording(recorder, chunks, saveRecording, onRecorded);
			stopStream(stream);
		};

		// Device unplugged or permission revoked mid-session: keep what was captured
		for (const t of stream.getAudioTracks()) {
			t.addEventListener("ended", () => {
				if (myGen === this.gen) this.stop(true);
			});
		}

		this.startMeterLoop(tap.ctx, tap.analyser, sr, myGen);
	}

	private finalizeRecording(
		recorder: MediaRecorder | null,
		chunks: Blob[],
		saveRecording: boolean,
		onRecorded: (file: File) => void
	): void {
		if (saveRecording && recorder && recorder.state !== "inactive") {
			const stopGen = this.gen;
			statusText.value = "Decoding...";
			phase.value = "stopped";
			recorder.addEventListener(
				"stop",
				() => {
					// A newer session, upload, or Clear superseded this recording
					if (stopGen !== this.gen) return;
					const mime = recorder.mimeType || "audio/webm";
					const blob = new Blob(chunks, { type: mime });
					if (blob.size > 0) {
						onRecorded(new File([blob], `Mic recording.${extFromMime(mime)}`, { type: mime }));
					} else {
						markStopped("Stopped");
					}
				},
				{ once: true }
			);
		} else if (saveRecording) {
			markStopped("Stopped");
		}
		if (recorder && recorder.state !== "inactive") recorder.stop();
	}

	stop(saveRecording: boolean): void {
		this.gen += 1;
		if (this.rafId) {
			cancelAnimationFrame(this.rafId);
			this.rafId = 0;
		}
		if (this.matchTimer) {
			clearInterval(this.matchTimer);
			this.matchTimer = 0;
		}
		this.emitSnapshot = null;
		liveSpectrum.value = null;
		const fn = this.cleanup;
		this.cleanup = null;
		if (fn) {
			fn(saveRecording);
		} else if (phase.value === "listening") {
			// Permission prompt was still pending: leave listening state immediately
			markStopped("Stopped");
		}
	}
}
