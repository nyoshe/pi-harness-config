// Unpacks the server files pinned in pi-better-background-tasks' runtime artifact, so the daemon can run
// from the Nix store with Nix's own Node. The package otherwise downloads a generic-Linux Node and
// extracts the files with /usr/bin/tar, neither of which works on NixOS.
//
//   node extract-server-runtime.mjs <node_modules dir> <output dir>

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const [nodeModules, out] = process.argv.slice(2).map((p) => resolve(p));
const platform = `${process.platform}-${process.arch}`;
const tasks = join(nodeModules, "pi-better-background-tasks");

const { decodeServerArtifact } = await import(
	pathToFileURL(join(tasks, "runtime-client/src/startup/artifact.mjs")).href
);
const manifest = JSON.parse(readFileSync(join(tasks, "runtime-client/artifacts", `${platform}.json`), "utf8"));
const archive = createRequire(join(tasks, "x.js")).resolve(`pi-better-server/runtime-artifacts/${platform}.gz`);
const payload = decodeServerArtifact({ ...manifest, bytes: readFileSync(archive) });

for (const file of payload.files) {
	const target = join(out, file.path);
	if (!target.startsWith(out + "/")) throw new Error(`unsafe path in artifact: ${file.path}`);
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, Buffer.from(file.data, "base64"));
}
// Staging writes this next to the server files; the daemon reports it as its build, and the client
// refuses a daemon whose build differs from the pinned artifact.
writeFileSync(join(out, "managed-build.json"), JSON.stringify(manifest.build));
console.log(`extracted ${payload.files.length} files for ${platform} (build ${manifest.build.contentId})`);
