# nixpkgs lags both: it has pi 1.5.2 (unstable 1.6.1) and agent-browser 0.41.1. pi-agent-browser-native
# needs pi 1.7 and agent-browser 0.45, so override them here until nixpkgs catches up. Drop each
# override once nixpkgs ships a version at least as new.
_: prev:
let
  piVersion = "1.7.0";
  abVersion = "0.45.0";

  abSrc = prev.fetchFromGitHub {
    owner = "vercel-labs";
    repo = "agent-browser";
    tag = "v${abVersion}";
    hash = "sha256-KS1GdQJS08DVbnzSGN2py28Sgey6E7ohkBPZU4q6rho=";
  };
in
{
  pi-coding-agent = prev.pi-coding-agent.overrideAttrs (old: rec {
    version = piVersion;
    src = prev.fetchFromGitHub {
      owner = "earendil-works";
      repo = "pi";
      tag = "v${piVersion}";
      hash = "sha256-EevNAo5UMNFm9PqKnBpShkbzw+qUtSgdmd5K+bY/EGc=";
    };
    npmDepsHash = "sha256-ca1P7AdtYPeJ77N9qjLXCav5ZwcNxrANm+qrybmdtiI=";
    # buildNpmPackage builds npmDeps from the original src, so it must be redone for the new one.
    npmDeps = prev.fetchNpmDeps {
      inherit src;
      name = "${old.pname}-${version}-npm-deps";
      hash = npmDepsHash;
    };
    # The model catalog is not in the source tarball; it comes from the matching pi-ai package.
    modelData = prev.fetchurl {
      url = "https://registry.npmjs.org/@earendil-works/pi-ai/-/pi-ai-${piVersion}.tgz";
      hash = "sha256-0N1Ubnx8Hf2rZYK+ihd+0RhMyFe2qHbT71dqHMgIihI=";
    };
  });

  agent-browser = prev.agent-browser.overrideAttrs (old: {
    version = abVersion;
    src = abSrc;
    # This test launches a real Chrome, which the build sandbox does not have.
    checkFlags = (old.checkFlags or [ ]) ++ [
      "--skip=a_rejected_write_with_stripped_credentials_still_reaches_the_replay"
    ];
    cargoDeps = prev.rustPlatform.fetchCargoVendor {
      src = abSrc;
      sourceRoot = "${abSrc.name}/cli";
      hash = "sha256-suI/aRLanHNLoDip5bm5DHY/PZT9UcRo6LswmmVSJhA=";
    };
    passthru = old.passthru // {
      # The CLI embeds this dashboard; it is built from the same source, so rebuild it for 0.45.
      dashboard = old.passthru.dashboard.overrideAttrs (dashOld: {
        version = abVersion;
        src = abSrc;
        pnpmDeps = dashOld.pnpmDeps.overrideAttrs {
          version = abVersion;
          src = abSrc;
          outputHash = "sha256-gSxTBHR2Fcaq/hUSiOMK5W+6+fLw/D2sCRurXEP8ApI=";
        };
      });
    };
  });
}
