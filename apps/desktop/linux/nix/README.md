# Pepper on NixOS

Use these commands on x86-64 Linux with Nix and flakes enabled. Pepper uses the desktop keyring to protect your credentials. Sign in to a graphical session with an unlocked Secret Service provider, such as GNOME Keyring.

Run Pepper once without installing it in your profile.

```sh
nix run github:friendlyventures/pepper#pepper
```

For a launcher and a `pepper-messenger` command, [add the package to your profile](https://nix.dev/manual/nix/2.34/command-ref/new-cli/nix3-profile-add).

```sh
nix profile add github:friendlyventures/pepper#pepper
```

[Update the profile entry](https://nix.dev/manual/nix/2.34/command-ref/new-cli/nix3-profile-upgrade) when a new Linux release is available.

```sh
nix profile upgrade pepper
```

## NixOS configuration

If you manage your system with a flake, add the input and include the package in your existing configuration.

```nix
# In flake.nix
inputs.pepper.url = "github:friendlyventures/pepper";

# In a NixOS module with the pepper input in scope
environment.systemPackages = [ pepper.packages.x86_64-linux.default ];
```

Update the lock with `nix flake update pepper` and rebuild your system as usual.

## Release checks

Run `bash apps/desktop/linux/nix/check.sh apps/desktop/linux/out/pepper_*_amd64.deb` on x86-64 Linux to build a candidate against the same Debian artifact. The script uses a temporary copy of the flake and leaves the published version unchanged.

The flake installs the verified Linux beta binary. It checks the same Debian package digest as the other Linux downloads and uses Nix libraries to run the app and its transport helper. The Chromium sandbox stays enabled.

1. Verify the Linux release signature and compare the uploaded Debian package with the signed SHA256SUMS. Record the exact version and lowercase hexadecimal SHA-256 in `release.json`. Change the Nixpkgs lock separately when needed.
2. Run `bash apps/desktop/linux/nix/check.sh --published` on x86-64 Linux. It checks the committed flake’s version and URL, downloads the public asset, verifies its SHA-256 and builds the same bytes without updating the lock. The build checks the Debian architecture and version, desktop entry, app archive and transport startup.
3. In a desktop session, run `nix run .#pepper`, pair a test account and verify that it reopens after restarting. Check that the desktop launcher and Pepper links use the same profile.
