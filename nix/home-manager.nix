{ inputs }:
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.programs.pi.harness;

  # npm packages this package bundles (its dependencies). A separate `npm:<name>` entry for any
  # of them is dropped from settings.json, since the store path already provides it and a
  # duplicate makes every extension fail with "Tool ... conflicts".
  bundledPackages = lib.attrNames (
    (builtins.fromJSON (builtins.readFile (inputs.self + "/package.json"))).dependencies or { }
  );

  # The daemon behind pi-better-background-tasks, runnable on NixOS: the harness package carries its
  # pinned server files (pi-server, see flake.nix); this gives them the node_modules they import.
  # The harness package omits peer dependencies, which Pi provides, so typebox and the
  # @earendil-works packages come from the Pi package (its version matches the one the artifact
  # pins). yaml and smol-toml are pi-better-server's own nested copies. Node resolves imports from a
  # file's real path, so the server files are copied here rather than linked.
  serverRuntime =
    let
      pi = "${pkgs.pi-coding-agent}/lib/node_modules/pi-monorepo";
      modules = "${cfg.package}/node_modules";
    in
    pkgs.runCommand "pi-harness-server-runtime" { } ''
      mkdir -p $out/node_modules/@earendil-works $out/server
      cp -r --no-preserve=mode ${cfg.package}/pi-server/. $out/server/
      ln -s ../node_modules $out/server/node_modules
      for p in proper-lockfile shell-quote semver tsx; do ln -s ${modules}/$p $out/node_modules/$p; done
      for p in smol-toml yaml; do
        ln -s ${modules}/pi-better-server/node_modules/$p $out/node_modules/$p
      done
      ln -s ${pi}/node_modules/typebox $out/node_modules/typebox
      for p in pi-ai pi-tui pi-agent-core; do
        ln -s ${pi}/node_modules/@earendil-works/$p $out/node_modules/@earendil-works/$p
      done
      ln -s ${pi} $out/node_modules/@earendil-works/pi-coding-agent
    '';
in
{
  options.programs.pi.harness = {
    enable = lib.mkEnableOption "the Pi harness config package in Pi's settings.json";

    serverRuntime = lib.mkOption {
      type = lib.types.package;
      readOnly = true;
      internal = true;
      default = serverRuntime;
      description = ''
        The background-task daemon's server files with their node_modules (`server/src/cli.ts`). The
        sandboxed `pi` wrapper passes it to the patched client as PI_NIX_SERVER_ENTRY, with
        PI_NIX_NODE set to a Nix Node.
      '';
    };

    package = lib.mkOption {
      type = lib.types.package;
      default = inputs.self.packages.${pkgs.stdenv.hostPlatform.system}.default;
      defaultText = lib.literalExpression "pi-harness-config.packages.\${system}.default";
      description = "The harness package. Pi loads it from this store path, pinned by the flake lock.";
    };

    devPath = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      example = "/home/me/Code/pi-harness-config";
      description = ''
        A working copy of this repo for Pi to load instead of the pinned store package, so edits to
        extensions, skills, agents and system/append.md take effect on Pi's `/reload` (or next
        start) without a commit, flake bump or Home Manager switch. It needs `node_modules`
        (`npm install --omit=peer` in the checkout), and its directory name must contain
        `pi-harness-config` so that switching back drops its settings.json entry. Null (the
        default) uses the pinned store package. Changing this option takes one switch; a
        wrapper's own `-e` guardrails keep loading from the store package.
      '';
    };

    lspServers = lib.mkOption {
      type = lib.types.listOf lib.types.package;
      default = with pkgs; [
        pyright
        ruff
        typescript-language-server
        nixd
        vscode-langservers-extracted
        bash-language-server
        yaml-language-server
      ];
      defaultText = lib.literalExpression "[ pyright ruff typescript-language-server nixd … ]";
      description = ''
        Language servers put on PATH for pi-lens. It finds them there and skips its own download,
        which fetches prebuilt binaries that do not run on NixOS without nix-ld. clangd is not
        listed; install it separately. Do not add `typescript`: nixpkgs ships 7.x with no
        tsserver.js, and a `tsc` on PATH stops pi-lens from installing the classic compiler.
      '';
    };

    excludedExtensions = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      example = [ "todo" ];
      description = ''
        Extensions from this package's `extensions/` directory (file names without `.ts`) that Pi
        should not load. Pi's package filter is used, so the files stay in the store but are never
        loaded. Names are checked against `extensions/`. Loading one some other way (for example a
        wrapper passing `-e`) is separate from this and not affected.
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = cfg.devPath == null || lib.hasInfix "pi-harness-config" cfg.devPath;
        message = "programs.pi.harness.devPath must contain \"pi-harness-config\" so the activation script can tell its settings.json entry apart";
      }
    ]
    ++ map (e: {
      assertion = builtins.pathExists (inputs.self + "/extensions/${e}.ts");
      message = "programs.pi.harness.excludedExtensions: there is no extensions/${e}.ts in pi-harness-config";
    }) cfg.excludedExtensions;

    # Newer pi and agent-browser than nixpkgs has; pi-agent-browser-native needs them.
    nixpkgs.overlays = [ (import ./overlay.nix) ];

    # Link system/append.md into Pi's agent dir so it lives in Pi's base system prompt
    # rather than a per-run before_agent_start override (which gets cleared before
    # agent_settled and busts the KV cache for post-turn extensions like next-prompt).
    home = {
      packages = cfg.lspServers ++ [
        pkgs.uv
        # The CLI behind pi-agent-browser-native's agent_browser tool; it must be on PATH. The
        # browser backend is the consumer's to provide (AGENT_BROWSER_ENGINE and
        # AGENT_BROWSER_EXECUTABLE_PATH), since it comes from the OS, not from this package.
        pkgs.agent-browser
        # The CLI behind @bopstack/pi-codegraph's codegraph tool; it spawns `codegraph` from PATH.
        pkgs.codegraph
      ];
    };

    home.file.".pi/agent/APPEND_SYSTEM.md".source =
      if cfg.devPath == null then
        "${cfg.package}/system/append.md"
      else
        config.lib.file.mkOutOfStoreSymlink "${cfg.devPath}/system/append.md";

    # Subagents run on claude-bridge/claude-haiku-5-5, which the bridge registers with a 1M window,
    # and Haiku pricing steps up past 100k. A reserve of 920000 starts compaction above 80k, leaving headroom for one more turn before 100k.
    # settings.json is Pi-owned (it also holds model and thinking choices), so merge
    # instead of replacing the file. This module owns every extension entry in it: older git:,
    # npm: and store-path entries for this package, any `npm:` entry for a bundled package (with
    # or without a version suffix) and any pi-llama-swap entry (the harness registers that
    # provider) are dropped, since the store path provides them. With excluded extensions the
    # entry is an object carrying Pi's `extensions` filter, otherwise a plain path.
    home.activation.piHarnessPackage = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
      settings="$HOME/.pi/agent/settings.json"
      run mkdir -p "$(dirname "$settings")"
      [ -s "$settings" ] || echo '{}' > "$settings"
      tmp="$(mktemp)"
      ${lib.getExe pkgs.jq} \
        --arg pkg ${lib.escapeShellArg (if cfg.devPath == null then "${cfg.package}" else cfg.devPath)} \
        --argjson bundled ${lib.escapeShellArg (builtins.toJSON bundledPackages)} \
        --argjson excluded ${
          lib.escapeShellArg (
            builtins.toJSON (map (e: "!extensions/${e}.ts") (lib.unique cfg.excludedExtensions))
          )
        } \
        'def src: if type == "string" then . else (.source // "") end;
         def npmname: src | if startswith("npm:") then sub("^npm:"; "") | sub("@[^@/]*$"; "") else null end;
         .defaultTools = ((.defaultTools // []) + ["+tool_search"] | unique) |
         .compaction.modelOverrides["claude-bridge/claude-haiku-5-5"].reserveTokens = 920000 |
         .packages = (((.packages // []) | map(select(
             (src | test("pi-harness-config|pi-web-access|pi-llama-swap") | not)
             and (npmname as $n | $n == null or ($bundled | index($n)) == null)
           )))
           + [if ($excluded | length) == 0 then $pkg else {source: $pkg, extensions: $excluded} end])' \
        "$settings" > "$tmp" && run install -m 644 "$tmp" "$settings"
      rm -f "$tmp"
    '';

    # pi-claude-bridge's bundled Claude Code binary is a generic-Linux executable that does not run
    # on NixOS, so point it at the `claude` in the user's profile. Merged rather than written whole
    # because the file also holds the bridge's other provider options.
    home.activation.piHarnessClaudeBridge = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
      settings="$HOME/.pi/agent/claude-bridge.json"
      run mkdir -p "$(dirname "$settings")"
      [ -s "$settings" ] || echo '{}' > "$settings"
      tmp="$(mktemp)"
      ${lib.getExe pkgs.jq} \
        --arg bin ${lib.escapeShellArg "${config.home.profileDirectory}/bin/claude"} \
        '.provider.pathToClaudeCodeExecutable = $bin' \
        "$settings" > "$tmp" && run install -m 644 "$tmp" "$settings"
      rm -f "$tmp"
    '';

    # pi-lens adds its findings to each request from a context hook without saving them, which makes
    # pi-claude-bridge rewrite the whole prompt cache every turn. config/pi-lens-global.json sets
    # contextInjection.retain, which re-sends them unchanged in later requests so the cache holds,
    # disables readGuard (pi-better-edit already enforces hash-anchor leases and uses `file` instead
    # of `path`, which leaves pi-lens's stale-read guard permanently out of sync after a write), and
    # sets ui.compactWidget so the diagnostics widget opens as one summary line instead of stacking
    # per-file rows and blocker detail.
    # The sandbox wrapper points pi-lens at ~/.pi/pi-lens/config.json with PI_LENS_CONFIG_PATH.
    # The repo file is merged over the existing one so other keys in it survive.
    home.activation.piHarnessLensConfig = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
      settings="$HOME/.pi/pi-lens/config.json"
      run mkdir -p "$(dirname "$settings")"
      [ -s "$settings" ] || echo '{}' > "$settings"
      tmp="$(mktemp)"
      ${lib.getExe pkgs.jq} --slurpfile repo ${inputs.self + "/config/pi-lens-global.json"} '. * $repo[0]' \
        "$settings" > "$tmp" && run install -m 644 "$tmp" "$settings"
      rm -f "$tmp"
    '';

    # pi-subagents reads its options from the `subagents` key of settings.json. config/subagents.json
    # restricts every subagent to claude-bridge/claude-haiku-5-5 (modelScope, strict, so per-run and
    # inherited models are rejected too). It is merged over the existing settings.json, not replacing
    # it, because Pi owns the rest of that file.
    home.activation.piHarnessSubagents = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
      settings="$HOME/.pi/agent/settings.json"
      run mkdir -p "$(dirname "$settings")"
      [ -s "$settings" ] || echo '{}' > "$settings"
      tmp="$(mktemp)"
      ${lib.getExe pkgs.jq} --slurpfile repo ${inputs.self + "/config/subagents.json"} '. * $repo[0]' \
        "$settings" > "$tmp" && run install -m 644 "$tmp" "$settings"
      rm -f "$tmp"
    '';
  };
}
