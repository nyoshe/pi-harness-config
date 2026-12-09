/**
 * llama-swap-compact: footer observability for context compaction.
 *
 * pi's built-in indicator is a bare "Compacting context... (Esc to cancel)" — no elapsed
 * time, no rate, no result. Compaction is a single summarization LLM call through the same
 * provider, so the request recorder in front of the llama-swap router sees it at
 * GET <origin>/_recorder/live like any other request. This extension publishes one
 * footer segment (`llama-swap:compact`, pi-open-tui footer-segment protocol with the
 * same ctx.ui.setStatus fallback as llama-swap-tps.ts):
 *
 *   session_before_compact → "󰓅 compacting (threshold) 2.1s", upgraded to
 *                            "󰓅 compacting (threshold) · ~42 tok/s · 12.3s" once the
 *                            summarization request shows a decode rate (100 ms polling).
 *   session_compact        → "󰓅 compacted 912k · 34s · 1.1k out" (tokensBefore, elapsed,
 *                            summary usage.output); kept until the next agent run settles
 *                            or the next compaction starts.
 *   session_compact_failed → "󰓅 compaction aborted" / "󰓅 compaction failed: <msg>".
 *
 * No double-show risk with llama-swap-tps.ts: compaction fires no agent/message events,
 * so that extension stays dark while this one is up, and their result phases never
 * overlap in time. Nothing here blocks or errors the session; every fetch is caught and
 * timed out, and a missing recorder just means no rate figure.
 */

import { readConfig } from "./llama-swap.ts";
import type { ExtensionAPI, ExtensionContext, ThemeColor } from "@earendil-works/pi-coding-agent";

const KEY = "llama-swap:compact";
const FIRST_POLL_MS = 400;
const POLL_MS = 100; // same cadence as llama-swap-tps.ts; the endpoint answers in ~8 ms
const FETCH_TIMEOUT_MS = 1000;
const SPEED_GLYPH = "󰓅";
const ERROR_TAIL_MAX = 40;

interface RecorderActive {
	model?: unknown;
	state?: unknown;
	tps_recent?: unknown;
}

interface RecorderLive {
	active?: RecorderActive[];
}

interface CompactEntry {
	tokensBefore?: number;
	usage?: { output?: number };
}

function formatTokens(n: number): string {
	if (n >= 100_000) return `${Math.round(n / 1000)}k`;
	const k = n / 1000;
	return `${k >= 10 || Number.isInteger(k) ? Math.round(k) : k.toFixed(1)}k`;
}

function formatElapsed(seconds: number): string {
	return seconds < 10 ? `${seconds.toFixed(1)}s` : `${Math.round(seconds)}s`;
}

export default function (pi: ExtensionAPI) {
	const { url } = readConfig();
	const liveUrl = `${url}/_recorder/live`;

	let ctx: ExtensionContext | undefined;
	let lifecycle: string | undefined;
	let pollTimer: ReturnType<typeof setTimeout> | undefined;
	let compacting = false;
	let startedAt = 0;
	let reason = "";
	let modelId = "";
	let lastPublished: { text: string; compactText?: string } | undefined;

	const style = (color: ThemeColor, text: string): string => {
		const theme = ctx?.ui.theme;
		return theme ? theme.fg(color, text) : text;
	};

	const publish = (text: string | undefined, compactText?: string): void => {
		if (text === undefined) {
			lastPublished = undefined;
			if (lifecycle !== undefined) {
				pi.events.emit("open-tui:footer:remove", { key: KEY, lifecycle });
			}
			ctx?.ui.setStatus(KEY, undefined);
			return;
		}
		lastPublished = { text, compactText };
		if (lifecycle === undefined) {
			ctx?.ui.setStatus(KEY, text);
			return;
		}
		ctx?.ui.setStatus(KEY, undefined);
		pi.events.emit("open-tui:footer:set", {
			lifecycle,
			key: KEY,
			position: { after: "timer" },
			text,
			...(compactText === undefined ? {} : { compactText }),
			priority: 3, // same slot as llama-swap:tps; they never run at the same time
		});
	};

	const fetchLive = async (): Promise<RecorderLive | null> => {
		try {
			const response = await fetch(liveUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
			if (!response.ok) return null;
			return (await response.json()) as RecorderLive;
		} catch {
			return null;
		}
	};

	/** Decode rate of the summarization request, if the recorder reports one yet. */
	const pickTps = (payload: RecorderLive): number | null => {
		let best: number | null = null;
		for (const entry of payload.active ?? []) {
			if (entry.model !== modelId) continue;
			if (
				entry.state === "decoding" &&
				typeof entry.tps_recent === "number" &&
				Number.isFinite(entry.tps_recent) &&
				entry.tps_recent > 0
			) {
				// Multiple matching entries are ambiguous; the largest recent rate is the
				// summarization stream (an agent turn is not running during compaction).
				if (best === null || entry.tps_recent > best) best = entry.tps_recent;
			}
		}
		return best;
	};

	const stopPolling = (): void => {
		if (pollTimer !== undefined) clearTimeout(pollTimer);
		pollTimer = undefined;
	};

	const pollOnce = async (): Promise<void> => {
		pollTimer = undefined;
		if (!compacting) return;
		const payload = await fetchLive();
		if (!compacting) return;
		const elapsed = (Date.now() - startedAt) / 1000;
		const tps = payload === null ? null : pickTps(payload);
		const head = `${SPEED_GLYPH} compacting (${reason || "unknown"})`;
		if (tps !== null) {
			const label = `${head} · ~${Math.round(tps)} tok/s · ${formatElapsed(elapsed)}`;
			publish(style("accent", label), `${head.replace(`${SPEED_GLYPH} `, "")} ~${Math.round(tps)}`);
		} else {
			const label = `${head} · ${formatElapsed(elapsed)}`;
			publish(style("accent", label), label);
		}
		if (compacting) {
			stopPolling();
			pollTimer = setTimeout(() => void pollOnce(), POLL_MS);
			(pollTimer as { unref?: () => void }).unref?.();
		}
	};

	pi.events.on("open-tui:footer:state", (data: unknown) => {
		if (!ctx || data === null || typeof data !== "object" || !("available" in data)) return;
		if (
			data.available === true &&
			"lifecycle" in data &&
			typeof data.lifecycle === "string" &&
			data.lifecycle.length > 0
		) {
			if (lifecycle === data.lifecycle) return;
			lifecycle = data.lifecycle;
		} else if (data.available === false) {
			if (lifecycle === undefined) return;
			lifecycle = undefined;
		} else {
			return;
		}
		if (lastPublished !== undefined) publish(lastPublished.text, lastPublished.compactText);
	});

	pi.on("session_start", (_event, nextCtx) => {
		if (!nextCtx.hasUI || nextCtx.mode !== "tui") return;
		ctx = nextCtx;
		pi.events.emit("open-tui:footer:query", undefined);
	});

	pi.on("session_before_compact", (event, nextCtx) => {
		if (!nextCtx.hasUI || nextCtx.mode !== "tui") return;
		ctx = nextCtx;
		stopPolling();
		compacting = true;
		startedAt = Date.now();
		reason = event.reason;
		modelId = nextCtx.model?.id ?? "";
		const head = `${SPEED_GLYPH} compacting (${reason})`;
		publish(style("accent", `${head} · 0.0s`), head);
		pollTimer = setTimeout(() => void pollOnce(), FIRST_POLL_MS);
		(pollTimer as { unref?: () => void }).unref?.();
	});

	pi.on("session_compact", (event) => {
		if (!compacting) return;
		compacting = false;
		stopPolling();
		const entry = event.compactionEntry as CompactEntry | undefined;
		const elapsed = (Date.now() - startedAt) / 1000;
		const parts = [`${SPEED_GLYPH} compacted`];
		if (typeof entry?.tokensBefore === "number") parts.push(formatTokens(entry.tokensBefore));
		parts.push(formatElapsed(elapsed));
		if (typeof entry?.usage?.output === "number" && entry.usage.output > 0) {
			parts.push(`${formatTokens(entry.usage.output)} out`);
		}
		publish(style("success", parts.join(" · ")), formatElapsed(elapsed));
	});

	pi.on("session_compact_failed", (event) => {
		if (!compacting) return;
		compacting = false;
		stopPolling();
		if (event.aborted) {
			publish(style("dim", `${SPEED_GLYPH} compaction aborted`), "aborted");
			return;
		}
		const tail = typeof event.errorMessage === "string" && event.errorMessage.length > 0
			? `: ${event.errorMessage.slice(0, ERROR_TAIL_MAX)}`
			: "";
		publish(style("error", `${SPEED_GLYPH} compaction failed${tail}`), "failed");
	});

	// The result/failed line stays readable while idle and clears when the next agent
	// run starts. agent_settled alone is not enough: it fires at the *end* of a turn,
	// so the line would linger through the whole next request. Overflow compaction
	// publishes mid-run (after agent_start), so that case is cleared by agent_settled.
	pi.on("agent_settled", () => {
		if (compacting) return;
		if (lastPublished !== undefined) publish(undefined);
	});

	pi.on("agent_start", () => {
		if (compacting) return;
		if (lastPublished !== undefined) publish(undefined);
	});
	pi.on("session_shutdown", () => {
		compacting = false;
		stopPolling();
		if (lifecycle !== undefined) {
			pi.events.emit("open-tui:footer:remove", { key: KEY, lifecycle });
		}
		ctx?.ui.setStatus(KEY, undefined);
		ctx = undefined;
		lifecycle = undefined;
	});
}