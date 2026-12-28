"""Run with python3 -I scripts/test-release-track.py."""

import json
import runpy
import unittest
from pathlib import Path

inspect_release = runpy.run_path(str(Path(__file__).with_name("release-track.py")))["inspect_release"]


def candidate(version, *, windows=None, runtime=None):
    metadata = {
        "apps/mobile/app.json": json.dumps({"expo": {
            "version": version,
            "ios": {},
            "runtimeVersion": f"pepper-ios-{runtime or version}",
            "android": {"runtimeVersion": f"pepper-android-{version}"},
        }}),
        "apps/mobile/package.json": json.dumps({"version": version}),
        "package-lock.json": json.dumps({"packages": {"apps/mobile": {"version": version}}}),
        "apps/desktop/macos/macos/Pepper.xcodeproj/project.pbxproj": f"MARKETING_VERSION = {version};",
        "apps/node/Cargo.toml": f'[package]\nname="pepper-node"\nversion="{version}"',
        "apps/node/Cargo.lock": f'[[package]]\nname="pepper-node"\nversion="{version}"',
        "scripts/node-release/compatibility.json": json.dumps({"version": version, "minimum": "0.66.0"}),
    }
    for app, release in (("windows", windows or version), ("macos", version)):
        root = {"version": release}
        metadata[f"apps/desktop/{app}/package.json"] = json.dumps(root)
        metadata[f"apps/desktop/{app}/package-lock.json"] = json.dumps({**root, "packages": {"": root}})
    return metadata


class ReleaseTrackTests(unittest.TestCase):
    def test_independent_beta_patches_can_reuse_a_compatible_runtime(self):
        files = candidate("1.1.5", windows="1.1.12", runtime="1.1.0")
        result = inspect_release(files.__getitem__)
        self.assertEqual(result["track"], "unstable")
        self.assertEqual(result["versions"]["windows"], "1.1.12")
        with self.assertRaises(ValueError):
            inspect_release(files.__getitem__, "1.1.5")

    def test_stable_requires_exact_versions_and_the_correct_ota_line(self):
        self.assertEqual(inspect_release(candidate("1.2.0").__getitem__, "1.2.0")["track"], "stable")
        for files in (candidate("1.2.0", windows="1.2.1"), candidate("1.2.0", runtime="1.1.0"),
                      candidate("1.2.1"), candidate("1.02.0")):
            with self.assertRaises(ValueError):
                inspect_release(files.__getitem__, "1.2.0")

    def test_stale_locks_and_inverted_upgrade_range_cannot_ship(self):
        for path in ("apps/node/Cargo.lock", "apps/desktop/windows/package-lock.json", "package-lock.json"):
            files = candidate("1.1.0")
            files[path] = candidate("1.0.0")[path]
            with self.assertRaises(ValueError):
                inspect_release(files.__getitem__)
        files = candidate("1.1.0")
        path = "scripts/node-release/compatibility.json"
        files[path] = files[path].replace("0.66.0", "1.2.0")
        with self.assertRaises(ValueError):
            inspect_release(files.__getitem__)


if __name__ == "__main__":
    unittest.main()
