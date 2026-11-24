// Live microphone capture, live FFT/RMS rAF loop, and MediaRecorder clip export on Stop.

import type RecordPlugin from "wavesurfer.js/dist/plugins/record.esm.js";
import { ensureAudio, readCalibratedDb, tapMicStream } from "./audio.ts";
import { FFT_SIZE, formatDbfs, formatElapsed, rmsDbfs } from "./format.ts";
import {
	analysisRate,
	avgSpectrum,
	elapsedText,
	liveSpectrum,
	markResultsStale,
	phase,
	rmsText,
	statusText
} from "./store.ts";

function extFromMime(mime: string): string {
	const m = mime.toLowerCase();
	if (m.includes("mp4") || m.includes("m4a")) return "m4a";
	if (m.includes("ogg")) return "ogg";
	if (m.includes("wav")) return "wav";
	return "webm";
}

function stopStream(stream: MediaStream): void {
	for (const t of stream.getTracks()) t.stop();
}

function markStopped(text: string): void {
	phase.value = "stopped";
	statusText.value = text;
}

function startRecorder(stream: MediaStream, chunks: Blob[]): MediaRecorder | null {
	if (typeof MediaRecorder === "undefined") return null;
	try {
		const recorder = new MediaRecorder(stream);
		recorder.addEventListener("dataavailable", (e) => {
			if (e.data.size > 0) chunks.push(e.data);
		});
		recorder.start();
		return recorder;
	} catch {
		return null;
	}
}

export class MicSession {
	private gen = 0;
	private rafId = 0;
	private cleanup: ((saveRecording: boolean) => void) | null = null;

	start(rec: RecordPlugin, onRecorded: (file: File) => void): void {
		this.stop(false);
		const myGen = ++this.gen;
		ensureAudio();
		markResultsStale();
		phase.value = "listening";
		statusText.value = null;
		avgSpectrum.value = null;

		if (!navigator.mediaDevices?.getUserMedia) {
			markStopped("No microphone available.");
			return;
		}

		navigator.mediaDevices
			.getUserMedia({
				audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
			})
			.then(
				(stream) => {
					// Stop/Clear/Upload happened while the permission prompt was pending
					if (myGen !== this.gen || phase.value !== "listening") {
						stopStream(stream);
						return;
					}
					try {
						this.attach(stream, rec, myGen, onRecorded);
					} catch {
						stopStream(stream);
						if (myGen === this.gen) markStopped("Microphone unavailable.");
					}
				},
				() => {
					if (myGen === this.gen) markStopped("Microphone access blocked.");
				}
			);
	}

	private startMeterLoop(
		ctx: AudioContext,
		analyser: AnalyserNode,
		sr: number,
		myGen: number
	): void {
		const startTime = ctx.currentTime;
		const timeBuf = new Float32Array(FFT_SIZE);
		const raw = new Float32Array(analyser.frequencyBinCount);
		const db = new Float32Array(analyser.frequencyBinCount);
		let lastUi = 0;

		const tick = (now: number) => {
			if (myGen !== this.gen || phase.value !== "listening") return;
			readCalibratedDb(analyser, raw, db);
			analyser.getFloatTimeDomainData(timeBuf);
			liveSpectrum.value = { db: db.slice(), sampleRate: sr };
			if (now - lastUi >= 125) {
				lastUi = now;
				elapsedText.value = formatElapsed(ctx.currentTime - startTime);
				rmsText.value = formatDbfs(rmsDbfs(timeBuf));
			}
			this.rafId = requestAnimationFrame(tick);
		};
		this.rafId = requestAnimationFrame(tick);
	}

	private attach(
		stream: MediaStream,
		rec: RecordPlugin,
		myGen: number,
		onRecorded: (file: File) => void
	): void {
		const micRender = rec.renderMicStream(stream);
		const tap = tapMicStream(stream);
		const sr = tap.ctx.sampleRate;
		analysisRate.value = sr;

		const chunks: Blob[] = [];
		const recorder = startRecorder(stream, chunks);

		this.cleanup = (saveRecording: boolean) => {
			micRender.onDestroy();
			// renderMicStream() overrides cursor/interact/normalize options; stopMic() restores them
			rec.stopMic();
			tap.disconnect();
			this.finalizeRecording(recorder, chunks, saveRecording, onRecorded);
			stopStream(stream);
		};

		// Device unplugged or permission revoked mid-session: keep what was captured
		for (const t of stream.getAudioTracks()) {
			t.addEventListener("ended", () => {
				if (myGen === this.gen) this.stop(true);
			});
		}

		this.startMeterLoop(tap.ctx, tap.analyser, sr, myGen);
	}

	private finalizeRecording(
		recorder: MediaRecorder | null,
		chunks: Blob[],
		saveRecording: boolean,
		onRecorded: (file: File) => void
	): void {
		if (saveRecording && recorder && recorder.state !== "inactive") {
			const stopGen = this.gen;
			statusText.value = "Decoding...";
			phase.value = "stopped";
			recorder.addEventListener(
				"stop",
				() => {
					// A newer session, upload, or Clear superseded this recording
					if (stopGen !== this.gen) return;
					const mime = recorder.mimeType || "audio/webm";
					const blob = new Blob(chunks, { type: mime });
					if (blob.size > 0) {
						onRecorded(new File([blob], `Mic recording.${extFromMime(mime)}`, { type: mime }));
					} else {
						markStopped("Stopped");
					}
				},
				{ once: true }
			);
		} else if (saveRecording) {
			markStopped("Stopped");
		}
		if (recorder && recorder.state !== "inactive") recorder.stop();
	}

	stop(saveRecording: boolean): void {
		this.gen += 1;
		if (this.rafId) {
			cancelAnimationFrame(this.rafId);
			this.rafId = 0;
		}
		liveSpectrum.value = null;
		const fn = this.cleanup;
		this.cleanup = null;
		if (fn) {
			fn(saveRecording);
		} else if (phase.value === "listening") {
			// Permission prompt was still pending: leave listening state immediately
			markStopped("Stopped");
		}
	}
}
