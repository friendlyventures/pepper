"""Run the isolated native Pepper device ↔ node datagram lab."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[4]
NODE = ROOT / "apps/node"
ROUTING = ROOT / "packages/relay-routing"


def build(root, env):
    # Add a module to a temporary copy so the test transport can name the
    # pinned types of Iroh's custom-transport API. No additional dependencies.
    routing = root / "packages/relay-routing"
    (routing / "src").mkdir(parents=True)
    (routing / "Cargo.toml").symlink_to(ROUTING / "Cargo.toml")
    for source in (ROUTING / "src").iterdir():
        if source.name != "lib.rs":
            (routing / "src" / source.name).symlink_to(source)
    (routing / "src/lib.rs").write_text(
        (ROUTING / "src/lib.rs").read_text() + "\npub mod wire;\n"
    )
    (routing / "src/wire.rs").symlink_to(HERE / "network.rs")

    # Compile the actual device client against our endpoint factory and
    # address book. The node, including federation, retains the normal crate.
    node = root / "apps/node"
    (node / "tests").mkdir(parents=True)
    (node / "wire").mkdir()
    (node / "Cargo.toml").write_text(
        (NODE / "Cargo.toml").read_text().replace(
            'default-run = "pepper-node"', 'autobins = false'
        ) + '\n[lib]\npath = "wire/lib.rs"\n'
    )
    (node / "wire/lib.rs").write_text(
        "pub use pepper_relays::wire::{Relays, endpoint_builder};\npub mod device;\n"
    )
    for path in ("device.rs", "device"):
        (node / "wire" / path).symlink_to(ROUTING / "src" / path)
    for path in ("Cargo.lock", "src", "tests/fixtures"):
        (node / path).symlink_to(NODE / path)
    (node / "tests/wire.rs").symlink_to(HERE / "lab.rs")
    output = subprocess.run(
        ["cargo", "test", "--locked", "--offline", "-j", "2", "--test", "wire",
         "--no-run", "--message-format=json-render-diagnostics"],
        cwd=node, env=env, check=True, text=True, stdout=subprocess.PIPE,
    )
    [binary] = [
        item["executable"] for item in map(json.loads, output.stdout.splitlines())
        if item["reason"] == "compiler-artifact" and item["target"]["name"] == "wire"
        and item["executable"]
    ]
    return binary


def main():
    profiles = ["clean", "slow", "high-latency", "mobile", "burst", "handoff"]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("profiles", metavar="PROFILE", nargs="*", help=", ".join(profiles))
    args = parser.parse_args()
    if set(args.profiles) - set(profiles):
        parser.error("choose from " + ", ".join(profiles))
    env = {k: v for k, v in os.environ.items() if not k.startswith(("PEPPER_", "IROH_"))}
    target = Path(env.get("CARGO_TARGET_DIR", NODE / "target")).resolve()
    target.mkdir(exist_ok=True, parents=True)
    env["CARGO_TARGET_DIR"] = str(target)
    with tempfile.TemporaryDirectory(dir=target) as tmp:
        binary = build(Path(tmp), env)
        for profile in args.profiles or profiles:
            result = subprocess.run(
                [binary, "--exact", "lab::workflow", "--nocapture"],
                env={**env, "WIRE_PROFILE": profile}, cwd=tmp, timeout=120,
                text=True, stdout=subprocess.PIPE,
            )
            lines = [s for s in result.stdout.splitlines() if s.startswith("WIRE ")]
            if result.returncode or len(lines) != 1 or "1 passed;" not in result.stdout:
                raise SystemExit(f"{profile} failed\n{result.stdout}")
            print(json.dumps(json.loads(lines[0][5:])), flush=True)


if __name__ == "__main__":
    main()
