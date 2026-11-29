/**
 * llama-swap: registers a llama-swap router's models as Pi's `llama-swap` provider.
 *
 * Adapted from @sidshaytay/pi-llama-swap 0.1.2 (MIT, https://www.npmjs.com/package/@sidshaytay/pi-llama-swap).
 * The change: a model's `meta.llamaswap.reasoning` and `.thinkingFormat` (from the router's
 * per-model `metadata`) set the model's `reasoning` flag and `compat.thinkingFormat`, so Pi needs
 * no per-model list of its own. Without them it falls back to the upstream id heuristic.
 *
 * Settings: the `llama-swap` section of ~/.pi/agent/settings.json (url, provider, apiKey,
 * contextWindow, maxTokens, exclude), or the LLAMA_SWAP_* environment variables.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

interface LlamaSwapModel {
  id: string;
  name?: string;
  architecture?: { input_modalities?: string[] };
  context_length?: number;
  // llama-swap puts a model's `metadata` block here.
  meta?: { llamaswap?: { reasoning?: boolean; thinkingFormat?: string } };
}

interface ModelEntry {
  id: string;
  name: string;
  reasoning: boolean;
  compat?: { thinkingFormat: string };
  input: ["text"] | ["text", "image"];
  contextWindow: number;
  maxTokens: number;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export const DEFAULT_EXCLUDE = /image|diffusion|sdxl|flux|krea|lowvram|tts|embedding|embed|whisper|asr|bge|nomic|mxbai|e5|clip/i;
const DEFAULT_CONTEXT_WINDOW = 128000;
const DEFAULT_MAX_TOKENS = 32768;

export function rootUrl(value: string): string {
  const trimmed = value.replace(/\/+$/, "");
  // Strip /v1 only when it's the root path; preserve /api/v1 style URLs.
  return trimmed.replace(/^([a-z][a-z0-9+\-.]*:\/\/[^/]+)\/v1$/i, "$1");
}

// Reasoning defaults to on for modern reasoning-capable families (Qwen3.6+,
// Gemma4, GPT-OSS, Deepseek-flash). Opt-out for explicit signals:
//   - "-no-thinking" / "nothinking" in the id
//   - "-uncensored" derivatives (an uncensored variant of an otherwise
//     reasoning-capable model never has reasoning on)
// Override per-model in models.json via `providers.<id>.modelOverrides`.
export function reasoningFromId(id: string): boolean {
  if (/(?:^|[-_])no[-_]?thinking(?:[-_]|$)/i.test(id)) return false;
  if (/[-_]uncensored$/i.test(id)) return false;
  return true;
}

export interface ModelDefaults {
  contextWindow: number;
  maxTokens: number;
  exclude: RegExp;
}

export function modelFrom(m: LlamaSwapModel, defaults: ModelDefaults): ModelEntry {
  const modalities = m.architecture?.input_modalities ?? ["text"];
  const input: ["text"] | ["text", "image"] = modalities.includes("image")
    ? ["text", "image"]
    : ["text"];
  const contextWindow =
    typeof m.context_length === "number" && m.context_length > 0
      ? m.context_length
      : defaults.contextWindow;
  // The router's own word wins over the id heuristic: `metadata.reasoning` and
  // `metadata.thinkingFormat` (how Pi switches thinking, e.g. "qwen-chat-template").
  const meta = m.meta?.llamaswap;
  return {
    id: m.id,
    name: m.name ?? m.id,
    reasoning: typeof meta?.reasoning === "boolean" ? meta.reasoning : reasoningFromId(m.id),
    ...(typeof meta?.thinkingFormat === "string"
      ? { compat: { thinkingFormat: meta.thinkingFormat } }
      : {}),
    input,
    contextWindow,
    maxTokens: defaults.maxTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

export async function discover(
  url: string,
  defaults: ModelDefaults,
  signal?: AbortSignal,
): Promise<ModelEntry[]> {
  const response = await fetch(`${url}/models`, { signal });
  if (!response.ok) {
    throw new Error(`llama-swap: ${response.status} ${response.statusText}`);
  }
  const payload = (await response.json()) as { data: LlamaSwapModel[] };
  return (payload.data ?? [])
    .filter((m) => m.id && !defaults.exclude.test(m.id))
    .map((m) => modelFrom(m, defaults));
}

export interface LlamaSwapSettings {
  url?: string;
  provider?: string;
  apiKey?: string;
  contextWindow?: number;
  maxTokens?: number;
  exclude?: string;
}

/**
 * Per-machine settings come from the optional top-level `"llama-swap"` key in
 * the pi agent directory's settings.json (e.g. ~/.pi/agent/settings.json;
 * this file is intentionally not synced between machines). The agent dir is
 * resolved with pi's own getAgentDir(), so PI_CODING_AGENT_DIR is honored —
 * sandboxes like pi-less-yolo mount the agent dir at /pi-agent with HOME
 * pointing elsewhere. Environment variables take precedence over this file.
 */
export function readSettingsFile(
  path: string = join(getAgentDir(), "settings.json"),
): LlamaSwapSettings {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const section = raw["llama-swap"];
    return section && typeof section === "object"
      ? (section as LlamaSwapSettings)
      : {};
  } catch {
    return {};
  }
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

export function resolveConfig(
  env: NodeJS.ProcessEnv,
  settings: LlamaSwapSettings = {},
) {
  const url = rootUrl(env.LLAMA_SWAP_URL ?? settings.url ?? "http://localhost:8080");
  const providerId = env.LLAMA_SWAP_PROVIDER ?? settings.provider ?? "llama-swap";
  const apiKey = env.LLAMA_SWAP_API_KEY ?? settings.apiKey ?? "llama-swap-local";
  const contextWindow =
    Number(env.LLAMA_SWAP_CONTEXT_WINDOW) ||
    positiveNumber(settings.contextWindow) ||
    DEFAULT_CONTEXT_WINDOW;
  const maxTokens =
    Number(env.LLAMA_SWAP_MAX_TOKENS) ||
    positiveNumber(settings.maxTokens) ||
    DEFAULT_MAX_TOKENS;
  const exclude = env.LLAMA_SWAP_EXCLUDE
    ? new RegExp(env.LLAMA_SWAP_EXCLUDE, "i")
    : settings.exclude
      ? new RegExp(settings.exclude, "i")
      : DEFAULT_EXCLUDE;
  return { url, providerId, apiKey, defaults: { contextWindow, maxTokens, exclude } };
}

export function readConfig(
  env: NodeJS.ProcessEnv = process.env,
  settings: LlamaSwapSettings = readSettingsFile(),
) {
  return resolveConfig(env, settings);
}

export default async function (pi: ExtensionAPI) {
  const { url, providerId, apiKey, defaults } = readConfig();
  const baseUrl = `${url}/v1`;

  let models: ModelEntry[] = [];
  try {
    models = await discover(baseUrl, defaults);
  } catch (err) {
    // Don't block startup if llama-swap is down; pi will show empty provider.
    console.error(
      `llama-swap extension: discovery failed at ${baseUrl}:`,
      err instanceof Error ? err.message : err,
    );
  }

  const register = () =>
    pi.registerProvider(providerId, {
      name: "llama-swap",
      baseUrl,
      apiKey,
      api: "openai-completions",
      models,
      async refreshModels({ signal }: { signal?: AbortSignal }) {
        const fresh = await discover(baseUrl, defaults, signal);
        // Preserve the user's existing `reasoning` and `name` overrides per id,
        // so manual edits to the catalog aren't clobbered on refresh.
        const prior = new Map(models.map((m) => [m.id, m] as const));
        models = fresh.map((m) => {
          const old = prior.get(m.id);
          return old
            ? { ...m, reasoning: old.reasoning, name: old.name }
            : m;
        });
        return models;
      },
    });

  register();
}
