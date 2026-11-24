// biome-ignore-all lint/suspicious/noConsole: this is a CLI

// Runs astro sync + tsc, filtering diagnostics inside node_modules (Astro's internal .astro files
// do not pass exactOptionalPropertyTypes under @astrojs/ts-content-mapper).

export {};

const DIAGNOSTIC = /^(\S.*\(\d+,\d+\): )?error TS\d+/;

const sync = Bun.spawn(["bun", "--bun", "astro", "sync"], {
	stdout: "ignore",
	stderr: "inherit"
});
if ((await sync.exited) !== 0) {
	console.log("astro sync failed");
	process.exit(1);
}

const tsc = Bun.spawn(
	["bun", "--bun", "tsc", "--noEmit", "--pretty", "false", "--runExternalCode"],
	{
		stdout: "pipe",
		stderr: "inherit"
	}
);
const output = await new Response(tsc.stdout).text();
const exitCode = await tsc.exited;

const blocks: string[][] = [];
for (const line of output.split("\n")) {
	if (DIAGNOSTIC.test(line) || blocks.length === 0) {
		blocks.push([line]);
	} else {
		blocks.at(-1)?.push(line);
	}
}

const diagnostics = blocks.filter((block) => DIAGNOSTIC.test(block[0] ?? ""));
const own = diagnostics.filter((block) => !block[0]?.startsWith("node_modules/"));
const ignored = diagnostics.length - own.length;

if (exitCode !== 0 && diagnostics.length === 0) {
	process.stdout.write(output);
	process.exit(exitCode);
}

for (const block of own) {
	console.log(block.join("\n").trimEnd());
}
if (ignored > 0) {
	console.log(`(ignored ${ignored} error${ignored === 1 ? "" : "s"} in node_modules)`);
}
process.exit(own.length > 0 ? 1 : 0);
