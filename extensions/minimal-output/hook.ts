import { truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import { stripVTControlCharacters } from "node:util";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { toolIdentity } from "./tool-identity.ts";
import { toolVisibility, type ViewportUI } from "./tool-visibility.ts";

interface ToolUI extends ViewportUI {
  requestRender(): void;
  children?: TranscriptComponent[];
  handleViewportInput?(data: string): unknown;
}
interface ToolComponent {
  toolName: string;
  toolCallId: string;
  args: unknown;
  callRendererComponent?: Component;
  getCallRenderer?(): unknown;
  expanded: boolean;
  isPartial?: boolean;
  result?: { isError?: boolean; durationMs?: number };
  showImages: boolean;
  resultRendererComponent?: unknown;
  ui: ToolUI;
  invalidate(): void;
  setExpanded(expanded: boolean): void;
  render(width: number): string[];
}

interface TranscriptComponent extends Component {
  children?: TranscriptComponent[];
  outputPad?: number;
  lastMessage?: { content: { type: string; text?: string; thinking?: string }[]; stopReason?: string };
}
interface ToolGroup { members: ToolComponent[]; open: boolean; expanded: number }
interface CompactionComponent extends Component {
  expanded: boolean;
  message: { tokensBefore: number };
  setExpanded(expanded: boolean): void;
}
interface CompactionPrototype {
  render: CompactionComponent["render"];
}
interface CustomMessageComponent extends Component {
  _expanded: boolean;
  outputPad?: number;
  message: { customType: string; content: string | { type: string; text?: string }[] };
  setExpanded(expanded: boolean): void;
}
interface CustomMessagePrototype {
  render: CustomMessageComponent["render"];
  setExpanded: CustomMessageComponent["setExpanded"];
  invalidate(): void;
  handleMouse?(event: ToolMouseEvent): unknown;
}

type Method = (this: ToolComponent, ...args: unknown[]) => unknown;
interface ToolMouseEvent { type: string; button: string; x: number; y: number; screenX: number; screenY: number; width: number; shift?: boolean; alt?: boolean; ctrl?: boolean }
type MouseHandler = (this: ToolComponent, event: ToolMouseEvent) => unknown;
interface ToolPrototype {
  handleMouse?: MouseHandler;
  updateDisplay: Method;
  getResultRenderer: Method;
  getTextOutput: Method;
  setExpanded: Method;
  invalidate: Method;
  render: ToolComponent["render"];
  [HOOK]?: HookState;
}
interface HookState {
  enabled: boolean;
  animationEnabled: boolean;
  stopAnimation(): void;
  owners: number;
  redraw(collapse?: boolean): void;
  restore(): void;
  completeRun(): void;
  restoreCompletedCalls(ids: Iterable<string>): void;
  handleTerminalInput(data: string): void;
}
export interface MinimalOutputHook {
  setEnabled(enabled: boolean): void;
  setAnimationEnabled(enabled: boolean): void;
  completeRun(): void;
  restoreCompletedCalls(ids: Iterable<string>): void;
  dispose(): void;
}

const HOOK = Symbol.for("pi-better-harness.minimal-output-hook");
const emptyResult = () => ({ render: () => [] as string[], invalidate() {} });
interface CompactCallSnapshot {
  version: number;
  argsKey: string;
  renderer: Component | undefined;
  hasCallRenderer: boolean;
  hasResult: boolean;
  isPartial: boolean;
  failed: boolean;
  durationMs: number | undefined;
  headerWidth: number;
  text: string;
  detail: string;
}
const compactCallVersions = new WeakMap<ToolComponent, number>();
const compactCallSnapshots = new WeakMap<ToolComponent, CompactCallSnapshot>();
const compactCallLines = new WeakMap<ToolComponent, {
  snapshot: CompactCallSnapshot;
  theme: Theme | undefined;
  width: number;
  indent: number;
  line: string;
}>();
function invalidateCompactCall(component: ToolComponent): void {
  compactCallVersions.set(component, (compactCallVersions.get(component) ?? 0) + 1);
  compactCallSnapshots.delete(component);
  compactCallLines.delete(component);
}
function compactArgsKey(args: unknown): string {
  try { return JSON.stringify(args) ?? ""; } catch { return String(args); }
}
function compactCallSnapshot(component: ToolComponent, width: number): CompactCallSnapshot {
  const version = compactCallVersions.get(component) ?? 0;
  const argsKey = compactArgsKey(component.args);
  const renderer = component.callRendererComponent;
  const hasCallRenderer = Boolean(component.getCallRenderer?.());
  const hasResult = Boolean(component.result);
  const isPartial = component.isPartial === true;
  const failed = component.result?.isError === true;
  // Local addition: Pi records how long each call took on its result; show it on finished rows.
  const durationMs = isPartial ? undefined : component.result?.durationMs;
  const headerWidth = Math.max(4096, width + 1);
  const cached = compactCallSnapshots.get(component);
  if (cached && cached.version === version && cached.argsKey === argsKey && cached.renderer === renderer
    && cached.hasCallRenderer === hasCallRenderer && cached.hasResult === hasResult
    && cached.isPartial === isPartial && cached.failed === failed && cached.durationMs === durationMs
    && cached.headerWidth === headerWidth) {
    return cached;
  }
  // Rendering the native call at a wide fixed width is the expensive part of a
  // compact row. Keep its stripped text until an argument, renderer, result or
  // explicit invalidate changes the visible call.
  const header = hasCallRenderer && renderer?.render(headerWidth)
    .map((line) => stripVTControlCharacters(line).trim())
    .find((line) => line.length > 0);
  let text = header;
  if (!text) {
    const args = component.args as Record<string, unknown> | undefined;
    const hint = args?.command ?? args?.path ?? args?.pattern;
    const detail = typeof hint === "string" ? hint.replace(/\r?\n/g, " ") : JSON.stringify(component.args);
    text = `${component.toolName}${detail && detail !== "{}" ? ` ${detail}` : ""}`;
  }
  const detail = (hasCallRenderer ? undefined : harnessCallDetail(component.toolName, component.args)) ??
    (text.startsWith(`${component.toolName} `) ? text.slice(component.toolName.length).trimStart()
      : text === component.toolName ? "" : text);
  const snapshot = {
    version, argsKey, renderer, hasCallRenderer, hasResult, isPartial, failed, durationMs, headerWidth, text, detail,
  };
  compactCallSnapshots.set(component, snapshot);
  return snapshot;
}

const TOOL_ICONS: Record<string, string> = {
  bash: "\u2318",
  run_application: "\u2318",
  read: "\u25a4",
  write: "\u2710",
  edit: "\u270e",
  grep: "\u2315",
  find: "\u2316",
  ls: "\u2261",
  subagent_spawn: "\u25c7",
  subagent_spawn_batch: "\u25c7",
  bg_task_spawn: "\u2318",
  bg_task_watch: "\u2318",
  bg_task: "\u2318",
  update_goal: "\u25ce",
  get_goal: "\u25ce",
  goal_resume: "\u25ce",
  update_todo: "\u2261",
  get_todo: "\u2261",
  update_plan: "\u2261",
  get_plan: "\u2261",
  remote_bash: "\u2318",
};

function harnessCallDetail(name: string, input: unknown): string | undefined {
  const args = input && typeof input === "object" ? input as Record<string, unknown> : {};
  const text = (value: unknown): string => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  const joinDetails = (...values: unknown[]) => values.map(text).filter(Boolean).join(" \u00b7 ");
  const host = () => {
    const ssh = args.ssh && typeof args.ssh === "object" ? args.ssh as Record<string, unknown> : args;
    return text(ssh.host) ? `${text(ssh.user) ? `${text(ssh.user)}@` : ""}${text(ssh.host)}` : "";
  };
  switch (name) {
    case "run_application":
      return joinDetails(args.executable, Array.isArray(args.args) ? args.args.map((arg) => JSON.stringify(arg)).join(" ") : undefined);
    case "subagent_spawn":
      return joinDetails(args.agent ?? args.role, args.alias ?? args.name, args.prompt);
    case "subagent_spawn_batch":
      return joinDetails(args.batchName, `${Array.isArray(args.jobs) ? args.jobs.length : 0} jobs`);
    case "subagent_result": case "subagent_output": case "subagent_stop":
    case "bg_task_status": case "bg_task_log": case "bg_task_stop":
      return text(args.id);
    case "subagent_list": case "bg_task_list":
      return joinDetails(Array.isArray(args.status) ? args.status.map(text).filter(Boolean).join(", ") : args.status,
        args.all === true ? "all sessions" : "");
    case "agents_catalog":
      return joinDetails(args.action, args.id);
    case "bg_task_spawn": case "bg_task_watch": case "bg_task": case "bg_status":
      return joinDetails(args.action, args.id, args.name, host(), args.command ??
        (Array.isArray(args.argv) ? args.argv.map(text).filter(Boolean).join(" ") : undefined));
    case "update_goal":
      return text(args.status);
    case "goal_resume":
      return text(args.reason);
    case "get_goal": case "get_background_activity": case "release_workflow": case "get_plan": case "get_todo":
      return "";
    case "remote_bash":
      return joinDetails(host(), args.command);
    case "ssh_profile": case "ssh_mux":
      return joinDetails(args.action, host(), args.all === true ? "all hosts" : "");
    default:
      return undefined;
  }
}

// Local addition. Calls faster than this show no time, so quick reads and greps stay uncluttered.
const MIN_SHOWN_DURATION_MS = 1000;
function formatDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < MIN_SHOWN_DURATION_MS) return "";
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, "0")}s`;
}

// Local addition. Compact rows stop short of the terminal edge, and a row's state leads with a
// glyph: truncating a long argument would otherwise hide a trailing "(running)" or "(failed)" tag.
const ROW_WIDTH_RATIO = 0.8;
const SPINNER_FRAME_MS = 120;
const SPINNER_FRAMES = ["\u280b", "\u2819", "\u2839", "\u2838", "\u283c", "\u2834", "\u2826", "\u2827", "\u2807", "\u280f"];
const SUCCESS_GLYPH = "\u2713";
const FAILURE_GLYPH = "\u2717";
const PENDING_GLYPH = "\u2026";

type StatusTone = "accent" | "success" | "error";
function callStatus(failed: boolean, running: boolean, animationTime: number | undefined): { glyph: string; tone: StatusTone } {
  if (failed) return { glyph: FAILURE_GLYPH, tone: "error" };
  if (!running) return { glyph: SUCCESS_GLYPH, tone: "success" };
  // No repaint clock means no animation to show, so the row keeps a static marker.
  return { glyph: animationTime === undefined ? PENDING_GLYPH
    : SPINNER_FRAMES[Math.floor(animationTime / SPINNER_FRAME_MS) % SPINNER_FRAMES.length], tone: "accent" };
}

function compactCall(component: ToolComponent, width: number, theme?: Theme, indent = 3, animationTime?: number): string[] {
  if (width <= 0) return [];
  const snapshot = compactCallSnapshot(component, width);
  const failed = snapshot.failed;
  const running = !snapshot.hasResult || snapshot.isPartial;
  const detail = snapshot.detail;
  const cachedLine = compactCallLines.get(component);
  if (animationTime === undefined && cachedLine && cachedLine.snapshot === snapshot
    && cachedLine.theme === theme && cachedLine.width === width && cachedLine.indent === indent) {
    return [cachedLine.line];
  }
  const label = component.toolName === "bash" ? "Shell"
    : component.toolName.replace(/_/g, " ").replace(/^./, letter => letter.toUpperCase());
  const took = running ? "" : formatDuration(snapshot.durationMs);
  const suffix = took ? ` \u00b7 ${took}` : "";
  const icon = TOOL_ICONS[component.toolName] ?? "\u25c7";
  const title = `${icon} ${label}`;
  const status = callStatus(failed, running, animationTime);
  const limit = Math.max(1, Math.floor(width * ROW_WIDTH_RATIO));
  const spaces = Math.min(indent, Math.max(0, width - 1));
  const visibleDetail = animationTime === undefined ? detail : truncateToWidth(detail,
    Math.max(0, limit - spaces - visibleWidth(title) - visibleWidth(status.glyph) - 2));
  const statusText = theme ? theme.fg(status.tone, status.glyph) : status.glyph;
  const styled = theme
    ? `${toolIdentity(icon, label, failed ? "error" : running ? "accent" : "muted", theme, animationTime, visibleDetail)}${theme.fg(failed ? "error" : "dim", suffix)}`
    : `${title}${detail ? `  ${detail}` : ""}`;
  const line = truncateToWidth(`${" ".repeat(spaces)}${statusText} ${styled}`, limit);
  if (animationTime === undefined) compactCallLines.set(component, { snapshot, theme, width, indent, line });
  return [line];
}

function toolParent(component: ToolComponent): TranscriptComponent | undefined {
  const visit = (children: TranscriptComponent[]): TranscriptComponent | undefined => {
    for (const child of children) {
      if (child.children?.includes(component)) return child;
      if (child.children) {
        const found = visit(child.children);
        if (found) return found;
      }
    }
    return undefined;
  };
  return visit(component.ui.children ?? []);
}

function paddingAnchor(component: ToolComponent, parent?: TranscriptComponent): TranscriptComponent | undefined {
  const siblings = parent?.children ?? [];
  for (let index = siblings.indexOf(component) - 1; index >= 0; index--) {
    if (typeof siblings[index].outputPad === "number") return siblings[index];
  }
  return undefined;
}

// Local addition. An assistant message that only carries tool calls (no reply text) draws nothing, so
// its thinking folds into the surrounding tool-call block instead of printing a "Thinking..." row
// between calls. Thinking before the first tool call stays visible until the call appears.
type FoldableMessage = { content: { type: string; text?: string; thinking?: string }[]; stopReason?: string };
function foldsAway(message: FoldableMessage | undefined): boolean {
  if (!message || ["length", "error", "aborted"].includes(message.stopReason ?? "")) return false;
  if (message.content.some(part => part.text?.trim())) return false;
  const thinks = message.content.some(part => part.thinking?.trim());
  return !thinks || message.content.some(part => part.type === "toolCall");
}

// Local addition. Rows the expanded call drew above its own output, so mouse rows can be shifted
// back onto the native rendering below.
const thinkingRows = new WeakMap<ToolComponent, number>();

// Local addition. An expanded call recovers the reasoning that produced it. That thinking lives on
// the assistant row this extension folds away, so the first expanded call of a block draws it and
// later ones stay quiet, keeping the block's indent so the call rows still line up underneath.
function thinkingLines(component: ToolComponent, width: number, indent: number, theme?: Theme): string[] {
  const siblings = toolParent(component)?.children ?? [];
  const index = siblings.indexOf(component);
  if (index < 0 || width <= indent + 3) return [];
  let start = index - 1;
  while (start >= 0 && typeof (siblings[start] as ToolComponent).toolCallId === "string") {
    if ((siblings[start] as ToolComponent).expanded === true) return [];
    start--;
  }
  if (start < 0) return [];
  const thinking = siblings[start].lastMessage?.content
    .flatMap(part => part.thinking?.trim() ? [part.thinking.trim()] : []).join("\n\n");
  if (!thinking) return [];
  const spaces = " ".repeat(indent);
  return wrapTextWithAnsi(thinking, width - indent)
    .map(line => `${spaces}${theme ? theme.italic(theme.fg("thinkingText", line)) : line}`);
}

const THINKING_FOLD = Symbol.for("pi-harness-config.minimal-output.thinking-fold");
type AssistantPrototype = { render(width: number): string[]; [THINKING_FOLD]?: unknown };

/** Makes tool-call-only assistant messages render no rows while `active()` is true. Returns an undo. */
export function installThinkingFold(prototype: AssistantPrototype, active: () => boolean): () => void {
  const original = prototype.render;
  if (typeof original !== "function" || prototype[THINKING_FOLD]) return () => {};
  prototype[THINKING_FOLD] = original;
  prototype.render = function (this: { lastMessage?: FoldableMessage }, width: number): string[] {
    if (active() && foldsAway(this.lastMessage)) return [];
    return original.call(this, width);
  };
  return () => {
    if (prototype[THINKING_FOLD] === original) {
      prototype.render = original;
      delete prototype[THINKING_FOLD];
    }
  };
}

// Local change from the vendored original: the original located the SDK by searching Node's module
// paths from the launcher, and fell back to the copy beside the extension. Under a Nix-built Pi the
// launcher's package is Pi itself, so that search found nothing and the fallback patched a second,
// unrelated copy of these classes (no error, no effect). Importing from the package name goes through
// Pi's extension loader, which maps it to the running host's instance, as other Pi extensions rely on.
async function hostSdk(): Promise<Record<string, any>> {
  return await import("@earendil-works/pi-coding-agent") as Record<string, any>;
}

export async function loadToolPrototype(): Promise<ToolPrototype> {
  const module = await hostSdk();
  if (!module.ToolExecutionComponent?.prototype) {
    throw new Error("Pi's runtime does not expose its tool display class. Normal output remains enabled.");
  }
  return module.ToolExecutionComponent.prototype;
}

export async function loadAssistantPrototype(): Promise<AssistantPrototype> {
  const module = await hostSdk();
  if (typeof module.AssistantMessageComponent?.prototype?.render !== "function") {
    throw new Error("Pi's runtime does not expose its assistant message class.");
  }
  return module.AssistantMessageComponent.prototype;
}

export async function loadCompactionPrototype(): Promise<CompactionPrototype> {
  const module = await hostSdk();
  if (!module.CompactionSummaryMessageComponent?.prototype) {
    throw new Error("Pi's runtime does not expose its compaction display class.");
  }
  return module.CompactionSummaryMessageComponent.prototype;
}

export async function loadCustomMessagePrototype(): Promise<CustomMessagePrototype> {
  const module = await hostSdk();
  const prototype = module.CustomMessageComponent?.prototype;
  if (!prototype || ["render", "setExpanded", "invalidate"].some(name => typeof prototype[name] !== "function")) {
    throw new Error("Pi's runtime does not expose its expandable custom-message display class.");
  }
  return prototype;
}

/** Internal TUI adapter: no tools are replaced and no result content is changed. */
const FRAME_MS = 80;
const IDLE_FRAME_MS = 1000;
const STALE_RENDER_MS = 400;

/**
 * Shimmer cadence for the next frame. Fast while any animated row rendered recently, one frame
 * a second once none has, and never off: an unfocused window can stop repainting without the row
 * being gone, and stopping the timer would latch the animation until an unrelated render restarted it.
 */
export function shimmerFrameDelay(lastRenderMs: number, nowMs: number): number {
  return nowMs - lastRenderMs <= STALE_RENDER_MS ? FRAME_MS : IDLE_FRAME_MS;
}

export function installMinimalOutputHook(prototype: ToolPrototype, getTheme?: () => Theme, compactionPrototype?: CompactionPrototype, customMessagePrototype?: CustomMessagePrototype): MinimalOutputHook {
  for (const name of ["updateDisplay", "getResultRenderer", "getTextOutput", "setExpanded", "invalidate", "render"] as const) {
    if (typeof prototype[name] !== "function") {
      throw new Error(`Pi's tool display API is incompatible: missing ${name}. Normal output remains enabled.`);
    }
  }
  let state = prototype[HOOK];
  if (!state) {
    const originals = {
      updateDisplay: prototype.updateDisplay,
      getResultRenderer: prototype.getResultRenderer,
      getTextOutput: prototype.getTextOutput,
      setExpanded: prototype.setExpanded,
      invalidate: prototype.invalidate,
      render: prototype.render,
      ...(typeof prototype.handleMouse === "function" ? { handleMouse: prototype.handleMouse } : {}),
    };
    let mouseHandling = false;
    const inputWrappers = new Map<ToolUI, { original: NonNullable<ToolUI["handleViewportInput"]>; wrapper: NonNullable<ToolUI["handleViewportInput"]> }>();
    let hovered: { component: ToolComponent; row: number; left: number; top: number; width: number } | undefined;
    const clearHover = () => {
      if (!hovered) return;
      const component = hovered.component;
      hovered = undefined;
      component.ui.requestRender();
    };
    const highlight = (component: ToolComponent, lines: string[], width: number): string[] => {
      if (hovered?.component !== component) return lines;
      const theme = getTheme?.();
      if (width !== hovered.width || hovered.row >= lines.length) { clearHover(); return lines; }
      if (theme) {
        const row = lines[hovered.row] + " ".repeat(Math.max(0, width - visibleWidth(lines[hovered.row])));
        const shaded = theme.bg("selectedBg", row);
        lines[hovered.row] = shaded.startsWith("\x1b[49m") ? theme.inverse(row) : shaded;
      }
      return lines;
    };
    const seen = new WeakSet<ToolComponent>();
    const components = new Set<WeakRef<ToolComponent>>();
    const animationReferences = new WeakMap<ToolComponent, WeakRef<ToolComponent>>();
    const animated = new Map<WeakRef<ToolComponent>, number>();
    const settled = new WeakSet<ToolComponent>();
    // Frame while the transcript paints, then one frame a second once it stops. An unfocused
    // window may stop repainting, and clearing the timer outright would latch the animation off
    // until an unrelated render happened to restart it. Slowing keeps the saving without the latch.
    let animationTimer: ReturnType<typeof setTimeout> | undefined;
    let animationIdle = false;
    let paintingFrame = false;
    const stopAnimation = () => {
      if (animationTimer !== undefined) clearTimeout(animationTimer);
      animationTimer = undefined;
      animationIdle = false;
      animated.clear();
    };
    // Local addition: frames also advance the status spinner, so they no longer need shimmer support.
    const canAnimate = (component: ToolComponent) => {
      const theme = getTheme?.();
      return state!.enabled && state!.animationEnabled && component.ui.mode === "fullscreen"
        && !!theme
        && !component.expanded && !component.result?.isError && (!component.result || component.isPartial)
        && !settled.has(component);
    };
    const pruneAnimation = () => {
      for (const reference of animated.keys()) {
        const component = reference.deref();
        if (!component || !canAnimate(component)
          || toolVisibility(component.ui, component) !== true) animated.delete(reference);
      }
      if (!animated.size) stopAnimation();
    };
    const scheduleFrame = (delayMs: number) => {
      if (animationTimer !== undefined) clearTimeout(animationTimer);
      animationTimer = setTimeout(paintFrame, Math.max(0, delayMs));
      animationTimer.unref?.();
    };
    const paintFrame = () => {
      animationTimer = undefined;
      pruneAnimation();
      if (!animated.size) return;
      const uis = new Set<ToolUI>();
      for (const reference of animated.keys()) {
        const component = reference.deref();
        if (!component) continue;
        uis.add(component.ui);
      }
      paintingFrame = true;
      try {
        for (const ui of uis) ui.requestRender();
      } finally {
        paintingFrame = false;
      }
      pruneAnimation();
      if (!animated.size) return;
      // Choose the cadence from the timestamps this frame produced. Reading them before the
      // renders instead would keep seeing the previous idle gap and re-arm the idle period
      // forever, so painting that resumed on a timer-driven frame could never speed back up.
      let newestRender = 0;
      for (const lastRender of animated.values()) {
        if (lastRender > newestRender) newestRender = lastRender;
      }
      const delay = shimmerFrameDelay(newestRender, Date.now());
      animationIdle = delay === IDLE_FRAME_MS;
      scheduleFrame(delay);
    };
    const animationTime = (component: ToolComponent, width: number, indent: number) => {
      if (width <= indent + 3 || !canAnimate(component) || toolVisibility(component.ui, component) === false) return undefined;
      let reference = animationReferences.get(component);
      if (!reference) { reference = new WeakRef(component); animationReferences.set(component, reference); }
      animated.set(reference, Date.now());
      // A render outside the clock means painting resumed. Re-arm at the frame cadence rather
      // than waiting out a pending idle period, which would otherwise cost up to a second.
      if (!paintingFrame && (animationTimer === undefined || animationIdle)) {
        animationIdle = false;
        scheduleFrame(FRAME_MS);
      }
      return toolVisibility(component.ui, component) === true ? Date.now() : undefined;
    };
    let completed = new Map<string, object>();
    let groups = new WeakMap<ToolComponent, ToolGroup>();
    let layouts = new WeakMap<ToolComponent, { parent: TranscriptComponent; anchor?: TranscriptComponent }>();
    const layoutFor = (component: ToolComponent) => {
      const cached = layouts.get(component);
      if (cached) return cached;
      const parent = toolParent(component);
      if (!parent) return undefined;
      const layout = { parent, anchor: paddingAnchor(component, parent) };
      layouts.set(component, layout);
      return layout;
    };
    const groupFor = (component: ToolComponent, parent?: TranscriptComponent): ToolGroup | undefined => {
      const cached = groups.get(component);
      if (cached) return cached;
      if (!completed.has(component.toolCallId) || component.isPartial || !parent?.children) return undefined;
      let members: ToolComponent[] = [];
      const save = () => {
        if (!members.length) return;
        const group = { members, open: false, expanded: members.filter(member => member.expanded).length };
        for (const member of members) groups.set(member, group);
        members = [];
      };
      for (const child of parent.children) {
        const tool = child as ToolComponent;
        if (seen.has(tool) && completed.has(tool.toolCallId) && !tool.isPartial && !groups.has(tool)) {
          if (members.length && completed.get(members[0].toolCallId) !== completed.get(tool.toolCallId)) save();
          members.push(tool);
        } else if (typeof child.outputPad === "number" && foldsAway(child.lastMessage)) {
          // Tool-only assistant messages occupy no transcript rows and do not split a visual block.
          // Local change: that includes ones with thinking, which installThinkingFold hides.
          continue;
        } else save();
      }
      save();
      return groups.get(component);
    };
    state = {
      enabled: false,
      animationEnabled: true,
      stopAnimation,
      owners: 0,
      completeRun() {
        stopAnimation();
        const run = {};
        for (const reference of components) {
          const component = reference.deref();
          if (component) settled.add(component);
          if (component?.result && !component.isPartial && !completed.has(component.toolCallId)) {
            completed.set(component.toolCallId, run);
            if (this.enabled) component.setExpanded(false);
          }
        }
        this.redraw();
      },
      restoreCompletedCalls(ids) {
        stopAnimation();
        for (const reference of components) {
          const component = reference.deref();
          if (component) settled.add(component);
        }
        const history = {};
        completed = new Map(Array.from(ids, id => [id, history]));
        groups = new WeakMap();
        layouts = new WeakMap();
        this.redraw();
      },
      redraw(collapse = false) {
        clearHover();
        for (const reference of components) {
          const component = reference.deref();
          if (!component) { components.delete(reference); continue; }
          if (collapse) component.setExpanded(false);
          else component.invalidate();
          component.ui.requestRender();
        }
        pruneAnimation();
      },
      restore() {
        stopAnimation();
        clearHover();
        for (const [ui, { original, wrapper }] of inputWrappers) {
          if (ui.handleViewportInput === wrapper) ui.handleViewportInput = original;
        }
        inputWrappers.clear();
        for (const name of ["updateDisplay", "getResultRenderer", "getTextOutput", "setExpanded", "render"] as const) {
          // Do not remove another extension's subsequently installed wrapper.
          if (prototype[name] === wrappers[name]) Object.assign(prototype, { [name]: originals[name] });
        }
        if (originals.handleMouse && prototype.handleMouse === mouseWrapper) prototype.handleMouse = originals.handleMouse;
        delete prototype[HOOK];
        components.clear();
      },
      handleTerminalInput(data) {
        if (!hovered) return;
        // Pi routes moves only to the new target; observe input to clear a row on exit.
        const motion = /^\x1b\[<35;(\d+);(\d+)M$/.exec(data);
        if (motion) {
          const x = Number(motion[1]) - 1;
          const y = Number(motion[2]) - 1;
          if (y === hovered.top && x >= hovered.left && x < hovered.left + hovered.width) return;
        }
        clearHover();
      },
    };
    const current = state;
    const compactions = new Set<WeakRef<CompactionComponent>>();
    const seenCompactions = new WeakSet<CompactionComponent>();
    if (compactionPrototype) {
      const originalRender = compactionPrototype.render;
      const render = function(this: CompactionComponent, width: number) {
        if (!seenCompactions.has(this)) { seenCompactions.add(this); compactions.add(new WeakRef(this)); }
        if (!current.enabled || this.expanded) return originalRender.call(this, width);
        const detail = `from ${this.message.tokensBefore.toLocaleString()} tokens`;
        const theme = getTheme?.();
        const text = theme
          ? ` ${theme.fg("muted", "\u25c7")} ${theme.fg("muted", "Compaction")}  ${theme.fg("dim", detail)}`
          : ` \u25c7 Compaction  ${detail}`;
        return width > 0 ? [truncateToWidth(`${" ".repeat(Math.min(3, width - 1))}${text}`, width)] : [];
      };
      compactionPrototype.render = render;
      const redraw = current.redraw;
      current.redraw = function(collapse) {
        for (const reference of compactions) {
          const component = reference.deref();
          if (!component) { compactions.delete(reference); continue; }
          if (collapse) component.setExpanded(false);
          else component.invalidate();
        }
        redraw.call(this, collapse);
      };
      const restore = current.restore;
      current.restore = function() {
        if (compactionPrototype.render === render) compactionPrototype.render = originalRender;
        compactions.clear();
        restore.call(this);
      };
    }
    if (customMessagePrototype) {
      const originalRender = customMessagePrototype.render;
      const originalMouse = customMessagePrototype.handleMouse;
      const renderDescriptor = Object.getOwnPropertyDescriptor(customMessagePrototype, "render");
      const mouseDescriptor = Object.getOwnPropertyDescriptor(customMessagePrototype, "handleMouse");
      const messages = new Set<WeakRef<CustomMessageComponent>>();
      const seenMessages = new WeakSet<CustomMessageComponent>();
      const render = function(this: CustomMessageComponent, width: number) {
        if (!seenMessages.has(this)) { seenMessages.add(this); messages.add(new WeakRef(this)); }
        if (!current.enabled || this._expanded) return originalRender.call(this, width);
        if (width <= 0) return [];
        const label = stripVTControlCharacters(this.message.customType).replace(/[-_\s]+/g, " ").trim().replace(/^./, letter => letter.toUpperCase());
        const content = typeof this.message.content === "string" ? this.message.content
          : this.message.content.filter(block => block.type === "text").map(block => block.text ?? "").join("\n");
        const detail = stripVTControlCharacters(content).split(/\r?\n/).map(line => line.replace(/\s+/g, " ").trim()).find(Boolean) ?? "";
        const theme = getTheme?.();
        const text = theme
          ? ` ${theme.fg("muted", "\u25b8")} ${theme.fg("muted", label)}${detail ? `  ${theme.fg("dim", detail)}` : ""}`
          : ` \u25b8 ${label}${detail ? `  ${detail}` : ""}`;
        const padding = this.outputPad ?? 1;
        const indent = Number.isFinite(padding) ? Math.max(0, Math.floor(padding)) + 2 : 3;
        return [truncateToWidth(`${" ".repeat(Math.min(indent, width - 1))}${text}`, width)];
      };
      const mouse = function(this: CustomMessageComponent, event: ToolMouseEvent): unknown {
        if (current.enabled && !this._expanded && event.type === "click" && event.button === "left"
          && event.y === 0 && !event.shift && !event.alt && !event.ctrl) {
          this.setExpanded(true);
          return { handled: true, render: true };
        }
        return originalMouse?.call(this, event);
      };
      customMessagePrototype.render = render;
      customMessagePrototype.handleMouse = mouse;
      const redraw = current.redraw;
      current.redraw = function(collapse) {
        for (const reference of messages) {
          const component = reference.deref();
          if (!component) { messages.delete(reference); continue; }
          if (collapse) component.setExpanded(false);
          else component.invalidate();
        }
        redraw.call(this, collapse);
      };
      const restore = current.restore;
      current.restore = function() {
        for (const [name, wrapper, descriptor] of [["render", render, renderDescriptor], ["handleMouse", mouse, mouseDescriptor]] as const) {
          if (customMessagePrototype[name] !== wrapper) continue;
          if (descriptor) Object.defineProperty(customMessagePrototype, name, descriptor);
          else Reflect.deleteProperty(customMessagePrototype, name);
        }
        messages.clear();
        restore.call(this);
      };
    }
    const wrappers = {
      updateDisplay(this: ToolComponent, ...args: unknown[]) {
        invalidateCompactCall(this);
        if (typeof this.ui.handleViewportInput === "function" && !inputWrappers.has(this.ui)) {
          const original = this.ui.handleViewportInput;
          const wrapper = function(this: ToolUI, data: string) {
            current.handleTerminalInput(data);
            return original.call(this, data);
          };
          inputWrappers.set(this.ui, { original, wrapper });
          this.ui.handleViewportInput = wrapper;
        }
        if (!seen.has(this)) { seen.add(this); components.add(new WeakRef(this)); }
        pruneAnimation();
        if (!current.enabled || this.expanded) return originals.updateDisplay.apply(this, args);
        const showImages = this.showImages;
        const lastRenderer = this.resultRendererComponent;
        this.showImages = false;
        try {
          return originals.updateDisplay.apply(this, args);
        } finally {
          this.showImages = showImages;
          // Expanded mode must get the original renderer's previous component, not our empty one.
          this.resultRendererComponent = lastRenderer;
        }
      },
      setExpanded(this: ToolComponent, ...args: unknown[]) {
        invalidateCompactCall(this);
        clearHover();
        const group = groups.get(this);
        const wasExpanded = this.expanded;
        if (args[0] === false && !mouseHandling && group) group.open = false;
        const result = originals.setExpanded.apply(this, args);
        if (group) group.expanded += Number(this.expanded) - Number(wasExpanded);
        pruneAnimation();
        return result;
      },
      invalidate(this: ToolComponent, ...args: unknown[]) {
        invalidateCompactCall(this);
        return originals.invalidate.apply(this, args);
      },
      getResultRenderer(this: ToolComponent, ...args: unknown[]) {
        return current.enabled && !this.expanded ? emptyResult : originals.getResultRenderer.apply(this, args);
      },
      getTextOutput(this: ToolComponent, ...args: unknown[]) {
        return current.enabled && !this.expanded ? "" : originals.getTextOutput.apply(this, args);
      },
      render(this: ToolComponent, width: number): string[] {
        if (!current.enabled) return originals.render.call(this, width);
        const layout = layoutFor(this);
        const padding = layout?.anchor?.outputPad ?? 1;
        const indent = Number.isFinite(padding) ? Math.max(0, Math.floor(padding)) + 2 : 3;
        if (this.expanded) {
          // Local addition: an expanded call recovers the thinking that produced it.
          const thinking = thinkingLines(this, width, indent, getTheme?.());
          thinkingRows.set(this, thinking.length);
          const lines = originals.render.call(this, width);
          return thinking.length > 0 ? [...thinking, ...lines] : lines;
        }
        thinkingRows.delete(this);
        const group = groupFor(this, layout?.parent);
        if (!group) return highlight(this, compactCall(this, width, getTheme?.(), indent, animationTime(this, width, indent)), width);
        const open = group.open || group.expanded > 0;
        const first = group.members[0] === this;
        const lines: string[] = [];
        if (first && width > 0) {
          const failed = group.members.filter(member => member.result?.isError).length;
          // Local change: count reads, edits and writes apart from everything else,
          // e.g. "3 reads · 2 edits · 1 write · 4 tool calls".
          const reads = group.members.filter(member => member.toolName === "read").length;
          const edits = group.members.filter(member => member.toolName === "edit").length;
          const writes = group.members.filter(member => member.toolName === "write").length;
          const general = group.members.length - reads - edits - writes;
          const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
          const parts = [reads && plural(reads, "read"), edits && plural(edits, "edit"), writes && plural(writes, "write"), general && plural(general, "tool call")].filter(Boolean);
          const text = `${open ? "\u25be" : "\u25b8"} ${parts.join(" \u00b7 ")}`;
          const failure = failed ? `${failed} failed` : "";
          const theme = getTheme?.();
          const styled = theme
            ? `${theme.fg("muted", text)}${failed ? `${theme.fg("dim", " \u00b7 ")}${theme.fg("error", failure)}` : ""}`
            : `${text}${failed ? ` \u00b7 ${failure}` : ""}`;
          lines.push(truncateToWidth(`${" ".repeat(Math.min(indent, Math.max(0, width - 1)))}${styled}`, width));
        }
        if (open) lines.push(...compactCall(this, width, getTheme?.(), indent + 2));
        return highlight(this, lines, width);
      },
    };
    const mouseWrapper: MouseHandler = function(event) {
      if (current.enabled && !this.expanded) {
        if (event.type === "move" && event.button === "none") {
          const lines = this.render(event.width);
          if (event.y < 0 || event.y >= lines.length) { clearHover(); return undefined; }
          if (hovered?.component === this && hovered.row === event.y) return { handled: true, render: false };
          clearHover();
          hovered = { component: this, row: event.y, left: event.screenX - event.x, top: event.screenY, width: event.width };
          return { handled: true, render: true };
        }
        if (event.type !== "click" || event.button !== "left" || event.shift || event.alt || event.ctrl) return undefined;
        const group = groupFor(this, layoutFor(this)?.parent);
        if (group?.members[0] === this && event.y === 0) {
          group.open = !(group.open || group.expanded > 0);
          if (!group.open) for (const member of group.members) member.setExpanded(false);
          this.ui.requestRender();
          return { handled: true, render: true };
        }
        if (event.y !== (group?.members[0] === this ? 1 : 0)) return undefined;
        this.setExpanded(true);
        this.ui.requestRender();
        return { handled: true, render: true };
      }
      mouseHandling = true;
        const offset = thinkingRows.get(this) ?? 0;
        // The recovered thinking rows sit above the call and take no clicks of their own.
        if (offset > 0 && event.y < offset) return undefined;
        try { return originals.handleMouse?.call(this, offset > 0 ? { ...event, y: event.y - offset } : event); }
      finally { mouseHandling = false; }
    };
    if (originals.handleMouse) prototype.handleMouse = mouseWrapper;
    Object.assign(prototype, wrappers);
    prototype[HOOK] = state;
  }
  const current = state;
  current.owners += 1;
  let disposed = false;
  return {
    completeRun() { if (!disposed) current.completeRun(); },
    restoreCompletedCalls(ids) { if (!disposed) current.restoreCompletedCalls(ids); },
    setEnabled(enabled) {
      if (disposed) return;
      current.enabled = enabled;
      current.redraw(enabled);
    },
    setAnimationEnabled(enabled) {
      if (disposed) return;
      current.animationEnabled = enabled;
      if (!enabled) current.stopAnimation();
      current.redraw();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      current.owners -= 1;
      if (current.owners > 0) return;
      current.enabled = false;
      current.redraw();
      current.restore();
    },
  };
}
