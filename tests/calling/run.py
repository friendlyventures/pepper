"""Run voice and video calls with generated PCM and H.264 on macOS."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
NATIVE = ROOT / "apps/mobile/modules/pepper-iroh/rust"
NODE = ROOT / "apps/node"
TEST = ["cargo", "test", "--offline", "--locked", "-j", "2"]


def build(directory, target, name):
    result = subprocess.run(
        TEST + target + ["--no-run", "--message-format=json-render-diagnostics"],
        cwd=directory,
        check=True,
        text=True,
        stdout=subprocess.PIPE,
    )
    artifacts = (json.loads(line) for line in result.stdout.splitlines())
    [worker] = [
        item["executable"]
        for item in artifacts
        if item["reason"] == "compiler-artifact"
        and item["target"]["name"] == name
        and item["executable"]
    ]
    return worker


def build_operator():
    # The ordinary node executable deliberately excludes loopback listeners.
    # Build a test target from the same source and locks without changing the
    # node checkout or enabling test features on an application target.
    target = NODE / "target"
    target.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target) as tmp:
        root = Path(tmp)
        crate = root / "apps/node"
        tests = crate / "tests"
        tests.mkdir(parents=True)
        for path in ["Cargo.toml", "Cargo.lock", "src"]:
            (crate / path).symlink_to(NODE / path)
        (root / "packages").symlink_to(ROOT / "packages")
        (tests / "fixtures").symlink_to(NODE / "tests/fixtures")
        (tests / "operator.rs").symlink_to(ROOT / "tests/calling/operator.rs")
        return build(crate, ["--test", "operator", "--target-dir", str(target)], "operator")


def main():
    if sys.platform != "darwin":
        sys.exit("This native calling fixture runs on macOS.")
    if sys.argv[1:] not in ([], ["--ring"]):
        sys.exit("Usage: run.py [--ring]")
    rings = [
        "calling::ring::sleeping_voice", "calling::ring::stale_rings",
        "calling::ring::sleeping_recovery",
    ]
    selected = rings if sys.argv[1:] else [
        "calling::same_home_voice", "calling::federated_voice",
        "calling::observed::observed_voice", "calling::private::private_voice",
        "calling::private::private_recovery", "calling::video::federated_video",
        "calling::video::voice_upgrade", "calling::video::background_continuation",
        "calling::group::group_voice",
        *rings,
    ]
    worker = build(NATIVE, ["--lib"], "pepper_iroh_native")
    operator = build_operator()
    run = subprocess.run(
        TEST + [
            "--test", "node", "--", "--ignored", "--test-threads=1", "--exact",
            *selected, "--nocapture",
        ],
        cwd=NODE,
        env={**os.environ, "PEPPER_TEST_VOICE_BIN": worker, "PEPPER_TEST_OPERATOR": operator,
             "PEPPER_CALL_HOME": "", "PEPPER_IROH_ADDR": ""},
        text=True,
        stdout=subprocess.PIPE,
    )
    print(run.stdout, end="")
    run.check_returncode()
    if f"test result: ok. {len(selected)} passed;" not in run.stdout:
        sys.exit("All selected calling tests must run.")


if __name__ == "__main__":
    main()
