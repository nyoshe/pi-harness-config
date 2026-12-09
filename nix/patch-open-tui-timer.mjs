// Patches pi-open-tui so the working/done timer segment honors a footerSegments.timer
// flag (default true). Upstream documents that the timer has no visibility switch ("The
// provider/model and working/done timer do not have separate visibility switches"), so the
// harness adds one: set "timer": false in open-tui.json to hide "working Ns" / "done Ns"
// (the prefill bar and the TPS segment carry the activity signal instead).
// Note: footerSegments.liveTps renders inside the timer slot, so with timer off it has no
// host segment either.
//
// Idempotent, so both the flake build and the checkout's postinstall can run it; fails if
// a package update moved the lines, rather than silently leaving an unpatched file in place.
//
//   node patch-open-tui-timer.mjs <node_modules dir>

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const modulesDir = resolve(process.argv[2] ?? "node_modules");
const pkg = "pi-open-tui/extensions/open-tui";

function patchFile(relPath, marker, replacements) {
	const file = join(modulesDir, relPath);
	let text = readFileSync(file, "utf8");
	if (text.includes(marker)) {
		console.log(`already patched ${file}`);
		return;
	}
	for (const [from, to] of replacements) {
		// The package ships CRLF; match whichever ending the file uses.
		const target = text.includes(from) ? from : from.replace(/\n/g, "\r\n");
		if (!text.includes(target)) throw new Error(`patch target not found in ${file}: ${from}`);
		const replacement = target.includes("\r\n") ? to.replace(/\n/g, "\r\n") : to;
		text = text.replace(target, replacement);
	}
	writeFileSync(file, text);
	console.log(`patched ${file}`);
}

patchFile(join(pkg, "config.ts"), "\t/** Working/done timer beside the speed estimate. */", [
	[
		"\truntime: boolean;\n\tcontext: boolean;",
		"\truntime: boolean;\n\t/** Working/done timer beside the speed estimate. */\n\ttimer: boolean;\n\tcontext: boolean;",
	],
	[
		"\t\truntime: true,\n\t\tcontext: true,",
		"\t\truntime: true,\n\t\ttimer: true,\n\t\tcontext: true,",
	],
]);

patchFile(
	join(pkg, "footer.ts"),
	'const timerSeg = segments.timer ? renderTimerSegment(theme, state, glyphs) : "";',
	[
		[
			"const timerSeg = renderTimerSegment(theme, state, glyphs);",
			'const timerSeg = segments.timer ? renderTimerSegment(theme, state, glyphs) : "";',
		],
	],
);