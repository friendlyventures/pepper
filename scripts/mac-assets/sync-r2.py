#!/usr/bin/env python3
"""Stage a verified Mac release artifact in private R2, with appcast last.

The one-time Pages migration uses authenticated Wrangler. Later publishes use
bucket-scoped S3 credentials and require the trusted release.py artifact.
"""

import argparse
import base64
import binascii
import hashlib
import json
import os
import re
import subprocess
import tarfile
import tempfile
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path, PurePosixPath


PAGES = "https://friendlyventures.github.io/pepper/"
BUCKET = "pepper-assets"
VERIFY_HEADERS = {"User-Agent": "Pepper-asset-verifier/1", "Accept": "*/*"}
MAC_FILE = re.compile(r"(?:index\.html|appcast\.xml|Pepper[0-9.-]+(?:-universal\.zip|\.delta))\Z")
GUIDES = {
    "llms.txt",
    "bots/index.html",
    *(f"bots/v1/{topic}.{suffix}" for topic in ("start", "protocol", "examples", "changes")
      for suffix in ("html", "md")),
    "bots/v1/schema.json", "bots/v1/fixtures/exchange.json", "bots/v1/trail-guide.zip",
    "bots/v1/examples/python/README.md", "bots/v1/examples/python/requirements.txt",
    "bots/v1/examples/python/bot.py", "bots/v1/examples/python/test_bot.py",
    "bots/v1/examples/rust/Cargo.toml", "bots/v1/examples/rust/Cargo.lock",
    "bots/v1/examples/rust/src/main.rs", "bots/v1/examples/rust/src/tests.rs",
}
REQUIRED = GUIDES | {"index.html", "appcast.xml"}
SPARKLE = "{http://www.andymatuschak.org/xml-namespaces/sparkle}"
UPDATE_ORIGIN = "https://updates.peppermessenger.com/macos/"
MIME_BY_SUFFIX = {
    ".html": "text/html; charset=utf-8",
    ".xml": "application/xml",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".zip": "application/x-zip-compressed",
    ".delta": "application/octet-stream",
    ".py": "application/octet-stream",
    ".lock": "application/octet-stream",
    ".toml": "application/toml",
    ".rs": "application/rls-services+xml",
}


def reviewed_content_type(name: str) -> str:
    suffix = PurePosixPath(name).suffix.lower()
    if suffix not in MIME_BY_SUFFIX:
        raise ValueError(f"Unreviewed Content-Type for {name}")
    return MIME_BY_SUFFIX[suffix]


def checked_name(raw: str) -> str:
    name = raw.removeprefix("./").rstrip("/")
    path = PurePosixPath(name)
    if not name or name == ".":
        return ""
    if path.is_absolute() or ".." in path.parts or "\\" in name:
        raise ValueError(f"Unsafe artifact path: {raw}")
    return name


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def extract(artifact: Path, directory: Path) -> dict[str, Path]:
    files = {}
    total = 0
    with tarfile.open(artifact, "r:") as archive:
        for member in archive:
            name = checked_name(member.name)
            if member.isdir():
                continue
            if not member.isfile() or not name or (name not in GUIDES and not MAC_FILE.fullmatch(name)):
                raise ValueError(f"Unexpected artifact member: {member.name}")
            if name in files or member.size < 0 or member.size > 120_000_000:
                raise ValueError(f"Duplicate or oversized artifact member: {name}")
            total += member.size
            if total > 500_000_000:
                raise ValueError("Artifact exceeds the reviewed size limit")
            target = directory / name
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.extractfile(member) as source, target.open("wb") as output:
                while block := source.read(1024 * 1024):
                    output.write(block)
            files[name] = target
    missing = REQUIRED - files.keys()
    if missing or not any(name.endswith("-universal.zip") for name in files):
        raise ValueError(f"Incomplete Pages artifact: {', '.join(sorted(missing))}")
    return files


def feed_version(feed: Path) -> int:
    data = feed.read_bytes()
    if len(data) > 1_048_576 or b"<!DOCTYPE" in data or b"<!-- sparkle-signatures:" not in data:
        raise ValueError("Unreviewed or unsigned-looking Sparkle appcast")
    root = ET.fromstring(data)
    items = root.findall("channel/item")
    if not items:
        raise ValueError("Empty Sparkle appcast")
    builds = [item.findtext(SPARKLE + "version", "") for item in items]
    if any(not re.fullmatch(r"[1-9]\d*", value) for value in builds):
        raise ValueError("Invalid Sparkle build version")
    numbers = list(map(int, builds))
    if numbers != sorted(set(numbers), reverse=True):
        raise ValueError("Sparkle builds are not strictly newest first")
    return numbers[0]


def validate_enclosures(files: dict[str, Path]) -> int:
    version = feed_version(files["appcast.xml"])
    root = ET.parse(files["appcast.xml"]).getroot()
    referenced = set()
    for item in root.findall("channel/item"):
        enclosures = item.findall("enclosure") + item.findall(SPARKLE + "deltas/enclosure")
        if not item.findall("enclosure"):
            raise ValueError("Sparkle item lacks an archive")
        for enclosure in enclosures:
            url = enclosure.get("url", "")
            name = url.removeprefix(UPDATE_ORIGIN)
            if (not url.startswith(UPDATE_ORIGIN) or not MAC_FILE.fullmatch(name) or
                    name in ("appcast.xml", "index.html") or name in referenced):
                raise ValueError(f"Unexpected Sparkle enclosure: {url}")
            path = files.get(name)
            if path is None or enclosure.get("length") != str(path.stat().st_size):
                raise ValueError(f"Missing or mismatched Sparkle enclosure: {name}")
            signature = enclosure.get(SPARKLE + "edSignature", "")
            try:
                if len(base64.b64decode(signature, validate=True)) != 64:
                    raise ValueError()
            except (ValueError, binascii.Error):
                raise ValueError(f"Missing Sparkle enclosure signature: {name}") from None
            referenced.add(name)
    packaged = {name for name in files if name.endswith(("-universal.zip", ".delta"))}
    if referenced != packaged:
        raise ValueError("Sparkle feed does not reference every packaged update")
    return version


def compare_pages(name: str, local: Path) -> str:
    # A cache buster prevents an edge from returning the prior Pages version.
    url = PAGES + name + "?verify=" + os.urandom(8).hex()
    request = urllib.request.Request(url, headers=VERIFY_HEADERS)
    remote_hash = hashlib.sha256()
    with urllib.request.urlopen(request, timeout=120) as response:
        if response.status != 200 or response.geturl() != url:
            raise ValueError(f"Pages redirected or failed for {name}")
        content_type = response.headers.get("content-type")
        if not content_type:
            raise ValueError(f"Missing Pages Content-Type for {name}")
        for block in iter(lambda: response.read(1024 * 1024), b""):
            remote_hash.update(block)
    if remote_hash.hexdigest() != sha256(local):
        raise ValueError(f"Pages bytes differ from signed artifact: {name}")
    return content_type


def wrangler(*args: str) -> None:
    result = subprocess.run(["wrangler", "r2", "object", *args],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if result.returncode:
        raise RuntimeError(f"R2 command failed (exit {result.returncode})")


def s3_client():
    # Object-scoped R2 keys authenticate through S3 SigV4, not the Cloudflare
    # REST API used by Wrangler. Never fall back to ambient AWS credentials.
    account = os.environ.get("PEPPER_ASSETS_R2_ACCOUNT_ID", "")
    access = os.environ.get("PEPPER_ASSETS_R2_ACCESS_KEY_ID", "")
    secret = os.environ.get("PEPPER_ASSETS_R2_SECRET_ACCESS_KEY", "")
    if not re.fullmatch(r"[0-9a-f]{32}", account) or not access or not secret:
        raise ValueError("Missing Pepper assets R2 S3 account or bucket-scoped credentials")
    import boto3
    from botocore.config import Config

    return boto3.client("s3", endpoint_url=f"https://{account}.r2.cloudflarestorage.com",
                        aws_access_key_id=access, aws_secret_access_key=secret,
                        region_name="auto", config=Config(signature_version="s3v4",
                                                           s3={"addressing_style": "path"}))


def checked_key(name: str) -> str:
    if name not in GUIDES and not MAC_FILE.fullmatch(name):
        raise ValueError(f"Unreviewed R2 object key: {name}")
    return name


def read_back_s3(client, name: str, local: Path, content_type: str) -> None:
    response = client.get_object(Bucket=BUCKET, Key=checked_key(name))
    body = response["Body"]
    digest = hashlib.sha256()
    try:
        for block in body.iter_chunks(chunk_size=1024 * 1024):
            digest.update(block)
    finally:
        body.close()
    if (response.get("ContentType") != content_type or
            response.get("ContentLength") != local.stat().st_size or
            digest.hexdigest() != sha256(local)):
        raise ValueError(f"R2 S3 bytes or MIME differ from signed artifact: {name}")


def stage_s3(client, name: str, local: Path, content_type: str) -> None:
    with local.open("rb") as source:
        client.put_object(Bucket=BUCKET, Key=checked_key(name), Body=source,
                          ContentLength=local.stat().st_size, ContentType=content_type)
    read_back_s3(client, name, local, content_type)


def stage(name: str, local: Path, content_type: str, check: Path) -> None:
    key = f"{BUCKET}/{name}"
    wrangler("put", key, "--remote", "--file", str(local), "--content-type", content_type)
    read_back(name, local, check)


def read_back(name: str, local: Path, check: Path) -> None:
    wrangler("get", f"{BUCKET}/{name}", "--remote", "--file", str(check))
    if sha256(check) != sha256(local):
        raise ValueError(f"R2 bytes differ from signed artifact: {name}")
    check.unlink()


def check_current_feed_s3(client, new_feed: Path, directory: Path, new_version: int) -> None:
    response = client.get_object(Bucket=BUCKET, Key="appcast.xml")
    body = response["Body"]
    try:
        current_bytes = body.read(1_048_577)
    finally:
        body.close()
    current = directory / "current-appcast.xml"
    current.write_bytes(current_bytes)
    prior_version = feed_version(current)
    if new_version < prior_version or (new_version == prior_version and sha256(new_feed) != sha256(current)):
        raise ValueError("Signed artifact would roll back or replace the current Sparkle build")


def staging_path(name: str) -> str:
    prefix = "docs" if name in GUIDES else "updates/macos"
    return f"/{prefix}/{name}"


def route_url(name: str, staging_url: str | None = None) -> str:
    if staging_url:
        return staging_url.rstrip("/") + staging_path(name)
    return ("https://docs.peppermessenger.com/" + name if name in GUIDES
            else UPDATE_ORIGIN + name)


def verify_route(name: str, local: Path, content_type: str,
                 staging_url: str | None = None) -> None:
    url = route_url(name, staging_url)
    digest = hashlib.sha256()
    with urllib.request.urlopen(urllib.request.Request(url, headers=VERIFY_HEADERS), timeout=120) as response:
        if response.status != 200 or response.geturl() != url:
            raise ValueError(f"Staging redirected or failed: {name}")
        if response.headers.get("content-type") != content_type:
            raise ValueError(f"Staging Content-Type differs: {name}")
        length = response.headers.get("content-length")
        if length is not None and int(length) != local.stat().st_size:
            raise ValueError(f"Staging length differs: {name}")
        for block in iter(lambda: response.read(1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != sha256(local):
        raise ValueError(f"Staging bytes differ from signed artifact: {name}")
    with urllib.request.urlopen(urllib.request.Request(url, method="HEAD", headers=VERIFY_HEADERS), timeout=30) as head:
        length = head.headers.get("content-length")
        if (head.status != 200 or head.geturl() != url or
                head.headers.get("content-type") != content_type or
                (length is not None and int(length) != local.stat().st_size)):
            raise ValueError(f"Staging HEAD differs: {name}")


def verify_route_ranges(name: str, local: Path, staging_url: str | None = None) -> None:
    url = route_url(name, staging_url)
    with local.open("rb") as source:
        first = source.read(3)
    with urllib.request.urlopen(urllib.request.Request(url, headers={
            **VERIFY_HEADERS, "Range": "bytes=0-2"}), timeout=30) as response:
        if (response.status != 206 or response.geturl() != url or response.read() != first or
                response.headers.get("content-range") != f"bytes 0-2/{local.stat().st_size}"):
            raise ValueError(f"Staging partial content differs: {name}")
    try:
        urllib.request.urlopen(urllib.request.Request(url, headers={
            **VERIFY_HEADERS, "Range": f"bytes={local.stat().st_size}-"}), timeout=30)
    except urllib.error.HTTPError as error:
        if (error.code != 416 or error.geturl() != url or
                error.headers.get("content-range") != f"bytes */{local.stat().st_size}"):
            raise ValueError(f"Staging unsatisfiable range differs: {name}") from error
    else:
        raise ValueError(f"Staging accepted an unsatisfiable range: {name}")


def sync_assets(files: dict[str, Path], directory: Path, *, publish: bool = False,
                verify_r2: bool = False, staging_url: str | None = None,
                signed_artifact: bool = False, verify_production: bool = False) -> dict:
    manifest = {}
    names = sorted(files)
    # No R2 writes until the complete Pages artifact has been compared.
    for name in names:
        path = files[name]
        content_type = reviewed_content_type(name) if signed_artifact else compare_pages(name, path)
        manifest[name] = {"sha256": sha256(path), "size": path.stat().st_size,
                          "content_type": content_type}
        origin = "Validated signed artifact" if signed_artifact else "Compared Pages"
        print(f"{origin} {name} ({manifest[name]['size']} bytes)")
    client = s3_client() if signed_artifact and (publish or verify_r2) else None
    if publish:
        if signed_artifact:
            check_current_feed_s3(client, files["appcast.xml"], directory,
                                  feed_version(files["appcast.xml"]))
        # The signed appcast is the release pointer. Publish it only after all
        # referenced archives, deltas and bot guides are present and verified.
        for name in [item for item in names if item != "appcast.xml"] + ["appcast.xml"]:
            if signed_artifact:
                stage_s3(client, name, files[name], manifest[name]["content_type"])
            else:
                stage(name, files[name], manifest[name]["content_type"], directory / "read-back")
            print(f"Staged R2 {name}")
    if verify_r2:
        for name in names:
            if signed_artifact:
                read_back_s3(client, name, files[name], manifest[name]["content_type"])
            else:
                read_back(name, files[name], directory / "read-back")
    if staging_url:
        for name in names:
            verify_route(name, files[name], manifest[name]["content_type"], staging_url)
        latest_zip = sorted(name for name in files if name.endswith("-universal.zip"))[-1]
        for name in ("appcast.xml", latest_zip):
            verify_route_ranges(name, files[name], staging_url)
    if verify_production:
        for name in names:
            verify_route(name, files[name], manifest[name]["content_type"])
        latest_zip = sorted(name for name in files if name.endswith("-universal.zip"))[-1]
        for name in ("appcast.xml", latest_zip):
            verify_route_ranges(name, files[name])
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("artifact", type=Path, help="Trusted Mac release artifact.tar")
    parser.add_argument("--stage", action="store_true", help="Upload and read back every object")
    parser.add_argument("--verify-r2", action="store_true", help="Read back without uploading")
    parser.add_argument("--manifest", type=Path, help="Write reviewed file digests and MIME types")
    parser.add_argument("--staging-url", help="Compare actual temporary Worker GET/HEAD/Range responses")
    parser.add_argument("--verify-production", action="store_true",
                        help="Compare live update and docs Worker GET/HEAD/Range responses")
    # This is a structural backup to release.py's cryptographic verification,
    # never an alternate signature check for an arbitrary caller's tarball.
    parser.add_argument("--signed-artifact", action="store_true",
                        help="Use only release.py's verified Mac artifact after Pages is retired")
    args = parser.parse_args()
    if args.stage and args.verify_r2:
        parser.error("Choose --stage or --verify-r2")
    with tempfile.TemporaryDirectory(prefix="pepper-assets-") as temp:
        directory = Path(temp)
        files = extract(args.artifact, directory)
        validate_enclosures(files)
        manifest = sync_assets(files, directory, publish=args.stage,
                               verify_r2=args.verify_r2, staging_url=args.staging_url,
                               signed_artifact=args.signed_artifact,
                               verify_production=args.verify_production)
        if args.manifest:
            args.manifest.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
        print(f"Verified {len(files)} exact public assets; R2 mode remains a separate deployment")


if __name__ == "__main__":
    main()
