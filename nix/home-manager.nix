{ inputs }:
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.programs.pi.harness;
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

    # settings.json is Pi-owned (it also holds model and thinking choices), so merge
    # instead of replacing the file. Older git: and npm: entries for this package and
    # for pi-web-access are dropped, since the store path now provides both. With excluded
    # extensions the entry is an object carrying Pi's `extensions` filter, otherwise a plain path.
    home.activation.piHarnessPackage = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
      settings="$HOME/.pi/agent/settings.json"
      run mkdir -p "$(dirname "$settings")"
      [ -s "$settings" ] || echo '{}' > "$settings"
      tmp="$(mktemp)"
      ${lib.getExe pkgs.jq} \
        --arg pkg ${lib.escapeShellArg "${cfg.package}"} \
        --argjson excluded ${
          lib.escapeShellArg (
            builtins.toJSON (map (e: "!extensions/${e}.ts") (lib.unique cfg.excludedExtensions))
          )
        } \
        'def src: if type == "string" then . else (.source // "") end;
         .packages = (((.packages // []) | map(select(src | test("pi-harness-config|pi-web-access") | not)))
           + [if ($excluded | length) == 0 then $pkg else {source: $pkg, extensions: $excluded} end])' \
        "$settings" > "$tmp" && run install -m 644 "$tmp" "$settings"
      rm -f "$tmp"
    '';
  };
}
