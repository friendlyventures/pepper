"""Collect unsigned stable-candidate checks from protected Pepper main. Never tag or publish."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
REPO = "friendlyventures/pepper"
REPO_ID = 1514285265
RUN_URL = f"https://github.com/{REPO}/actions/runs/"

# Require the work itself: a green job may have taken a fast path.
# Keys are workflow filenames, except the second Windows run for gallery playback.
SUITE = {
    "public-source-guard": {
        "guard": ["Check Swift, Objective-C and Kotlin source"],
        "manifest-integrity": [],
    },
    "security-ci": {
        "changes": [],
        "javascript": ["Run npm run typecheck"],
        "node": ["Test node authentication and federation"],
        "windows": ["Build and self-test Windows Hello helper"],
        "cargo-advisories": ["Check all Rust lockfiles for advisories and yanked crates"],
        "rust-inputs": ["Validate Cargo manifests and Node Docker inputs"],
        **{f"codeql ({language})": ["Run github/codeql-action/analyze@"]
           for language in ("actions", "javascript-typescript", "python", "rust")},
    },
    "codeql-swift": {"analyze": ["Check Mac types and shared desktop behavior",
                                 "Verify macOS Swift extraction"]},
    "clang-objc": {"analyze": ["Analyze Objective-C bridges", "Gate first-party analyzer findings"]},
    "codeql-windows-cpp": {"analyze": ["Build outgoing native addon", "Run github/codeql-action/analyze@"]},
    "ios-swift-security": {"swift-security": ["Scan every tracked mobile Swift file",
                                             "Verify full Swift parse coverage"]},
    "android-kotlin-security": {"kotlin-security": ["Scan every tracked Android Kotlin file",
                                                  "Verify full Kotlin parse coverage"]},
    "ios-native-build": {"build": ["Build unsigned iOS targets"]},
    "android-native-build": {"build": ["Validate unsigned APK and Play bundle"]},
    "node-docker-context": {
        "node-image": ["Build Linux AMD64 image without publishing"],
        "integration": ["Test messaging and recovery across disposable nodes"],
    },
    "windows": {
        "gallery": ["Capture desktop parity screens"],
        "build": ["Build transport", "Exercise private media exports in Electron",
                  "Check shared desktop behavior", "Package Windows installer", "Install and smoke test"],
    },
    "windows-playback": {"playback": ["Exercise gallery playback, cancellation and account changes"]},
}
INPUTS = {
    "node-docker-context": {"candidate": "true"},
    "codeql-swift": {"candidate": "true"},
    "windows-playback": {"gallery_only": "true"},
}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def workflow(key):
    return ("windows" if key == "windows-playback" else key) + ".yml"


def validate_version(version, sha):
    require(re.fullmatch(r"[0-9a-f]{40}", sha), "Expected full lowercase candidate SHA")
    require(re.fullmatch(r"[1-9]\d*\.(0|[1-9]\d*)\.(0|[1-9]\d*)", version, re.ASCII),
            "Expected MAJOR.MINOR.PATCH")
    parts = tuple(map(int, version.split(".")))
    require(parts >= (1, 2, 0) and parts[1] % 2 == 0, "Stable releases start at 1.2.0 and use even minors")
    # Use the trusted operator checkout's reader. Inspect blobs, never run the candidate.
    report = json.loads(subprocess.check_output(
        [sys.executable, "-I", "scripts/release-track.py", "--ref", sha, "--stable", version],
        cwd=ROOT, env={"PATH": os.environ["PATH"], "GIT_NO_REPLACE_OBJECTS": "1"}))
    require(report["track"] == "stable" and report["version"] == version, "Version disagreement")


def api(path):
    return json.loads(subprocess.check_output(
        ["gh", "api", "--hostname", "github.com", f"repos/{REPO}{path}"], timeout=60))


def check_main(sha):
    repo = api("")
    require(repo["id"] == REPO_ID and repo["full_name"] == REPO and repo["default_branch"] == "main"
            and not repo["private"] and not repo["archived"], "Unexpected source repository")
    main = api("/branches/main")
    require(main["protected"] and main["commit"]["sha"] == sha, "Expected exact protected main tip")


def dispatch(key):
    # gh accepts workflow input fields as strings, including boolean inputs.
    output = subprocess.check_output(
        ["gh", "workflow", "run", workflow(key), "--repo", "github.com/" + REPO,
         "--ref", "main", "--json"], input=json.dumps(INPUTS.get(key, {})), text=True, timeout=60)
    urls = re.findall(re.escape(RUN_URL) + r"([1-9]\d*)\b", output)
    require(len(urls) == 1, f"Check Actions for {key}. No unique run URL returned. Do not dispatch twice.")
    return int(urls[0])


def draft(path, version, sha):
    # The source guard runs automatically on a main push. Never guess the latest run.
    guards = api(f"/actions/workflows/public-source-guard.yml/runs?branch=main&event=push&head_sha={sha}")
    require(guards["total_count"] == 1, "Expected one source guard for the candidate push")
    runs = {"public-source-guard": guards["workflow_runs"][0]["id"]}
    with path.open("x") as out:
        for key in SUITE:
            if key not in runs:
                check_main(sha)
                runs[key] = dispatch(key)
            print(key, RUN_URL + str(runs[key]), flush=True)
            out.seek(0)
            json.dump({"version": version, "sha": sha, "runs": runs}, out, indent=2)
            out.write("\n")
            out.flush()
    check_main(sha)


def verify_run(key, run_id, sha):
    path = f"/actions/runs/{run_id}"
    run = api(path)
    event = "push" if key == "public-source-guard" else "workflow_dispatch"
    require(run["id"] == run_id and run["repository"]["id"] == run["head_repository"]["id"] == REPO_ID
            and run["path"] == ".github/workflows/" + workflow(key) and run["event"] == event
            and run["head_branch"] == "main" and run["head_sha"] == sha and run["run_attempt"] == 1,
            f"{key} source or attempt mismatch")
    require(run["status"] == "completed" and run["conclusion"] == "success",
            f"{key} is {run['conclusion'] or run['status']}")
    page = api(path + "/attempts/1/jobs?per_page=100")
    jobs = {job["name"]: job for job in page["jobs"]}
    require(len(jobs) == len(page["jobs"]) == page["total_count"], f"{key} incomplete job list")
    for name, steps in SUITE[key].items():
        job = jobs.get(name)
        require(job and job["run_id"] == run_id and job["head_sha"] == sha
                and job["status"] == "completed" and job["conclusion"] == "success",
                f"{key} missing or unsuccessful job {name}")
        passed = [s["name"] for s in job["steps"] if s["conclusion"] == "success"]
        require(passed, f"{key} missing steps for {name}")
        for step in steps:
            require(any(s.startswith(step) if step.endswith("@") else s == step for s in passed),
                    f"{key} missing or unsuccessful step {step}")


def verify(record, version, sha):
    require(record["sha"] == sha and record["version"] == version, "Wrong candidate record")
    runs = record["runs"]
    require(runs.keys() == SUITE.keys() and all(type(n) is int and n > 0 for n in runs.values())
            and len(set(runs.values())) == len(SUITE), "Incomplete or duplicate run IDs")
    for key, number in runs.items():
        print(key, RUN_URL + str(number), flush=True)
        verify_run(key, number, sha)
    check_main(sha)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["draft", "verify"])
    parser.add_argument("version")
    parser.add_argument("sha")
    parser.add_argument("record", type=Path)
    args = parser.parse_args()
    validate_version(args.version, args.sha)
    check_main(args.sha)
    if args.command == "draft":
        draft(args.record, args.version, args.sha)
        print("Checks requested. Run verify after they finish.")
    else:
        verify(json.loads(args.record.read_text()), args.version, args.sha)
        print(f"Unsigned checks passed for {args.version} at {args.sha}. Operator review still required.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, TypeError, KeyError, OSError, subprocess.SubprocessError) as error:
        sys.exit(f"Candidate incomplete. {error}")
