// Minimal tool output: every tool call folds to a one-line header, and when a run ends each block of
// calls folds into one disclosure row. Ctrl+O expands, Alt+T or /tool-output switches Compact/Full.
//
// Vendored from pi-better-harness's `minimal-output` extension (MIT, see LICENSE-pi-better-harness,
// https://github.com/1aboveio/pi-better-harness). hook.ts, tool-identity.ts and tool-visibility.ts are
// unchanged. This entry file drops the /harness-settings menu wrapper and the background-work
// navigator hook, and keeps its setting in ./settings.ts without the cross-process lock.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { installMinimalOutputHook, installThinkingFold, loadAssistantPrototype, loadToolPrototype, loadCompactionPrototype, loadCustomMessagePrototype, type MinimalOutputHook } from "./hook.ts";
import { readHarnessSetting, updateHarnessSetting } from "./settings.ts";

const ENTRY = "pi-better-harness-tool-style";
const LEGACY_ENTRY = "pi-better-harness-tool-output";

function readEnabled(key: string): boolean | undefined {
	const value = readHarnessSetting<{ version?: unknown; enabled?: unknown }>(key);
	if (value !== undefined && (value?.version !== 1 || typeof value.enabled !== "boolean")) {
		throw new Error(`Invalid ${key} default in global settings.json.`);
	}
	return value?.enabled as boolean | undefined;
}

export default function minimalOutputExtension(pi: ExtensionAPI): void {
	let hook: MinimalOutputHook | undefined;
	let undoThinkingFold: (() => void) | undefined;
	let enabled = false;
	let running = false;
	let initialDefault: boolean | undefined;
	let legacyMotion: boolean | undefined;

	function defaultEnabled(): boolean {
		if (initialDefault !== undefined) return initialDefault;
		return initialDefault = readEnabled("toolStyle") ?? (readEnabled("toolOutput") !== false && legacyMotion !== false);
	}

	function collapseTools(ctx: ExtensionContext): void {
		// setToolsExpanded is a no-op when already false; force a redraw of restored transcript rows.
		if (!ctx.ui.getToolsExpanded()) ctx.ui.setToolsExpanded(true);
		ctx.ui.setToolsExpanded(false);
	}

	async function ensureHook(ctx: ExtensionContext): Promise<boolean> {
		if (ctx.mode !== "tui") {
			ctx.ui.notify("Minimal tool output is available only in Pi's interactive TUI.", "warning");
			return false;
		}
		if (hook) return true;
		try {
			hook = installMinimalOutputHook(await loadToolPrototype(), () => ctx.ui.theme, await loadCompactionPrototype(), await loadCustomMessagePrototype());
			// Local addition: fold thinking into tool-call blocks. Optional, so a failure here keeps the rest.
			try { undoThinkingFold = installThinkingFold(await loadAssistantPrototype(), () => enabled); }
			catch (error) { ctx.ui.notify(`Thinking fold unavailable: ${error instanceof Error ? error.message : String(error)}`, "warning"); }
			return true;
		} catch (error) {
			ctx.ui.notify(`Minimal tool output is unavailable: ${error instanceof Error ? error.message : String(error)}`, "warning");
			return false;
		}
	}

	async function restore(ctx: ExtensionContext): Promise<void> {
		if (ctx.mode !== "tui") return;
		try { enabled = defaultEnabled(); }
		catch (error) {
			enabled = false;
			ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning");
		}
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type !== "custom" || (entry.customType !== ENTRY && entry.customType !== LEGACY_ENTRY)) continue;
			const data = entry.data as { version?: unknown; enabled?: unknown } | undefined;
			if (data?.version !== 1 || typeof data.enabled !== "boolean") continue;
			enabled = data.enabled && (entry.customType === ENTRY || legacyMotion !== false);
		}
		// Observe transcript components from startup, so the toggle also redraws existing rows.
		if (await ensureHook(ctx)) {
			hook!.restoreCompletedCalls(ctx.sessionManager.getBranch().flatMap(entry =>
				entry.type === "message" && entry.message.role === "toolResult" ? [entry.message.toolCallId] : []));
			if (enabled) collapseTools(ctx);
			hook!.setEnabled(enabled);
		} else enabled = false;
	}

	async function change(value: string, ctx: ExtensionContext): Promise<void> {
		if (value !== "Full" && value !== "Compact") throw new Error("Invalid tool style.");
		if (!hook && !await ensureHook(ctx)) throw new Error("Tool style is unavailable in this Pi runtime.");
		const data = { version: 1, enabled: value === "Compact" };
		try { pi.appendEntry(ENTRY, data); }
		catch (error) { data.version = 0; data.enabled = enabled; throw error; }
		try { updateHarnessSetting("toolStyle", () => ({ version: 1, enabled: data.enabled })); }
		catch (error) {
			data.version = 0;
			data.enabled = enabled;
			// The session entry may already be on disk; restore its prior effective value too.
			pi.appendEntry(ENTRY, { version: 1, enabled });
			throw error;
		}
		enabled = data.enabled;
		if (enabled) collapseTools(ctx);
		hook!.setEnabled(enabled);
		if (enabled && !running) hook!.completeRun();
	}

	async function selectStyle(ctx: ExtensionContext, next = !enabled): Promise<void> {
		try { await change(next ? "Compact" : "Full", ctx); }
		catch (error) { ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning"); }
	}

	pi.on("session_start", async (_event, ctx) => {
		initialDefault = undefined;
		if (ctx.mode === "tui") {
			try { legacyMotion = readEnabled("toolAnimation"); }
			catch (error) {
				legacyMotion = false;
				ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning");
			}
			await restore(ctx);
		}
	});
	pi.on("session_tree", async (_event, ctx) => { await restore(ctx); });
	pi.on("agent_start", () => { running = true; });
	pi.on("agent_settled", (_event, ctx) => {
		running = false;
		if (enabled) ctx.ui.setToolsExpanded(false);
		hook?.completeRun();
	});

	pi.on("session_shutdown", () => {
		undoThinkingFold?.();
		undoThinkingFold = undefined;
		hook?.dispose();
		hook = undefined;
		enabled = false;
		running = false;
		initialDefault = undefined;
		legacyMotion = undefined;
	});

	pi.registerShortcut?.("alt+t", {
		description: "Switch between Compact and Full tool output",
		handler: ctx => selectStyle(ctx),
	});

	pi.registerCommand("tool-output", {
		description: "[minimal|normal] - Switch between compact tool headers and the standard Pi tool display.",
		getArgumentCompletions: (argumentPrefix) => {
			const prefix = argumentPrefix.trimStart().toLowerCase();
			const matches = [
				{ value: "minimal", label: "minimal", description: "Show compact call headers without result bodies" },
				{ value: "normal", label: "normal", description: "Restore ordinary tool output" },
			].filter((option) => option.value.startsWith(prefix));
			return matches.length > 0 ? matches : null;
		},
		handler: async (args, ctx) => {
			const mode = args.trim().toLowerCase();
			if (mode && mode !== "minimal" && mode !== "normal") {
				ctx.ui.notify("Usage: /tool-output [minimal|normal]", "warning");
				return;
			}
			try { await change((mode ? mode === "minimal" : !enabled) ? "Compact" : "Full", ctx); }
			catch (error) { ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning"); return; }
			ctx.ui.notify(enabled
				? "Minimal tool output on. Compact call headers remain visible. Ctrl+O reveals results."
				: "Normal tool output restored.", "info");
		},
	});
}
