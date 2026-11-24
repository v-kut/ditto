import { useEffect, useImperativeHandle, useRef } from "preact/hooks";
import { formatCompactTime, LIVE_WINDOW_SEC } from "@/lib/format.ts";
import { activeWindow, durationSec, phase, statusText, theme } from "@/lib/store.ts";
import { WaveformController, type WaveformHandle } from "@/lib/waveform.ts";

export type { WaveformHandle };

interface WaveformProps {
	waveRef: { current: WaveformHandle | null };
	minimapHostRef: { current: HTMLDivElement | null };
}

const TIME_STEPS = [0.2, 0.5, 1, 2, 5, 10, 15, 30, 60] as const;

interface RulerTick {
	pos: number; // 0..1
	label: string;
}

const LIVE_TICKS: readonly RulerTick[] = Array.from({ length: LIVE_WINDOW_SEC + 1 }, (_, i) => ({
	pos: i / LIVE_WINDOW_SEC,
	label: i === LIVE_WINDOW_SEC ? "now" : `-${LIVE_WINDOW_SEC - i} s`
}));

function buildClipTicks(startSec: number, endSec: number, totalSec: number): RulerTick[] {
	const span = endSec - startSec;
	if (!Number.isFinite(span) || span <= 0) return [];
	const step = TIME_STEPS.find((s) => s >= span / 6) ?? 60;
	const useSecOnly = totalSec < 60;
	const dec = step < 1 ? 1 : 0;
	const first = Math.ceil((startSec - 1e-9) / step) * step;
	const out: RulerTick[] = [];
	for (let t = first; t <= endSec + 1e-9; t += step) {
		const pos = Math.max(0, Math.min(1, (t - startSec) / span));
		out.push({ pos, label: useSecOnly ? t.toFixed(dec) : formatCompactTime(t) });
	}
	const last = out.at(-1);
	if (useSecOnly && last) last.label = `${last.label} s`;
	return out;
}

function activeRulerTicks(): readonly RulerTick[] {
	if (phase.value === "listening") return LIVE_TICKS;
	if (phase.value === "clip" && durationSec.value > 0) {
		const { startSec, endSec } = activeWindow.value;
		return buildClipTicks(startSec, endSec, durationSec.value);
	}
	return [];
}

function tickClass(pos: number): string {
	if (pos <= 0.03) return "ruler-tick is-start";
	if (pos >= 0.97) return "ruler-tick is-end";
	return "ruler-tick";
}

export function Waveform({ waveRef, minimapHostRef }: WaveformProps) {
	const plotRef = useRef<HTMLDivElement>(null);
	const mainHostRef = useRef<HTMLDivElement>(null);
	const ctrlRef = useRef<WaveformController | null>(null);
	const curTheme = theme.value;

	useEffect(() => {
		const plotEl = plotRef.current;
		const container = mainHostRef.current;
		const minimapEl = minimapHostRef.current;
		if (!(plotEl && container && minimapEl)) return;
		const ctrl = new WaveformController(plotEl, container, minimapEl, theme.value);
		ctrlRef.current = ctrl;
		return () => {
			ctrl.destroy();
			ctrlRef.current = null;
		};
	}, [minimapHostRef]);

	useEffect(() => {
		ctrlRef.current?.setTheme(curTheme);
	}, [curTheme]);

	useImperativeHandle(waveRef, () => ({
		loadFile: (file) => ctrlRef.current?.loadFile(file),
		togglePlay: () => ctrlRef.current?.togglePlay(),
		toggleMic: () => ctrlRef.current?.toggleMic(),
		applyPreset: (sec) => ctrlRef.current?.applyPreset(sec),
		clear: () => ctrlRef.current?.clear()
	}));

	const rulerTicks = activeRulerTicks();

	return (
		<div class="wave-plot" ref={plotRef}>
			<div class="wave-surface" ref={mainHostRef} />
			{rulerTicks.map((t) =>
				t.pos > 0.03 && t.pos < 0.97 ? (
					<span
						key={`grid-${t.pos.toFixed(4)}`}
						class="wave-vgrid"
						aria-hidden="true"
						ref={(el) => el?.style.setProperty("--p", `${(t.pos * 100).toFixed(3)}%`)}
					/>
				) : null
			)}
			<span class="y-tick y-wave-top tabular" aria-hidden="true">
				+1.0
			</span>
			<span class="y-tick y-wave-mid tabular" aria-hidden="true">
				0.0
			</span>
			<span class="y-tick y-wave-bot tabular" aria-hidden="true">
				-1.0
			</span>
			<p class="plot-status" role="status">
				{statusText.value ?? ""}
			</p>
			<div class="time-ruler tabular" aria-hidden="true">
				{rulerTicks.map((t) => (
					<span
						key={`${t.pos.toFixed(4)}-${t.label}`}
						class={tickClass(t.pos)}
						ref={(el) => el?.style.setProperty("--p", `${(t.pos * 100).toFixed(3)}%`)}
					>
						{t.label}
					</span>
				))}
			</div>
		</div>
	);
}
