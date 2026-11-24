import { effect } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import uPlot from "uplot";
import { LOG_MIN_HZ, SPEC_MAX_DB, SPEC_MIN_DB, semitoneLimitHz } from "@/lib/format.ts";
import { avgSpectrum, liveSpectrum, logScale, theme } from "@/lib/store.ts";

const LOG_MAJORS = [50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000];
const LIN_STEPS = [500, 1000, 2000, 2500, 4000, 5000, 6000, 10_000];
const DB_TICKS = ["0 dBFS", "-20", "-40", "-60", "-80", "-100"] as const;
const DEFAULT_NYQ = 24_000;
const LABEL_FONT =
	'"Atkinson Hyperlegible Next Variable", "Atkinson Hyperlegible Next", system-ui, sans-serif';

function rgba(isDark: boolean, accent: boolean, a: number): string {
	const rgb = accent ? (isDark ? "125,136,255" : "42,53,255") : isDark ? "255,250,250" : "18,18,18";
	return `rgba(${rgb},${a})`;
}

function computeFreqSplits(nyq: number, isLog: boolean): number[] {
	if (nyq <= 0) return [];
	if (isLog) return LOG_MAJORS.filter((f) => f >= LOG_MIN_HZ && f <= nyq * 1.001);
	const step = LIN_STEPS.find((s) => s >= nyq / 5) ?? 5000;
	const out: number[] = [];
	for (let f = 0; f <= nyq + 1e-6; f += step) out.push(f);
	return out;
}

function formatFreqTick(
	hz: number,
	idx: number,
	total: number,
	mode: "log" | "khz" | "hz"
): string {
	const isLast = idx === total - 1;
	if (mode === "log") {
		if (idx === 0) return `${hz} Hz`;
		if (isLast && hz >= 1000) return `${hz / 1000} kHz`;
		return hz >= 1000 ? `${hz / 1000}k` : `${hz}`;
	}
	if (mode === "khz") return isLast ? `${hz / 1000} kHz` : `${hz / 1000}`;
	return isLast ? `${Math.round(hz)} Hz` : `${Math.round(hz)}`;
}

function createFreqCache(isLog: boolean): (len: number, sr: number) => Float64Array {
	let cached: Float64Array | null = null;
	let cachedKey = "";
	const start = isLog ? 1 : 0;
	return (len, sr) => {
		const key = `${len}|${sr}`;
		if (cached && cachedKey === key) return cached;
		const df = sr / (len * 2);
		const arr = new Float64Array(Math.max(0, len - start));
		for (let i = 0; i < arr.length; i++) arr[i] = (i + start) * df;
		cached = arr;
		cachedKey = key;
		return arr;
	};
}

/** Shade the region where STFT ENBW exceeds 1 semitone in LOG mode. */
function drawSemitoneBoundary(u: uPlot, sampleRate: number, isDark: boolean): void {
	if (sampleRate <= 0) return;
	const bx = u.valToPos(semitoneLimitHz(sampleRate), "x", true);
	const { ctx, bbox } = u;
	if (bx <= bbox.left || bx >= bbox.left + bbox.width) return;
	const dpr = uPlot.pxRatio;
	ctx.save();
	ctx.fillStyle = rgba(isDark, false, 0.045);
	ctx.fillRect(bbox.left, bbox.top, bx - bbox.left, bbox.height);
	ctx.strokeStyle = rgba(isDark, false, 0.38);
	ctx.lineWidth = Math.max(1, dpr);
	ctx.setLineDash([Math.round(3 * dpr), Math.round(3 * dpr)]);
	ctx.beginPath();
	ctx.moveTo(bx, bbox.top);
	ctx.lineTo(bx, bbox.top + bbox.height);
	ctx.stroke();
	ctx.restore();
}

function placeTickLabel(
	rawX: number,
	width: number,
	minLeft: number,
	maxRight: number
): { x: number; left: number; align: CanvasTextAlign } {
	if (rawX - width * 0.5 < minLeft) {
		return { x: minLeft, left: minLeft, align: "left" };
	}
	if (rawX + width * 0.5 > maxRight) {
		return { x: maxRight, left: maxRight - width, align: "right" };
	}
	return { x: rawX, left: rawX - width * 0.5, align: "center" };
}

/** Edge-safe full-bleed frequency axis labels computed from the split list. */
function drawFreqLabels(u: uPlot, nyq: number, isLog: boolean, isDark: boolean): void {
	const splits = computeFreqSplits(nyq, isLog);
	if (splits.length === 0) return;
	const { ctx, bbox } = u;
	const dpr = uPlot.pxRatio;
	const pad = Math.round(8 * dpr);
	const y = bbox.top + bbox.height + Math.round(6 * dpr);
	const mode = isLog ? "log" : nyq >= 4000 ? "khz" : "hz";

	ctx.save();
	ctx.font = `600 ${Math.round(11 * dpr)}px ${LABEL_FONT}`;
	ctx.fillStyle = rgba(isDark, false, 0.66);
	ctx.textBaseline = "top";

	let lastRight = -Infinity;
	for (let i = 0; i < splits.length; i++) {
		const hz = splits[i];
		if (hz === undefined) continue;
		const text = formatFreqTick(hz, i, splits.length, mode);
		const width = ctx.measureText(text).width;
		const pos = placeTickLabel(
			u.valToPos(hz, "x", true),
			width,
			bbox.left + pad,
			bbox.left + bbox.width - pad
		);
		if (pos.left < lastRight + 8 * dpr) continue;
		lastRight = pos.left + width;
		ctx.textAlign = pos.align;
		ctx.fillText(text, pos.x, y);
	}
	ctx.restore();
}

function buildPlotAxes(isDark: boolean, isLog: boolean, getNyq: () => number): uPlot.Axis[] {
	return [
		{
			side: 2,
			size: 24,
			gap: 2,
			border: { show: true, stroke: rgba(isDark, false, 0.18), width: 1 },
			grid: { show: true, stroke: rgba(isDark, false, 0.1), width: 1 },
			ticks: { show: true, size: 4, stroke: rgba(isDark, false, 0.36), width: 1 },
			splits: () => computeFreqSplits(getNyq(), isLog),
			filter: (_u, splits) => splits,
			values: () => []
		},
		{
			side: 3,
			size: 0,
			gap: 0,
			splits: () => [-100, -80, -60, -40, -20, 0],
			grid: { show: true, stroke: rgba(isDark, false, 0.085), width: 1 },
			ticks: { show: false },
			values: () => []
		}
	];
}

function buildPlotOptions(
	host: HTMLDivElement,
	isDark: boolean,
	isLog: boolean,
	getActiveSr: () => number
): uPlot.Options {
	const stepped = uPlot.paths.stepped?.({ align: 1 });
	const nyq = () => {
		const sr = getActiveSr();
		return sr > 0 ? sr / 2 : DEFAULT_NYQ;
	};

	return {
		width: Math.max(200, host.clientWidth || 800),
		height: Math.max(96, host.clientHeight || 150),
		padding: [0, 0, 0, 0],
		legend: { show: false },
		cursor: { show: false },
		scales: {
			x: {
				time: false,
				distr: isLog ? 3 : 1,
				range: isLog ? [LOG_MIN_HZ, DEFAULT_NYQ] : [0, DEFAULT_NYQ]
			},
			y: { range: [SPEC_MIN_DB, SPEC_MAX_DB] }
		},
		series: [
			{},
			{
				width: 1.35,
				stroke: rgba(isDark, false, 0.78),
				fill: rgba(isDark, false, 0.11),
				fillTo: SPEC_MIN_DB,
				...(stepped ? { paths: stepped } : {}),
				points: { show: false },
				show: false
			},
			{
				width: 1.75,
				stroke: rgba(isDark, true, 0.96),
				fill: "transparent",
				fillTo: SPEC_MIN_DB,
				...(stepped ? { paths: stepped } : {}),
				points: { show: false },
				show: false
			}
		],
		axes: buildPlotAxes(isDark, isLog, nyq),
		hooks: {
			drawAxes: [
				(u) => {
					if (isLog) drawSemitoneBoundary(u, getActiveSr(), isDark);
				}
			],
			draw: [(u) => drawFreqLabels(u, nyq(), isLog, isDark)]
		}
	};
}

function updatePlotData(
	plot: uPlot,
	getFreqs: (len: number, sr: number) => Float64Array,
	isLog: boolean,
	isDark: boolean
): number {
	const avg = avgSpectrum.value;
	const live = liveSpectrum.value;
	const primary = live ?? avg;
	const minHz = isLog ? LOG_MIN_HZ : 0;

	if (!primary || primary.sampleRate <= 0) {
		plot.batch(() => {
			plot.setSeries(1, { show: false }, false);
			plot.setSeries(2, { show: false }, false);
			plot.setData([[], [], []], false);
			plot.setScale("x", { min: minHz, max: DEFAULT_NYQ });
		});
		return 0;
	}

	const sr = primary.sampleRate;
	const start = isLog ? 1 : 0;
	const freqs = getFreqs(primary.db.length, sr);
	const avgMatching = avg && avg.sampleRate === sr ? avg.db.subarray(start) : null;
	const liveMatching = live ? live.db.subarray(start) : null;
	const hasAvg = Boolean(avgMatching);
	const hasLive = Boolean(liveMatching);

	plot.batch(() => {
		if (plot.series[1]) {
			plot.series[1].stroke = () => rgba(isDark, false, hasLive ? 0.34 : 0.8);
			plot.series[1].fill = () => rgba(isDark, false, hasLive ? 0.06 : 0.11);
		}
		if (plot.series[2]) {
			plot.series[2].fill = () => (hasAvg ? "transparent" : rgba(isDark, true, 0.13));
		}
		plot.setSeries(1, { show: hasAvg }, false);
		plot.setSeries(2, { show: hasLive }, false);
		plot.setData([freqs, avgMatching ?? [], liveMatching ?? []], false);
		plot.setScale("x", { min: minHz, max: sr / 2 });
	});
	return sr;
}

function ScaleToggle({
	isLog,
	onToggle
}: {
	isLog: boolean;
	onToggle: (nextLog: boolean) => void;
}) {
	return (
		<fieldset class="scale-toggle">
			<legend class="sr-only">Spectrum frequency scale</legend>
			<button
				type="button"
				class="scale-btn"
				aria-pressed={!isLog}
				aria-label="Linear frequency"
				onClick={() => onToggle(false)}
			>
				LIN
			</button>
			<button
				type="button"
				class="scale-btn"
				aria-pressed={isLog}
				aria-label="Logarithmic frequency"
				onClick={() => onToggle(true)}
			>
				LOG
			</button>
		</fieldset>
	);
}

export function Spectrum({ onToggleScale }: { onToggleScale: (nextLog: boolean) => void }) {
	const hostRef = useRef<HTMLDivElement>(null);
	const [compact, setCompact] = useState(false);
	const isLog = logScale.value;
	const curTheme = theme.value;

	useEffect(() => {
		const host = hostRef.current;
		if (!host) return;

		const isDark = curTheme === "dark";
		const getFreqs = createFreqCache(isLog);
		let activeSr = 0;

		const plot = new uPlot(
			buildPlotOptions(host, isDark, isLog, () => activeSr),
			[[], [], []],
			host
		);
		const dispose = effect(() => {
			activeSr = updatePlotData(plot, getFreqs, isLog, isDark);
		});

		const syncSize = () => {
			const w = Math.max(200, Math.floor(host.clientWidth));
			const h = Math.max(96, Math.floor(host.clientHeight));
			setCompact(h - 24 < 138);
			if (plot.width !== w || plot.height !== h) plot.setSize({ width: w, height: h });
		};
		syncSize();
		const ro = new ResizeObserver(syncSize);
		ro.observe(host);

		return () => {
			dispose();
			ro.disconnect();
			plot.destroy();
		};
	}, [curTheme, isLog]);

	return (
		<div class="spec-plot" data-compact-spec={String(compact)}>
			<div class="spec-canvas-host" ref={hostRef} />
			{DB_TICKS.map((label, k) => (
				<span key={label} class={`y-tick y-spec-${k} tabular`} aria-hidden="true">
					{label}
				</span>
			))}
			<ScaleToggle isLog={isLog} onToggle={onToggleScale} />
		</div>
	);
}
