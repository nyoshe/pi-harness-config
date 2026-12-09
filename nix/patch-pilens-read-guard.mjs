#!/usr/bin/env node
// pi-lens' read guard blocks an edit when the bound read's content hash no longer
// matches disk, unless a newer read supersedes it. newerReadSupersedesBinding only
// accepts newer records carrying read-time line hashes; reads delivered by
// pi-better-edit (windows / around_anchor mode, no top-level `limit`) are recorded
// without hashes, so after an out-of-band write those reads can never clear a stale
// binding and re-reading does not unblock the file (frozen "File modified since
// read" refusals with an unchanged timestamp).
//
// This patch also accepts a newer, non-provisional read record as superseding
// evidence when it covers every edited line and disk has not moved since the record
// was taken. Trust stays bounded: the record must postdate the stale binding,
// cover the edited range, and the file must not have changed since the record.
//
// Usage: node nix/patch-pilens-read-guard.mjs [path/to/node_modules]
// Idempotent. Re-run after the package is reinstalled or bumped.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const modules = process.argv[2] ?? join(import.meta.dirname, "..", "node_modules");
const dist = join(modules, "pi-lens", "dist");
const MARK = "pi-harness-config: foreign-read supersede";

if (!existsSync(dist)) {
	console.warn(`patch-pilens-read-guard: ${dist} not found; skipping`);
	process.exit(0);
}

const SITE = /^([ \t]*)if \(candidate\.provisional === true\)\r?\n[ \t]*continue;\r?\n(?=[ \t]*const deliversEveryEditedLine)/gm;
let patched = 0;
for (const name of readdirSync(dist).filter((entry) => entry.endsWith(".js"))) {
	const file = join(dist, name);
	let src = readFileSync(file, "utf8");
	if (src.includes(MARK)) {
		console.log(`patch-pilens-read-guard: ${name} already patched`);
		continue;
	}
	const next = src.replace(
		SITE,
		(match, indent) =>
			`${indent}if (candidate.provisional === true)\n` +
			`${indent}  continue;\n` +
			`${indent}// pi-harness-config: foreign-read supersede\n` +
			`${indent}if (candidate.lineHashes === void 0) {\n` +
			`${indent}  const coversEveryLine = rangesToCheck.every((r) => candidate.effectiveOffset <= r[0] && r[1] <= candidate.effectiveLimit);\n` +
			`${indent}  if (coversEveryLine && !this.diskMovedSinceStamp(filePath))\n` +
			`${indent}    return true;\n` +
			`${indent}  continue;\n` +
			`${indent}}\n`,
	);
	if (next === src) continue;
	writeFileSync(file, next);
	patched += 1;
	console.log(`patch-pilens-read-guard: patched ${name}`);
}
if (!patched) {
	console.warn("patch-pilens-read-guard: no pi-lens read-guard site matched; leaving pi-lens untouched");
	process.exit(0);
}