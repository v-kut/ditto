// Client-side STFT & CQT Shazam-style fingerprinter matching notebooks/ditto.ipynb.

import type { EngineMatch, EngineResult, SpectrogramViz } from "./store.ts";

export type ShazamFrontend = "stft" | "cqt";

export interface TrackEntry {
	id: number;
	title: string;
	artist: string;
	album: string;
}

export interface ShazamManifest {
	version: number;
	frontend: ShazamFrontend;
	bin: string;
	count: number;
	params: {
		sr: number;
		n_fft: number;
		hop: number;
		fmin: number;
		bins_per_octave: number;
		n_bins: number;
		peak_size: [number, number];
		peak_min_db: number;
		fan_out: number;
		threshold?: number;
	};
	tracks: TrackEntry[];
}

export interface ShazamDb {
	manifest: ShazamManifest;
	hashes: Uint32Array;
	postings: Uint32Array;
}

export interface Spectrogram {
	spec: Float32Array;
	nBins: number;
	nFrames: number;
}

interface SparseRow {
	bins: Int32Array;
	re: Float64Array;
	im: Float64Array;
}

interface CqtKernel {
	nFft: number;
	rows: SparseRow[];
}

const DEFAULT_MATCH_THRESHOLD = 1.5;
const SCORE_SCALE_VOTES = 35;
const OFFSET_STRIDE = 0x200000;
const OFFSET_BIAS = 0x100000;

const cqtKernelCache = new Map<string, CqtKernel>();

function bitReverse(re: Float64Array, im: Float64Array): void {
	const n = re.length;
	for (let i = 1, j = 0; i < n; i++) {
		let bit = Math.floor(n / 2);
		while (j >= bit) {
			j -= bit;
			bit = Math.floor(bit / 2);
		}
		j += bit;
		if (i < j) {
			const tr = re[i] ?? 0;
			const ti = im[i] ?? 0;
			re[i] = re[j] ?? 0;
			im[i] = im[j] ?? 0;
			re[j] = tr;
			im[j] = ti;
		}
	}
}

function butterflyStage(re: Float64Array, im: Float64Array, len: number): void {
	const n = re.length;
	const half = len / 2;
	const ang = (-2 * Math.PI) / len;
	const wStepRe = Math.cos(ang);
	const wStepIm = Math.sin(ang);
	for (let i = 0; i < n; i += len) {
		let wRe = 1;
		let wIm = 0;
		for (let j = 0; j < half; j++) {
			const uRe = re[i + j] ?? 0;
			const uIm = im[i + j] ?? 0;
			const vRe = (re[i + j + half] ?? 0) * wRe - (im[i + j + half] ?? 0) * wIm;
			const vIm = (re[i + j + half] ?? 0) * wIm + (im[i + j + half] ?? 0) * wRe;
			re[i + j] = uRe + vRe;
			im[i + j] = uIm + vIm;
			re[i + j + half] = uRe - vRe;
			im[i + j + half] = uIm - vIm;
			const nextRe = wRe * wStepRe - wIm * wStepIm;
			wIm = wRe * wStepIm + wIm * wStepRe;
			wRe = nextRe;
		}
	}
}

/** In-place iterative radix-2 Cooley-Tukey FFT. */
function fftInPlace(re: Float64Array, im: Float64Array): void {
	bitReverse(re, im);
	for (let len = 2; len <= re.length; len *= 2) {
		butterflyStage(re, im, len);
	}
}

function toDbInPlace(spec: Float32Array, maxMag: number): void {
	const invMax = maxMag > 0 ? 1 / maxMag : 0;
	for (let i = 0; i < spec.length; i++) {
		spec[i] = 20 * Math.log10((spec[i] ?? 0) * invMax + 1e-10);
	}
}

/** Compute dB STFT spectrogram laid out as [t * nBins + f], relative to max bin. */
export function stftDb(y: Float32Array, nFft: number, hop: number): Spectrogram {
	const nBins = nFft / 2 + 1;
	const nFrames = Math.floor(y.length / hop) + 1;
	const spec = new Float32Array(nFrames * nBins);
	const win = new Float64Array(nFft);
	for (let n = 0; n < nFft; n++) {
		win[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / nFft);
	}

	const re = new Float64Array(nFft);
	const im = new Float64Array(nFft);
	const pad = nFft / 2;
	let maxMag = 0;

	for (let t = 0; t < nFrames; t++) {
		const start = t * hop - pad;
		for (let n = 0; n < nFft; n++) {
			const idx = start + n;
			re[n] = idx >= 0 && idx < y.length ? (y[idx] ?? 0) * (win[n] ?? 0) : 0;
			im[n] = 0;
		}
		fftInPlace(re, im);
		const row = t * nBins;
		for (let f = 0; f < nBins; f++) {
			const mag = Math.hypot(re[f] ?? 0, im[f] ?? 0);
			spec[row + f] = mag;
			if (mag > maxMag) maxMag = mag;
		}
	}

	toDbInPlace(spec, maxMag);
	return { spec, nBins, nFrames };
}

function buildSparseRow(freq: number, winLen: number, sr: number, nFft: number): SparseRow {
	const re = new Float64Array(nFft);
	const im = new Float64Array(nFft);
	const start = Math.floor((nFft - winLen) / 2);
	for (let t = 0; t < winLen; t++) {
		const w = (0.5 - 0.5 * Math.cos((2 * Math.PI * t) / winLen)) / winLen;
		const phase = (2 * Math.PI * freq * t) / sr;
		re[start + t] = w * Math.cos(phase);
		im[start + t] = w * Math.sin(phase);
	}
	fftInPlace(re, im);

	const halfBins = nFft / 2 + 1;
	let rowMax = 0;
	for (let b = 0; b < halfBins; b++) {
		const m = Math.hypot(re[b] ?? 0, im[b] ?? 0);
		if (m > rowMax) rowMax = m;
	}
	const thresh = rowMax * 1e-5;
	const binsList: number[] = [];
	const reList: number[] = [];
	const imList: number[] = [];
	for (let b = 0; b < halfBins; b++) {
		const r = re[b] ?? 0;
		const i = im[b] ?? 0;
		if (Math.hypot(r, i) > thresh) {
			binsList.push(b);
			reList.push(r / nFft);
			imList.push(-i / nFft); // conjugate
		}
	}
	return {
		bins: Int32Array.from(binsList),
		re: Float64Array.from(reList),
		im: Float64Array.from(imList)
	};
}

function getCqtKernel(sr: number, fmin: number, binsPerOctave: number, nBins: number): CqtKernel {
	const key = `${sr}:${fmin}:${binsPerOctave}:${nBins}`;
	const cached = cqtKernelCache.get(key);
	if (cached) return cached;

	const q = 1 / (2 ** (1 / binsPerOctave) - 1);
	const freqs: number[] = [];
	const lengths: number[] = [];
	let maxLen = 0;
	for (let k = 0; k < nBins; k++) {
		const f = fmin * 2 ** (k / binsPerOctave);
		const len = Math.ceil((q * sr) / f);
		freqs.push(f);
		lengths.push(len);
		if (len > maxLen) maxLen = len;
	}
	const nFft = 2 ** Math.ceil(Math.log2(maxLen));
	const rows = freqs.map((f, k) => buildSparseRow(f, lengths[k] ?? 1, sr, nFft));
	const kernel = { nFft, rows };
	cqtKernelCache.set(key, kernel);
	return kernel;
}

/** Compute dB CQT spectrogram laid out as [t * nBins + k], relative to max bin. */
export function cqtDb(y: Float32Array, params: ShazamManifest["params"]): Spectrogram {
	const { sr, hop, fmin, bins_per_octave, n_bins } = params;
	const { nFft, rows } = getCqtKernel(sr, fmin, bins_per_octave, n_bins);
	const nFrames = Math.floor(y.length / hop) + 1;
	const spec = new Float32Array(nFrames * n_bins);
	const re = new Float64Array(nFft);
	const im = new Float64Array(nFft);
	const pad = nFft / 2;
	let maxMag = 0;

	for (let t = 0; t < nFrames; t++) {
		const start = t * hop - pad;
		for (let n = 0; n < nFft; n++) {
			const idx = start + n;
			re[n] = idx >= 0 && idx < y.length ? (y[idx] ?? 0) : 0;
			im[n] = 0;
		}
		fftInPlace(re, im);
		const outRow = t * n_bins;
		for (let k = 0; k < n_bins; k++) {
			const row = rows[k];
			if (!row) continue;
			let sumRe = 0;
			let sumIm = 0;
			for (let j = 0; j < row.bins.length; j++) {
				const b = row.bins[j] ?? 0;
				const fRe = re[b] ?? 0;
				const fIm = im[b] ?? 0;
				const sRe = row.re[j] ?? 0;
				const sIm = row.im[j] ?? 0;
				sumRe += fRe * sRe - fIm * sIm;
				sumIm += fRe * sIm + fIm * sRe;
			}
			const mag = Math.hypot(sumRe, sumIm);
			spec[outRow + k] = mag;
			if (mag > maxMag) maxMag = mag;
		}
	}

	toDbInPlace(spec, maxMag);
	return { spec, nBins: n_bins, nFrames };
}

function maxAlongFreq(grid: Spectrogram, rf: number): Float32Array {
	const { spec, nBins, nFrames } = grid;
	const tmp = new Float32Array(nFrames * nBins);
	for (let t = 0; t < nFrames; t++) {
		const row = t * nBins;
		for (let f = 0; f < nBins; f++) {
			const lo = Math.max(0, f - rf);
			const hi = Math.min(nBins - 1, f + rf);
			let m = -Infinity;
			for (let k = lo; k <= hi; k++) {
				const v = spec[row + k] ?? -Infinity;
				if (v > m) m = v;
			}
			tmp[row + f] = m;
		}
	}
	return tmp;
}

/** Separable 2D maximum filter + threshold -> [(t, f)] sorted by (t, f). */
export function extractPeaks(
	grid: Spectrogram,
	size: [number, number],
	minDb: number
): Array<[number, number]> {
	const { spec, nBins, nFrames } = grid;
	const rf = Math.floor((size[0] - 1) / 2);
	const rt = Math.floor((size[1] - 1) / 2);
	const tmp = maxAlongFreq(grid, rf);

	const peaks: Array<[number, number]> = [];
	for (let t = 0; t < nFrames; t++) {
		const lo = Math.max(0, t - rt);
		const hi = Math.min(nFrames - 1, t + rt);
		const row = t * nBins;
		for (let f = 0; f < nBins; f++) {
			const v = spec[row + f] ?? -Infinity;
			if (v <= minDb) continue;
			let m = -Infinity;
			for (let k = lo; k <= hi; k++) {
				const tv = tmp[k * nBins + f] ?? -Infinity;
				if (tv > m) m = tv;
			}
			if (v === m) peaks.push([t, f]);
		}
	}
	return peaks;
}

function lowerBound(arr: Uint32Array, target: number): number {
	let lo = 0;
	let hi = arr.length;
	while (lo < hi) {
		const mid = Math.floor((lo + hi) / 2);
		if ((arr[mid] ?? 0) < target) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

function accumulateVotes(
	peaks: Array<[number, number]>,
	fanOut: number,
	db: ShazamDb
): Map<number, number> {
	const votes = new Map<number, number>();
	for (let i = 0; i < peaks.length; i++) {
		const anchor = peaks[i];
		if (!anchor) continue;
		const [t1, f1] = anchor;
		const limit = Math.min(peaks.length, i + 1 + fanOut);
		for (let j = i + 1; j < limit; j++) {
			const target = peaks[j];
			if (!target) continue;
			const [t2, f2] = target;
			const dt = t2 - t1;
			if (dt < 0 || dt >= 1024) continue;
			const h32 = f1 * 2097152 + f2 * 1024 + dt;
			let idx = lowerBound(db.hashes, h32);
			while (idx < db.hashes.length && db.hashes[idx] === h32) {
				const p32 = db.postings[idx] ?? 0;
				const songId = Math.floor(p32 / 1048576);
				const tSong = p32 % 1048576;
				const key = songId * OFFSET_STRIDE + (tSong - t1 + OFFSET_BIAS);
				votes.set(key, (votes.get(key) ?? 0) + 1);
				idx++;
			}
		}
	}
	return votes;
}

function scoreVotes(votes: Map<number, number>): {
	bestSongId: number;
	bestVotes: number;
	ratio: number;
} {
	if (votes.size === 0) return { bestSongId: -1, bestVotes: 0, ratio: 0 };

	// Merge +/-1-frame neighbours, matching match_with_confidence in notebooks/ditto.ipynb.
	const merged = new Map<number, number>();
	let bestKey = -1;
	let bestVotes = 0;
	for (const [key, count] of votes) {
		const v = count + (votes.get(key - 1) ?? 0) + (votes.get(key + 1) ?? 0);
		merged.set(key, v);
		if (v > bestVotes) {
			bestVotes = v;
			bestKey = key;
		}
	}

	const bestSongId = Math.floor(bestKey / OFFSET_STRIDE);
	let runnerUp = 0;
	for (const [key, v] of merged) {
		if (Math.floor(key / OFFSET_STRIDE) !== bestSongId && v > runnerUp) {
			runnerUp = v;
		}
	}
	return { bestSongId, bestVotes, ratio: bestVotes / (runnerUp + 1) };
}

/** Fingerprint a mono clip and return both the match result and visualization payload. */
export function matchShazamWithViz(
	mono: Float32Array,
	db: ShazamDb
): { res: EngineResult; viz: SpectrogramViz } {
	const t0 = performance.now();
	const { frontend, params } = db.manifest;
	const grid = frontend === "cqt" ? cqtDb(mono, params) : stftDb(mono, params.n_fft, params.hop);
	const peaks = extractPeaks(grid, params.peak_size, params.peak_min_db);
	const { bestSongId, bestVotes, ratio } = scoreVotes(accumulateVotes(peaks, params.fan_out, db));

	const threshold = params.threshold ?? DEFAULT_MATCH_THRESHOLD;
	const matched = bestSongId >= 0 && ratio >= threshold;
	let match: EngineMatch | null = null;
	if (matched) {
		const track = db.manifest.tracks[bestSongId];
		if (track) match = { title: track.title, artist: track.artist };
	}
	const score = matched
		? Math.min(100, Math.round(100 * (1 - Math.exp(-bestVotes / SCORE_SCALE_VOTES))))
		: 0;

	const flatPeaks = new Uint16Array(peaks.length * 2);
	for (let i = 0; i < peaks.length; i++) {
		const p = peaks[i];
		if (p) {
			flatPeaks[i * 2] = p[0];
			flatPeaks[i * 2 + 1] = p[1];
		}
	}

	return {
		res: {
			features: peaks.length,
			ms: performance.now() - t0,
			score,
			votes: bestVotes,
			ratio,
			threshold,
			match
		},
		viz: {
			spec: grid.spec,
			nBins: grid.nBins,
			nFrames: grid.nFrames,
			peaks: flatPeaks,
			fanOut: params.fan_out,
			durationSec: mono.length / params.sr
		}
	};
}

/** Fingerprint a mono clip at `db.manifest.params.sr` and match against a packed STFT or CQT DB. */
export function matchShazam(mono: Float32Array, db: ShazamDb): EngineResult {
	return matchShazamWithViz(mono, db).res;
}
