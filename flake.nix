{
  description = "Pi harness config: extensions, skills and system prompt guidance for local-model coding sessions";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

    flake-parts = {
      url = "github:hercules-ci/flake-parts";
      inputs.nixpkgs-lib.follows = "nixpkgs";
    };

    systems.url = "github:nix-systems/default";
  };

  outputs =
    { flake-parts, systems, ... }@inputs:
    flake-parts.lib.mkFlake { inherit inputs; } {
      systems = import systems;

      perSystem =
        { pkgs, ... }:
        {
          # The Pi package as a store path, with the bundled pi-web-access in node_modules.
          # Pi's own packages (peer dependencies) are left out: Pi provides them at runtime.
          packages.default = pkgs.buildNpmPackage {
            pname = "pi-harness-config";
            inherit (builtins.fromJSON (builtins.readFile ./package.json)) version;

            src = ./.;
            npmDepsHash = "sha256-zwDPXP3TTkll0LBDvGDbnGlgP+h6fnztS7h6HWqknRU=";
            npmInstallFlags = [ "--omit=peer" ];
            dontNpmBuild = true;

            installPhase = ''
              runHook preInstall
              mkdir -p $out
              cp -r package.json agents config extensions skills system node_modules $out/

              # pi-better-background-tasks runs a daemon from a pinned runtime that its installer
              # downloads (a generic-Linux Node, unpacked with /usr/bin/tar). Neither works on
              # NixOS, so unpack the pinned server files here and run them with Nix's Node. The
              # client is patched to spawn $PI_NIX_NODE on $PI_NIX_SERVER_ENTRY instead of staging
              # a download, and not to insist on the pinned Node version (the daemon reports Nix's).
              # The patch script is also the checkout's postinstall, for programs.pi.harness.devPath.
              # The Home Manager module adds the node_modules the daemon needs (serverRuntime) and
              # the pi wrapper sets both variables.
              node nix/extract-server-runtime.mjs $out/node_modules $out/pi-server
              node nix/patch-background-tasks.mjs $out/node_modules
              node nix/patch-next-prompt.mjs $out/node_modules
              node nix/patch-open-tui-timer.mjs $out/node_modules
              node nix/patch-better-edit-aliases.mjs $out/node_modules/pi-better-edit
              runHook postInstall
            '';
          };
        };

      flake.homeManagerModules.default = import ./nix/home-manager.nix { inherit inputs; };
    };
}
