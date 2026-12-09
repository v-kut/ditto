// Connects off-main-thread Web Worker fingerprinting engines to the reactive `selection` signal.

import { effect, untracked } from "@preact/signals";
import type { ShazamFrontend } from "./shazam.ts";
import type { WorkerRequest, WorkerResponse } from "./shazam.worker.ts";
import { noiseSnrDb, phase, results, selection, setEngineResult, setSpecViz } from "./store.ts";

const SHAZAM_FRONTENDS: readonly ShazamFrontend[] = ["stft", "cqt"];
const DEFAULT_SR = 11025;

/** Deterministic Mulberry32 PRNG + Box-Muller white Gaussian noise scaled to exact target SNR (dB). */
function addWhiteNoise(
	y: Float32Array<ArrayBuffer>,
	snrDb: number,
	seed: number
): Float32Array<ArrayBuffer> {
	const n = y.length;
	if (n === 0) return y;
	let sigPower = 0;
	for (let i = 0; i < n; i++) {
		const s = y[i] ?? 0;
		sigPower += s * s;
	}
	sigPower /= n;
	if (sigPower <= 0) return y;

	let state = seed >>> 0 || 1;
	const nextU = () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};

	const noise = new Float32Array(n);
	let noisePower = 0;
	for (let i = 0; i < n; i += 2) {
		const u1 = Math.max(1e-12, nextU());
		const u2 = nextU();
		const r = Math.sqrt(-2 * Math.log(u1));
		const theta = 2 * Math.PI * u2;
		const g0 = r * Math.cos(theta);
		noise[i] = g0;
		noisePower += g0 * g0;
		if (i + 1 < n) {
			const g1 = r * Math.sin(theta);
			noise[i + 1] = g1;
			noisePower += g1 * g1;
		}
	}
	noisePower /= n;
	const targetNoisePower = sigPower / 10 ** (snrDb / 10);
	const scale = Math.sqrt(targetNoisePower / Math.max(noisePower, 1e-12));

	const out = new Float32Array(n);
	for (let i = 0; i < n; i++) {
		out[i] = (y[i] ?? 0) + (noise[i] ?? 0) * scale;
	}
	return out;
}

async function resampleMono(
	mono: Float32Array,
	fromSr: number,
	toSr: number
): Promise<Float32Array<ArrayBuffer>> {
	if (fromSr === toSr) return new Float32Array(mono);
	const targetLen = Math.max(1, Math.round((mono.length * toSr) / fromSr));
	const offline = new OfflineAudioContext(1, targetLen, toSr);
	const audioBuf = offline.createBuffer(1, mono.length, fromSr);
	audioBuf.getChannelData(0).set(mono);
	const src = offline.createBufferSource();
	src.buffer = audioBuf;
	src.connect(offline.destination);
	src.start(0);
	const rendered = await offline.startRendering();
	return new Float32Array(rendered.getChannelData(0));
}

interface FrontendRunner {
	worker: Worker;
	sr: number;
	inFlight: boolean;
	queued: { gen: number; mono: Float32Array<ArrayBuffer> } | null;
}

/** Subscribe off-thread fingerprinting workers to `selection` + `noiseSnrDb`. */
export function initEngines(): () => void {
	let activeRunId = 0;
	const runners = new Map<ShazamFrontend, FrontendRunner>();

	const createRunner = (frontend: ShazamFrontend): FrontendRunner => {
		const worker = new Worker(new URL("./shazam.worker.ts", import.meta.url), { type: "module" });
		const runner: FrontendRunner = { worker, sr: DEFAULT_SR, inFlight: false, queued: null };

		const dispatchNext = () => {
			if (runner.inFlight || !runner.queued) return;
			const job = runner.queued;
			runner.queued = null;
			if (activeRunId !== job.gen) return;
			runner.inFlight = true;
			const req: WorkerRequest = { type: "match", frontend, gen: job.gen, mono: job.mono };
			worker.postMessage(req, [job.mono.buffer]);
		};

		worker.addEventListener("message", (ev: MessageEvent<WorkerResponse>) => {
			const msg = ev.data;
			if (msg.type === "ready") {
				runner.sr = msg.sr;
				return;
			}
			runner.inFlight = false;
			if (activeRunId === msg.gen) {
				if (msg.type === "result") {
					setEngineResult(frontend, msg.res);
					setSpecViz(frontend, msg.viz);
				} else {
					setEngineResult(frontend, null);
				}
			}
			dispatchNext();
		});

		worker.addEventListener("error", () => {
			runner.inFlight = false;
			dispatchNext();
		});

		return runner;
	};

	for (const fe of SHAZAM_FRONTENDS) {
		runners.set(fe, createRunner(fe));
	}

	const enqueue = (fe: ShazamFrontend, runId: number, mono: Float32Array<ArrayBuffer>) => {
		const r = runners.get(fe);
		if (!r) return;
		if (r.inFlight) {
			r.queued = { gen: runId, mono };
			return;
		}
		r.inFlight = true;
		const req: WorkerRequest = { type: "match", frontend: fe, gen: runId, mono };
		r.worker.postMessage(req, [mono.buffer]);
	};

	const disposePreload = effect(() => {
		if (phase.value !== "listening") return;
		for (const [fe, r] of runners) {
			const req: WorkerRequest = { type: "preload", frontend: fe };
			r.worker.postMessage(req);
		}
	});

	const disposeRun = effect(() => {
		const sel = selection.value;
		const snr = noiseSnrDb.value;
		if (!sel || sel.mono.length === 0) return;
		const runId = ++activeRunId;
		untracked(() => {
			const isLive = phase.peek() === "listening";
			const current = results.peek();
			for (const fe of SHAZAM_FRONTENDS) {
				if (!isLive || current[fe] === null) {
					setEngineResult(fe, "pending");
				}
			}
			const targetSr = runners.get("stft")?.sr ?? DEFAULT_SR;
			resampleMono(sel.mono, sel.sampleRate, targetSr)
				.then((mono11k) => {
					if (activeRunId !== runId) return;
					const noisy = snr === null ? mono11k : addWhiteNoise(mono11k, snr, sel.gen * 2654435761);
					for (const fe of SHAZAM_FRONTENDS) {
						enqueue(fe, runId, new Float32Array(noisy));
					}
				})
				.catch(() => {
					if (activeRunId !== runId) return;
					for (const fe of SHAZAM_FRONTENDS) setEngineResult(fe, null);
				});
		});
	});

	return () => {
		disposePreload();
		disposeRun();
		for (const r of runners.values()) r.worker.terminate();
		runners.clear();
	};
}
