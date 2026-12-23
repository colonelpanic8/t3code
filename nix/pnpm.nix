{pkgs}: let
  version = "12.26.0";
  sources = {
    x86_64-linux = {
      platform = "linux-x64";
      hash = "sha512-MZiMSTkC8buH3EGfkDootc2WvE/5tUzXhrM6hVcCgDWS7WbU7AefjLAp7hEjBw74E88JXglp7d+A0BSbRt91yA==";
    };
    aarch64-linux = {
      platform = "linux-arm64";
      hash = "sha512-UrKGXpcTmvm7S8nEMCcJk0nRq/GtuJU+bhYaXtjQ/9nKT9HEINmMLEZJeli9wfgfgr+cWP1hv4SPhgZAOERX/w==";
    };
    aarch64-darwin = {
      platform = "darwin-arm64";
      hash = "sha512-pk0zRMEYZUf63PSn9sc9IQ8tLixHRpAGem34qyKAYtTKELcbufQ2X271MlS6EJbGiciFC21Wea3h3wWBra1vHQ==";
    };
  };
  source = sources.${pkgs.stdenv.hostPlatform.system};
in
  pkgs.stdenv.mkDerivation {
    pname = "pnpm";
    inherit version;
    src = pkgs.fetchurl {
      url = "https://registry.npmjs.org/@pnpm/exe.${source.platform}/-/exe.${source.platform}-${version}.tgz";
      inherit (source) hash;
    };
    nativeBuildInputs =
      [pkgs.makeWrapper]
      ++ pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [pkgs.autoPatchelfHook];
    buildInputs = pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [pkgs.stdenv.cc.cc.lib];
    dontBuild = true;
    installPhase = ''
      runHook preInstall
      install -Dm755 pnpm "$out/bin/pnpm"
      makeWrapper "$out/bin/pnpm" "$out/bin/pnpx" --add-flags dlx
      ln -s pnpm "$out/bin/pn"
      ln -s pnpx "$out/bin/pnx"
      runHook postInstall
    '';
    passthru = {
      majorVersion = "12";
      nodejs-slim = pkgs.nodejs_26;
    };
    meta = {
      description = "Fast, disk space efficient package manager for JavaScript";
      homepage = "https://pnpm.io/";
      license = pkgs.lib.licenses.mit;
      mainProgram = "pnpm";
      platforms = builtins.attrNames sources;
    };
  }
