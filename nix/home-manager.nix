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
in
{
  options.programs.pi.harness = {
    enable = lib.mkEnableOption "the Pi harness config package in Pi's settings.json";

    package = lib.mkOption {
      type = lib.types.package;
      default = inputs.self.packages.${pkgs.stdenv.hostPlatform.system}.default;
      defaultText = lib.literalExpression "pi-harness-config.packages.\${system}.default";
      description = "The harness package. Pi loads it from this store path, pinned by the flake lock.";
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
    assertions = map (e: {
      assertion = builtins.pathExists (inputs.self + "/extensions/${e}.ts");
      message = "programs.pi.harness.excludedExtensions: there is no extensions/${e}.ts in pi-harness-config";
    }) cfg.excludedExtensions;

    home.packages = cfg.lspServers;

    # Link system/append.md into Pi's agent dir so it lives in Pi's base system prompt
    # rather than a per-run before_agent_start override (which gets cleared before
    # agent_settled and busts the KV cache for post-turn extensions like next-prompt).
    home.file.".pi/agent/APPEND_SYSTEM.md".source = "${cfg.package}/system/append.md";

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
        --arg pkg ${lib.escapeShellArg "${cfg.package}"} \
        --argjson bundled ${lib.escapeShellArg (builtins.toJSON bundledPackages)} \
        --argjson excluded ${
          lib.escapeShellArg (
            builtins.toJSON (map (e: "!extensions/${e}.ts") (lib.unique cfg.excludedExtensions))
          )
        } \
        'def src: if type == "string" then . else (.source // "") end;
         def npmname: src | if startswith("npm:") then sub("^npm:"; "") | sub("@[^@/]*$"; "") else null end;
         .defaultTools = ((.defaultTools // []) + ["+tool_search"] | unique) |
         .packages = (((.packages // []) | map(select(
             (src | test("pi-harness-config|pi-web-access|pi-llama-swap") | not)
             and (npmname as $n | $n == null or ($bundled | index($n)) == null)
           )))
           + [if ($excluded | length) == 0 then $pkg else {source: $pkg, extensions: $excluded} end])' \
        "$settings" > "$tmp" && run install -m 644 "$tmp" "$settings"
      rm -f "$tmp"
    '';

    # Trim pi-subagents' tool-spec tokens: SubagentWorkflow's schema is ~6k, so keep it out until
    # the model loads it through tool_search (pi ships that tool inactive; piHarnessPackage enables
    # it via defaultTools), and use the compact Agent description (~75% smaller). Merged rather
    # than written whole because pi-subagents' /agents settings menu edits this file too.
    home.activation.piHarnessSubagents = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
      settings="$HOME/.pi/agent/subagents.json"
      run mkdir -p "$(dirname "$settings")"
      [ -s "$settings" ] || echo '{}' > "$settings"
      tmp="$(mktemp)"
      ${lib.getExe pkgs.jq} '.workflowToolExposure = "deferred" | .toolDescriptionMode = "compact"' \
        "$settings" > "$tmp" && run install -m 644 "$tmp" "$settings"
      rm -f "$tmp"
    '';
  };
}
