/**
 * llama-swap-prefill: prefill progress bar in the footer for llama-swap backends that
 * report prompt progress in the response stream.
 *
 * The Strata backend on dosei emits a `prompt_progress` chunk per completed block when
 * the request carries `"return_progress": true`:
 *   {"choices":[...],"prompt_progress":{"total":30475,"cache":0,"processed":8192,"time_ms":1808}}
 * `processed` includes cached tokens (verified: a partially cached prompt reported
 * cache=81920 and its first event already showed processed=86016 = cache + one new
 * block), so the percentage is simply processed/total. The final partial block never
 * emits, so the bar stops short of 100% and is cleared at the first output chunk
 * instead. Prompts whose new part is under one block — or mostly cached — send no
 * progress at all, so nothing is shown for them.
 * Each bar update also carries the prefill rate — fresh tokens per second over the last
 * block (the first chunk averages over its fresh tokens) — as in
 * `prefill ▓▓▓▓░░░░ 49% · 8.6k tok/s`.
 *
 * The flag is only set for providers in PREFILL_PROGRESS_PROVIDERS (default ["Strata"]),
 * overridable via `prefillProgressProviders` in the "llama-swap" settings section: the
 * other backends are unverified and might reject the unknown field. Gating also
 * requires the model's baseUrl to be the llama-swap router origin.
 *
 * The bar is published through pi-open-tui's footer-segment protocol under the key
 * `llama-swap:prefill` (anchored after the working timer), and announces show/hide via
 * the `llama-swap:prefill:active` event so llama-swap-tps.ts can suppress its own
 * elapsed-time prefill figure while the bar is up. Set LLAMA_SWAP_PREFILL_LOG to a file
 * path to record what would be shown (useful in print mode, which has no footer).
 */

import { appendFileSync } from "node:fs";
import { readConfig, readSettingsFile } from "./llama-swap.ts";
import type {
	ExtensionAPI,
	ExtensionContext,
	ThemeColor,
} from "@earendil-works/pi-coding-agent";

const KEY = "llama-swap:prefill";
/** Event name llama-swap-tps.ts listens for (bar visible while active === true). */
export const PREFILL_ACTIVE_EVENT = "llama-swap:prefill:active";
const BAR_CELLS = 8;
const BAR_FILLED = "▓";
const BAR_EMPTY = "░";

/** Backends verified to accept `"return_progress": true`. Settings can override. */
const DEFAULT_PROGRESS_PROVIDERS = ["Strata"];

interface PromptProgress {
	total?: unknown;
	cache?: unknown;
	processed?: unknown;
	time_ms?: unknown;
}

interface StreamChunk {
	prompt_progress?: unknown;
	choices?: { delta?: { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown }; finish_reason?: unknown }[];
}


/** Prefill rates run in the thousands; abbreviate like the token counters do. */
function formatRate(rate: number): string {
	return rate >= 1000 ? `${(rate / 1000).toFixed(1)}k` : `${Math.round(rate)}`;
}
const logPath = process.env.LLAMA_SWAP_PREFILL_LOG;
const debug = process.env.PI_PREFILL_DEBUG
	? (msg: string): void => console.error(`[llama-swap-prefill] ${msg}`)
	: (): void => {};

function log(line: string): void {
	if (!logPath) return;
	try {
		appendFileSync(logPath, `${new Date().toISOString()} ${line}\n`);
	} catch {
		// Logging must never break the stream.
	}
}

function providerAllowList(): Set<string> {
	// The raw settings section may carry an override list; readSettingsFile types only
	// the known fields, so probe the unknown one defensively.
	let override: unknown;
	try {
		override = (readSettingsFile() as { prefillProgressProviders?: unknown })
			.prefillProgressProviders;
	} catch {
		override = undefined;
	}
	if (Array.isArray(override) && override.every((p) => typeof p === "string" && p.length > 0)) {
		return new Set(override as string[]);
	}
	return new Set(DEFAULT_PROGRESS_PROVIDERS);
}

/** True when a stream chunk carries the first real output (the bar's clearing signal). */
function hasFirstOutput(chunk: StreamChunk): boolean {
	if (chunk.choices === undefined) return false;
	for (const choice of chunk.choices) {
		if (choice.finish_reason !== undefined && choice.finish_reason !== null) return true;
		const delta = choice.delta;
		if (delta === undefined) continue;
		if (typeof delta.content === "string" && delta.content.length > 0) return true;
		if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0) return true;
		if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) return true;
	}
	return false;
}

export default function (pi: ExtensionAPI) {
	const { url } = readConfig();
	const routerOrigin = `${url}/v1`;
	const providers = providerAllowList();
	debug(`loaded: router=${routerOrigin} providers=${[...providers].join(",")}`);

	let ctx: ExtensionContext | undefined;
	let lifecycle: string | undefined;
	let showing = false;
	let lastText: string | undefined;
	let lastCompact: string | undefined;
	/** Previous progress chunk of the current request, for the windowed rate. */
	let baseline: { total: number; processed: number; timeMs: number } | null = null;

	const style = (color: ThemeColor, text: string): string => {
		const theme = ctx?.ui.theme;
		return theme ? theme.fg(color, text) : text;
	};

	const publish = (text: string | undefined, compactText?: string): void => {
		if (text === undefined) {
			lastText = undefined;
			lastCompact = undefined;
			if (lifecycle !== undefined) {
				pi.events.emit("open-tui:footer:remove", { key: KEY, lifecycle });
			}
			ctx?.ui.setStatus(KEY, undefined);
			return;
		}
		lastText = text;
		lastCompact = compactText;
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
			priority: 3, // same as the timer segment it sits next to
		});
	};

	const setActive = (active: boolean): void => {
		pi.events.emit(PREFILL_ACTIVE_EVENT, { active });
	};

	const showBar = (fraction: number, rate: number | null): void => {
		const pct = Math.min(Math.max(fraction, 0), 1);
		const filled = Math.round(pct * BAR_CELLS);
		const bar = BAR_FILLED.repeat(filled) + BAR_EMPTY.repeat(BAR_CELLS - filled);
		const percent = Math.round(pct * 100);
		const rateText = rate === null ? "" : ` · ${formatRate(rate)} tok/s`;
		const plain = `prefill ${bar} ${percent}%${rateText}`;
		publish(style("accent", plain), `prefill ${percent}%${rateText}`);
		log(plain);
		if (!showing) {
			showing = true;
			setActive(true);
		}
	};

	const clearBar = (): void => {
		baseline = null;
		if (!showing) return;
		showing = false;
		publish(undefined);
		setActive(false);
		log("cleared");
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
		// Republish under the new lifecycle, or fall back to the status line.
		if (lastText === undefined) {
			if (lifecycle === undefined) ctx?.ui.setStatus(KEY, undefined);
			return;
		}
		publish(lastText, lastCompact);
	});

	pi.on("session_start", (_event, nextCtx) => {
		if (!nextCtx.hasUI || nextCtx.mode !== "tui") return;
		ctx = nextCtx;
		pi.events.emit("open-tui:footer:query", undefined);
	});

	pi.on("before_provider_request", (event, requestCtx) => {
		const payload = event.payload;
		if (payload === null || typeof payload !== "object") return;
		const body = payload as Record<string, unknown>;
		if (body.stream !== true) {
			debug(`skip: stream=${JSON.stringify(body.stream)}`);
			return;
		}
		if ("return_progress" in body) return;
		const model = requestCtx.model;
		if (model === undefined) return;
		if (!providers.has(model.provider)) {
			debug(`skip: provider ${model.provider} not in allow list`);
			return;
		}
		if (typeof model.baseUrl !== "string" || !model.baseUrl.startsWith(routerOrigin)) {
			debug(`skip: baseUrl ${model.baseUrl} not under ${routerOrigin}`);
			return;
		}
		body.return_progress = true;
		debug(`flag set for ${model.provider}/${model.id}`);
		log(`flag set for ${model.provider}/${model.id}`);
	});

	pi.on("provider_stream_event", (event) => {
		const chunk = event.data;
		if (chunk === null || typeof chunk !== "object") return;
		const typed = chunk as StreamChunk;
		const progress = typed.prompt_progress;
		if (progress !== null && typeof progress === "object") {
			const p = progress as PromptProgress;
			if (
				typeof p.total === "number" &&
				p.total > 0 &&
				typeof p.processed === "number" &&
				Number.isFinite(p.processed)
			) {
				// processed already includes cached tokens — the percentage needs no
				// adjustment, but the rate does: measure fresh tokens only.
				const timeMs =
					typeof p.time_ms === "number" && Number.isFinite(p.time_ms) && p.time_ms > 0
						? p.time_ms
						: null;
				let rate: number | null = null;
				if (timeMs !== null) {
					const cacheTokens =
						typeof p.cache === "number" && Number.isFinite(p.cache) && p.cache > 0
							? p.cache
							: 0;
					if (baseline !== null && baseline.total === p.total && timeMs > baseline.timeMs) {
						const newTokens = p.processed - baseline.processed;
						rate = newTokens > 0 ? newTokens / ((timeMs - baseline.timeMs) / 1000) : null;
					} else {
						// First chunk of this request: average over its fresh tokens;
						// the cached prefix was loaded, not computed.
						const fresh = p.processed - cacheTokens;
						rate = fresh > 0 ? fresh / (timeMs / 1000) : null;
					}
					if (rate !== null && (!Number.isFinite(rate) || rate <= 0)) rate = null;
					baseline = { total: p.total, processed: p.processed, timeMs };
				} else {
					baseline = null;
				}
				showBar(p.processed / p.total, rate);
				return;
			}
		}
		if (showing && hasFirstOutput(typed)) clearBar();
	});

	pi.on("message_end", () => clearBar());
	pi.on("agent_end", () => clearBar());

	pi.on("session_shutdown", () => {
		clearBar();
		if (lifecycle !== undefined) {
			pi.events.emit("open-tui:footer:remove", { key: KEY, lifecycle });
		}
		ctx?.ui.setStatus(KEY, undefined);
		ctx = undefined;
		lifecycle = undefined;
	});
}