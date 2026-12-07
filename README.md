# pi-harness-config

Personal [Pi](https://pi.dev) package: extensions and skills for the local-LLM coding harness.

## Contents

| Path | Provides |
|---|---|
| `extensions/nix.ts` | Tools `nix_eval`, `nix_build`, `nix_flake_check`, `nix_search` |
| `extensions/llama-swap.ts` | `llama-swap` provider with live model discovery; reads reasoning and thinking format from the router's model `metadata` (`meta.llamaswap` in `/v1/models`). A model whose `metadata` names a `provider` is listed under a Pi provider of that name (one per backend), so provider-grouped pickers group by backend; `"groupProviders": false` in the `llama-swap` settings (or `LLAMA_SWAP_GROUP_PROVIDERS=0`) keeps them all under `llama-swap`. Adapted from `@sidshaytay/pi-llama-swap`; configured in the `llama-swap` section of `~/.pi/agent/settings.json` |
| `extensions/scholar-search/` | Tool `scholar_search`: Semantic Scholar and OpenAlex literature search, each falling back to the other when rate-limited. Adapted from Feynman's science database tool (MIT, `LICENSE-feynman`); `SEMANTIC_SCHOLAR_API_KEY` avoids the shared pool's rate limits |
| `skills/nix/SKILL.md` | Nix/NixOS/Home Manager workflow guidance |
| `skills/nix-search/SKILL.md` | Look up packages, command providers and options with `nh search` |

`pi-web-access` (web search and page fetch), `pi-open-tui` (TUI polish; fullscreen code blocks get a frame and a copy button),
`@juicesharp/rpiv-ask-user-question` (structured question dialog, replaces the old `question` tool),
`pi-subagents` (one `subagent` tool for delegation: builtin `scout`, `worker`, `reviewer`, `oracle` and other agents, background runs, FleetView, scripted workflows, and prompt shortcuts such as `/parallel-review` and `/review-loop`),
`pi-simplify` (`/simplify` reviews recently changed code for clarity and maintainability),
`pi-next-prompt` (ghost-text next-prompt suggestion after each reply, accepted with Tab or →; asks the session model, no settings),
`pi-agent-browser-native` (native `agent_browser` tool for browser automation; it shells out to a separate
`agent-browser` CLI that must be on `PATH` — see *Browser* below),
`pi-context-view` (`/context` panel: context usage and the hidden parts of each request: base prompt, tool definitions and extension injections),
`@getpipher/vision` (`describe_image` tool and image paste handling: images go to a multimodal model natively, and a text-only model gets a description from a separate vision model, set with `/vision`; the vision model must be in `~/.pi/agent/models.json` with `"input": ["text", "image"]`),
`@bopstack/pi-codegraph` (one `codegraph` tool for exploring an indexed codebase: symbols, callers and callees, impact and affected tests; it spawns the `codegraph` CLI, which the Home Manager module puts on `PATH`, and each project needs a one-time `codegraph init`),
`pi-mcp-adapter` (MCP client: a `mcp` proxy tool and `/mcp` panel; servers come from `~/.config/mcp/mcp.json` or a project `.mcp.json`, and start lazily),
`pi-claude-bridge` (Claude models as a `claude-bridge/...` provider through Claude Code and the Agent SDK, using your Claude subscription; run `claude auth login` first, pick the model with `/model`, and optional settings go in `~/.pi/agent/claude-bridge.json`; needs Pi >= 1.5.1),
`@narumitw/pi-plan-mode` (`/plan`: read-only planning with a managed draft and questionnaires, a review of the finished plan, then implementation in the same session or a fresh one with the approved plan; needs Pi >= 0.80.6),
`pi-better-background-tasks` (durable background shell tasks: `bg_task_spawn`/`bg_task_list`/`bg_task_log`/`bg_task_status`/`bg_task_stop`/`bg_task_watch`, plus `bg_status`, `wait_for_operations` and a task ledger; `extensions/deferred-background-tasks.ts` starts these inactive and keeps one `background_tasks_enable` loader active, so their ~12k tokens of declarations are only paid once a task needs them),
`pi-better-edit` (hash-anchored `read`/`edit`/`undo` tools replacing the built-ins: every line carries a 4-character hash, stale or ambiguous anchors are rejected, undo persists across restarts; trial install),
`pi-lens` (real-time code feedback: LSP diagnostics, linters, formatters, type checks and ast-grep structural analysis after edits; `extensions/deferred-code-intel.ts` starts its on-demand tools and `codegraph` inactive behind one `code_intel_enable` loader while keeping post-edit diagnostics active, and `config/pi-lens-global.json` disables `readGuard` so it does not conflict with `pi-better-edit`'s `file`-keyed hash anchors; its `ast-grep` CLI binary is a generic-Linux executable and needs `nix-ld` or a patched binary on NixOS, the in-process `@ast-grep/napi` works),
`@timmyjl12/pi-model-picker` (`/models`, `/model-picker`, `ctrl+/` or `ctrl+shift+m`: tabbed model picker that drills down by provider, which with the llama-swap extension's per-backend providers means by backend; favorites and recents go in `~/.pi/agent/model-picker.json`),
are pinned, bundled dependencies, so installing this package also provides them. Bump the version in
`package.json` only after reviewing the release.
`pi-open-tui` 0.4.x needs Pi >= 1.5.0 (0.3.14 was pinned while Pi was 1.1.0, where 0.4.x crashed the settings menu); it adds the code-block frames and copy buttons.

## Install

```sh
pi install git:github.com/nyoshe/pi-harness-config
```

On NixOS this is declared by the `local_LLM` bundle in the nixos config, which adds the source
to `~/.pi/agent/settings.json`.

## Adding things

Drop a TypeScript extension in `extensions/`, a skill directory (with `SKILL.md`) in `skills/`,
or Markdown prompt templates in `prompts/`. Pi discovers them by convention.

## Browser

`pi-agent-browser-native` adds the `agent_browser` tool but does not bundle `agent-browser` itself: upstream
keeps that CLI an external dependency, so it has to be on `PATH` (nixpkgs ships `agent-browser`; the pinned
extension expects 0.45.0 or newer and reports an unsupported version otherwise, which the package's own
`pi-agent-browser-doctor` script checks). It also declares Node `^24.22.3 || >=26.13.1`, so npm warns on
this store's Node 24.22.2.

## Home Manager module

`homeManagerModules.default` adds the package to `~/.pi/agent/settings.json`
(`programs.pi.harness.enable`). It also sets up what the harness needs around Pi: newer pi and
agent-browser overlays, language servers, `uv`, `agent-browser` (the browser backend is
the consumer's), `codegraph`, `defaultTools` (`+tool_search`) and the `subagents` settings (every subagent is restricted to
`claude-bridge/claude-haiku-5-5`). Those settings live in `config/subagents.json`
and `config/pi-lens-global.json` (pi-lens `contextInjection.retain`, written to `~/.pi/pi-lens/config.json`; `subagents.json` goes into `~/.pi/agent/settings.json`);
each is merged over the existing file on every switch, so keys it names are reset and others are
kept. It also points `claude-bridge.json` at the `claude` in the user's profile and sets a compaction
threshold for `claude-bridge/claude-haiku-5-5`. `programs.pi.harness.devPath` points Pi at a
working copy instead of the pinned store package, so edits apply on `/reload`. `programs.pi.harness.excludedExtensions` lists extensions from
`extensions/` (names without `.ts`) that Pi should skip, using Pi's package filter; the files stay in
the store. Whether the guards below are loaded, and how they are enforced, is up to the consumer
(the nixos config loads `protected-paths` itself so Pi cannot unload it).

## Guards and helpers

| Path | Provides |
|---|---|
| `extensions/protected-paths.ts` | Blocks write/edit on secrets, `.git/`, `flake.lock`, `hardware-configuration.nix` (bash is not covered) |
| `extensions/todo.ts` | `todo` tool and `/todos` command: a task list the model keeps |
| `@juicesharp/rpiv-ask-user-question` (bundled) | `ask_user_question` tool: a tabbed question dialog the model opens instead of guessing |
| `extensions/git-checkpoint.ts` | Git stash checkpoint each turn so `/fork` can restore code |
| `system/append.md` | Shared system prompt guidance (working style, harness setup, NixOS environment notes), linked to `~/.pi/agent/APPEND_SYSTEM.md` by the Home Manager module |

`todo` and `git-checkpoint` are copied unchanged from Pi's bundled examples;
`protected-paths` is adapted from Pi's example of the same name.

Pi's built-in compaction already summarizes with the active model. The bundled
`custom-compaction.ts` example is hard-wired to Gemini Flash, so it is not included.
