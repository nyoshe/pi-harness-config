// Patches pi-better-background-tasks so that:
// 1. Its runtime client starts its daemon with Nix's Node (see flake.nix).
// 2. Its ~4.6 KB system-prompt sections (`harness_execution_policy` + `background_tasks`) are only
//    injected once `bg_task_spawn` is active (after `background_tasks_enable` is called), avoiding
//    upfront prompt bloat when extensions/deferred-background-tasks.ts defers the bg_* tools.
//
// Idempotent, so both the flake build and the checkout's postinstall can run it; fails if a
// package update moved the lines, rather than silently leaving an unpatched file in place.
//
//   node patch-background-tasks.mjs <node_modules dir>

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const modulesDir = resolve(process.argv[2] ?? "node_modules");

function patchFile(relPath, marker, replacements) {
	const file = join(modulesDir, relPath);
	let text = readFileSync(file, "utf8");
	if (text.includes(marker)) {
		console.log(`already patched ${file}`);
		return;
	}
	for (const [from, to] of replacements) {
		if (!text.includes(from)) throw new Error(`patch target not found in ${file}: ${from}`);
		text = text.replace(from, to);
	}
	writeFileSync(file, text);
	console.log(`patched ${file}`);
}

patchFile("pi-better-background-tasks/runtime-client/src/runtime/client.mjs", "PI_NIX_SERVER_ENTRY", [
	[" || data.nodeVersion !== artifact.build.nodeVersion", ""],
	[
		"runtime = await stageLocalRuntime(",
		"runtime = process.env.PI_NIX_SERVER_ENTRY ? { node: process.env.PI_NIX_NODE, entrypoint: process.env.PI_NIX_SERVER_ENTRY } : await stageLocalRuntime(",
	],
]);

patchFile("pi-better-background-tasks/src/index.ts", "pi.getActiveTools().includes(\"bg_task_spawn\")", [
	[
		'pi.on("before_agent_start", (event) => deliverBackgroundTasksPrompt(event));',
		'pi.on("before_agent_start", (event) => (pi.getActiveTools().includes("bg_task_spawn") ? deliverBackgroundTasksPrompt(event) : undefined));',
	],
]);
