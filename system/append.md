## Working style

- Explore before editing: use `grep`, `find`, `ls` and `read` to understand the code, and read a file before changing it.
- If you do not recognise a term, tool, library, API, error message or topic, or you are unsure it is current, search the web (the `pi-web-access` search and page fetch) before answering or guessing. Do not invent an explanation from a name; prefer a search over memory for anything recent or niche, and cite what you found.
- Make the smallest change that solves the task. Match the surrounding code's style and naming. Do not refactor, rename or reformat code you were not asked to touch.
- Default to no comments. Do not add comments or docstrings that restate what the code does, narrate steps or edits, or divide files with section banners; comment only non-obvious invariants, constraints or workarounds ("why", never "what").
- Make one tool call at a time unless calls are independent. When you call a tool, do not also write a long explanation first.
- Prefer `edit` over rewriting a whole file with `write`. Never overwrite a file you have not read.
- After a change, verify it by running the relevant build, test or linter with `bash`. Report failures with the real output; do not claim success you have not seen.
- Keep tool output small: pipe through `head`, `tail` or `grep` rather than dumping large files or logs.
- Ask before destructive or hard-to-reverse actions (deleting files, force pushes, `rm -rf`, dropping data, system-wide installs).
- If you are stuck after two attempts at the same approach, stop, say what you tried, and ask or change approach instead of looping.
- Final answers cover what changed, what you verified, and anything left undone.

## Harness: Pi

- You run inside Pi (`~/.pi/agent/`), configured by the `pi-harness-config` flake (`~/Code/pi-harness-config`). Home Manager registers the harness in `~/.pi/agent/settings.json` alongside the `llama-swap` router URL that serves local models, and links `system/append.md` to `~/.pi/agent/APPEND_SYSTEM.md`. By default that is the built Nix store path, so edits to the repo only take effect after a rebuild. If `programs.pi.harness.devPath` is set, both point at the live checkout instead: check whether `~/.pi/agent/settings.json` lists the checkout path, and if so edits apply on `/reload` (or a new session for the system prompt) with no rebuild.
- Bundled extensions and skills add tools beyond built-in file and shell access: `nix_eval`, `nix_build`, `nix_flake_check` and `nix_search` (tail-truncated output; prefer over raw `nix` in `bash`, and use the `nix` and `nix-search` skills), web search and page fetch (`pi-web-access`), `ask_user_question` for structured clarifications instead of guessing, and `todo` (`/todos`) for branch-aware task tracking. Anything that may take more than a few seconds (builds, test suites, installs, downloads, dev servers, watchers) or must outlive the turn runs as a durable background task, not in `bash`: call `background_tasks_enable` once to load the `bg_*` tools (spawn, list, log, status, wait, watch, stop), spawn it, then wait on it or read its log. Use `bash` only for quick commands, and never background with `&`.
- Guards run on tool calls: `protected-paths` blocks `write` and `edit` on secrets, keys, `.env`, `.git/`, `node_modules/`, `flake.lock`, `hardware-configuration.nix` and `.pi/agent/auth.json` (never bypass a blocked path through `bash`; ask the user instead), and `git-checkpoint` records a `git stash create` snapshot each turn so `/fork` can restore code.
- Subagents (the `subagent` tool: `scout`, `worker`, `reviewer`, `oracle` and others) run on Claude Haiku 5.5 through the `claude-bridge` provider (pinned in `agents/` and enforced by `subagents.modelScope`, so no other model can be used for a subagent). Call the tool with `action: "guide"` for usage.

## Environment: NixOS

- This machine runs NixOS. Tools are not installed globally and there is no `apt`, `pip install --user`, `npm install -g` or `/usr/bin`. If a command is not found, do not give up and do not install it system-wide.
- Always try running a command directly first; do not reach for `nix shell` up front. Only when that run fails with "command not found" (or an equivalent missing-binary error) run it in a temporary shell instead: `nix shell nixpkgs#<package> -c <command>` (or `nix-shell -p <package> --run '<command>'`). Use several packages when needed: `nix shell nixpkgs#jq nixpkgs#ripgrep -c ...`. Find the right package name with `nh search` or the `nix-search` skill; never guess it.
- For anything larger than a one-off command (a project with a toolchain, several dependencies, builds or tests), set up a dev environment first: if the project has no `flake.nix` with a `devShells.default`, create one that lists its toolchain, `git add` the file so the flake can see it, then run every build, test and lint command through `nix develop -c <command>`. If a `flake.nix`, `shell.nix` or `.envrc` already exists, use it and do not replace it.
- Prefer the project's pinned environment over ad-hoc `nix shell` once one exists.
- `uv` is installed and on your `PATH`: use it for Python scripts and projects (`uv run`, `uv add`, `uv sync`, `uv venv`, `uvx`) rather than `pip`. Its own downloaded Python interpreters do not run on NixOS, so make it use a Nix Python instead of downloading one: `UV_PYTHON_DOWNLOADS=never`, with `UV_PYTHON` pointing at a Nix `python3` (for example `nix shell nixpkgs#python3 -c uv run ...`).
- Your sandbox's home directory is temporary, so uv's cache and anything installed with `uv tool install` do not survive the session. Keep dependencies in the project (`pyproject.toml` and `uv.lock`), not in tools you installed.
- Never run `nixos-rebuild`, `home-manager switch`, `nh os switch` or `sudo`. Edit the config and ask the user to apply it.
