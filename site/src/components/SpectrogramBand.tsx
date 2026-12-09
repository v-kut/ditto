import { useEffect, useRef } from "preact/hooks";
import { noiseSnrDb, type SpectrogramViz, showLandmarks, specViz } from "@/lib/store.ts";

// 8-stop Viridis colormap (matches Matplotlib's viridis used in notebooks/ditto.ipynb)
const VIRIDIS_STOPS: ReadonlyArray<readonly [number, number, number]> = [
	[68, 1, 84],
	[70, 50, 126],
	[54, 92, 141],
	[39, 127, 142],
	[31, 161, 135],
	[74, 193, 109],
	[160, 218, 57],
	[253, 231, 37]
];

const VIRIDIS_LUT = (() => {
	const lut = new Uint8ClampedArray(256 * 3);
	const segs = VIRIDIS_STOPS.length - 1;
	for (let i = 0; i < 256; i++) {
		const pos = (i / 255) * segs;
		const idx = Math.min(segs - 1, Math.floor(pos));
		const f = pos - idx;
		const a = VIRIDIS_STOPS[idx] ?? [0, 0, 0];
		const b = VIRIDIS_STOPS[idx + 1] ?? [253, 231, 37];
		lut[i * 3] = Math.round(a[0] + (b[0] - a[0]) * f);
		lut[i * 3 + 1] = Math.round(a[1] + (b[1] - a[1]) * f);
		lut[i * 3 + 2] = Math.round(a[2] + (b[2] - a[2]) * f);
	}
	return lut;
})();

const MIN_DB = -80;
const DB_RANGE = 80;

function renderSpectrogram(
	canvas: HTMLCanvasElement,
	viz: SpectrogramViz | null,
	landmarks: boolean
): void {
	const dpr = Math.min(window.devicePixelRatio || 1, 2);
	const w = Math.max(1, Math.floor(canvas.clientWidth));
	const h = Math.max(1, Math.floor(canvas.clientHeight));
	if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
		canvas.width = w * dpr;
		canvas.height = h * dpr;
	}
	const ctx = canvas.getContext("2d");
	if (!ctx) return;
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, w, h);

	if (!viz || viz.nFrames === 0 || viz.nBins === 0) return;

	const { spec, nBins, nFrames, peaks, fanOut } = viz;
	// Render spectrogram into an offscreen pixel buffer (nFrames x nBins, low freq at bottom)
	const off = document.createElement("canvas");
	off.width = nFrames;
	off.height = nBins;
	const octx = off.getContext("2d");
	if (!octx) return;
	const img = octx.createImageData(nFrames, nBins);
	const px = img.data;
	for (let t = 0; t < nFrames; t++) {
		const row = t * nBins;
		for (let f = 0; f < nBins; f++) {
			const db = spec[row + f] ?? MIN_DB;
			const norm = Math.max(0, Math.min(1, (db - MIN_DB) / DB_RANGE));
			const c = Math.round(norm * 255) * 3;
			const y = nBins - 1 - f;
			const out = (y * nFrames + t) * 4;
			px[out] = VIRIDIS_LUT[c] ?? 0;
			px[out + 1] = VIRIDIS_LUT[c + 1] ?? 0;
			px[out + 2] = VIRIDIS_LUT[c + 2] ?? 0;
			px[out + 3] = 255;
		}
	}
	octx.putImageData(img, 0, 0);

	ctx.imageSmoothingEnabled = true;
	ctx.drawImage(off, 0, 0, w, h);

	const sx = w / nFrames;
	const sy = h / nBins;
	const nPeaks = peaks.length / 2;

	if (landmarks && nPeaks > 1) {
		ctx.strokeStyle = "rgba(255, 255, 255, 0.42)";
		ctx.lineWidth = 0.75;
		ctx.beginPath();
		for (let i = 0; i < nPeaks; i++) {
			const x1 = ((peaks[i * 2] ?? 0) + 0.5) * sx;
			const y1 = (nBins - 0.5 - (peaks[i * 2 + 1] ?? 0)) * sy;
			const lim = Math.min(nPeaks, i + 1 + fanOut);
			for (let j = i + 1; j < lim; j++) {
				const x2 = ((peaks[j * 2] ?? 0) + 0.5) * sx;
				const y2 = (nBins - 0.5 - (peaks[j * 2 + 1] ?? 0)) * sy;
				ctx.moveTo(x1, y1);
				ctx.lineTo(x2, y2);
			}
		}
		ctx.stroke();
	}

	ctx.fillStyle = landmarks ? "#ffe600" : "#ff3b30";
	const r = landmarks ? 2.1 : 1.9;
	for (let i = 0; i < nPeaks; i++) {
		const x = ((peaks[i * 2] ?? 0) + 0.5) * sx;
		const y = (nBins - 0.5 - (peaks[i * 2 + 1] ?? 0)) * sy;
		ctx.beginPath();
		ctx.arc(x, y, r, 0, Math.PI * 2);
		ctx.fill();
	}
}

interface PanelProps {
	frontend: "stft" | "cqt";
	title: string;
	axisNote: string;
	viz: SpectrogramViz | null;
	landmarks: boolean;
}

function SpecPanel({ title, axisNote, viz, landmarks }: PanelProps) {
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	const peakCount = viz ? viz.peaks.length / 2 : 0;

	useEffect(() => {
		const el = canvasRef.current;
		if (!el) return;
		renderSpectrogram(el, viz, landmarks);
		const ro = new ResizeObserver(() => renderSpectrogram(el, viz, landmarks));
		ro.observe(el);
		return () => ro.disconnect();
	}, [viz, landmarks]);

	return (
		<div class="spec-panel">
			<div class="spec-panel-head">
				<span class="spec-panel-title">{title}</span>
				<span class="spec-panel-meta tabular">{viz ? `${peakCount} peaks` : ""}</span>
			</div>
			<div class="spec-canvas-wrap">
				<canvas ref={canvasRef} class="spec-canvas" />
				{!viz && <span class="spec-empty">No {title} constellation yet</span>}
			</div>
			<div class="spec-axis-foot tabular">
				<span>0 s</span>
				<span>{axisNote}</span>
				<span>{viz ? `${viz.durationSec.toFixed(1)} s` : "-"}</span>
			</div>
		</div>
	);
}

export function SpectrogramBand() {
	const viz = specViz.value;
	const landmarks = showLandmarks.value;
	const snr = noiseSnrDb.value;

	return (
		<section class="poster-band spec-band" aria-label="STFT vs CQT spectrograms and constellations">
			<div class="poster-frame spec-band-inner">
				<div class="spec-band-head">
					<div class="spec-band-title-wrap">
						<span class="spec-band-title">Constellations</span>
						<span class="spec-band-sub">
							{snr === null ? "Clean input" : `${snr} dB white Gaussian noise`}
						</span>
					</div>
					<button
						type="button"
						class="spec-toggle-btn"
						aria-pressed={landmarks}
						onClick={() => {
							showLandmarks.value = !showLandmarks.value;
						}}
					>
						Landmarks
					</button>
				</div>
				<div class="spec-grid">
					<SpecPanel
						frontend="stft"
						title="STFT"
						axisNote="0 - 5.5 kHz (linear)"
						viz={viz.stft}
						landmarks={landmarks}
					/>
					<SpecPanel
						frontend="cqt"
						title="CQT"
						axisNote="33 Hz - 4.0 kHz (log, 12 bins/oct)"
						viz={viz.cqt}
						landmarks={landmarks}
					/>
				</div>
			</div>
		</section>
	);
}
