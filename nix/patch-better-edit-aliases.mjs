#!/usr/bin/env node
// pi-better-edit's `read` and `edit` take the file as `file`, but the other tools in the harness
// use `path` and models trained on Claude Code reach for `file_path`. A call with the "wrong" name
// is rejected with E_BAD_PAYLOAD ("unsupported field(s) file_path") and the model burns a turn
// retrying. This patch maps `file_path`, `path` and `filePath` to `file` in both tools'
// `prepareArguments` hooks, which run before validation. The advertised schema is unchanged.
//
// Usage: node nix/patch-better-edit-aliases.mjs [path/to/pi-better-edit]
// Idempotent. Re-run after the package is reinstalled or bumped.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2] ?? join(import.meta.dirname, "..", "node_modules", "pi-better-edit");
const file = join(root, "dist/index.js");
const MARK = "/* pi-harness-config: file aliases */";

if (!existsSync(file)) {
	console.error(`patch-better-edit-aliases: ${file} not found`);
	process.exit(1);
}
let src = readFileSync(file, "utf8");
if (src.includes(MARK)) {
	console.log("patch-better-edit-aliases: already patched");
	process.exit(0);
}

const HELPER = `${MARK}
function aliasFileArg(args) {
  if (args === null || typeof args !== "object" || Array.isArray(args) || args.file !== void 0) return args;
  for (const key of ["file_path", "path", "filePath"]) {
    if (typeof args[key] === "string") {
      const { [key]: value, ...rest } = args;
      return { ...rest, file: value };
    }
  }
  return args;
}
function prepareEditArguments(args) {`;

const edits = [
	[`function prepareEditArguments(args) {`, HELPER],
	[`return prepareEditArguments(args);`, `return prepareEditArguments(aliasFileArg(args));`],
	[`const prepared = normalizeReadPayload(args);`, `const prepared = normalizeReadPayload(aliasFileArg(args));`],
];

for (const [from, to] of edits) {
	const count = src.split(from).length - 1;
	if (count !== 1) {
		console.error(`patch-better-edit-aliases: expected one match, found ${count} for:\n${from}`);
		process.exit(1);
	}
	src = src.replace(from, () => to);
}
writeFileSync(file, src);
console.log(`patch-better-edit-aliases: patched ${file}`);
