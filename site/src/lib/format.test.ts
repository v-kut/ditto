import { describe, expect, test } from "bun:test";
import {
	BLACKMAN_DB_OFFSET,
	formatCompactTime,
	formatDbfs,
	formatElapsed,
	rmsDbfs,
	semitoneLimitHz,
	splitFileName
} from "./format.ts";

describe("format helpers", () => {
	test("formats elapsed time and compact timecodes", () => {
		expect(formatElapsed(3)).toBe("3.0 s");
		expect(formatElapsed(Number.NaN)).toBe("0.0 s");
		expect(formatCompactTime(5.5)).toBe("0:05.5");
		expect(formatCompactTime(125.25)).toBe("2:05.3");
		expect(formatCompactTime(59.96)).toBe("1:00.0");
		expect(formatCompactTime(-1)).toBe("0:00.0");
	});

	test("formats dBFS with plain ASCII signs", () => {
		expect(formatDbfs(null)).toBe("-");
		expect(formatDbfs(Number.NaN)).toBe("-");
		expect(formatDbfs(-120)).toBe("< -96 dBFS");
		expect(formatDbfs(-18.4)).toBe("-18.4 dBFS");
		expect(formatDbfs(-0.01)).toBe("0.0 dBFS");
		expect(formatDbfs(3)).toBe("0.0 dBFS");
	});

	test("splits file names", () => {
		expect(splitFileName("04 - Roygbiv.WAV")).toEqual({ stem: "04 - Roygbiv", ext: ".wav" });
		expect(splitFileName(".hidden")).toEqual({ stem: ".hidden", ext: "" });
		expect(splitFileName("trailing.")).toEqual({ stem: "trailing.", ext: "" });
		expect(splitFileName("  ")).toEqual({ stem: "Untitled", ext: "" });
	});

	test("computes RMS level and calibration constants", () => {
		expect(rmsDbfs(new Float32Array([1, -1, 1, -1]))).toBeCloseTo(0, 3);
		expect(rmsDbfs(new Float32Array(0))).toBe(-96);
		expect(rmsDbfs(new Float32Array(16))).toBe(-96);
		expect(BLACKMAN_DB_OFFSET).toBeCloseTo(13.5556, 3);
		expect(semitoneLimitHz(44_100)).toBe(625);
		expect(semitoneLimitHz(48_000)).toBe(681);
		expect(semitoneLimitHz(0)).toBe(0);
	});
});
