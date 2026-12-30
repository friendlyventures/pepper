#!/usr/bin/env bash
# Exercise the flake against a candidate artifact or the published download.
set -euo pipefail

if [[ $# != 1 ]]; then
  echo "Usage: $0 <same-run.deb> | --published" >&2
  exit 2
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
dir=apps/desktop/linux/nix
if [[ $1 == --published ]]; then
  # Verify the real release independently of substituters and the local store.
  flake=.
  version=$(jq -er '.version | strings' "$dir/release.json")
  sha256=$(jq -er '.sha256 | strings' "$dir/release.json")
  [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $sha256 =~ ^[0-9a-f]{64}$ ]]
  asset="pepper_${version}_amd64.deb"
  url="https://github.com/friendlyventures/pepper-linux/releases/download/v$version/$asset"
  test "$(nix eval --raw --no-update-lock-file .#pepper.version)" = "$version"
  test "$(nix eval --raw --no-update-lock-file .#pepper.src.url)" = "$url"
  deb="$work/$asset"
  curl -fsSL --retry 3 --max-time 180 --proto '=https' --proto-redir '=https' "$url" -o "$deb"
  if [[ $(sha256sum "$deb" | cut -d' ' -f1) != "$sha256" ]]; then
    echo "SHA-256 mismatch for $asset" >&2
    exit 1
  fi
else
  # A new build can be tested without changing the published release pin.
  deb=$1
  version=$(dpkg-deb -f "$deb" Version)
  [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
  [[ $(basename "$deb") == "pepper_${version}_amd64.deb" ]]
  sha256=$(sha256sum "$deb" | cut -d' ' -f1)
  flake="path:$work"
  mkdir -p "$work/$dir"
  cp flake.nix flake.lock "$work"
  cp "$dir/package.nix" "$work/$dir"
  printf '{"version":"%s","sha256":"%s"}\n' "$version" "$sha256" > "$work/$dir/release.json"
fi

# Require Nix to use the same bytes we just checked.
src=$(nix-store --add-fixed sha256 "$deb")
test "$(nix eval --raw --no-update-lock-file "$flake#pepper.src.outPath")" = "$src"
nix flake check --no-build --no-update-lock-file "$flake"
nix build --no-link --print-out-paths --no-update-lock-file "$flake#pepper"
