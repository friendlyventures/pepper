#!/usr/bin/env python3
"""Opt-in network tests against disposable Iroh peers. Never uses real credentials.

Build apps/node --example bot_interop and examples/bots/rust using the same
CARGO_TARGET_DIR. Run with the Python example's virtualenv from the repo root.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager

east = "https://use1-1.relay.n0.iroh.link./"
west = "https://usw1-1.relay.n0.iroh.link./"
custom = "https://euc1-1.relay.n0.iroh.link./"
unreachable = "https://127.0.0.1:1/"
debug = Path(os.environ["CARGO_TARGET_DIR"]).resolve() / "debug"
programs = {
    "python": [sys.executable, "examples/bots/python/bot.py"],
    "rust": [str(debug / "basket-chat")],
}
spec = json.loads(Path("docs/bots/v1/fixtures/exchange.json").read_text())
sessions = {s["name"]: s["sessions"] for s in spec["scenarios"]}
destinations = {s["name"]: s["destinationId"] for s in spec["scenarios"] if "destinationId" in s}
token = sessions["dm"][0][0]["client"]["token"]


@contextmanager
def process(*args, **kwargs):
    with subprocess.Popen(*args, **kwargs) as proc:
        try:
            yield proc
        finally:
            if proc.poll() is None:
                proc.kill()


def config(node, relays):
    env = {"PEPPER_BOT_TOKEN": token, "PEPPER_NODE_ID": node}
    if relays is not None:
        env["PEPPER_RELAY_URLS"] = relays
    return env


def verify(language, route, remote, relays, cases):
    desc = f"{language} {route} {remote} via {relays or 'defaults'} {cases}"
    with process([debug / "examples/bot_interop", remote, route],
                 text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as server:
        data = [session for case in cases for session in sessions[case]]
        server.stdin.write(json.dumps(data))
        server.stdin.close()
        node = server.stdout.readline().strip()
        if not node:
            raise RuntimeError(f"Failed to bind test peer for {desc}")
        command = programs[language]
        env = config(node, relays)
        if len(cases) == 1 and cases[0] in destinations:
            command = [*command, "--post"]
            env["PEPPER_DESTINATION_ID"] = destinations[cases[0]]
        with process(command, env=env) as client:
            if server.wait(timeout=160):
                raise RuntimeError(f"Failed exchange for {desc}")
            if route == "isolated" and client.poll() is not None:
                raise RuntimeError(f"Client stopped retrying for {desc}")
            if cases == ["lost-post"] and client.wait(timeout=8) != 0:
                raise RuntimeError(f"Expected matched post receipt for {desc}")
            if cases and cases[-1] in ("removed", "revoked", "revoked-destination"):
                if client.wait(timeout=8) == 0:
                    raise RuntimeError(f"Expected rejection for {desc}")
        print("PASS", desc, flush=True)


def verify_posts(language):
    verify(language, "relay", east, None, ["lost-post"])
    verify(language, "relay", east, None, ["revoked-destination"])


def run(language):
    for value in ["", " ", ",", east + ",", "http://example.org/",
                  "https://a@b.test/", "https://example.org/?secret", west + "#x"]:
        client = subprocess.run(programs[language], stderr=subprocess.PIPE,
                                timeout=5, env=config("c2ac44bde81feb47e5a5f5656ecbea765bdeb3d5c493b4bd02bcb94c5ada24ba", value))
        if not client.returncode or token.encode() in client.stderr:
            raise RuntimeError("Invalid relay accepted or token leaked")
    print("PASS", language, "invalid overrides", flush=True)
    verify_posts(language)
    verify(language, "direct", east, None, ["dm"])
    verify(language, "relay", west, None, ["mention"])
    verify(language, "relay", custom, custom, ["lost-reply", "lost-ack", "removed"])
    verify(language, "relay", west, unreachable + "," + west, ["busy", "dm", "revoked"])
    verify(language, "isolated", east, unreachable, [])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--language", choices=list(programs))
    parser.add_argument("--posts-only", action="store_true")
    options = parser.parse_args()
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(verify_posts if options.posts_only else run,
                      [options.language] if options.language else programs))
