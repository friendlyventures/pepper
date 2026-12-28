#!/usr/bin/env python3
"""Check Pepper release metadata without executing candidate code (Python 3.11+)."""

import argparse
import json
import re
import subprocess
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NUMBER = r"(?:0|[1-9][0-9]{0,4})"


def parts(value):
    if not re.fullmatch(rf"{NUMBER}\.{NUMBER}\.{NUMBER}", value):
        raise ValueError(f"Expected a numeric x.y.z release, got {value!r}")
    return tuple(map(int, value.split(".")))


def inspect_release(read, stable=None):
    def data(path):
        return json.loads(read(path))

    expo = data("apps/mobile/app.json")["expo"]
    version = expo["version"]
    line = parts(version)[:2]
    if line < (1, 1):
        raise ValueError("Release tracks begin at 1.1.0")
    unstable = line[1] % 2 == 1
    if stable is not None and (unstable or version != stable):
        raise ValueError(f"Expected an even-minor stable candidate matching {stable}")

    mobile_lock = data("package-lock.json")["packages"]["apps/mobile"]
    if not version == data("apps/mobile/package.json")["version"] == mobile_lock["version"]:
        raise ValueError("Mobile package or lockfile disagrees with app.json")

    # Native compatibility revisions are independent of marketing patches.
    runtimes = {
        "ios": expo["ios"].get("runtimeVersion", expo["runtimeVersion"]),
        "android": expo["android"]["runtimeVersion"],
    }
    for platform, runtime in runtimes.items():
        prefix = f"pepper-{platform}-"
        if not runtime.startswith(prefix) or parts(runtime.removeprefix(prefix))[:2] != line:
            raise ValueError(f"Wrong {platform} OTA runtime for {version}")

    versions = {"ios": version, "android": version}
    for platform in ("macos", "windows"):
        directory = f"apps/desktop/{platform}"
        app = data(f"{directory}/package.json")["version"]
        lock = data(f"{directory}/package-lock.json")
        if not app == lock["version"] == lock["packages"][""]["version"]:
            raise ValueError(f"Outdated {platform} lockfile")
        versions[platform] = app

    project = read("apps/desktop/macos/macos/Pepper.xcodeproj/project.pbxproj")
    marketing = re.findall(r"(?m)^\s*MARKETING_VERSION\s*=\s*([^;]+);", project)
    if set(marketing) != {versions["macos"]}:
        raise ValueError("Mac app and extension versions must match the package")

    node = tomllib.loads(read("apps/node/Cargo.toml"))["package"]
    lock = tomllib.loads(read("apps/node/Cargo.lock"))
    locked = [pkg["version"] for pkg in lock["package"] if pkg["name"] == "pepper-node"]
    policy = data("scripts/node-release/compatibility.json")
    if node["name"] != "pepper-node" or locked != [node["version"]] or node["version"] != policy["version"]:
        raise ValueError("Node package, lockfile and compatibility versions must match")
    if parts(policy["minimum"]) > parts(node["version"]):
        raise ValueError("Minimum upgrade version exceeds Node version")
    versions["node"] = node["version"]

    for platform, current in versions.items():
        if parts(current)[:2] != line or (not unstable and current != version):
            raise ValueError(f"{platform} version {current} does not match the release track for {version}")
    return {"track": "unstable" if unstable else "stable", "version": version,
            "versions": versions, "runtimes": runtimes, "minimum": policy["minimum"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ref", help="Read a full commit SHA instead of the current files")
    parser.add_argument("--stable", metavar="VERSION", help="Require this exact stable version across all platforms")
    args = parser.parse_args()
    if args.ref is not None and not re.fullmatch("[0-9a-f]{40}", args.ref):
        parser.error("--ref requires a full commit SHA")

    def read(path):
        if args.ref is None:
            return (ROOT / path).read_text(encoding="utf-8")
        return subprocess.check_output(
            ["git", "--no-replace-objects", "cat-file", "blob", f"{args.ref}:{path}"],
            cwd=ROOT, encoding="utf-8",
        )

    try:
        print(json.dumps(inspect_release(read, args.stable)))
    except (KeyError, AttributeError, TypeError, ValueError, OSError, subprocess.CalledProcessError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
