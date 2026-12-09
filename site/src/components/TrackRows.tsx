import { useEffect, useState } from "preact/hooks";
import { type FrontendId, TECHNIQUES } from "@/lib/site.ts";
import {
	type EngineResult,
	type ResultsMap,
	results,
	resultsStale,
	type TrackState
} from "@/lib/store.ts";

type Technique = (typeof TECHNIQUES)[number];

function isResult(v: TrackState): v is EngineResult {
	return v !== null && v !== "pending";
}

function collectPopulated(data: ResultsMap): Array<{ id: FrontendId; res: EngineResult }> {
	return TECHNIQUES.map((t) => ({ id: t.id, res: data[t.id] })).filter(
		(x): x is { id: FrontendId; res: EngineResult } => isResult(x.res)
	);
}

/**
 * Each front end has its own calibrated threshold (STFT ~5.5x, CQT ~1.6x), so raw ratios are not
 * comparable across engines. Rank by how far each ratio clears its own threshold instead.
 */
function margin(res: EngineResult): number {
	return res.ratio / Math.max(1e-6, res.threshold);
}

function formatMargin(m: number): string {
	return `${m >= 10 ? m.toFixed(0) : m.toFixed(1)}x thr`;
}

function formatRanking(data: ResultsMap): string {
	return collectPopulated(data)
		.sort((a, b) => margin(b.res) - margin(a.res))
		.map((s) => `${s.id.toUpperCase()} ${formatMargin(margin(s.res))}`)
		.join(", ");
}

/** Map log confidence ratio into [0, 1] so `threshold` sits at 0.35 on the bar. */
function ratioBarFrac(ratio: number, threshold: number): number {
	const r = Math.max(0.1, ratio);
	const t = Math.max(0.2, threshold);
	const logR = Math.log10(r);
	const logMin = -1; // 0.1x
	const logThr = Math.log10(t);
	if (logR <= logThr) {
		return Math.max(0, 0.35 * ((logR - logMin) / Math.max(0.05, logThr - logMin)));
	}
	const logMax = logThr + 1.5; // ~31x above threshold fills bar
	return Math.min(1, 0.35 + 0.65 * ((logR - logThr) / (logMax - logThr)));
}

function featureDisplay(raw: TrackState): string {
	if (isResult(raw)) return String(raw.features);
	return raw === "pending" ? "..." : "-";
}

interface TrackRowProps {
	tech: Technique;
	raw: TrackState;
	isWinner: boolean;
	maxMs: number;
	stale: boolean;
}

function TrackRow({ tech, raw, isWinner, maxMs, stale }: TrackRowProps) {
	const res = isResult(raw) ? raw : null;
	const matchLabel = res?.match ? res.match.artist : res ? "Rejected" : "Match";
	const matchTitle = res?.match
		? res.match.title
		: res
			? `< ${res.threshold.toFixed(2)}x threshold`
			: "-";
	const scoreFrac = res ? ratioBarFrac(res.ratio, res.threshold) : 0;
	const timeFrac = res && maxMs > 0 ? Math.min(1, res.ms / maxMs) : 0;

	return (
		<article
			class="tech-track"
			data-winner={String(isWinner)}
			data-populated={String(res !== null)}
			data-has-match={String(Boolean(res?.match))}
			data-stale={String(stale && res !== null)}
		>
			<div class="track-id">
				<h2 class="track-name">{tech.label}</h2>
				<span class="track-basis">{tech.basis}</span>
			</div>
			<div class="track-cell track-feat tabular">
				<span class="cell-label">{tech.featureLabel}</span>
				<span class="cell-value">{featureDisplay(raw)}</span>
			</div>
			<div class="track-cell track-time tabular">
				<span class="cell-label">Time</span>
				<span class="cell-value">{res ? `${Math.round(res.ms)} ms` : "-"}</span>
				<span class="comp-track" aria-hidden="true">
					<span class="comp-fill" ref={(el) => el?.style.setProperty("--bar", String(timeFrac))} />
				</span>
			</div>
			<div class="track-cell track-score tabular">
				<span class="cell-label">{res ? `Confidence · ${res.votes} votes` : "Confidence"}</span>
				<span
					class="score-value"
					title={
						res
							? `ratio ${res.ratio.toFixed(2)}x vs threshold ${res.threshold.toFixed(2)}x (${formatMargin(margin(res))})`
							: ""
					}
				>
					{res ? (
						<>
							<span class="score-num">
								{res.ratio >= 10 ? res.ratio.toFixed(1) : res.ratio.toFixed(2)}
							</span>
							<sup class="score-unit">x</sup>
							<span class="score-margin">{formatMargin(margin(res))}</span>
						</>
					) : (
						"-"
					)}
					{isWinner && <span class="sr-only"> (clearest match above threshold)</span>}
				</span>
				<span class="comp-track" aria-hidden="true">
					<span
						class="comp-fill is-score"
						ref={(el) => el?.style.setProperty("--bar", String(scoreFrac))}
					/>
					{res && <span class="comp-threshold" />}
				</span>
			</div>
			<div class="track-cell track-match">
				<span class="cell-label" title={res?.match ? res.match.artist : undefined}>
					{matchLabel}
				</span>
				<span class="match-value" title={res?.match ? res.match.title : undefined}>
					{matchTitle}
				</span>
			</div>
		</article>
	);
}

export function TrackRows() {
	const data = results.value;
	const stale = resultsStale.value;
	const [announcement, setAnnouncement] = useState("");

	const populated = collectPopulated(data);
	const matchedPop = populated.filter((s) => s.res.match !== null);
	const topId =
		matchedPop.length > 0
			? matchedPop.reduce((best, cur) => (margin(cur.res) > margin(best.res) ? cur : best)).id
			: null;
	const maxMs = populated.reduce((m, cur) => Math.max(m, cur.res.ms), 0);

	useEffect(() => {
		const summary = formatRanking(data);
		if (!summary) {
			setAnnouncement("");
			return;
		}
		// Debounced so three engines finishing in quick succession produce one announcement
		const timer = window.setTimeout(() => setAnnouncement(summary), 180);
		return () => window.clearTimeout(timer);
	}, [data]);

	return (
		<section class="poster-band tracks-band" aria-label="Technique comparison tracks">
			<p class="sr-only" aria-live="polite">
				{announcement}
			</p>
			<div class="poster-frame tracks-list">
				{TECHNIQUES.map((tech) => (
					<TrackRow
						key={tech.id}
						tech={tech}
						raw={data[tech.id]}
						isWinner={isResult(data[tech.id]) && topId === tech.id}
						maxMs={maxMs}
						stale={stale}
					/>
				))}
			</div>
		</section>
	);
}
