/**
 * CLI inventory (Cline-style detection): probe a fixed whitelist of common
 * tools with `command -v` and expose the ones present as a system prompt
 * section, so the model knows what it can call without guessing. The probe
 * result is cached; the section is diffed by Pi, so an unchanged inventory
 * costs no cache misses.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const TOOLS = [
	"git",
	"gh",
	"jq",
	"rg",
	"fd",
	"fzf",
	"yq",
	"curl",
	"wget",
	"make",
	"cmake",
	"gcc",
	"clang",
	"python3",
	"uv",
	"uvx",
	"node",
	"npm",
	"pnpm",
	"bun",
	"deno",
	"cargo",
	"rustc",
	"go",
	"java",
	"javac",
	"nix",
	"nh",
	"docker",
	"podman",
	"kubectl",
	"terraform",
	"aws",
	"gcloud",
	"sqlite3",
	"psql",
	"mysql",
	"redis-cli",
	"ffmpeg",
	"magick",
	"tar",
	"unzip",
	"zip",
	"openssl",
	"ssh",
	"rsync",
	"tmux",
	"tree",
	"shellcheck",
	"shfmt",
	"hyperfine",
	"pre-commit",
];

const SECTION = "available-cli-tools";
const TTL_MS = 10 * 60 * 1000;

let cache: { at: number; found: string[] } | null = null;

async function probe(pi: ExtensionAPI): Promise<string[]> {
	const script = `for t in ${TOOLS.join(" ")}; do command -v "$t" >/dev/null 2>&1 && printf '%s\\n' "$t"; done`;
	const { stdout } = await pi.exec("sh", ["-c", script]);
	return stdout
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
}

export default function (pi: ExtensionAPI) {
	pi.on("before_agent_start", async (event) => {
		try {
			if (!cache || Date.now() - cache.at > TTL_MS) {
				cache = { at: Date.now(), found: await probe(pi) };
			}
			event.systemPromptOptions.sections[SECTION] =
				`CLI tools detected on this machine (curated probe list, not the full PATH): ` +
				`${cache.found.join(", ")}. Anything else is unknown: check with \`command -v <tool>\`.`;
		} catch {
			// Probe failed; leave the section out rather than block the run.
		}
	});
}
