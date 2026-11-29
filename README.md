# pi-harness-config

Personal [Pi](https://pi.dev) package: extensions and skills for the local-LLM coding harness.

## Contents

| Path | Provides |
|---|---|
| `extensions/nix.ts` | Tools `nix_eval`, `nix_build`, `nix_flake_check`, `nix_search` |
| `extensions/llama-swap.ts` | `llama-swap` provider with live model discovery; reads reasoning and thinking format from the router's model `metadata` (`meta.llamaswap` in `/v1/models`). Adapted from `@sidshaytay/pi-llama-swap`; configured in the `llama-swap` section of `~/.pi/agent/settings.json` |
| `skills/nix/SKILL.md` | Nix/NixOS/Home Manager workflow guidance |
| `skills/nix-search/SKILL.md` | Look up packages, command providers and options with `nh search` |

`pi-web-access` (web search and page fetch), `pi-open-tui` (TUI polish),
`@juicesharp/rpiv-ask-user-question` (structured question dialog, replaces the old `question` tool),
`@mrclrchtr/supi-prompt-suggestions` (model-powered ghost-text prompt suggestions)
are pinned, bundled dependencies, so installing this package also provides them. Bump the version in
`package.json` only after reviewing the release.
`pi-open-tui` stays on 0.3.14: 0.4.x needs pi-tui >= 1.2 (0.4.3+ needs >= 1.5) and crashes the settings menu on Pi 1.1.0.

## Install

```sh
pi install git:github.com/nyoshe/pi-harness-config
```

On NixOS this is declared by the `local_LLM` bundle in the nixos config, which adds the source
to `~/.pi/agent/settings.json`.

## Adding things

Drop a TypeScript extension in `extensions/`, a skill directory (with `SKILL.md`) in `skills/`,
or Markdown prompt templates in `prompts/`. Pi discovers them by convention.

## Home Manager module

`homeManagerModules.default` adds the package to `~/.pi/agent/settings.json`
(`programs.pi.harness.enable`). `programs.pi.harness.excludedExtensions` lists extensions from
`extensions/` (names without `.ts`) that Pi should skip, using Pi's package filter; the files stay in
the store. Whether the guards below are loaded, and how they are enforced, is up to the consumer
(the nixos config loads `protected-paths` itself so Pi cannot unload it).

## Guards and helpers

| Path | Provides |
|---|---|
| `extensions/permission-gate.ts` | Asks before dangerous bash (rm -rf, sudo, force push, `nixos-rebuild switch`, GC); blocks when headless |
| `extensions/protected-paths.ts` | Blocks write/edit on secrets, `.git/`, `flake.lock`, `hardware-configuration.nix` (bash is not covered) |
| `extensions/todo.ts` | `todo` tool and `/todos` command: a task list the model keeps |
| `@juicesharp/rpiv-ask-user-question` (bundled) | `ask_user_question` tool: a tabbed question dialog the model opens instead of guessing |
| `extensions/git-checkpoint.ts` | Git stash checkpoint each turn so `/fork` can restore code |
| `extensions/append-system.ts` | Appends `system/append.md` (working style, harness setup, NixOS environment notes) to the system prompt |

`todo` and `git-checkpoint` are copied unchanged from Pi's bundled examples;
`permission-gate` and `protected-paths` are adapted from them.

Pi's built-in compaction already summarizes with the active model. The bundled
`custom-compaction.ts` example is hard-wired to Gemini Flash, so it is not included.
