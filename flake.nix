{
  description = "Pepper for Linux";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/a9fa3df918792cfe4c63b20626d8ce511b9328b5";

  outputs =
    { nixpkgs, ... }:
    let
      release = builtins.fromJSON (builtins.readFile ./apps/desktop/linux/nix/release.json);
      pkgs = nixpkgs.legacyPackages.x86_64-linux;
      pepper = import ./apps/desktop/linux/nix/package.nix {
        inherit pkgs;
        inherit (release) version;
        src = pkgs.fetchurl {
          url = "https://github.com/friendlyventures/pepper-linux/releases/download/v${release.version}/pepper_${release.version}_amd64.deb";
          inherit (release) sha256;
        };
      };
    in
    {
      packages.x86_64-linux = {
        inherit pepper;
        default = pepper;
      };
    };
}
