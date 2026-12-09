// Typed reactive UI + engine boundary via @preact/signals.
// Client-side JS/TS fingerprinting engines subscribe to `selection` (a Worker-transferable copied
// mono Float32Array) and write numeric outputs into `results.value`.

import { signal } from "@preact/signals";
import type { FrontendId } from "./site.ts";
import type { Theme } from "./theme.ts";

export type ScanPhase = "idle" | "listening" | "clip" | "stopped";

export interface ClipWindow {
	startSec: number;
	endSec: number;
}

export interface SpectrumData {
	db: Float32Array;
	sampleRate: number;
}

export interface AudioSelection {
	gen: number;
	sampleRate: number;
	mono: Float32Array;
	startSec: number;
	endSec: number;
}

export interface EngineMatch {
	title: string;
	artist: string;
}

export interface EngineResult {
	features: number;
	ms: number;
	score: number; // 0..100
	votes: number;
	ratio: number;
	threshold: number;
	match: EngineMatch | null;
}

export interface SpectrogramViz {
	spec: Float32Array;
	nBins: number;
	nFrames: number;
	peaks: Uint16Array; // flat [t0, f0, t1, f1, ...]
	fanOut: number;
	durationSec: number;
}

export type SpecVizMap = Record<"stft" | "cqt", SpectrogramViz | null>;

export function emptySpecViz(): SpecVizMap {
	return { stft: null, cqt: null };
}

export type TrackState = EngineResult | "pending" | null;
export type ResultsMap = Record<FrontendId, TrackState>;

export function emptyResults(): ResultsMap {
	return { stft: null, cqt: null };
}

const IDLE_STATUS = "Listen, or drop a track.";

export const theme = signal<Theme>("light");
export const logScale = signal(true);
export const phase = signal<ScanPhase>("idle");
export const playing = signal(false);
export const statusText = signal<string | null>(IDLE_STATUS);

export const fileName = signal<string | null>(null);
export const durationSec = signal(0);
export const activeWindow = signal<ClipWindow>({ startSec: 0, endSec: 0 });
export const liveWindowSec = signal<number>(5);
export const noiseSnrDb = signal<number | null>(null);
export const showLandmarks = signal<boolean>(false);

export const elapsedText = signal("-");
export const rmsText = signal("-");
export const analysisRate = signal(0);

export const avgSpectrum = signal<SpectrumData | null>(null);
export const liveSpectrum = signal<SpectrumData | null>(null);

export const selection = signal<AudioSelection | null>(null);
let selectionGenSeq = 0;
export function nextSelectionGen(): number {
	return ++selectionGenSeq;
}
export const results = signal<ResultsMap>(emptyResults());
export const resultsStale = signal(false);
export const specViz = signal<SpecVizMap>(emptySpecViz());

export function setEngineResult(id: FrontendId, value: TrackState): void {
	resultsStale.value = false;
	results.value = { ...results.peek(), [id]: value };
}

export function setSpecViz(id: "stft" | "cqt", value: SpectrogramViz | null): void {
	specViz.value = { ...specViz.peek(), [id]: value };
}

export function markResultsStale(): void {
	const r = results.value;
	if (r.stft || r.cqt) {
		resultsStale.value = true;
	}
}

/** Drop everything derived from the previously decoded clip. */
export function resetClip(): void {
	durationSec.value = 0;
	activeWindow.value = { startSec: 0, endSec: 0 };
	avgSpectrum.value = null;
	selection.value = null;
	elapsedText.value = "-";
	rmsText.value = "-";
}

export function resetStore(): void {
	resetClip();
	phase.value = "idle";
	playing.value = false;
	fileName.value = null;
	analysisRate.value = 0;
	liveSpectrum.value = null;
	results.value = emptyResults();
	resultsStale.value = false;
	specViz.value = emptySpecViz();
	statusText.value = IDLE_STATUS;
}
