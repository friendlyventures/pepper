"""Exercise the public asset boundary without publishing or touching signing keys."""
import hashlib
import io
import json
import os
import re
import tarfile
import tempfile
import unittest
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from subprocess import CompletedProcess
from unittest.mock import patch
from urllib.parse import urldefrag, urljoin

from release import SITE, package_bot_guides, package_pages, restore_archives, verify_pages, write_pages_archive


class GuideLinks(HTMLParser):
    def __init__(self, url, body):
        super().__init__()
        self.url = url
        self.links = []
        self.markdown = None
        self.ids = set()
        self.feed(body)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if "id" in attrs:
            self.ids.add(attrs["id"])
        if tag == "a" and "href" in attrs:
            self.links.append(urljoin(self.url, attrs["href"]))
        if tag == "link" and attrs.get("rel") == "alternate" and attrs.get("type") == "text/markdown":
            self.markdown = urljoin(self.url, attrs["href"])


class BotGuideTests(unittest.TestCase):
    def test_hosted_signer_uses_pre_rendered_guides_without_running_public_renderer(self):
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            guides = root / "guides"
            guides.mkdir()
            site = root / "site"
            site.mkdir()
            for topic in ("start", "protocol", "examples", "changes"):
                (guides / f"{topic}.html").write_text(f"<h1>{topic}</h1>")
            with patch.dict(os.environ, {"PEPPER_RENDERED_BOT_GUIDES_DIR": str(guides)}), \
                    patch("release.run", side_effect=AssertionError("renderer must not run")):
                package_bot_guides(site, set())
                self.assertEqual((site / "bots/v1/start.html").read_text(), "<h1>start</h1>")
                (guides / "changes.html").unlink()
                (guides / "changes.html").symlink_to(guides / "start.html")
                with self.assertRaisesRegex(SystemExit, "Invalid pre-rendered bot guide"):
                    package_bot_guides(site, set())

    def test_ci_signer_rejects_missing_pre_rendered_guides(self):
        with tempfile.TemporaryDirectory() as scratch:
            with patch.dict(os.environ, {"GITHUB_ACTIONS": "true"}, clear=True), \
                    patch("release.run", side_effect=AssertionError("renderer must not run")):
                with self.assertRaisesRegex(SystemExit, "CI signing requires pre-rendered bot guides"):
                    package_bot_guides(Path(scratch), set())

    def test_documented_frames_match_schema(self):
        try:
            from jsonschema import Draft202012Validator
        except ImportError:
            self.skipTest("Optional JSON Schema 2020-12 validator unavailable")

        docs = Path(__file__).resolve().parents[4] / "docs/bots/v1"
        validator = Draft202012Validator(json.loads((docs / "schema.json").read_text()))
        reference = (docs / "protocol.md").read_text()
        frames = []
        for language, block in re.findall(r"^```(jsonl?)\n(.*?)^```", reference, re.M | re.S):
            for line in block.splitlines() if language == "jsonl" else [block]:
                frame = json.loads(line)
                validator.validate(frame)
                frames.append(frame)

        # Posting an edit is silent unless the worker explicitly opts in.
        edit = next(frame.copy() for frame in frames if frame["type"] == "edit")
        edit.pop("notify", None)
        validator.validate(edit)
        for value in (True, False):
            validator.validate({**edit, "notify": value})
        for value in ("true", 1, None):
            self.assertFalse(validator.is_valid({**edit, "notify": value}))

    def test_bootstrap_only_on_explicit_missing_feed(self):
        with tempfile.TemporaryDirectory() as scratch, patch.dict(os.environ, {
            "PEPPER_MAC_FIRST_RELEASE": "true"
        }), patch("release.run") as fetch:
            for status in (b"200", b"301", b"403", b"500"):
                fetch.return_value = status
                with self.assertRaisesRegex(SystemExit, "absent Pepper appcast"):
                    restore_archives(Path(scratch), "123", b"test")
            fetch.return_value = b"404"
            self.assertEqual(restore_archives(Path(scratch), "123", b"test"), {})
            with self.assertRaisesRegex(SystemExit, "new signed build"):
                restore_archives(Path(scratch), None, b"test")

    def test_published_downloads_retry_stale_edge_and_reject_swapped_archive(self):
        with tempfile.TemporaryDirectory() as scratch:
            site = Path(scratch) / "site"
            site.mkdir()
            files = {site / name for name in ["appcast.xml", "Pepper-1.2.3-123-universal.zip", "Pepper123-122.delta"]}
            for path in files:
                path.write_bytes(path.name.encode())
            output = Path(scratch) / "outputs"
            with patch.dict(os.environ, {"GITHUB_OUTPUT": str(output)}):
                package_pages(site, files)
            expected = json.loads(output.read_text().removeprefix("downloads="))
            self.assertEqual(len(expected), 4)
            self.assertEqual(expected["appcast.xml"], hashlib.sha256(b"appcast.xml").hexdigest())

            with patch("release.time.sleep") as wait, patch("release.subprocess.run") as download:
                def fetch(args, **kwargs):
                    name = args[-1].split("?")[0].removeprefix(SITE) or "index.html"
                    data = (site / name).read_bytes() if wait.called else b"old version"
                    return CompletedProcess(args, 0, stdout=data)
                download.side_effect = fetch
                verify_pages(expected)
                wait.assert_called_once()
                (site / "Pepper-1.2.3-123-universal.zip").write_bytes(b"swapped")
                with self.assertRaisesRegex(SystemExit, "Published bytes do not match"):
                    verify_pages(expected)

    def test_rejects_unlisted_files_and_links(self):
        with tempfile.TemporaryDirectory() as scratch:
            site = Path(scratch) / "site"
            site.mkdir()
            private = Path(scratch) / "secret"
            private.write_text("private")
            path = site / "index.html"
            path.symlink_to(private)
            with self.assertRaises(SystemExit):
                write_pages_archive(site, {path})
            path.unlink()
            os.link(private, path)
            with self.assertRaises(SystemExit):
                write_pages_archive(site, {path})
            path.unlink()
            path.touch()
            (site / ".env").touch()
            with self.assertRaises(SystemExit):
                write_pages_archive(site, {path})
            self.assertFalse((site.parent / "artifact.tar").exists())

    def test_download_and_agent_discovery(self):
        with tempfile.TemporaryDirectory() as scratch:
            site = Path(scratch) / "site"
            site.mkdir(mode=0o700)
            archive = site / "Pepper-1.2.3-123-universal.zip"
            archive.touch()
            package_pages(site, {archive})

            with tarfile.open(site.parent / "artifact.tar") as pages:
                directories = set()
                regular = set()
                for member in pages:
                    path = Path(member.name)
                    if path != Path("."):
                        self.assertIn(path.parent, directories)
                    if member.isdir():
                        self.assertEqual(member.mode, 0o755)
                        self.assertFalse(regular)
                        directories.add(path)
                    else:
                        self.assertTrue(member.isfile())
                        self.assertEqual(member.mode, 0o644)
                        regular.add(path)
                self.assertEqual(directories, {parent for path in regular for parent in path.parents})
                self.assertEqual(len(pages.getmembers()), len(directories) + len(regular))
                self.assertIn(Path("bots/v1/examples/rust/src"), directories)
                home = pages.extractfile("index.html").read().decode()
                docs = "https://docs.peppermessenger.com/"
                self.assertIn("https://peppermessenger.com/download", home)
                self.assertNotRegex(home, r"(?i)\.exe|\.zip|testflight|play\.google")
                self.assertIn(docs + "bots/", home)
                self.assertIn(docs + "llms.txt", home)
                self.assertNotIn("b/index.html", pages.getnames())
                guide = pages.extractfile("bots/index.html").read()
                self.assertEqual(guide, pages.extractfile("bots/v1/start.html").read())
                guides = {}
                for name in pages.getnames():
                    if not name.startswith("bots/") and name != "llms.txt":
                        continue
                    if name.endswith((".txt", ".html", ".md")):
                        body = pages.extractfile(name).read().decode()
                        for path in re.findall(re.escape(docs) + r'([a-zA-Z0-9_./-]+)', body):
                            self.assertIn(path + ("index.html" if path.endswith("/") else ""), pages.getnames())
                    if name.endswith(".html"):
                        page = guides[name] = GuideLinks(docs + name, body)
                        topic = "start" if name == "bots/index.html" else Path(name).stem
                        self.assertEqual(page.markdown, docs + f"bots/v1/{topic}.md")
                        self.assertIn(page.markdown, page.links)

                # The same introduction is served at two depths. Check actual
                # destinations, including local navigation and cross-page links.
                for page in guides.values():
                    for href in page.links:
                        if not href.startswith(docs) or href == docs:
                            continue
                        path, fragment = urldefrag(href.removeprefix(docs))
                        if path.endswith("/"):
                            path += "index.html"
                        self.assertIn(path, pages.getnames(), (page.url, href))
                        if re.fullmatch(r"bots/v1/[^/]+\.md", path):
                            self.assertEqual(href, page.markdown, (page.url, href))
                        if fragment:
                            self.assertIn(fragment, guides[path].ids, (page.url, href))

                payload = pages.extractfile("bots/v1/trail-guide.zip").read()
                with zipfile.ZipFile(io.BytesIO(payload)) as bundle:
                    expected = {"fixtures/exchange.json", "schema.json", "examples/rust/Cargo.toml",
                                "examples/rust/Cargo.lock", "examples/rust/src/main.rs",
                                "examples/rust/src/tests.rs", "examples/python/README.md",
                                "examples/python/requirements.txt", "examples/python/bot.py",
                                "examples/python/test_bot.py"}
                    self.assertEqual(set(bundle.namelist()), expected)
                    for member in expected:
                        self.assertEqual(bundle.read(member), pages.extractfile("bots/v1/" + member).read())


if __name__ == "__main__":
    unittest.main()
