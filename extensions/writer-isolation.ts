/**
 * Writer Isolation: blocks `subagent` launches that would share the parent's
 * checkout unless the agent is declared read-only. Anything else must run with
 * `worktree: true` (or `isolation: "worktree"`), or in its own explicit `cwd`.
 *
 * WHY: two writers on one file make every read go stale before the edit runs;
 * pi-lens then rejects the edit and a re-read cannot clear it. One writer per
 * worktree is the rule pi-subagents' own orchestration guide gives.
 *
 * Default-deny: an agent is exempt only when its definition has
 * `acceptanceRole: read-only`. An unknown or new agent is treated as a writer.
 * Definitions are read from the package's `agents/`, `<cwd>/.pi/agents/` and
 * `~/.pi/agent/agents/` on every call, so edits apply without a reload.
 *
 * Limits: the hook sees only the `subagent` call's input. A writer started
 * from inside a workflow script file, or a child that spawns its own children,
 * is not inspected. Set `PI_ALLOW_SHARED_WRITERS=1` to turn the hook off.
 */

import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const PACKAGE_AGENTS_DIR = join(fileURLToPath(new URL(".", import.meta.url)), "..", "agents");

/** Fields inherited by nested children unless the child sets its own. */
interface Inherited {
	isolated: boolean;
	cwd?: string;
}

interface Launch {
	agent: string;
	isolated: boolean;
	cwd?: string;
}

const MAX_DEPTH = 6;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isolationOf(node: Record<string, unknown>, fallback: boolean): boolean {
	if (node.worktree === true || node.isolation === "worktree") return true;
	if (node.worktree === false || node.isolation === "none") return false;
	return fallback;
}

/** Collect every child launch named in the input, with its effective isolation. */
function collectLaunches(node: unknown, inherited: Inherited, out: Launch[], depth = 0): void {
	if (depth > MAX_DEPTH) return;
	if (Array.isArray(node)) {
		for (const item of node) collectLaunches(item, inherited, out, depth + 1);
		return;
	}
	if (!isRecord(node)) return;

	const here: Inherited = {
		isolated: isolationOf(node, inherited.isolated),
		cwd: typeof node.cwd === "string" && node.cwd.length > 0 ? node.cwd : inherited.cwd,
	};
	if (typeof node.agent === "string") {
		out.push({ agent: node.agent, isolated: here.isolated, cwd: here.cwd });
	}
	for (const [key, value] of Object.entries(node)) {
		if (key === "agent" || key === "task" || key === "output") continue;
		collectLaunches(value, here, out, depth + 1);
	}
}

/** Names (and aliases) of agents whose frontmatter says `acceptanceRole: read-only`. */
function readOnlyAgents(dirs: string[]): Set<string> {
	const names = new Set<string>();
	for (const dir of dirs) {
		let files: string[];
		try {
			files = readdirSync(dir).filter((file) => file.endsWith(".md"));
		} catch {
			continue;
		}
		for (const file of files) {
			let text: string;
			try {
				text = readFileSync(join(dir, file), "utf8");
			} catch {
				continue;
			}
			const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
			if (frontmatter === undefined) continue;
			const field = (key: string) => new RegExp(`^${key}:\\s*(.+?)\\s*$`, "m").exec(frontmatter)?.[1];
			if (field("acceptanceRole") !== "read-only") continue;
			names.add(field("name") ?? file.slice(0, -3));
			for (const alias of (field("aliases") ?? "").split(",")) {
				if (alias.trim().length > 0) names.add(alias.trim());
			}
		}
	}
	return names;
}

function blockReason(agents: string[], cwd: string): string {
	return [
		`Blocked: ${agents.join(", ")} would edit the shared checkout, and concurrent writers make every read stale`,
		`(pi-lens then rejects edits and a re-read cannot clear it). Run each writer in its own git worktree.`,
		``,
		`Option A, let pi-subagents create it (only when the checkout is already clean):`,
		`  1. It refuses a dirty tree. If \`git -C ${cwd} status\` shows changes, do NOT commit or stash them yourself:`,
		`     ask the user to commit, or use Option B.`,
		`  2. Re-issue the call with \`worktree: true\`. The child branches from HEAD (or \`options.baseRef\`) into`,
		`     a sibling \`worktrees/<project>/pi-worktree-<runId>-<index>\` directory.`,
		`  3. When it reports, review its diff, merge its branch, then run the \`worktree.cleanup\` action (plan, then apply).`,
		``,
		`Option B, create the worktree yourself (works on a dirty tree; the usual choice mid-task):`,
		`  1. git -C ${cwd} worktree add ../<name> -b <branch> HEAD`,
		`  2. Re-issue the call with \`cwd: "<absolute path to ../<name>>"\`. Use a different worktree for each writer.`,
		`  3. When it reports, merge <branch>, then \`git worktree remove ../<name>\`.`,
		``,
		`Parallel writers: one worktree each, and give them non-overlapping files where you can.`,
		`Uncommitted changes in this checkout are NOT visible to the child; it sees HEAD.`,
		`If the agent never writes files, mark it \`acceptanceRole: read-only\` in its definition to exempt it.`,
	].join("\n");
}

export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "subagent") return undefined;
		if (process.env.PI_ALLOW_SHARED_WRITERS === "1") return undefined;

		const input = event.input as Record<string, unknown>;
		// `action` calls manage agents, runs and worktrees; they do not launch a child here.
		if (typeof input.action === "string" && input.action.length > 0) return undefined;

		const launches: Launch[] = [];
		collectLaunches(input, { isolated: false }, launches);
		if (launches.length === 0) return undefined;

		const readOnly = readOnlyAgents([
			PACKAGE_AGENTS_DIR,
			join(ctx.cwd, ".pi", "agents"),
			join(homedir(), ".pi", "agent", "agents"),
		]);

		const shared = launches.filter((launch) => {
			if (readOnly.has(launch.agent)) return false;
			if (launch.isolated) return false;
			// An explicit cwd other than the parent's is the "worktree you created" route.
			if (launch.cwd !== undefined && launch.cwd !== ctx.cwd) return false;
			return true;
		});
		if (shared.length === 0) return undefined;

		const names = [...new Set(shared.map((launch) => launch.agent))];
		if (ctx.hasUI) ctx.ui.notify(`Blocked shared-checkout subagent: ${names.join(", ")}`, "warning");
		return { block: true, reason: blockReason(names, ctx.cwd) };
	});
}
