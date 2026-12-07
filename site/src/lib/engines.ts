// Connects client-side fingerprinting engines to the reactive `selection` signal.

import { effect, untracked } from "@preact/signals";
import { matchShazam, type ShazamDb, type ShazamFrontend, type ShazamManifest } from "./shazam.ts";
import { type AudioSelection, selection, setEngineResult } from "./store.ts";

const SHAZAM_FRONTENDS: readonly ShazamFrontend[] = ["stft", "cqt"];
const dbCache = new Map<ShazamFrontend, Promise<ShazamDb>>();

function loadDb(frontend: ShazamFrontend): Promise<ShazamDb> {
	let pending = dbCache.get(frontend);
	if (!pending) {
		pending = (async () => {
			const manifest = (await fetch(`/data/${frontend}.json`).then((r) => {
				if (!r.ok) throw new Error(`Failed to fetch ${frontend}.json (${r.status})`);
				return r.json();
			})) as ShazamManifest;
			const buf = await fetch(`/data/${manifest.bin}`).then((r) => {
				if (!r.ok) throw new Error(`Failed to fetch ${manifest.bin} (${r.status})`);
				return r.arrayBuffer();
			});
			const count = manifest.count;
			return {
				manifest,
				hashes: new Uint32Array(buf, 0, count),
				postings: new Uint32Array(buf, count * 4, count)
			};
		})();
		dbCache.set(frontend, pending);
	}
	return pending;
}

async function resampleMono(
	mono: Float32Array,
	fromSr: number,
	toSr: number
): Promise<Float32Array> {
	if (fromSr === toSr) return mono;
	const targetLen = Math.max(1, Math.round((mono.length * toSr) / fromSr));
	const offline = new OfflineAudioContext(1, targetLen, toSr);
	const audioBuf = offline.createBuffer(1, mono.length, fromSr);
	audioBuf.getChannelData(0).set(mono);
	const src = offline.createBufferSource();
	src.buffer = audioBuf;
	src.connect(offline.destination);
	src.start(0);
	const rendered = await offline.startRendering();
	return rendered.getChannelData(0);
}

async function runShazam(frontend: ShazamFrontend, sel: AudioSelection): Promise<void> {
	try {
		const db = await loadDb(frontend);
		if (selection.peek()?.gen !== sel.gen) return;
		const mono = await resampleMono(sel.mono, sel.sampleRate, db.manifest.params.sr);
		if (selection.peek()?.gen !== sel.gen) return;
		const res = matchShazam(mono, db);
		if (selection.peek()?.gen !== sel.gen) return;
		setEngineResult(frontend, res);
	} catch {
		if (selection.peek()?.gen === sel.gen) setEngineResult(frontend, null);
	}
}

/** Subscribe fingerprinting engines to `selection`; returns a disposer for cleanup. */
export function initEngines(): () => void {
	return effect(() => {
		const sel = selection.value;
		if (!sel || sel.mono.length === 0) return;
		untracked(() => {
			for (const fe of SHAZAM_FRONTENDS) {
				setEngineResult(fe, "pending");
				runShazam(fe, sel).catch(() => undefined);
			}
		});
	});
}
