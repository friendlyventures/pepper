#!/usr/bin/env python3
"""Fail when Semgrep misses any tracked Android Kotlin source file."""

import json
import subprocess
import sys
from pathlib import Path


def main() -> int:
    report = json.loads(Path(sys.argv[1]).read_text())
    tracked = {
        path
        for path in subprocess.check_output(
            ["git", "ls-files", "--", "apps/mobile"], text=True
        ).splitlines()
        if path.endswith(".kt") and "/android/" in path
    }
    scanned = {str(Path(path)) for path in report.get("paths", {}).get("scanned", [])}
    errors = report.get("errors", [])
    skipped_rules = report.get("skipped_rules", [])
    missing = tracked - scanned
    if not tracked or missing or errors or skipped_rules:
        print(
            f"Kotlin scan incomplete: {len(scanned)}/{len(tracked)} tracked files, "
            f"{len(errors)} parse/config errors, {len(skipped_rules)} skipped rules",
            file=sys.stderr,
        )
        for path in sorted(missing):
            print(f"Unscanned: {path}", file=sys.stderr)
        for error in errors:
            print(f"Scanner error: {error.get('message', error)}", file=sys.stderr)
        return 1
    print(f"Kotlin guardrail coverage: {len(scanned)}/{len(tracked)} tracked files parsed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
