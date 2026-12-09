/**
 * llama-swap-tps: measured tokens-per-second in the footer for llama-swap-served models.
 *
 * pi-open-tui's built-in live speed is a character-count heuristic, and its end-of-turn
 * TPS divides output tokens by the whole generation (TTFT included). The request recorder
 * in front of the llama-swap router knows better and serves it at
 * GET <origin>/_recorder/live (same origin as the /v1 API, no auth):
 *   - `active[]`: streaming requests. While `state` is "waiting" (prompt prefill — or
 *     queueing; the recorder does not distinguish), show `prefill Ns` (elapsed time; the
 *     recorder exposes no processed-token progress). Once decoding, show only `tps_recent`
 *     (rate over a recent window, server-token based when `tokens_basis` is "server") as
 *     "~N tok/s"; while it is null (first decode sample) nothing is shown.
 *     Suppressed while llama-swap-prefill.ts shows its progress bar (it announces via
 *     the `llama-swap:prefill:active` event), so the two never double-show.
 *   - `recent[]`: finished requests, newest first, no request id. `decode_tps` with
 *     `exact: true` is completion_tokens / (end - first token), prefill excluded — shown
 *     without the "~" once the message ends. Rows are matched by model plus the message's
 *     usage.output (completion_tokens), which the recorder injects via stream_options.
 *
 * The number is published through pi-open-tui's public footer-segment protocol
 * (`open-tui:footer:set`, anchored after the working timer); when that protocol is
 * unavailable it falls back to `ctx.ui.setStatus`. If the recorder is missing, slow
 * (>1 s), or errors — servers without it just 404 — no speed figure is shown at all.
 * Nothing
 * here blocks or errors the session; every fetch is caught and timed out.
 *
 * open-tui's own estimate (`footerSegments.liveTps`) cannot be overridden from an
 * extension, so this extension flips it to false in ~/.pi/agent/open-tui.json at
 * session start (this package's extensions load before open-tui, which then reads
 * the updated file); both numbers side by side would be noise. If the file does not
 * exist yet, open-tui creates it with its defaults and the flip happens next session.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readConfig } from "./llama-swap.ts";
import { getAgentDir, type ExtensionAPI, type ExtensionContext, type ThemeColor } from "@earendil-works/pi-coding-agent";

const KEY = "llama-swap:tps";
const FIRST_POLL_MS = 400;
const POLL_MS = 100; // 10 polls/s while streaming; the endpoint answers in ~8 ms
const FETCH_TIMEOUT_MS = 1000;
const EXACT_ATTEMPTS = 3;
const EXACT_RETRY_MS = 400;
const SPEED_GLYPH = "󰓅";

interface RecorderActive {
	model?: unknown;
	state?: unknown;
	elapsed_s?: unknown;
	ttft_s?: unknown;
	/** Rate over a recent window (server tokens when tokens_basis is "server"); the only live source shown. */
	tps_recent?: unknown;
}

interface RecorderRecent {
	model?: unknown;
	completion_tokens?: unknown;
	exact?: unknown;
	decode_tps?: unknown;
}

interface RecorderLive {
	active?: RecorderActive[];
	recent?: RecorderRecent[];
}

/** Live reading for the tracked model: a decode rate, or prefill elapsed time. */
type LiveReading = { kind: "tps"; tps: number } | { kind: "prefill"; elapsed_s: number };

interface EndedAssistantMessage {
	model: string;
	usage?: { output?: number };
}


function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * pi-open-tui's built-in live TPS estimate cannot be overridden from an extension,
 * and showing both figures side by side is noise. This extension provides the
 * replacement, so it flips `footerSegments.liveTps` to false in open-tui's config
 * at session start (this package's extensions load before open-tui, which reads
 * the file in its own session_start). Skipped when the file is missing — open-tui
 * then creates it with its defaults, and the flip lands next session. Never throws.
 */
function disableBuiltInLiveTps(): void {
	try {
		const path = join(getAgentDir(), "open-tui.json");
		if (!existsSync(path)) return;
		const parsed = JSON.parse(readFileSync(path, "utf8")) as {
			footerSegments?: { liveTps?: unknown };
		};
		if (parsed.footerSegments?.liveTps !== true) return;
		parsed.footerSegments.liveTps = false;
		writeFileSync(path, JSON.stringify(parsed, null, 2) + "\n", "utf8");
	} catch {
		// Never block session start over a config tweak.
	}
}

export default function (pi: ExtensionAPI) {
	const { url } = readConfig();
	const liveUrl = `${url}/_recorder/live`;
	const swapBaseUrl = `${url}/v1`;

	let ctx: ExtensionContext | undefined;
	let lifecycle: string | undefined;
	let pollTimer: ReturnType<typeof setTimeout> | undefined;
	let streaming = false;
	let streamModelId = "";
	/** Bumped per tracked stream so a late exact lookup can't paint over a newer one. */
	let streamEpoch = 0;
	let exactShown = false;
	/** True while llama-swap-prefill.ts shows its progress bar (event-driven). */
	let prefillBarActive = false;
	let lastPublished: { text: string; compactText?: string } | undefined;

	const isSwapModel = (model: { baseUrl?: string } | undefined): boolean =>
		typeof model?.baseUrl === "string" && model.baseUrl.replace(/\/+$/, "") === swapBaseUrl;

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
			priority: 3, // same as the built-in timer it sits next to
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

	/**
	 * Pick this model's live reading. Several concurrent requests for the same model are
	 * ambiguous (active[] identifies clients by IP only), so decoding entries prefer the
	 * one whose first token arrived most recently — smallest elapsed_s - ttft_s. A
	 * "waiting" entry (prefill in progress) reports elapsed time; a decoding entry always
	 * wins over a waiting one.
	 */
	const pickLive = (payload: RecorderLive, modelId: string): LiveReading | null => {
		const decoding: { tps: number; sinceFirst: number }[] = [];
		let waitingElapsed: number | null = null;
		for (const entry of payload.active ?? []) {
			if (entry.model !== modelId) continue;
			if (
				entry.state === "decoding" &&
				typeof entry.tps_recent === "number" &&
				Number.isFinite(entry.tps_recent) &&
				entry.tps_recent > 0 &&
				typeof entry.elapsed_s === "number" &&
				typeof entry.ttft_s === "number"
			) {
				decoding.push({
					tps: entry.tps_recent,
					sinceFirst: entry.elapsed_s - entry.ttft_s,
				});
			} else if (entry.state === "waiting" && typeof entry.elapsed_s === "number") {
				waitingElapsed =
					waitingElapsed === null ? entry.elapsed_s : Math.min(waitingElapsed, entry.elapsed_s);
			}
		}
		if (decoding.length > 0) {
			decoding.sort((a, b) => a.sinceFirst - b.sinceFirst);
			return { kind: "tps", tps: decoding[0]!.tps };
		}
		if (waitingElapsed !== null) return { kind: "prefill", elapsed_s: waitingElapsed };
		return null;
	};

	const stopPolling = (): void => {
		if (pollTimer !== undefined) clearTimeout(pollTimer);
		pollTimer = undefined;
	};

	const pollOnce = async (): Promise<void> => {
		pollTimer = undefined;
		if (!streaming) return;
		const payload = await fetchLive();
		if (!streaming) return;
		const reading = payload === null ? null : pickLive(payload, streamModelId);
		if (reading !== null) {
			if (reading.kind === "tps") {
				const label = `~${Math.round(reading.tps)} tok/s`;
				publish(`${style("accent", `${SPEED_GLYPH} ${label}`)}`, `~${Math.round(reading.tps)}`);
			} else if (prefillBarActive) {
				// The dedicated prefill bar owns this phase; don't double-show.
				// Clear our own segment once, not on every poll.
				if (lastPublished !== undefined) publish(undefined);
			} else {
				const label = `prefill ${reading.elapsed_s.toFixed(1)}s`;
				publish(`${style("accent", `${SPEED_GLYPH} ${label}`)}`, label);
			}
		} else {
			// Recorder down, or no usable reading: show nothing.
			publish(undefined);
		}
		if (streaming) schedulePoll(POLL_MS);
	};

	const schedulePoll = (delayMs: number): void => {
		stopPolling();
		pollTimer = setTimeout(() => void pollOnce(), delayMs);
		(pollTimer as { unref?: () => void }).unref?.();
	};

	/**
	 * The recorder writes the `recent` row slightly after the stream ends, so retry a
	 * couple of times. Match by model + completion_tokens (the message's usage.output,
	 * injected by the recorder itself); rows are newest first.
	 */
	const resolveExact = async (message: EndedAssistantMessage, epoch: number): Promise<void> => {
		const outputTokens =
			typeof message.usage?.output === "number" ? message.usage.output : undefined;
		for (let attempt = 0; attempt < EXACT_ATTEMPTS; attempt++) {
			const payload = await fetchLive();
			if (epoch !== streamEpoch) return; // a newer stream started; drop the stale lookup
			if (payload !== null) {
				const row = (payload.recent ?? []).find(
					(entry) =>
						entry.model === message.model &&
						entry.exact === true &&
						(outputTokens === undefined || entry.completion_tokens === outputTokens) &&
						typeof entry.decode_tps === "number" &&
						Number.isFinite(entry.decode_tps),
				);
				if (row !== undefined) {
					exactShown = true;
					const tps = row.decode_tps as number;
					const label = `${tps.toFixed(1)} tok/s`;
					publish(`${style("success", `${SPEED_GLYPH} ${label}`)}`, `${Math.round(tps)}`);
					return;
				}
			}
			if (attempt < EXACT_ATTEMPTS - 1) await sleep(EXACT_RETRY_MS);
		}
		// Never confirmed: keep whatever live/fallback figure is on screen.
	};

	pi.events.on("llama-swap:prefill:active", (data: unknown) => {
		prefillBarActive =
			data !== null && typeof data === "object" && (data as { active?: unknown }).active === true;
	});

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
		// Republish under the new lifecycle, or fall back to the status line.
		if (lastPublished === undefined) {
			if (lifecycle === undefined) ctx?.ui.setStatus(KEY, undefined);
			return;
		}
		publish(lastPublished.text, lastPublished.compactText);
	});

	pi.on("session_start", (_event, nextCtx) => {
		disableBuiltInLiveTps();
		if (!nextCtx.hasUI || nextCtx.mode !== "tui") return;
		ctx = nextCtx;
		pi.events.emit("open-tui:footer:query", undefined);
	});

	pi.on("agent_start", () => {
		streaming = false;
		stopPolling();
		exactShown = false;
		publish(undefined);
	});

	pi.on("message_start", (event, nextCtx) => {
		ctx = nextCtx;
		const message = event.message;
		if (message.role !== "assistant") return;
		if (!isSwapModel(nextCtx.model)) return;
		streamEpoch++;
		streaming = true;
		exactShown = false;
		streamModelId = message.model;
		schedulePoll(FIRST_POLL_MS);
	});

	pi.on("message_end", (event) => {
		if (!streaming) return;
		const message = event.message;
		if (message.role !== "assistant") return;
		streaming = false;
		stopPolling();
		void resolveExact(message as EndedAssistantMessage, streamEpoch);
	});

	pi.on("agent_settled", () => {
		streaming = false;
		stopPolling();
		// Keep the exact end-of-turn figure until the next run starts; drop estimates.
		if (!exactShown) publish(undefined);
	});

	pi.on("session_shutdown", () => {
		streaming = false;
		stopPolling();
		if (lifecycle !== undefined) {
			pi.events.emit("open-tui:footer:remove", { key: KEY, lifecycle });
		}
		ctx?.ui.setStatus(KEY, undefined);
		ctx = undefined;
		lifecycle = undefined;
	});
}