#!/usr/bin/env python3
"""Require CodeQL to extract the macOS app and both extensions."""

import json
from pathlib import Path
import subprocess
import sys
import zipfile


def expected_sources():
    mac = Path("apps/desktop/macos/macos")
    # Xcode's synchronized folders have no individual project file entries.
    tracked = subprocess.check_output(["git", "ls-files", "-z", "--", str(mac)])
    sources = {p for p in tracked.decode().split("\0") if p.endswith(".swift")}

    # The Mac targets also compile Swift shared with the mobile app.
    project = mac / "Pepper.xcodeproj/project.pbxproj"
    objects = json.loads(subprocess.check_output(
        ["plutil", "-convert", "json", "-o", "-", str(project)]
    ))["objects"]
    for phase in objects.values():
        if phase["isa"] != "PBXSourcesBuildPhase":
            continue
        for item in phase["files"]:
            path = objects[objects[item]["fileRef"]]["path"]
            if path.startswith("../") and path.endswith(".swift"):
                sources.add((mac / path).resolve().relative_to(Path.cwd()).as_posix())
    return sources


def verify(database):
    expected = expected_sources()
    if not expected:
        raise SystemExit("No macOS Swift inputs found")
    # CodeQL archives absolute source paths without the leading slash.
    prefix = Path.cwd().as_posix().lstrip("/") + "/"
    with zipfile.ZipFile(database / "src.zip") as archive:
        files = set(archive.namelist())
        missing = sorted(path for path in expected if prefix + path not in files)
    print(f"CodeQL extracted {len(expected) - len(missing)}/{len(expected)} macOS Swift sources")
    for path in missing:
        print(f"Missing Swift source: {path}")
    return not missing


if __name__ == "__main__":
    try:
        sys.exit(0 if verify(Path(sys.argv[1])) else 1)
    except (OSError, zipfile.BadZipFile, ValueError, KeyError) as error:
        sys.exit(f"Cannot verify Swift coverage ({type(error).__name__})")
