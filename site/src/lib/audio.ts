// Single never-suspended AudioContext + AnalyserNode tap for WaveSurfer playback and live mic.
// Never suspending the context eliminates Gecko/Zen suspend-vs-resume races completely.

import { BLACKMAN_DB_OFFSET, FFT_SIZE, SMOOTHING, SPEC_MAX_DB, SPEC_MIN_DB } from "./format.ts";

let sharedCtx: AudioContext | null = null;
let sharedAnalyser: AnalyserNode | null = null;
let noiseSource: AudioBufferSourceNode | null = null;
let noiseGain: GainNode | null = null;
const attachedMedia = new WeakSet<HTMLMediaElement>();

/** Mix calibrated white Gaussian noise into live clip playback (gain = signalRms / 10^(snr/20)). */
export function setPlaybackNoise(signalRms: number, snrDb: number | null): void {
	if (snrDb === null || signalRms <= 0) {
		if (noiseGain) noiseGain.gain.value = 0;
		return;
	}
	const { ctx, analyser } = ensureAudio();
	if (!noiseSource || !noiseGain) {
		const len = Math.floor(ctx.sampleRate * 4);
		const buf = ctx.createBuffer(1, len, ctx.sampleRate);
		const data = buf.getChannelData(0);
		let sumSq = 0;
		for (let i = 0; i < len; i += 2) {
			const u1 = Math.max(1e-12, Math.random());
			const u2 = Math.random();
			const r = Math.sqrt(-2 * Math.log(u1));
			const g0 = r * Math.cos(2 * Math.PI * u2);
			data[i] = g0;
			sumSq += g0 * g0;
			if (i + 1 < len) {
				const g1 = r * Math.sin(2 * Math.PI * u2);
				data[i + 1] = g1;
				sumSq += g1 * g1;
			}
		}
		const invRms = 1 / Math.sqrt(sumSq / len);
		for (let i = 0; i < len; i++) data[i] = (data[i] ?? 0) * invRms;

		noiseSource = ctx.createBufferSource();
		noiseSource.buffer = buf;
		noiseSource.loop = true;
		noiseGain = ctx.createGain();
		noiseGain.gain.value = 0;
		noiseSource.connect(noiseGain);
		noiseGain.connect(analyser);
		noiseSource.start();
	}
	noiseGain.gain.value = Math.min(1.5, signalRms / 10 ** (snrDb / 20));
}

export function ensureAudio(): { ctx: AudioContext; analyser: AnalyserNode } {
	if (!(sharedCtx && sharedAnalyser) || sharedCtx.state === "closed") {
		sharedCtx = new AudioContext();
		sharedAnalyser = sharedCtx.createAnalyser();
		sharedAnalyser.fftSize = FFT_SIZE;
		sharedAnalyser.smoothingTimeConstant = SMOOTHING;
	}
	if (sharedCtx.state === "suspended") {
		sharedCtx.resume().catch(() => undefined);
	}
	return { ctx: sharedCtx, analyser: sharedAnalyser };
}

/** Tap WaveSurfer's <audio> element once so all clip playback streams live FFT frames. */
export function tapMediaElement(el: HTMLMediaElement | null): {
	ctx: AudioContext;
	analyser: AnalyserNode;
} | null {
	if (!el) return null;
	const { ctx, analyser } = ensureAudio();
	if (!attachedMedia.has(el)) {
		const src = ctx.createMediaElementSource(el);
		src.connect(analyser);
		analyser.connect(ctx.destination);
		attachedMedia.add(el);
	}
	return { ctx, analyser };
}

/** Connect a live MediaStream (microphone) into a dedicated AnalyserNode and optional mono PCM tap. */
export function tapMicStream(
	stream: MediaStream,
	onPcm?: (chunk: Float32Array) => void
): {
	ctx: AudioContext;
	analyser: AnalyserNode;
	disconnect: () => void;
} {
	const { ctx } = ensureAudio();
	const src = ctx.createMediaStreamSource(stream);
	const analyser = ctx.createAnalyser();
	analyser.fftSize = FFT_SIZE;
	analyser.smoothingTimeConstant = SMOOTHING;
	src.connect(analyser);

	let proc: ScriptProcessorNode | null = null;
	let mute: GainNode | null = null;
	if (onPcm && typeof ctx.createScriptProcessor === "function") {
		proc = ctx.createScriptProcessor(4096, 1, 1);
		mute = ctx.createGain();
		mute.gain.value = 0;
		proc.onaudioprocess = (ev) => {
			onPcm(ev.inputBuffer.getChannelData(0));
		};
		src.connect(proc);
		proc.connect(mute);
		mute.connect(ctx.destination);
	}

	return {
		ctx,
		analyser,
		disconnect() {
			if (proc) {
				proc.onaudioprocess = null;
				proc.disconnect();
			}
			mute?.disconnect();
			src.disconnect();
			analyser.disconnect();
		}
	};
}

/** Copy and downmix a `[startSec, endSec]` slice of an AudioBuffer into a Worker-safe mono Float32Array. */
export function copyMonoSlice(
	buf: AudioBuffer,
	startSec: number,
	endSec: number
): Float32Array<ArrayBuffer> {
	const sr = buf.sampleRate;
	const i0 = Math.max(0, Math.floor(startSec * sr));
	const i1 = Math.min(buf.length, Math.max(i0 + 1, Math.floor(endSec * sr)));
	const len = i1 - i0;
	const out = new Float32Array(len);
	const chCount = buf.numberOfChannels;
	if (chCount === 1) {
		out.set(buf.getChannelData(0).subarray(i0, i1));
		return out;
	}
	const inv = 1 / chCount;
	for (let c = 0; c < chCount; c++) {
		const ch = buf.getChannelData(c);
		for (let i = 0; i < len; i++) {
			out[i] = (out[i] ?? 0) + (ch[i0 + i] ?? 0) * inv;
		}
	}
	return out;
}

/** Read Blackman-calibrated dBFS bins [-100, 0] from an AnalyserNode. */
export function readCalibratedDb(
	analyser: AnalyserNode,
	raw: Float32Array<ArrayBuffer>,
	out: Float32Array<ArrayBuffer>
): void {
	analyser.getFloatFrequencyData(raw);
	const n = Math.min(raw.length, out.length);
	for (let i = 0; i < n; i++) {
		const db = (raw[i] ?? SPEC_MIN_DB) + BLACKMAN_DB_OFFSET;
		out[i] = Math.max(SPEC_MIN_DB, Math.min(SPEC_MAX_DB, db));
	}
}

/** Fast ~24-frame OfflineAudioContext power-averaged spectrum for the selected mono clip window. */
export async function computeWindowSpectrum(
	mono: Float32Array<ArrayBuffer>,
	sampleRate: number
): Promise<Float32Array<ArrayBuffer> | null> {
	const len = mono.length;
	if (len < FFT_SIZE || sampleRate <= 0) return null;

	const offline = new OfflineAudioContext(1, len, sampleRate);
	const audioBuf = offline.createBuffer(1, len, sampleRate);
	audioBuf.getChannelData(0).set(mono);

	const src = offline.createBufferSource();
	src.buffer = audioBuf;
	const analyser = offline.createAnalyser();
	analyser.fftSize = FFT_SIZE;
	analyser.smoothingTimeConstant = 0;
	src.connect(analyser);
	analyser.connect(offline.destination);
	src.start(0);

	const bins = analyser.frequencyBinCount;
	const acc = new Float64Array(bins);
	const tmp = new Float32Array(bins);
	const probes = Math.min(24, Math.max(1, Math.floor((len - FFT_SIZE) / (FFT_SIZE / 2)) + 1));
	let count = 0;
	const sampleFrame = () => {
		analyser.getFloatFrequencyData(tmp);
		for (let b = 0; b < bins; b++) {
			acc[b] = (acc[b] ?? 0) + 10 ** (((tmp[b] ?? -160) + BLACKMAN_DB_OFFSET) / 10);
		}
		count += 1;
		return offline.resume();
	};

	for (let k = 0; k < probes; k++) {
		const pos = FFT_SIZE + Math.floor(((len - FFT_SIZE) * k) / Math.max(1, probes - 1));
		const q = Math.round(pos / 128) * 128;
		if (q > 0 && q < len) {
			offline
				.suspend(q / sampleRate)
				.then(sampleFrame)
				.catch(() => undefined);
		}
	}

	await offline.startRendering();
	if (count === 0) return null;
	const out = new Float32Array(bins);
	for (let b = 0; b < bins; b++) {
		const p = (acc[b] ?? 0) / count;
		out[b] =
			p > 1e-12 ? Math.max(SPEC_MIN_DB, Math.min(SPEC_MAX_DB, 10 * Math.log10(p))) : SPEC_MIN_DB;
	}
	return out;
}
