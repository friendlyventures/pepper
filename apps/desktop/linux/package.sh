#!/usr/bin/env bash
# Build natively, after building the shared Electron client and Rust helper.
set -euo pipefail
cd "$(dirname "$0")"
export LC_ALL=C
umask 022

arch=$(dpkg --print-architecture)
case "$arch" in
  amd64)
    machine=x86_64
    runtime_hash=2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d
    ;;
  arm64)
    machine=aarch64
    runtime_hash=00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444
    ;;
  *) echo "Unsupported Linux architecture: $arch" >&2; exit 1 ;;
esac
version=$(node -p 'require("./package.json").version')
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
id=com.friendlyventures.pepper
mkdir -p out
work=$(mktemp -d "$PWD/out/tmp.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
deb="$work/deb"
app="$deb/opt/Pepper"
icon="$app/resources/assets/pepper.png"
helper="$app/resources/pepper-transport"

node stage.cjs "$work"
install -Dm755 "${CARGO_TARGET_DIR:-../windows/transport/target}/release/pepper-transport" "$helper"
install -m644 ../../mobile/modules/pepper-iroh/ios/LICENSE-VOICE.txt "$app/resources/"
install -m644 ../../../LICENSE ../../../NOTICE "$app/resources/"
for binary in "$app/pepper" "$helper"; do
  file "$binary" | tr -d - | grep -qi "${machine//_/}"
done
# Use the actual minimum GLIBC symbol version from this build.
glibc=$(readelf --version-info "$app/pepper" "$helper" | grep -Eo 'GLIBC_[0-9.]+' | sort -V | tail -1)
glibc=${glibc#GLIBC_}

# The system package may use Chromium's privileged fallback on distributions
# that restrict unprivileged user namespaces. Its entire parent path is root-owned.
mkdir -p "$deb/usr/bin"
ln -s /opt/Pepper/pepper "$deb/usr/bin/pepper-messenger"
desktop-file-validate "$id.desktop"
install -Dm644 "$id.desktop" "$deb/usr/share/applications/$id.desktop"
install -Dm644 "$icon" "$deb/usr/share/icons/hicolor/256x256/apps/$id.png"
install -Dm644 ../../../LICENSE "$deb/usr/share/doc/pepper-messenger/copyright"
mkdir "$deb/DEBIAN"
cat > "$deb/DEBIAN/control" <<EOF
Package: pepper-messenger
Version: $version
Architecture: $arch
Section: net
Priority: optional
Maintainer: Friendly Ventures LLC <support@friendlyventures.org>
Homepage: https://peppermessenger.com
Installed-Size: $(du -sk "$deb/opt" "$deb/usr" -c | tail -1 | cut -f1)
Depends: libc6 (>= $glibc), libgtk-3-0t64 | libgtk-3-0, libglib2.0-bin, libnotify4, libnss3, libnspr4, libxss1, libxtst6, libx11-xcb1, libatspi2.0-0t64 | libatspi2.0-0, libasound2t64 | libasound2, libgbm1, libpulse0, libsecret-1-0, xdg-utils
Recommends: gnome-keyring | kwalletmanager, libayatana-appindicator3-1
Description: Pepper desktop messenger
 Chat, share files and connect to your own Pepper Node.
EOF
chmod -R a+rX,go-w "$deb"
chmod 4755 "$app/chrome-sandbox"
package="pepper_${version}_${arch}.deb"
# Ubuntu 22.04's dpkg predates --threads-max, newer versions read this limit.
DPKG_DEB_THREADS_MAX=2 dpkg-deb --root-owner-group -Zxz -z5 --build "$deb" "$work/$package"

# The portable image depends on kernel user namespaces. Never ship a setuid
# executable in a user-writable bundle or fall back to an unsandboxed launch.
rm "$app/chrome-sandbox"
image="$work/AppDir"
mkdir "$image"
mv "$app" "$image/Pepper"
install -m644 "$id.desktop" "$image/"
install -m644 "$image/Pepper/resources/assets/pepper.png" "$image/$id.png"
ln -s "$id.png" "$image/.DirIcon"
cat > "$image/AppRun" <<'EOF'
#!/bin/sh
exec "$APPDIR/Pepper/pepper" "$@"
EOF
chmod 755 "$image/AppRun"
fetch() {
  curl -fsSL --proto '=https' --retry 3 --max-time 90 "$1" -o "$2"
  printf '%s  %s\n' "$3" "$2" | sha256sum --check
}
# Versioned static Type 2 runtime, no separate libfuse2 package.
base=https://github.com/AppImage/type2-runtime
fetch "$base/releases/download/20251108/runtime-$machine" "$work/runtime" "$runtime_hash"
fetch https://raw.githubusercontent.com/AppImage/type2-runtime/20251108/LICENSE \
  "$image/LICENSE.appimage" aa154fc9070614bbe7921f89db11efd1dba7a1f3a41685958110e2230f9c0ca1
mksquashfs "$image" "$work/fs" -processors 2 -all-root -noappend -comp zstd -no-progress
portable="Pepper-$version-$arch.AppImage"
cat "$work/runtime" "$work/fs" > "$work/$portable"
chmod 755 "$work/$portable"
"$work/$portable" --appimage-version
mv "$work/$package" "$work/$portable" out/
