// Small formatting helpers and Blackman window calibration constants.

export const FFT_SIZE = 2048;
export const SMOOTHING = 0.72;
export const LIVE_WINDOW_SEC = 5;
export const LOG_MIN_HZ = 50;
export const SPEC_MIN_DB = -100;
export const SPEC_MAX_DB = 0;

// Web Audio AnalyserNode uses a Blackman window (coherent gain a0 = 0.42) scaled by 1/N.
// Adding +20*log10(2/0.42) ~= +13.56 dB calibrates a full-scale sine to 0 dBFS.
export const BLACKMAN_DB_OFFSET = 20 * Math.log10(2 / 0.42);
export const BLACKMAN_ENBW_BINS = 1.7268;
export const SEMITONE_RATIO = 2 ** (1 / 12) - 1;

export function formatElapsed(seconds: number): string {
	const s = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
	return `${s.toFixed(1)} s`;
}

export function formatCompactTime(seconds: number): string {
	const s = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
	const tenths = Math.round(s * 10);
	const mins = Math.floor(tenths / 600);
	const rem = tenths - mins * 600;
	return `${mins}:${String(Math.floor(rem / 10)).padStart(2, "0")}.${rem % 10}`;
}

export function formatDbfs(dbfs: number | null): string {
	if (dbfs === null || !Number.isFinite(dbfs)) return "-";
	if (dbfs <= -96) return "< -96 dBFS";
	const text = Math.min(0, dbfs).toFixed(1);
	return `${text === "-0.0" ? "0.0" : text} dBFS`;
}

export function splitFileName(name: string): { stem: string; ext: string } {
	const trimmed = name.trim();
	const dot = trimmed.lastIndexOf(".");
	if (dot <= 0 || dot === trimmed.length - 1) return { stem: trimmed || "Untitled", ext: "" };
	return { stem: trimmed.slice(0, dot), ext: `.${trimmed.slice(dot + 1).toLowerCase()}` };
}

export function rmsDbfs(samples: Float32Array): number {
	if (samples.length === 0) return -96;
	let sumSq = 0;
	for (let i = 0; i < samples.length; i++) {
		const v = samples[i] ?? 0;
		sumSq += v * v;
	}
	const rms = Math.sqrt(sumSq / samples.length);
	return rms <= 1e-5 ? -96 : Math.max(-96, 20 * Math.log10(rms));
}

export function semitoneLimitHz(sampleRate: number): number {
	if (sampleRate <= 0) return 0;
	return Math.round(((sampleRate / FFT_SIZE) * BLACKMAN_ENBW_BINS) / SEMITONE_RATIO);
}
