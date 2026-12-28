#!/usr/bin/env python3
"""Run RustSec and yanked checks for each project lockfile."""

import subprocess
import sys


def audit(lockfile):
    # --no-fetch also disables sparse index updates. One project's cache
    # does not contain the crates used only by another project.
    try:
        result = subprocess.run(
            ["cargo", "audit", "--color", "never", "--file", lockfile],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=120,
        )
    except subprocess.TimeoutExpired:
        sys.exit(f"Cargo audit timed out for {lockfile}")

    print(result.stdout, end="", flush=True)
    # cargo-audit 0.22.2 can exit zero after skipping the whole index
    # (warning) or failing individual crate lookups (error).
    lines = [line.strip() for line in result.stdout.splitlines()]
    for line in lines:
        if line.startswith("error:") or (line.startswith("warning:") and "crates.io index" in line):
            return False
    return result.returncode == 0 and "Updating crates.io index" in lines


if __name__ == "__main__":
    if len(sys.argv) == 1:
        sys.exit("Expected Cargo.lock paths")
    failed = [path for path in sys.argv[1:] if not audit(path)]
    if failed:
        sys.exit("Cargo audit failed or incomplete for " + ", ".join(failed))
