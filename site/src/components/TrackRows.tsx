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

function formatRanking(data: ResultsMap): string {
	return collectPopulated(data)
		.sort((a, b) => b.res.score - a.res.score)
		.map((s) => `${s.id.toUpperCase()} ${Math.round(s.res.score)}%`)
		.join(", ");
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
	const matchLabel = res?.match ? res.match.artist : "Match";
	const matchTitle = res?.match ? res.match.title : "-";
	const scoreFrac = res ? Math.max(0, Math.min(1, res.score / 100)) : 0;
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
				<span class="cell-label">Score</span>
				<span class="score-value">
					{res ? (
						<>
							<span class="score-num">{Math.round(res.score)}</span>
							<sup class="score-unit">%</sup>
						</>
					) : (
						"-"
					)}
					{isWinner && <span class="sr-only"> (highest score)</span>}
				</span>
				<span class="comp-track" aria-hidden="true">
					<span
						class="comp-fill is-score"
						ref={(el) => el?.style.setProperty("--bar", String(scoreFrac))}
					/>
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
	const topScore = populated.reduce((best, cur) => Math.max(cur.res.score, best), -1);
	const topId =
		populated.length > 1 ? (populated.find((s) => s.res.score === topScore)?.id ?? null) : null;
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
