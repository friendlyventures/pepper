#!/usr/bin/env bash
# CI builds the exact same .deb before it becomes a public release.
set -euo pipefail

deb=${1:?Supply the same-run Pepper .deb}
version=$(dpkg-deb -f "$deb" Version)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ $(basename "$deb") == "pepper_${version}_amd64.deb" ]]
sha256=$(sha256sum "$deb" | cut -d' ' -f1)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
dir=apps/desktop/linux/nix
mkdir -p "$work/$dir"
cp flake.nix flake.lock "$work"
cp "$dir/package.nix" "$work/$dir"
printf '{"version":"%s","sha256":"%s"}\n' "$version" "$sha256" > "$work/$dir/release.json"

# Pre-populate the fixed-output store path so fetchurl cannot use a previous
# release, or try to fetch a GitHub asset which has not been published yet.
src=$(nix-store --add-fixed sha256 "$deb")
flake="path:$work"
test "$(nix eval --raw --no-write-lock-file "$flake#pepper.src.outPath")" = "$src"
nix flake check --no-build --no-write-lock-file "$flake"
nix build --no-link --print-out-paths --no-write-lock-file "$flake#pepper"
