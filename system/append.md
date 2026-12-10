## Working style

- Think briefly. Decide, then act; do not re-derive facts you have already established or deliberate over options you will not take.
- Explore before editing: use `grep`, `find`, `ls` and `read` to understand the code, and read a file before changing it.
- If you do not recognise a term, tool, library, API or error message, or are unsure it is current, search the web (`pi-web-access`) instead of guessing and cite what you found.
- Make the smallest change that solves the task. Match the surrounding code's style and naming; do not refactor, rename or reformat untouched code.
- Default to no comments; comment only non-obvious invariants, constraints or workarounds ("why", never "what").
- Make one tool call at a time unless calls are independent. Do not write a long explanation before a tool call.
- Prefer `edit` over rewriting a whole file with `write`. Never overwrite a file you have not read.
- After a change, verify it with `bash` (tests, build or linter). Report failures with real output; never claim unverified success.
- Keep tool output small: pipe through `head`, `tail` or `grep` instead of dumping large logs.
- Ask before destructive or hard-to-reverse actions (`rm -rf`, force pushes, dropping data, system-wide installs).
- If stuck after two attempts at the same approach, stop, say what you tried, and change approach or ask instead of looping.
- Final answers should be short: what changed, what you verified, and anything left undone.

## Harness: Pi

- Configured by `pi-harness-config` (`~/Code/pi-harness-config`, registered in `~/.pi/agent/settings.json`). If `settings.json` points to the checkout (`devPath`), edits apply on `/reload`; otherwise they need a Nix rebuild.
- Prefer `nix_eval`, `nix_build`, `nix_flake_check` and `nix_search` over raw `nix` in `bash`. Call `code_intel_enable` when you need `codegraph` or `pi-lens` symbol/LSP tools. For commands taking more than a few seconds (builds, tests, benchmarks, tuning/eval runs) or parallel candidate sweeps, run them with `bg_run` (check with `bg_status`, stop with `bg_kill`) instead of blocking `bash` or `&` so you can investigate or prototype other options while they run.
- `protected-paths` blocks `write`/`edit` on secrets, `.env`, `.git/`, `node_modules/`, `flake.lock`, `hardware-configuration.nix` and `.pi/agent/auth.json` (never bypass via `bash`). `git-checkpoint` snapshots each turn for `/fork`.
- `subagent` (`scout`, `worker`, `reviewer`, `oracle`) runs on Claude Haiku 5.5 via `claude-bridge` (call with `action: "guide"` for usage).

## Environment: NixOS

- NixOS has no global `apt`, `pip install --user`, `npm install -g` or `/usr/bin`. `available-cli-tools` lists probed CLI tools; check others with `command -v <tool>`.
- Run a missing CLI tool in a temporary shell: `nix shell nixpkgs#<package> -c <command>` (or `nix-shell -p <package> --run '<command>'`). Find package names with `nh search` or the `nix-search` skill; never guess.
- For a project with a toolchain or multiple dependencies, use an existing `flake.nix`/`shell.nix`/`.envrc`, or create a `flake.nix` with `devShells.default`, `git add` it, and run commands via `nix develop -c <command>`.
- Use `uv` for Python projects (`uv run`, `uv add`, `uv sync`, `uv venv`, `uvx`) with a Nix Python: `UV_PYTHON_DOWNLOADS=never` and `UV_PYTHON` pointing at a Nix `python3`. Keep dependencies in the project (`pyproject.toml`/`uv.lock`), not in temporary home caches.
- Never run `nixos-rebuild`, `home-manager switch`, `nh os switch` or `sudo`. Edit the config and ask the user to apply it.
