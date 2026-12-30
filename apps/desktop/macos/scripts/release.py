"""Package a universal Release build with signed Sparkle assets and bot guides."""

import base64
import datetime as dt
import fnmatch
import hashlib
import json
import os
import plistlib
import re
import secrets
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import xml.etree.ElementTree as ET
import zipfile
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SITE = "https://updates.peppermessenger.com/macos/"
SPARKLE = ROOT / "macos/Pods/Sparkle/bin"
TEAM = "W2M45J7495"
BUNDLE = "com.friendlyventures.pepper"
COMMUNICATION = "com.apple.developer.usernotifications.communication"
AUDIO_INPUT = "com.apple.security.device.audio-input"
CAMERA = "com.apple.security.device.camera"
APP_GROUPS = "com.apple.security.application-groups"
SHARE_GROUP = f"{TEAM}.{BUNDLE}.share"
PREVIEW_GROUP = f"{TEAM}.{BUNDLE}.preview-key"
PREVIEW_FLAG = "PepperSupportsCommunicationNotifications"
DOMAINS = [kind + ":peppermessenger.com" for kind in ("webcredentials", "applinks")]
NS = "{http://www.andymatuschak.org/xml-namespaces/sparkle}"
DELTA_BASES = 2


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def run(tool, *args, data=None, capture=False):
    # Never put a CalledProcessError (including security's arguments) in CI logs.
    # Only the packaging process needs the release environment.
    env = {k: os.environ[k] for k in ("PATH", "HOME", "USER", "TMPDIR", "LANG", "DEVELOPER_DIR")
           if k in os.environ}
    result = subprocess.run([tool, *args], env=env, input=data, stdout=subprocess.PIPE if capture else None)
    require(result.returncode == 0, f"{Path(tool).name} failed ({result.returncode})")
    return result.stdout


@contextmanager
def signing_identity(tmp):
    keychain = tmp / "release.keychain-db"
    p12 = tmp / "identity.p12"
    password = secrets.token_hex(32)
    p12.write_bytes(base64.b64decode(os.environ["BUILD_CERTIFICATE_BASE64"]))
    run("security", "create-keychain", "-p", password, keychain)
    try:
        run("security", "set-keychain-settings", "-lut", "3600", keychain)
        run("security", "unlock-keychain", "-p", password, keychain)
        run("security", "import", p12, "-P", os.environ["P12_PASSWORD"],
            "-T", "/usr/bin/codesign", "-k", keychain)
        p12.unlink()
        run("security", "set-key-partition-list", "-S", "apple-tool:,apple:", "-k", password,
            keychain, capture=True)
        identities = run("security", "find-identity", "-v", "-p", "codesigning", keychain, capture=True)
        matches = re.findall(rb'([A-F0-9]{40}) "Developer ID Application: .* \(W2M45J7495\)"', identities)
        require(len(matches) == 1, "Expected one valid Friendly Ventures Developer ID Application certificate")
        # Add only this keychain. Deletion removes its entry without undoing concurrent jobs.
        chain = [s.strip().strip('"') for s in run(
            "security", "list-keychains", "-d", "user", capture=True).decode().splitlines()]
        if str(keychain) not in chain:
            run("security", "list-keychains", "-d", "user", "-s", *chain, keychain)
        yield keychain, matches[0].decode()
    finally:
        run("security", "delete-keychain", keychain)


def provision(bundle, tmp, identity, preview=False):
    name = "MAC_PREVIEW_PROVISION_PROFILE" if preview else "MAC_PROVISION_PROFILE"
    profile = bundle / "Contents/embedded.provisionprofile"
    if os.environ.get(name + "_PATH"):
        shutil.copyfile(os.environ[name + "_PATH"], profile)
    else:
        profile.write_bytes(base64.b64decode(os.environ[name + "_BASE64"]))
    meta = plistlib.loads(run("security", "cms", "-D", "-i", profile, capture=True))
    require(meta["ExpirationDate"] > dt.datetime.now(dt.timezone.utc).replace(tzinfo=None),
            f"Expired {name}")
    require(any(hashlib.sha1(cert).hexdigest().upper() == identity for cert in meta["DeveloperCertificates"]),
            f"{name} does not include this Developer ID certificate")
    allowed = meta["Entitlements"]
    app_id = f"{TEAM}.{BUNDLE}"
    groups = [PREVIEW_GROUP]
    required = {
        "com.apple.application-identifier": app_id + (".preview" if preview else ""),
        "com.apple.developer.team-identifier": TEAM,
        "keychain-access-groups": groups,
    }
    if not preview:
        groups.insert(0, app_id)
        required["com.apple.developer.aps-environment"] = "production"
        required["com.apple.developer.associated-domains"] = DOMAINS
        required[COMMUNICATION] = True
    for key, value in required.items():
        grant = allowed.get(key)
        if isinstance(value, list):
            patterns = grant if isinstance(grant, list) else [grant or ""]
            valid = all(any(fnmatch.fnmatchcase(entry, p) for p in patterns) for entry in value)
        else:
            valid = grant == value
        require(valid, f"{name} does not authorize {key}")
    if preview:
        required["com.apple.security.app-sandbox"] = True
    else:
        required[AUDIO_INPUT] = True
        required[CAMERA] = True
        # macOS authorizes a team-prefixed group via the signing identity.
        required[APP_GROUPS] = [SHARE_GROUP]
    entitlements = tmp / (bundle.name + ".entitlements")
    entitlements.write_bytes(plistlib.dumps(required))
    return entitlements


def sign_app(app, preview, share, tmp, keychain, identity):
    main_entitlements = provision(app, tmp, identity)
    preview_entitlements = provision(preview, tmp, identity, preview=True)
    # The capability belongs to the app. Tell the extension which presentation
    # it can use before the extension's Info.plist is sealed by codesign.
    info_path = preview / "Contents/Info.plist"
    info = plistlib.loads(info_path.read_bytes())
    info[PREVIEW_FLAG] = True
    info_path.write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))

    def sign(path, *options):
        run("codesign", "--force", "--options", "runtime", "--timestamp",
            "--keychain", keychain, "--sign", identity, *options, path)

    frameworks = app / "Contents/Frameworks"
    sparkle = frameworks / "Sparkle.framework/Versions/B"
    for helper in ("XPCServices/Downloader.xpc", "XPCServices/Installer.xpc", "Autoupdate", "Updater.app"):
        sign(sparkle / helper, "--preserve-metadata=entitlements")
    for library in sorted(frameworks.iterdir()):
        if library.suffix in (".framework", ".dylib"):
            sign(library)
    sign(preview, "--entitlements", preview_entitlements)
    sign(share, "--entitlements", ROOT / "macos/Share/Share.entitlements")
    sign(app, "--entitlements", main_entitlements)
    run("codesign", "--verify", "--deep", "--strict", app)


def notarize(app, tmp, keychain):
    archive = tmp / "notary.zip"
    run("ditto", "-c", "-k", "--keepParent", app, archive)
    run("xcrun", "notarytool", "store-credentials", "pepper", "--keychain", keychain,
        "--apple-id", os.environ["NOTARIZATION_APPLE_ID"], "--team-id", TEAM,
        "--password", os.environ["NOTARIZATION_PASS"], capture=True)
    credentials = ["--keychain", keychain, "--keychain-profile", "pepper"]
    result = json.loads(run("xcrun", "notarytool", "submit", archive, *credentials,
                            "--output-format", "json", "--wait", capture=True))
    if result["status"] != "Accepted":
        run("xcrun", "notarytool", "log", result["id"], *credentials)
        raise SystemExit("Notarization rejected")
    run("xcrun", "stapler", "staple", app)
    run("xcrun", "stapler", "validate", app)
    run("spctl", "--assess", "--type", "execute", app)


def verify_enclosure(path, enclosure, key):
    require(enclosure is not None and enclosure.get("url") == SITE + path.name,
            f"Incorrect download URL for {path.name}")
    require(path.is_file() and not path.is_symlink() and
            enclosure.get("length") == str(path.stat().st_size), f"Invalid file for {path.name}")
    run(SPARKLE / "sign_update", "--ed-key-file", "-", "--verify", path,
        enclosure.attrib[NS + "edSignature"], data=key)


def restore_archives(directory, build, key):
    # Only signed, same-site archives may enter Sparkle's extraction directory.
    refresh = build is None
    if os.environ.get("PEPPER_MAC_FIRST_RELEASE") == "true":
        require(not refresh, "The initial release must include a new signed build")
        # Only an explicitly requested bootstrap with no existing feed may
        # skip verification of a predecessor. Reject redirects and outages.
        status = run("curl", "-sS", "--max-time", "30", "--max-filesize", "1048576",
                     "-o", os.devnull, "-w", "%{http_code}",
                     SITE + "appcast.xml?first=" + secrets.token_hex(8), capture=True)
        require(status == b"404", "Expected an absent Pepper appcast for the first release")
        return {}
    feed = directory / "appcast.xml" if refresh else directory.parent / "previous.xml"
    run("curl", "-fsS", "--retry", "3", "--max-time", "30", "--max-filesize", "1048576",
        "-o", feed, SITE + "appcast.xml" + ("?refresh=" + secrets.token_hex(8) if refresh else ""))
    run(SPARKLE / "sign_update", "--ed-key-file", "-", "--verify", feed, data=key)
    items = ET.parse(feed).findall("channel/item")
    require(items, "Empty previous appcast")
    archives = {}
    for item in (items if refresh else items[:DELTA_BASES]):
        prior = item.findtext(NS + "version", "")
        version = item.findtext(NS + "shortVersionString", "")
        require(re.fullmatch(r"[1-9]\d*", prior) and (build is None or int(prior) < int(build))
                and re.fullmatch(r"\d+\.\d+\.\d+", version), "Invalid or non-increasing build")
        archive = directory / f"Pepper-{version}-{prior}-universal.zip"
        download_enclosure(archive, item.find("enclosure"), key)
        archives[prior] = archive
        build = prior
    return archives


def download_enclosure(path, enclosure, key):
    run("curl", "-fsS", "--retry", "3", "--max-time", "120", "--max-filesize", "104857600",
        "-o", path, SITE + path.name)
    verify_enclosure(path, enclosure, key)


def refresh_pages():
    # A Pages deployment replaces every file. Reuse the published bytes without
    # extracting archives, generating a new appcast or incrementing the build.
    key = os.environ.pop("MAC_SPARKLE_PRIVATE_KEY").strip().encode()
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dist) as scratch:
        directory = Path(scratch)
        archives = restore_archives(directory, None, key)
        feed = directory / "appcast.xml"
        files = {feed, *archives.values()}
        items = ET.parse(feed).findall("channel/item")
        for item, build in zip(items, archives):
            for enclosure in item.findall(NS + "deltas/enclosure"):
                prior = enclosure.get(NS + "deltaFrom")
                require(prior in archives and int(prior) < int(build), "Unexpected delta source")
                delta = directory / f"Pepper{build}-{prior}.delta"
                download_enclosure(delta, enclosure, key)
                files.add(delta)
        latest = next(iter(archives))
        package_pages(directory, files)
        print(f"Preserved signed Mac build {latest} and {len(files)} public files")


def verify_delta(source, delta, app):
    with tempfile.TemporaryDirectory(dir=app.parent) as work:
        base = Path(work) / "base"
        result = Path(work) / app.name
        run("ditto", "-x", "-k", source, base)
        run(SPARKLE / "BinaryDelta", "apply", base / app.name, result, delta)
        run("/usr/bin/diff", "-qr", "--no-dereference", app, result)
        run("codesign", "--verify", "--deep", "--strict", result)
        run("xcrun", "stapler", "validate", result)


def verify_app_archive(archive):
    # Inspect the actual download independently of the signing inputs.
    with tempfile.TemporaryDirectory(dir=archive.parent.parent) as work:
        run("ditto", "-x", "-k", archive, work)
        app = Path(work) / "Pepper.app"
        run("codesign", "--verify", "--deep", "--strict", app)
        share = app / "Contents/PlugIns/Share.appex"
        preview = app / "Contents/PlugIns/Preview.appex"
        preview_info = plistlib.loads((preview / "Contents/Info.plist").read_bytes())
        require(preview_info.get(PREVIEW_FLAG) is True,
                "Communication notifications disabled in packaged Preview.appex")
        executable = preview / "Contents/MacOS" / preview_info["CFBundleExecutable"]
        for arch in ("arm64", "x86_64"):
            signed = run("codesign", "--display", "--arch", arch, "--entitlements", "-", "--xml",
                         app, capture=True)
            entitlements = plistlib.loads(signed) if signed else {}
            require(entitlements.get(COMMUNICATION) is True,
                    f"Missing communication notifications entitlement in {arch} signature")
            require(entitlements.get(AUDIO_INPUT) is True,
                    f"Missing microphone entitlement in {arch} signature")
            require(entitlements.get(CAMERA) is True,
                    f"Missing camera entitlement in {arch} signature")
            require(entitlements.get(APP_GROUPS) == [SHARE_GROUP],
                    f"Missing saved share inbox in {arch} app signature")
            require(entitlements.get("keychain-access-groups") == [f"{TEAM}.{BUNDLE}", PREVIEW_GROUP],
                    f"Unexpected keychain access groups in {arch} app signature")
            # A native macOS slice signs and notarizes but times out at notification service startup.
            build = run("xcrun", "vtool", "-arch", arch, "-show-build", executable, capture=True)
            require(re.findall(rb"(?m)^\s*platform\s+(\S+)", build) == [b"MACCATALYST"],
                    f"Expected Mac Catalyst in {arch} Preview.appex")
            signed = run("codesign", "--display", "--arch", arch, "--entitlements", "-", "--xml",
                         preview, capture=True)
            require(signed and plistlib.loads(signed) == {
                "com.apple.application-identifier": f"{TEAM}.{BUNDLE}.preview",
                "com.apple.developer.team-identifier": TEAM,
                "keychain-access-groups": [PREVIEW_GROUP],
                "com.apple.security.app-sandbox": True,
            }, f"Unexpected identity, keychain access or sandbox permissions in {arch} Preview.appex")
            signed = run("codesign", "--display", "--arch", arch, "--entitlements", "-", "--xml",
                         share, capture=True)
            require(plistlib.loads(signed) == {"com.apple.security.app-sandbox": True, APP_GROUPS: [SHARE_GROUP]},
                    f"Unexpected permissions in {arch} Share.appex")
        info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
        require(info.get("NSMicrophoneUsageDescription"), "Missing microphone usage description")
        require(info.get("NSCameraUsageDescription"), "Missing camera usage description")
        require(info.get("NSScreenCaptureUsageDescription"), "Missing screen capture usage description")
        require("INSendMessageIntent" in info.get("NSUserActivityTypes", []),
                "Missing INSendMessageIntent in packaged app")
        print("Verified both architectures of the app, Catalyst Preview.appex and sandboxed Share.appex")


def make_site(app, directory, version, build, key, bases):
    archive = directory / f"Pepper-{version}-{build}-universal.zip"
    run("ditto", "-c", "-k", "--keepParent", app, archive)
    verify_app_archive(archive)
    # The runner is persistent. Sparkle caches extracted apps and skipped patches.
    home = directory.parent / "sparkle-home"
    home.mkdir()
    run("env", f"CFFIXED_USER_HOME={home}", SPARKLE / "generate_appcast", "--ed-key-file", "-",
        "--download-url-prefix", SITE, "--maximum-versions", str(DELTA_BASES + 1),
        "--maximum-deltas", str(DELTA_BASES), "--delta-compression", "lzfse", directory, data=key)
    feed = directory / "appcast.xml"
    run(SPARKLE / "sign_update", "--ed-key-file", "-", "--verify", feed, data=key)
    items = ET.parse(feed).findall("channel/item")
    archives = {build: archive, **bases}
    require([item.findtext(NS + "version") for item in items] == list(archives),
            "Generated appcast does not match expected builds")
    for item, path in zip(items, archives.values()):
        verify_enclosure(path, item.find("enclosure"), key)

    files = {feed, *archives.values()}
    missing = set(bases)
    for enclosure in items[0].findall(NS + "deltas/enclosure"):
        prior = enclosure.get(NS + "deltaFrom")
        require(prior in missing, "Unknown or duplicate delta source")
        delta = directory / f"Pepper{build}-{prior}.delta"
        verify_enclosure(delta, enclosure, key)
        require(delta.stat().st_size < archive.stat().st_size, "Delta exceeds full archive size")
        verify_delta(bases[prior], delta, app)
        print(f"Verified delta from {prior}: {delta.stat().st_size} vs {archive.stat().st_size} bytes")
        files.add(delta)
        missing.remove(prior)
    for prior in missing:
        cache = home / "Library/Caches/Sparkle_generate_appcast"
        require((cache / f"Pepper{build}-{prior}.delta..ignore").is_file(),
                f"Sparkle failed to generate a delta from {prior}")
        print(f"Sparkle skipped oversized delta from {prior}, using full download")

    package_pages(directory, files)


def package_bot_guides(directory, files):
    # Never recursively publish an example checkout. It can contain .env files,
    # local credentials, build outputs and virtual environments.
    repo = ROOT.parents[2]
    docs = repo / "docs/bots"
    rendered = os.environ.get("PEPPER_RENDERED_BOT_GUIDES_DIR")
    require(rendered or os.environ.get("GITHUB_ACTIONS") != "true",
            "CI signing requires pre-rendered bot guides")
    version = "bots/v1"

    def add(name, data):
        path = directory / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        files.add(path)

    add("llms.txt", (docs / "llms.txt").read_bytes())
    for topic in ("start", "protocol", "examples", "changes"):
        source = (docs / f"v1/{topic}.md").read_bytes()
        if rendered:
            page = Path(rendered) / f"{topic}.html"
            require(page.is_file() and not page.is_symlink() and page.stat().st_nlink == 1
                    and page.stat().st_size <= 1_000_000,
                    f"Invalid pre-rendered bot guide for {topic}")
            html = page.read_bytes()
        else:
            html = run("node", ROOT / "scripts/bot-guide.mjs", topic, data=source, capture=True)
        add(f"{version}/{topic}.md", source)
        add(f"{version}/{topic}.html", html)
        if topic == "start":
            add("bots/index.html", html)

    sources = (
        "rust/Cargo.toml", "rust/Cargo.lock", "rust/src/main.rs", "rust/src/tests.rs",
        "python/README.md", "python/requirements.txt", "python/bot.py", "python/test_bot.py",
    )
    bundle = directory / version / "trail-guide.zip"
    with zipfile.ZipFile(bundle, "w", compression=zipfile.ZIP_DEFLATED) as sample:
        for name in ("fixtures/exchange.json", "schema.json"):
            data = (docs / "v1" / name).read_bytes()
            json.loads(data)
            add(f"{version}/{name}", data)
            sample.writestr(name, data)
        for name in sources:
            data = (repo / "examples/bots" / name).read_bytes()
            add(f"{version}/examples/{name}", data)
            sample.writestr("examples/" + name, data)
    files.add(bundle)


def package_pages(directory, files):
    # The product site owns enrollment, privacy and verified download links.
    # Never publish another copy of those flows with a desktop update.
    index = directory / "index.html"
    index.write_text("""<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pepper</title>
<p><a href="https://peppermessenger.com/download">Download Pepper</a></p>
<p><a href="https://docs.peppermessenger.com/bots/">Build a bot</a> ·
<a href="https://docs.peppermessenger.com/llms.txt">llms.txt</a></p>
</html>
""", encoding="utf-8")
    files.add(index)
    package_bot_guides(directory, files)
    write_pages_archive(directory, files)
    # Both packaging paths already verified Sparkle signatures. Compare the
    # published bytes on a fresh runner without passing it signing credentials.
    if os.environ.get("GITHUB_OUTPUT"):
        expected = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in files
                    if p.parent == directory and (p == index or p.name == "appcast.xml"
                                                   or p.suffix in (".zip", ".delta"))}
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print("downloads=" + json.dumps(expected), file=output)


def verify_pages(expected):
    require("index.html" in expected and "appcast.xml" in expected
            and any(name.endswith(".zip") for name in expected), "Incomplete Pages verification data")
    for name, digest in expected.items():
        require(re.fullmatch(r"(?:index\.html|appcast\.xml|Pepper[0-9.-]+(?:-universal\.zip|\.delta))", name),
                "Unexpected public file name")
        # Pages edge caches can briefly serve the old index after deployment.
        path = "" if name == "index.html" else name
        for attempt in range(6):
            if attempt:
                time.sleep(10)
            response = subprocess.run(["curl", "-fsS", "--max-time", "90", "--max-filesize", "104857600",
                                       SITE + path + "?verify=" + secrets.token_hex(8)], stdout=subprocess.PIPE)
            if not response.returncode and hashlib.sha256(response.stdout).hexdigest() == digest:
                print("Verified published", name)
                break
        else:
            raise SystemExit(f"Published bytes do not match {name}")


def write_pages_archive(directory, files):
    # Pages can process entries in stream order. Derive the directory tree
    # from the public allowlist, never by recursively adding the staging tree.
    directories = {directory}
    for path in files:
        relative = path.relative_to(directory)
        require(".." not in relative.parts and path.is_file() and path.stat().st_nlink == 1,
                "Expected a regular public file without hard links")
        directories.update(directory / parent for parent in relative.parents)
    require((set(directory.rglob("*")) | {directory}) == (files | directories)
            and all(path.is_dir() for path in directories)
            and not any(path.is_symlink() for path in files | directories),
            "Unexpected files in public download directory")

    def public_entry(info):
        # A Pages-only refresh stages its root in a mode-0700 temporary directory.
        require(info.isdir() or info.isfile(), "Unexpected link or special file in Pages archive")
        info.mode = 0o755 if info.isdir() else 0o644
        return info

    with tarfile.open(directory.parent / "artifact.tar", "w", format=tarfile.USTAR_FORMAT) as pages:
        for path in sorted(directories) + sorted(files):
            pages.add(path, arcname=path.relative_to(directory), recursive=False, filter=public_entry)


def audit_bundle(app, key):
    for path in app.rglob("*"):
        require(path.suffix.lower() not in (".p8", ".p12", ".pem", ".key", ".provisionprofile",
                                           ".mobileprovision", ".map", ".sqlite", ".db", ".env"),
                f"Unexpected private file in unsigned app: {path.name}")
    bundle = (app / "Contents/Resources/main.jsbundle").read_bytes()
    require(bundle, "Missing React Native bundle")
    credentials = [key, b"-----BEGIN PRIVATE KEY-----", b"-----BEGIN EC PRIVATE KEY-----",
                   b"-----BEGIN RSA PRIVATE KEY-----", os.environ["NOTARIZATION_PASS"].encode(),
                   os.environ["BUILD_CERTIFICATE_BASE64"][:96].encode()]
    require(not any(value in bundle for value in credentials if value), "Credential found in JS bundle")


def main():
    source = ROOT / "build/Build/Products/Release/Pepper.app"
    version, build = os.environ["MAC_VERSION"], os.environ["MAC_BUILD"]
    require(re.fullmatch(r"\d+\.\d+\.\d+", version) and re.fullmatch(r"[1-9]\d*", build),
            "Invalid release version or build")
    key = os.environ.pop("MAC_SPARKLE_PRIVATE_KEY").strip().encode()
    public_key = os.environ["MAC_SPARKLE_PUBLIC_KEY"]
    # Verify that the embedded public key matches the dedicated 32-byte Sparkle seed.
    derived = run("node", "-e", """
const {createPrivateKey, createPublicKey} = require('node:crypto');
const seed = Buffer.from(require('node:fs').readFileSync(0, 'utf8'), 'base64');
const key = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
process.stdout.write(createPublicKey(createPrivateKey({key, format:'der', type:'pkcs8'}))
    .export({format:'der', type:'spki'}).subarray(-32).toString('base64'));
""", data=key, capture=True)
    require(derived.decode() == public_key, "Sparkle signing key does not match public key")
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dist) as scratch:
        tmp = Path(scratch)
        site = tmp / "site"
        site.mkdir()
        bases = restore_archives(site, build, key) if os.environ.get("GITHUB_ACTIONS") == "true" else {}
        app = tmp / "Pepper.app"
        run("ditto", source, app)
        preview = app / "Contents/PlugIns/Preview.appex"
        share = app / "Contents/PlugIns/Share.appex"
        for path, identifier in ((app, BUNDLE), (preview, BUNDLE + ".preview"), (share, BUNDLE + ".share")):
            info = plistlib.loads((path / "Contents/Info.plist").read_bytes())
            require(info["CFBundleIdentifier"] == identifier and info["CFBundleVersion"] == build
                    and info["CFBundleShortVersionString"] == version, f"Unexpected build of {path.name}")
            for arch in ("arm64", "x86_64"):
                run("lipo", "-verify_arch", arch, path / "Contents/MacOS" / info["CFBundleExecutable"])
        info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
        require(info["SUPublicEDKey"] == public_key and info["SUFeedURL"] == SITE + "appcast.xml"
                and info["SURequireSignedFeed"] and info["SUVerifyUpdateBeforeExtraction"],
                "Incorrect Sparkle configuration")
        for framework in ("Sparkle", "hermesvm"):
            binary = app / "Contents/Frameworks" / f"{framework}.framework" / framework
            for arch in ("arm64", "x86_64"):
                run("lipo", "-verify_arch", arch, binary)
        audit_bundle(app, key)
        with signing_identity(tmp) as (keychain, identity):
            sign_app(app, preview, share, tmp, keychain, identity)
            notarize(app, tmp, keychain)
        make_site(app, site, version, build, key, bases)
        if (dist / "site").exists():
            shutil.rmtree(dist / "site")
        site.rename(dist / "site")
        (tmp / "artifact.tar").replace(dist / "artifact.tar")
        print(f"Verified {version} ({build}) in {dist / 'site'}")


if __name__ == "__main__":
    if sys.argv[1:] == ["--pages-only"]:
        refresh_pages()
    elif sys.argv[1:] == ["--verify-pages"]:
        verify_pages(json.loads(os.environ["DOWNLOADS"]))
    else:
        require(len(sys.argv) == 1, "Expected no options, --pages-only or --verify-pages")
        main()
