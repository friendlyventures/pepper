#!/usr/bin/env python3
"""Keep Node image inputs in its build context and CI path filters."""

import json
from pathlib import Path
import re
import shlex
import subprocess
import sys


rules_path = Path(sys.argv[1] if len(sys.argv) > 1 else "Dockerfile.dockerignore")
rules = rules_path.read_text().splitlines()
allowed = set()
for rule in rules:
    if rule.startswith("!") and not rule.startswith("!#"):
        allowed.update(str(path) for path in Path(".").glob(rule[1:]))

tracked = subprocess.check_output(
    ["git", "ls-files", "apps/node/src"], text=True
).splitlines()
missing = [path for path in tracked if path.endswith(".rs") and path not in allowed]
if missing:
    print("Node Rust files omitted from Docker build context:", file=sys.stderr)
    print("\n".join(missing), file=sys.stderr)
    sys.exit(1)
print("All Node Rust modules are included in the Docker build context")


def copy_sources(dockerfile: str | None = None) -> set[str]:
    # Reject a different continuation character rather than silently missing
    # an input. Internal stage COPYs have no repository source to watch.
    dockerfile = dockerfile if dockerfile is not None else Path("Dockerfile").read_text()
    dockerfile = dockerfile.replace("\r\n", "\n")
    if re.search(r"(?im)^\s*#\s*escape\s*=", dockerfile):
        raise ValueError("Dockerfile escape directive needs guard support")
    dockerfile = dockerfile.replace("\\\n", " ")
    sources = {"Dockerfile", "Dockerfile.dockerignore"}
    for raw in dockerfile.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        instruction = re.match(r"(?i)^(COPY|ADD)\s+(.+)$", line)
        if not instruction:
            continue
        payload = instruction.group(2)
        if payload.startswith("["):
            fields = json.loads(payload)
            if not isinstance(fields, list) or not all(isinstance(s, str) for s in fields):
                raise ValueError("invalid Dockerfile COPY/ADD array")
        else:
            fields = shlex.split(payload)
        if any(field.startswith("--from=") for field in fields):
            continue
        fields = list(fields)
        while fields and fields[0].startswith("--"):
            fields.pop(0)
        if len(fields) < 2:
            raise ValueError("invalid Dockerfile COPY/ADD")
        sources.update(fields[:-1])
    return sources


def event_paths(event: str) -> set[str]:
    # Parse only the small, fixed shape of this workflow. Unknown syntax
    # fails closed instead of silently removing a build input from CI.
    lines = Path(".github/workflows/node-docker-context.yml").read_text().splitlines()
    active = False
    in_paths = False
    paths = set()
    for line in lines:
        if line.startswith("  ") and not line.startswith("    ") and line.endswith(":"):
            active = line == f"  {event}:"
            in_paths = False
        elif active and line == "    paths:":
            in_paths = True
        elif in_paths and line.startswith("      - "):
            paths.add(json.loads(line[8:]))
        elif in_paths and line.strip() and not line.startswith("      "):
            in_paths = False
    if not paths:
        raise ValueError(f"missing {event} path filters")
    return paths


def covered(source: str, patterns: set[str]) -> bool:
    return any(
        source == pattern or (
            pattern.endswith("/**")
            and (source == pattern[:-3] or source.startswith(pattern[:-2]))
        )
        for pattern in patterns
    )


inputs = copy_sources()
for event in ("pull_request", "push"):
    missing = sorted(source for source in inputs if not covered(source, event_paths(event)))
    if missing:
        print(f"Node image inputs missing from {event} trigger: {', '.join(missing)}", file=sys.stderr)
        sys.exit(1)
print("All Node Dockerfile inputs trigger the image build on PRs and main")
