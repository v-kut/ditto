import { hydrate } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { initEngines } from "@/lib/engines.ts";
import {
	BLACKMAN_ENBW_BINS,
	FFT_SIZE,
	formatCompactTime,
	LIVE_WINDOW_SEC,
	SMOOTHING,
	semitoneLimitHz,
	splitFileName
} from "@/lib/format.ts";
import { SITE } from "@/lib/site.ts";
import {
	activeWindow,
	analysisRate,
	avgSpectrum,
	durationSec,
	elapsedText,
	fileName,
	liveSpectrum,
	liveWindowSec,
	logScale,
	noiseSnrDb,
	phase,
	playing,
	rmsText,
	theme
} from "@/lib/store.ts";
import { applyTheme, currentTheme, followSystemTheme } from "@/lib/theme.ts";
import { SpectrogramBand } from "./SpectrogramBand.tsx";
import { Spectrum } from "./Spectrum.tsx";
import { TrackRows } from "./TrackRows.tsx";
import { Waveform, type WaveformHandle } from "./Waveform.tsx";

const PRESETS = [1, 3, 5, 10] as const;
const NOISE_PRESETS: ReadonlyArray<number | null> = [null, 20, 10, 5, 0];
const FREQ_SCALE_KEY = "ditto-freq-scale";

function handlesSpaceNatively(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	return (
		target.isContentEditable ||
		target.closest("button, a[href], input, select, textarea, label, summary") !== null
	);
}

function spectrumModeLabel(): string {
	if (liveSpectrum.value && avgSpectrum.value) return "Live + avg";
	if (liveSpectrum.value) return `Live · α ${SMOOTHING}`;
	if (avgSpectrum.value) return "Power avg";
	return "-";
}

function windowStripLabel(isListening: boolean, hasAudio: boolean): string {
	if (isListening) return `Live mic (${LIVE_WINDOW_SEC} s)`;
	if (!hasAudio) return "-";
	const { startSec, endSec } = activeWindow.value;
	return `${formatCompactTime(startSec)} - ${formatCompactTime(endSec)}`;
}

function useWindowFileDrop(onFile: (file: File) => void): boolean {
	const [dropOver, setDropOver] = useState(false);
	const onFileRef = useRef(onFile);
	onFileRef.current = onFile;

	useEffect(() => {
		// The whole window is a drop target so a near-miss never navigates away to the file
		let depth = 0;
		const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") === true;
		const onEnter = (e: DragEvent) => {
			if (!hasFiles(e)) return;
			e.preventDefault();
			depth += 1;
			setDropOver(true);
		};
		const onOver = (e: DragEvent) => {
			if (!hasFiles(e)) return;
			e.preventDefault();
			if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
		};
		const onLeave = (e: DragEvent) => {
			if (!hasFiles(e)) return;
			depth = Math.max(0, depth - 1);
			if (depth === 0) setDropOver(false);
		};
		const onDrop = (e: DragEvent) => {
			if (!hasFiles(e)) return;
			e.preventDefault();
			depth = 0;
			setDropOver(false);
			const file = e.dataTransfer?.files[0];
			if (file) onFileRef.current(file);
		};
		window.addEventListener("dragenter", onEnter);
		window.addEventListener("dragover", onOver);
		window.addEventListener("dragleave", onLeave);
		window.addEventListener("drop", onDrop);
		return () => {
			window.removeEventListener("dragenter", onEnter);
			window.removeEventListener("dragover", onOver);
			window.removeEventListener("dragleave", onLeave);
			window.removeEventListener("drop", onDrop);
		};
	}, []);

	return dropOver;
}

function useSpacebarPlay(waveRef: { current: WaveformHandle | null }): void {
	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.code !== "Space" || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
			if (handlesSpaceNatively(e.target)) return;
			if (phase.value === "clip" && durationSec.value > 0) {
				e.preventDefault();
				waveRef.current?.togglePlay();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [waveRef]);
}

function ThemeIcons() {
	return (
		<>
			<svg
				class="icon-sun"
				viewBox="0 0 24 24"
				width="16"
				height="16"
				fill="none"
				stroke="currentColor"
				stroke-width="1.9"
				stroke-linecap="square"
				aria-hidden="true"
			>
				<circle cx="12" cy="12" r="4" />
				<path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41" />
			</svg>
			<svg
				class="icon-moon"
				viewBox="0 0 24 24"
				width="16"
				height="16"
				fill="none"
				stroke="currentColor"
				stroke-width="1.9"
				stroke-linecap="square"
				aria-hidden="true"
			>
				<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
			</svg>
		</>
	);
}

interface MastheadProps {
	logoLightSrc: string;
	logoDarkSrc: string;
	waveRef: { current: WaveformHandle | null };
	onToggleTheme: () => void;
}

function Masthead({ logoLightSrc, logoDarkSrc, waveRef, onToggleTheme }: MastheadProps) {
	const sr = analysisRate.value;
	const isListening = phase.value === "listening";
	const hasClip = fileName.value !== null;

	return (
		<div class="poster-band">
			<div class="poster-frame masthead-grid">
				<div class="brand-cell">
					<a class="brand-link" href="/">
						<img class="brand-mark mark-light" src={logoLightSrc} alt="" width="24" height="22" />
						<img class="brand-mark mark-dark" src={logoDarkSrc} alt="" width="24" height="22" />
						<h1 class="brand-word">{SITE.name}</h1>
					</a>
					<div class="brand-icons">
						<button
							type="button"
							class="rail-btn icon-only"
							aria-label={
								theme.value === "light" ? "Switch to dark appearance" : "Switch to light appearance"
							}
							onClick={onToggleTheme}
						>
							<ThemeIcons />
						</button>
						<a
							class="rail-btn icon-only"
							href={SITE.repo}
							target="_blank"
							rel="noopener noreferrer"
						>
							<span class="sr-only">Source on GitHub</span>
							<span aria-hidden="true">↗</span>
						</a>
					</div>
				</div>

				<div class="telemetry-group tabular">
					<div class="sig-slot">
						<span class="sig-key">{isListening ? "Elapsed" : "Span"}</span>
						<span class="sig-val">{elapsedText}</span>
					</div>
					<div class="sig-slot">
						<span class="sig-key">RMS</span>
						<span class="sig-val">{rmsText}</span>
					</div>
					<div class="sig-slot">
						<span class="sig-key">Fs</span>
						<span class="sig-val">{sr > 0 ? `${(sr / 1000).toFixed(1)} kHz` : "-"}</span>
					</div>
				</div>

				<div class="action-rail">
					<button
						type="button"
						class="listen-action"
						aria-label={isListening ? "Stop listening" : "Start listening"}
						onClick={() => waveRef.current?.toggleMic()}
					>
						<span class="action-indicator" aria-hidden="true" />
						<span>{isListening ? "Stop" : "Listen"}</span>
					</button>

					<label class="rail-btn">
						<svg
							class="upload-icon"
							viewBox="0 0 24 24"
							width="14"
							height="14"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="square"
							aria-hidden="true"
						>
							<path d="M21 15v4H3v-4" />
							<polyline points="17 8 12 3 7 8" />
							<line x1="12" y1="3" x2="12" y2="15" />
						</svg>
						<span>Upload</span>
						<input
							type="file"
							accept="audio/*"
							class="sr-only"
							onChange={(e) => {
								const f = e.currentTarget.files?.[0];
								e.currentTarget.value = "";
								if (f) waveRef.current?.loadFile(f);
							}}
						/>
					</label>

					<button
						type="button"
						class="rail-btn"
						disabled={phase.value === "idle" && !hasClip}
						onClick={() => waveRef.current?.clear()}
					>
						Clear
					</button>
				</div>
			</div>
		</div>
	);
}

function SignalStrip() {
	const sr = analysisRate.value;
	const df = sr > 0 ? sr / FFT_SIZE : 0;
	const enbw = df * BLACKMAN_ENBW_BINS;
	const winMs = sr > 0 ? (FFT_SIZE / sr) * 1000 : 0;
	const semiHz = semitoneLimitHz(sr);
	const isListening = phase.value === "listening";
	const hasAudio = durationSec.value > 0;
	const isLog = logScale.value;

	const limitText =
		sr > 0 ? (isLog ? `< ${semiHz} Hz` : "Linear") : isLog ? "Log scale" : "Linear scale";

	return (
		<div class="poster-band">
			<div class="poster-frame signal-strip tabular">
				<div class="strip-cell strip-pos">
					<span class="cell-label">{isListening ? "Input" : "Window"}</span>
					<span class="strip-val">{windowStripLabel(isListening, hasAudio)}</span>
				</div>
				<div class="strip-cell strip-val-cell">
					<span class="cell-label">Spectrum</span>
					<span class="strip-val">{spectrumModeLabel()}</span>
				</div>
				<div class="strip-cell strip-res">
					<span class="cell-label">FFT</span>
					<span
						class="strip-val"
						title={
							sr > 0
								? `${df.toFixed(1)} Hz · ENBW ${enbw.toFixed(1)} Hz · ${winMs.toFixed(1)} ms`
								: ""
						}
					>
						{sr > 0
							? `${df.toFixed(1)} Hz · ENBW ${enbw.toFixed(1)} Hz`
							: `N ${FFT_SIZE} · Blackman`}
					</span>
				</div>
				<div class="strip-cell strip-semi">
					<span class="cell-label">1 st limit</span>
					<span class="strip-val">{limitText}</span>
				</div>
			</div>
		</div>
	);
}

interface ClipBarProps {
	waveRef: { current: WaveformHandle | null };
	minimapHostRef: { current: HTMLDivElement | null };
}

function ClipBar({ waveRef, minimapHostRef }: ClipBarProps) {
	const hasClip = fileName.value !== null;
	const hasAudio = durationSec.value > 0;
	const clipActive = hasClip && phase.value === "clip";
	const clipReady = clipActive && hasAudio;
	const isListening = phase.value === "listening";
	const parsedName = clipActive && fileName.value ? splitFileName(fileName.value) : null;
	const { startSec, endSec } = activeWindow.value;
	const spanSec = endSec - startSec;

	return (
		<section
			class="poster-band clip-band"
			aria-label="Clip window selector"
			data-active={String(clipActive)}
			data-ready={String(clipReady)}
		>
			<div class="poster-frame clip-inner">
				<div class="clip-header">
					<button
						type="button"
						class="play-slice-btn"
						disabled={!clipReady}
						aria-label={playing.value ? "Stop playback" : "Play selected window"}
						onClick={() => waveRef.current?.togglePlay()}
					>
						<svg
							class="glyph-play"
							viewBox="0 0 16 16"
							width="13"
							height="13"
							fill="currentColor"
							aria-hidden="true"
						>
							<polygon points="3,2 14,8 3,14" />
						</svg>
						<svg
							class="glyph-stop"
							viewBox="0 0 16 16"
							width="11"
							height="11"
							fill="currentColor"
							aria-hidden="true"
						>
							<rect x="2" y="2" width="12" height="12" />
						</svg>
					</button>
					<div class="clip-meta">
						<span class="clip-name" title={clipActive ? (fileName.value ?? "") : ""}>
							{parsedName?.stem ??
								(isListening ? `Live · last ${liveWindowSec.value}s` : "No clip loaded")}
						</span>
						{parsedName?.ext && <span class="clip-ext tabular">{parsedName.ext}</span>}
					</div>
					<fieldset class="preset-group">
						<legend class="sr-only">Window length presets</legend>
						{PRESETS.map((sec) => (
							<button
								key={sec}
								type="button"
								class="preset-btn tabular"
								disabled={clipReady ? sec > durationSec.value + 0.05 : clipActive}
								aria-pressed={
									clipReady ? Math.abs(spanSec - sec) < 0.05 : liveWindowSec.value === sec
								}
								onClick={() => waveRef.current?.applyPreset(sec)}
							>
								{sec}s
							</button>
						))}
					</fieldset>
				</div>
				<div class="noise-bar">
					<span class="noise-label">White noise (SNR)</span>
					<fieldset class="noise-group">
						<legend class="sr-only">White noise SNR presets</legend>
						{NOISE_PRESETS.map((snr) => (
							<button
								key={snr === null ? "clean" : snr}
								type="button"
								class="preset-btn tabular"
								aria-pressed={noiseSnrDb.value === snr}
								onClick={() => {
									noiseSnrDb.value = snr;
								}}
							>
								{snr === null ? "Clean" : `${snr} dB`}
							</button>
						))}
					</fieldset>
				</div>
				<div class="scrubber-row" ref={minimapHostRef} />
			</div>
		</section>
	);
}

export function App({ logoLightSrc, logoDarkSrc }: { logoLightSrc: string; logoDarkSrc: string }) {
	const waveRef = useRef<WaveformHandle | null>(null);
	const minimapHostRef = useRef<HTMLDivElement | null>(null);
	const dropOver = useWindowFileDrop((file) => waveRef.current?.loadFile(file));

	useSpacebarPlay(waveRef);

	useEffect(() => {
		theme.value = currentTheme();
		const unfollowTheme = followSystemTheme((next) => {
			theme.value = next;
		});
		try {
			const saved = localStorage.getItem(FREQ_SCALE_KEY);
			if (saved === "lin" || saved === "log") logScale.value = saved === "log";
		} catch {
			// storage unavailable
		}
		const stopEngines = initEngines();
		return () => {
			unfollowTheme();
			stopEngines();
		};
	}, []);

	const toggleTheme = () => {
		const next = theme.value === "dark" ? "light" : "dark";
		theme.value = next;
		applyTheme(next, true);
	};

	const handleToggleScale = (nextLog: boolean) => {
		logScale.value = nextLog;
		try {
			localStorage.setItem(FREQ_SCALE_KEY, nextLog ? "log" : "lin");
		} catch {
			// storage unavailable
		}
	};

	return (
		<>
			<section
				class="poster-stage"
				data-phase={phase.value}
				data-playing={String(playing.value)}
				data-drop={dropOver ? "over" : "none"}
			>
				<Masthead
					logoLightSrc={logoLightSrc}
					logoDarkSrc={logoDarkSrc}
					waveRef={waveRef}
					onToggleTheme={toggleTheme}
				/>

				<div class="poster-band plot-band">
					<div class="poster-frame plot-frame">
						<Waveform waveRef={waveRef} minimapHostRef={minimapHostRef} />
						<Spectrum onToggleScale={handleToggleScale} />
						<div class="drop-overlay" aria-hidden="true">
							<span class="drop-label">Drop audio</span>
						</div>
					</div>
				</div>

				<SignalStrip />
				<ClipBar waveRef={waveRef} minimapHostRef={minimapHostRef} />
				<TrackRows />
				<SpectrogramBand />
			</section>
		</>
	);
}

export function mountApp(): void {
	const root = document.getElementById("ditto-root");
	if (!root) return;
	hydrate(
		<App logoLightSrc={root.dataset.logoLight ?? ""} logoDarkSrc={root.dataset.logoDark ?? ""} />,
		root
	);
}
