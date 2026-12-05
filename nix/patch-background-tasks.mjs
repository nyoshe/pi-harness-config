// Patches pi-better-background-tasks' runtime client to start its daemon with Nix's Node (see
// flake.nix). Idempotent, so both the flake build and the checkout's postinstall can run it; fails
// if a package update moved the lines, rather than silently leaving the broken installer in place.
//
//   node patch-background-tasks.mjs <node_modules dir>

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const file = join(
	resolve(process.argv[2] ?? "node_modules"),
	"pi-better-background-tasks/runtime-client/src/runtime/client.mjs",
);

const replacements = [
	[" || data.nodeVersion !== artifact.build.nodeVersion", ""],
	[
		"runtime = await stageLocalRuntime(",
		"runtime = process.env.PI_NIX_SERVER_ENTRY ? { node: process.env.PI_NIX_NODE, entrypoint: process.env.PI_NIX_SERVER_ENTRY } : await stageLocalRuntime(",
	],
];

let text = readFileSync(file, "utf8");
if (text.includes("PI_NIX_SERVER_ENTRY")) {
	console.log("already patched");
	process.exit(0);
}
for (const [from, to] of replacements) {
	if (!text.includes(from)) throw new Error(`patch target not found in ${file}: ${from}`);
	text = text.replace(from, to);
}
writeFileSync(file, text);
console.log(`patched ${file}`);
