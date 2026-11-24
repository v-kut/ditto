// biome-ignore-all lint/suspicious/noConsole: this is a CLI

// Checks responses under `wrangler dev` (needs `bun run build`) or `--url https://ditto.vkut.me`.
// `--verbose` lists passing checks too.

import { type ChildProcess, spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const DIST = join(ROOT, "dist");
const READY_TIMEOUT_MS = 60_000;

const urlFlag = process.argv.indexOf("--url");
const remote = urlFlag === -1 ? undefined : process.argv[urlFlag + 1];
const verbose = process.argv.includes("--verbose");

const servers: ChildProcess[] = [];

function stopServers(): void {
	for (const server of servers) {
		if (server.pid !== undefined && server.exitCode === null) {
			try {
				process.kill(-server.pid, "SIGTERM");
			} catch {
				// already exited
			}
		}
	}
}
process.on("exit", stopServers);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.on(signal, () => process.exit(130));
}

async function freePort(): Promise<number> {
	const server = Bun.serve({ port: 0, fetch: () => new Response() });
	const { port } = server;
	await server.stop(true);
	if (port === undefined) {
		throw new Error("no free port");
	}
	return port;
}

async function startWrangler(): Promise<string> {
	const [port, inspector] = [await freePort(), await freePort()];
	const args = [
		"x",
		"--no-install",
		"wrangler",
		"dev",
		"--ip",
		"127.0.0.1",
		"--port",
		String(port),
		"--inspector-port",
		String(inspector),
		"--log-level",
		"warn",
		"--show-interactive-dev-session=false"
	];
	const log: string[] = [];
	const server = spawn("bun", args, {
		cwd: ROOT,
		detached: true,
		stdio: ["ignore", "pipe", "pipe"]
	});
	servers.push(server);
	server.stdout?.on("data", (chunk: Buffer) => log.push(chunk.toString()));
	server.stderr?.on("data", (chunk: Buffer) => log.push(chunk.toString()));

	const origin = `http://127.0.0.1:${port}`;
	const deadline = Date.now() + READY_TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (server.exitCode !== null) {
			throw new Error(`wrangler dev exited:\n${log.join("")}`);
		}
		try {
			// biome-ignore lint/performance/noAwaitInLoops: polling until wrangler answers
			await fetch(origin, { method: "HEAD" });
			return origin;
		} catch {
			await Bun.sleep(250);
		}
	}
	throw new Error(`wrangler dev not ready after ${READY_TIMEOUT_MS} ms:\n${log.join("")}`);
}

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail = ""): void {
	checks++;
	if (!ok) {
		failures++;
		console.log(`✗ ${name}${detail === "" ? "" : `: ${detail}`}`);
	} else if (verbose) {
		console.log(`✓ ${name}`);
	}
}

type Expected = Record<string, string | RegExp | null>;

function expectHeaders(label: string, response: Response, expected: Expected): void {
	for (const [name, want] of Object.entries(expected)) {
		const got = response.headers.get(name);
		const ok =
			want === null ? got === null : want instanceof RegExp ? want.test(got ?? "") : got === want;
		check(
			`${label} ${name}`,
			ok,
			`got ${JSON.stringify(got)}, want ${want === null ? "none" : want}`
		);
	}
}

const ISOLATION: Expected = {
	"Cross-Origin-Embedder-Policy": "credentialless",
	"Cross-Origin-Opener-Policy": "same-origin",
	"Cross-Origin-Resource-Policy": "same-origin",
	"Permissions-Policy": /microphone=\(self\)/,
	"X-Content-Type-Options": "nosniff",
	"X-Frame-Options": "DENY",
	"Referrer-Policy": "same-origin"
};

const ONE_CSP = /^default-src 'self';(?=.*script-src 'self')(?=.*frame-ancestors 'none')[^,]+$/;
const ASTRO_CSS = /\/_astro\/[^"'\s)]+\.css/;
const SECURITY_TXT = /\/\.well-known\/security\.txt$/;
const NO_CSP: Expected = { "Content-Security-Policy": null };

const PAGE: Expected = {
	...ISOLATION,
	"Content-Security-Policy": ONE_CSP,
	"Cache-Control": "public, max-age=180",
	"Content-Type": "text/html; charset=utf-8",
	"Speculation-Rules": '"/speculation-rules.json"'
};

const SCRIPT_TAG = /<script\b[^>]*>/gi;
const HAS_SRC = /\bsrc=/i;
const JSON_LD = /type="application\/ld\+json"/i;
const HEAD = /<head\b[\s\S]*?<\/head>/i;
const SCRIPT_OR_STYLE = /<(script|style)\b[\s\S]*?<\/\1>/gi;
const TAG = /<[^>]+>/g;
const NON_ASCII_PUNCTUATION = /[\u2010-\u2015\u2018-\u201f\u2026\u2212]/;

/** Inline executable scripts would be blocked by `script-src 'self'` (JSON-LD data blocks are inert). */
function inlineScripts(html: string): string[] {
	return [...html.matchAll(SCRIPT_TAG)]
		.map((m) => m[0])
		.filter((tag) => !(HAS_SRC.test(tag) || JSON_LD.test(tag)));
}

/** Visible text only: drop head, scripts, styles, and tags (attribute URLs are invisible). */
function visibleText(html: string): string {
	return html.replace(HEAD, "").replace(SCRIPT_OR_STYLE, "").replace(TAG, " ");
}

function checkMarkup(label: string, html: string): void {
	const inline = inlineScripts(html);
	check(`${label} no inline scripts`, inline.length === 0, inline.join(" "));
	const text = visibleText(html);
	check(`${label} no visible vkut.me`, !text.includes("vkut.me"));
	check(`${label} ASCII punctuation`, !NON_ASCII_PUNCTUATION.test(text));
}

function get(origin: string, path: string, init: RequestInit = {}): Promise<Response> {
	return fetch(new URL(path, origin), { redirect: "manual", ...init });
}

async function expectStatus(label: string, response: Response, ...statuses: number[]) {
	check(`${label} status`, statuses.includes(response.status), `got ${response.status}`);
	await response.body?.cancel();
}

async function anAstroAsset(): Promise<string> {
	const files = await readdir(join(DIST, "_astro"));
	const file = files.find((name) => name.endsWith(".css")) ?? files[0];
	if (file === undefined) {
		throw new Error("dist/_astro is empty: run `bun run build` first");
	}
	return `/_astro/${file}`;
}

async function checkPages(origin: string): Promise<void> {
	const res = await get(origin, "/");
	const html = await res.text();
	check("/ status", res.status === 200, `got ${res.status}`);
	check("/ canonical", html.includes('href="https://ditto.vkut.me/"'));
	check("/ og:image", html.includes('content="https://ditto.vkut.me/og/index.png"'));
	check("/ json-ld", html.includes('"@type":"WebSite"') && html.includes("Vsevolod Kutsyn"));
	checkMarkup("/", html);
	expectHeaders("/", res, PAGE);

	const missing = await get(origin, "/smoke-test-missing/");
	check("404 status", missing.status === 404, `got ${missing.status}`);
	checkMarkup("404", await missing.text());
	expectHeaders("404", missing, {
		...ISOLATION,
		"Content-Security-Policy": ONE_CSP,
		"Content-Type": "text/html; charset=utf-8"
	});
}

const STATIC_ASSETS: [string, Expected][] = [
	[
		"/robots.txt",
		{
			...ISOLATION,
			"Content-Type": "text/plain; charset=utf-8",
			"Cache-Control": "public, max-age=3600"
		}
	],
	["/sitemap-index.xml", { ...ISOLATION, "Cache-Control": "public, max-age=3600" }],
	["/.well-known/security.txt", { ...ISOLATION, "Content-Type": "text/plain; charset=utf-8" }],
	[
		"/speculation-rules.json",
		{
			...ISOLATION,
			"Content-Type": "application/speculationrules+json",
			"Cache-Control": "public, max-age=3600"
		}
	],
	[
		"/favicon.svg",
		{
			...ISOLATION,
			"Cross-Origin-Resource-Policy": "cross-origin",
			"Cache-Control": "public, max-age=604800"
		}
	],
	[
		"/favicon.ico",
		{
			...ISOLATION,
			"Cross-Origin-Resource-Policy": "cross-origin",
			"Cache-Control": "public, max-age=604800"
		}
	],
	[
		"/apple-touch-icon.png",
		{
			...ISOLATION,
			"Cross-Origin-Resource-Policy": "cross-origin",
			"Cache-Control": "public, max-age=604800"
		}
	],
	[
		"/og/index.png",
		{
			...ISOLATION,
			"Cross-Origin-Resource-Policy": "cross-origin",
			"Cache-Control": "public, max-age=604800"
		}
	]
];

async function checkAssets(origin: string): Promise<void> {
	const html = await (await get(origin, "/")).text();
	const asset = remote ? html.match(ASTRO_CSS)?.[0] : await anAstroAsset();
	check("an /_astro/ asset to check", asset !== undefined);
	if (asset) {
		const res = await get(origin, asset);
		await expectStatus(asset, res, 200);
		expectHeaders(asset, res, {
			...ISOLATION,
			...NO_CSP,
			"Cache-Control": "public, max-age=31556952, immutable"
		});
	}

	for (const [path, expected] of STATIC_ASSETS) {
		// biome-ignore lint/performance/noAwaitInLoops: sequential for readable output
		const res = await get(origin, path);
		await expectStatus(path, res, 200);
		expectHeaders(path, res, { ...NO_CSP, ...expected });
	}

	const legacy = await get(origin, "/security.txt");
	await expectStatus("/security.txt", legacy, 301);
	expectHeaders("/security.txt", legacy, { Location: SECURITY_TXT });
}

async function checkSite(origin: string): Promise<void> {
	await checkPages(origin);
	await checkAssets(origin);
}

try {
	if (remote) {
		console.log(`Checking ${remote}`);
		await checkSite(remote);
	} else {
		console.log("Checking dist/ under wrangler dev");
		const origin = await startWrangler();
		await checkSite(origin);
	}
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
}

console.log(
	failures === 0 ? `All ${checks} checks passed.` : `${failures} of ${checks} checks failed.`
);
process.exit(failures === 0 ? 0 : 1);
