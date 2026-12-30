#!/usr/bin/env bash
# Unprivileged integration check. No network, system APT writes or real keychain.
set -euo pipefail
script=$(realpath "$(dirname "$0")/repository.py")
arch=$(dpkg --print-architecture)
work=$(mktemp -d)
export GNUPGHOME="$work/gnupg"
trap 'gpgconf --kill gpg-agent || true; rm -rf "$work"' EXIT
cd "$work"
mkdir -m 700 "$GNUPGHOME"
export HOME="$work" LC_ALL=C
gpg --batch --pinentry-mode loopback --passphrase '' --quick-gen-key \
  'Pepper disposable test <test@example.invalid>' rsa3072 sign 1d
gpg --export > test.gpg
pin=$(sha256sum test.gpg | cut -d' ' -f1)

reject() {
  if "$@" >negative.log 2>&1; then
    echo "Unexpected success: $*" >&2
    exit 1
  fi
}

release() {
  local version=$1
  shift
  mkdir -p "$version" src/DEBIAN src/usr/share/pepper
  echo "$version" > src/usr/share/pepper/version
  cat > src/DEBIAN/control <<EOF
Package: pepper-messenger
Version: $version
Architecture: $arch
Maintainer: Test <test@example.invalid>
Description: Disposable integration fixture
EOF
  dpkg-deb --build --root-owner-group src "$version/pepper_${version}_$arch.deb"
  echo "fixture $version" > "$version/Pepper-$version-$arch.AppImage"
  args=(--pages pages --artifacts "$version" --version "$version" --keyring test.gpg --key-sha256 "$pin" "$@")
  python3 "$script" prepare "${args[@]}"
  gpg --batch --digest-algo SHA256 -o pages/SHA256SUMS.asc --armor --detach-sign pages/SHA256SUMS
  gpg --batch --digest-algo SHA256 -o pages/dists/beta/Release.gpg --armor --detach-sign pages/dists/beta/Release
  gpg --batch --digest-algo SHA256 -o pages/dists/beta/InRelease --clearsign pages/dists/beta/Release
  python3 "$script" verify "${args[@]}"
  cp pages/SHA256SUMS* "$version/"
}

# Override both apt.conf and apt.conf.d before APT reads any host hooks.
mkdir -p lists/partial cache/archives/partial root/var/lib/dpkg sources keys apt.conf.d preferences.d
touch root/var/lib/dpkg/status
export APT_CONFIG="$work/apt.conf"
cat > "$APT_CONFIG" <<EOF
Dir::Etc "$work";
Dir::Etc::main "-";
Dir::Etc::parts "apt.conf.d";
Dir::Etc::sourcelist "-";
Dir::Etc::sourceparts "sources";
Dir::State "$work";
Dir::State::lists "$work/lists/";
Dir::State::status "$work/root/var/lib/dpkg/status";
Dir::Cache "$work/cache/";
APT::Architecture "$arch";
APT::Architectures { "$arch"; };
Acquire::Languages "none";
APT::Update::Error-Mode "any";
EOF
release 1.1.1
# Same key pin and deb822 fields as the download page, scoped to local fixtures.
key=$(mktemp "$work/pepper-key.XXXXXXXX")
cp pages/pepper-archive-keyring.gpg "$key"
echo "$pin  $key" | sha256sum -c -
install -D -m 0644 "$key" keys/pepper-archive-keyring.gpg
cat > sources/pepper.sources <<EOF
Types: deb
URIs: file:$work/pages/
Suites: beta
Components: main
Architectures: $arch
Signed-By: $work/keys/pepper-archive-keyring.gpg
EOF
apt-get update
apt-get -s install pepper-messenger | grep 'Inst pepper-messenger (1.1.1 '
mv pages first
release 1.1.2 --previous 1.1.1
# A machine with the previous lists can still download that exact build.
apt-get download pepper-messenger
dpkg --force-not-root --log="$work/dpkg.log" --root="$work/root" -i *_1.1.1_$arch.deb
test "$(cat root/usr/share/pepper/version)" = 1.1.1
apt-get update
apt-get -s install pepper-messenger | grep -F 'Inst pepper-messenger [1.1.1] (1.1.2 '
apt-get download pepper-messenger
dpkg --force-not-root --log="$work/dpkg.log" --root="$work/root" -i *_1.1.2_$arch.deb
test "$(cat root/usr/share/pepper/version)" = 1.1.2
reject python3 "$script" verify "${args[@]}" --key-sha256 incorrect
cp pages/dists/beta/InRelease original
sed -i 's/Origin: Pepper/Origin: Invalid/' pages/dists/beta/InRelease
reject python3 "$script" verify "${args[@]}"
reject apt-get update
mv original pages/dists/beta/InRelease
rm *_1.1.2_$arch.deb
printf x >> pages/pool/main/p/pepper-messenger/pepper_1.1.2_$arch.deb
reject python3 "$script" verify "${args[@]}"
reject apt-get download pepper-messenger
echo "Verified APT install, retained package, upgrade, signature and digest failures"
