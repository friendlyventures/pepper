#!/usr/bin/env python3
"""Run the PR guard on tracked Swift, Objective-C and Kotlin, without a native build."""

import json
import subprocess
from pathlib import Path


extensions = {
    "swift": (".swift",),
    "objc": (".m", ".mm", ".h", ".hh", ".hpp", ".hxx", ".pch"),
    "kotlin": (".kt", ".kts"),
}


def fixture(language):
    return f".semgrep/{language}-security{extensions[language][0]}"


def tracked_sources():
    # Inspect the complete index, independent of PR path filters or merge depth.
    entries = subprocess.check_output(["git", "ls-files", "--stage", "-z"]).decode()
    sources = {key: [] for key in extensions}
    fixtures = {fixture(key) for key in extensions}
    for entry in entries.split("\0"):
        if not entry:
            continue
        metadata, name = entry.split("\t", 1)
        if name in fixtures:
            continue
        suffix = Path(name).suffix.lower()
        language = next((key for key, values in extensions.items() if suffix in values), None)
        if not language:
            continue
        mode, _, stage = metadata.split()
        if mode not in {"100644", "100755"} or stage != "0":
            raise SystemExit("Native source must be a regular tracked file.")
        sources[language].append(name)
    return sources


def scan(language, files):
    if not files:
        raise SystemExit(f"Missing {language} sources")
    config = f".semgrep/{language}-security.yml"
    command = ["semgrep", "scan", "--metrics", "off", "--config", config]
    subprocess.run([*command, "--test", fixture(language)], check=True)
    result = subprocess.run(
        [*command, "--strict", "--error", "--disable-nosem", "--json", "--", *files],
        stdout=subprocess.PIPE,
    )
    report = json.loads(result.stdout)
    scanned = {str(Path(path)) for path in report["paths"]["scanned"]}
    if scanned != set(files) or report["errors"] or report.get("skipped_rules"):
        raise SystemExit(f"Incomplete {language} analysis. Check files, syntax and rule coverage.")
    for finding in report["results"]:
        # Never copy matching source lines to a public log.
        print(f"{finding['path']!r}:{finding['start']['line']} {finding['check_id']}")
    if result.returncode or report["results"]:
        raise SystemExit(f"Review {language} scan results.")
    print(f"Checked all {len(files)} tracked {language} files.")


if __name__ == "__main__":
    for language, files in tracked_sources().items():
        scan(language, files)
