// Off-main-thread Shazam fingerprinting worker (STFT and CQT) so live mic UI stays 60 fps.

import {
	matchShazamWithViz,
	type ShazamDb,
	type ShazamFrontend,
	type ShazamManifest
} from "./shazam.ts";
import type { EngineResult, SpectrogramViz } from "./store.ts";

export type WorkerRequest =
	| { type: "preload"; frontend: ShazamFrontend }
	| { type: "match"; frontend: ShazamFrontend; gen: number; mono: Float32Array };

export type WorkerResponse =
	| { type: "ready"; frontend: ShazamFrontend; sr: number }
	| {
			type: "result";
			frontend: ShazamFrontend;
			gen: number;
			res: EngineResult;
			viz: SpectrogramViz;
	  }
	| { type: "error"; frontend: ShazamFrontend; gen: number };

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

self.addEventListener("message", (ev: MessageEvent<WorkerRequest>) => {
	const msg = ev.data;
	if (msg.type === "preload") {
		loadDb(msg.frontend)
			.then((db) => {
				const out: WorkerResponse = {
					type: "ready",
					frontend: msg.frontend,
					sr: db.manifest.params.sr
				};
				self.postMessage(out);
			})
			.catch(() => undefined);
		return;
	}

	loadDb(msg.frontend)
		.then((db) => {
			const { res, viz } = matchShazamWithViz(msg.mono, db);
			const out: WorkerResponse = {
				type: "result",
				frontend: msg.frontend,
				gen: msg.gen,
				res,
				viz
			};
			self.postMessage(out, { transfer: [viz.spec.buffer, viz.peaks.buffer] });
		})
		.catch(() => {
			const out: WorkerResponse = { type: "error", frontend: msg.frontend, gen: msg.gen };
			self.postMessage(out);
		});
});
