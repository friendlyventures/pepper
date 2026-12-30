"""Stage or independently verify Pepper's signed Linux beta repository."""

import argparse
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime, parsedate_to_datetime
import gzip
import hashlib
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


SUITE = Path("dists/beta")
KEY = "pepper-archive-keyring.gpg"
SUMS = "SHA256SUMS"
VERSION = r"1\.(?:[13579]|[1-9][0-9]*[13579])\.(?:0|[1-9][0-9]*)"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def digest(file):
    require(file.is_file() and not file.is_symlink() and file.stat().st_size, f"Invalid file: {file}")
    with file.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def authenticate(key, signature, *files):
    # No signing tools, private key or operator trust database required.
    with tempfile.TemporaryDirectory() as home:
        return subprocess.check_output([
            "gpgv", "--homedir", home, "--keyring", key.resolve(), "--output", "-", signature, *files
        ])


def previous_packages(directory, key, version):
    # Keep one previous pool generation for machines with cached package lists.
    # Only read names matching our package grammar from a signed release.
    checksums = directory / SUMS
    authenticate(key, directory / f"{SUMS}.asc", checksums)
    entries = {}
    for line in checksums.read_text().splitlines():
        match = re.fullmatch(rf"([a-f0-9]{{64}})  pepper_({VERSION})_(amd64|arm64)\.deb", line)
        if not match:
            continue
        sha, old, arch = match.groups()
        require(tuple(map(int, old.split("."))) < tuple(map(int, version.split("."))),
                "Previous package must be older than the candidate")
        item = directory / f"pepper_{old}_{arch}.deb"
        require(arch not in entries and digest(item) == sha, "Wrong previous release")
        entries[arch] = item
    require(entries, "Missing signed previous packages")
    return entries


def package_index(deb, version, arch, sha):
    # dpkg-deb reads the control document without installing or executing the package.
    control = subprocess.check_output(["dpkg-deb", "--field", deb]).decode().rstrip()
    require("\n\n" not in control, "Unexpected package control paragraph")
    for field, value in (("Package", "pepper-messenger"), ("Version", version), ("Architecture", arch)):
        actual = re.findall(rf"^{field}:[ \t]*(.*)$", control, re.I | re.M)
        require(actual == [value], f"Unexpected {field} in {deb.name}")
    require(not re.search(r"^(Filename|Size|SHA\d+|MD5sum):", control, re.I | re.M),
            "Package cannot supply repository fields")
    return (f"{control}\nFilename: pool/main/p/pepper-messenger/{deb.name}\n"
            f"Size: {deb.stat().st_size}\nSHA256: {sha}\n\n").encode()


def generate(args, date, pages):
    artifacts = args.artifacts
    version = args.version
    require(re.fullmatch(VERSION, version), "Expected an odd-minor 1.x beta")
    key = args.keyring
    require(digest(key) == args.key_sha256, "Unexpected archive key digest")
    shutil.copyfile(key, pages / KEY)

    archs = [a for a in ("amd64", "arm64") if (artifacts / f"pepper_{version}_{a}.deb").exists()]
    require(archs, "No Pepper packages")
    sums = []
    indexes = []
    pool = pages / "pool/main/p/pepper-messenger"
    pool.mkdir(parents=True)
    if args.previous:
        for arch, deb in previous_packages(args.previous, key, version).items():
            require(arch in archs, "Candidate dropped an architecture")
            shutil.copyfile(deb, pool / deb.name)

    for arch in archs:
        deb = artifacts / f"pepper_{version}_{arch}.deb"
        image = artifacts / f"Pepper-{version}-{arch}.AppImage"
        sha = digest(deb)
        sums.extend([f"{sha}  {deb.name}", f"{digest(image)}  {image.name}"])
        shutil.copyfile(deb, pool / deb.name)
        data = package_index(deb, version, arch, sha)
        path = Path(f"main/binary-{arch}")
        directory = pages / SUITE / path
        by_hash = directory / "by-hash/SHA256"
        by_hash.mkdir(parents=True)
        for name, blob in (("Packages", data), ("Packages.gz", gzip.compress(data, mtime=0))):
            checksum = hashlib.sha256(blob).hexdigest()
            (directory / name).write_bytes(blob)
            (by_hash / checksum).write_bytes(blob)
            indexes.append(f" {checksum} {len(blob)} {path / name}")

    actual = {p.name for p in artifacts.iterdir() if p.suffix in (".deb", ".AppImage")}
    require(actual == {line.split("  ")[1] for line in sums}, "Unexpected release files")
    (pages / SUMS).write_text("\n".join(sorted(sums)) + "\n")
    expiry = date + timedelta(days=90)
    (pages / SUITE / "Release").write_text("\n".join([
        "Origin: Pepper", "Label: Pepper", "Suite: beta", "Codename: beta",
        "Date: " + format_datetime(date, usegmt=True),
        "Valid-Until: " + format_datetime(expiry, usegmt=True),
        "Architectures: " + " ".join(archs), "Components: main",
        "Acquire-By-Hash: yes", "SHA256:", *indexes, "",
    ]))


def inventory(directory):
    files = {}
    for entry in directory.rglob("*"):
        require(not entry.is_symlink(), "Pages must not contain symlinks")
        if not entry.is_dir():
            files[entry.relative_to(directory)] = digest(entry)
    return files


def verify(args, now):
    pages = args.pages
    files = inventory(pages)
    key = pages / KEY
    require(files.get(Path(KEY)) == args.key_sha256, "Unexpected published key")
    release = pages / SUITE / "Release"
    for target in (Path(SUMS), SUITE / "Release"):
        ext = ".asc" if target == Path(SUMS) else ".gpg"
        signature = target.with_suffix(ext)
        authenticate(key, pages / signature, pages / target)
        del files[signature]
    inline = SUITE / "InRelease"
    # Older gpgv includes the separator LF before the cleartext signature.
    signed = authenticate(key, pages / inline)
    expected = release.read_bytes()
    require(signed in (expected, expected + b"\n"), "Mismatched InRelease")
    del files[inline]

    date = parsedate_to_datetime(re.search(rb"^Date: (.+)$", release.read_bytes(), re.M)[1].decode())
    require(now - timedelta(days=90) < date <= now + timedelta(seconds=10), "Invalid release time")
    with tempfile.TemporaryDirectory() as temp:
        generate(args, date, Path(temp))
        require(inventory(Path(temp)) == files, "Published bytes differ from the reviewed release")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["prepare", "verify"])
    parser.add_argument("--version", required=True)
    parser.add_argument("--artifacts", required=True, type=Path)
    parser.add_argument("--pages", required=True, type=Path)
    parser.add_argument("--keyring", required=True, type=Path)
    parser.add_argument("--key-sha256", required=True)
    parser.add_argument("--previous", type=Path)
    args = parser.parse_args()
    now = datetime.now(timezone.utc)
    if args.command == "prepare":
        args.pages.mkdir()
        generate(args, now, args.pages)
    else:
        verify(args, now)
    print(f"Pepper Linux beta {args.version} {args.command} succeeded")


if __name__ == "__main__":
    main()
