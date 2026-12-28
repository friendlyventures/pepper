import io
import base64
import importlib.util
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest import mock

spec = importlib.util.spec_from_file_location("sync_r2", Path(__file__).with_name("sync-r2.py"))
sync_r2 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync_r2)
GUIDES, checked_name, extract, sync_assets = (sync_r2.GUIDES, sync_r2.checked_name,
                                               sync_r2.extract, sync_r2.sync_assets)


def signed_feed(name, length, build=123):
    signature = base64.b64encode(b"s" * 64).decode()
    return (f'<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">'
            f'<channel><item><sparkle:version>{build}</sparkle:version>'
            f'<enclosure url="https://updates.peppermessenger.com/macos/{name}" '
            f'length="{length}" sparkle:edSignature="{signature}"/></item></channel></rss>'
            '<!-- sparkle-signatures: verified by release.py -->').encode()


class S3Body(io.BytesIO):
    def iter_chunks(self, chunk_size):
        while block := self.read(chunk_size):
            yield block


class FakeS3:
    def __init__(self, objects):
        self.objects = objects
        self.put_keys = []

    def get_object(self, *, Bucket, Key):
        if Bucket != sync_r2.BUCKET:
            raise AssertionError("Wrong bucket")
        data, content_type = self.objects[Key]
        return {"Body": S3Body(data), "ContentLength": len(data), "ContentType": content_type}

    def put_object(self, *, Bucket, Key, Body, ContentLength, ContentType):
        if Bucket != sync_r2.BUCKET:
            raise AssertionError("Wrong bucket")
        data = Body.read()
        if len(data) != ContentLength:
            raise AssertionError("Wrong upload length")
        self.objects[Key] = (data, ContentType)
        self.put_keys.append(Key)


def archive(path, names, kind=tarfile.REGTYPE):
    with tarfile.open(path, "w") as output:
        for name in names:
            data = b"reviewed bytes"
            member = tarfile.TarInfo(name)
            member.type = kind
            member.size = len(data) if kind == tarfile.REGTYPE else 0
            output.addfile(member, io.BytesIO(data) if kind == tarfile.REGTYPE else None)


class SignedArtifactAllowlist(unittest.TestCase):
    def test_extracts_only_expected_public_paths(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            path = root / "artifact.tar"
            names = sorted(GUIDES | {"index.html", "appcast.xml",
                                     "Pepper-1.0.0-123-universal.zip"})
            archive(path, names)
            files = extract(path, root / "extracted")
            self.assertEqual(set(files), set(names))
            self.assertEqual(files["appcast.xml"].read_bytes(), b"reviewed bytes")

    def test_rejects_unsafe_and_unexpected_members(self):
        for name in ("../private.txt", "/private.txt", "bots/.env", "bots/evil.exe"):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                path = root / "artifact.tar"
                archive(path, [name])
                with self.assertRaises(ValueError):
                    extract(path, root / "extracted")

    def test_rejects_links_and_incomplete_artifacts(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            path = root / "artifact.tar"
            archive(path, ["appcast.xml"], tarfile.SYMTYPE)
            with self.assertRaises(ValueError):
                extract(path, root / "extracted")
            archive(path, ["appcast.xml"])
            with self.assertRaises(ValueError):
                extract(path, root / "extracted")

    def test_path_check_does_not_normalize_traversal(self):
        self.assertEqual(checked_name("./bots/index.html"), "bots/index.html")
        for name in ("bots/../index.html", "bots\\index.html"):
            with self.assertRaises(ValueError):
                checked_name(name)

    def test_all_pages_comparisons_precede_writes_and_appcast_is_last(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            files = {}
            for name in ("appcast.xml", "Pepper-1.0.0-123-universal.zip", "bots/index.html"):
                path = root / name.replace("/", "-")
                path.write_bytes(b"reviewed bytes")
                files[name] = path
            timeline = []

            def compared(name, _path):
                timeline.append(("compare", name))
                return "application/octet-stream"

            with mock.patch.object(sync_r2, "compare_pages", side_effect=compared), \
                    mock.patch.object(sync_r2, "stage", side_effect=lambda name, *_: timeline.append(("stage", name))):
                sync_assets(files, root, publish=True)
            self.assertEqual([kind for kind, _ in timeline[:3]], ["compare"] * 3)
            self.assertEqual(timeline[-1], ("stage", "appcast.xml"))

            timeline.clear()
            def fails(name, path):
                if name == "bots/index.html":
                    raise ValueError("Pages changed")
                return compared(name, path)

            with mock.patch.object(sync_r2, "compare_pages", side_effect=fails), \
                    mock.patch.object(sync_r2, "stage", side_effect=lambda name, *_: timeline.append(("stage", name))):
                with self.assertRaisesRegex(ValueError, "Pages changed"):
                    sync_assets(files, root, publish=True)
            self.assertFalse(any(kind == "stage" for kind, _ in timeline))

    def test_pages_comparison_rejects_a_redirect(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "appcast.xml"
            path.write_bytes(b"reviewed bytes")
            response = io.BytesIO(b"reviewed bytes")
            response.status = 200
            response.geturl = lambda: "https://unexpected.example/appcast.xml"
            with mock.patch.object(sync_r2.urllib.request, "urlopen", return_value=response):
                with self.assertRaisesRegex(ValueError, "redirected"):
                    sync_r2.compare_pages("appcast.xml", path)

    def test_signed_artifact_requires_every_exact_enclosure(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            name = "Pepper-1.0.0-123-universal.zip"
            archive = root / name
            archive.write_bytes(b"abc")
            feed = root / "appcast.xml"
            feed.write_bytes(signed_feed(name, 3))
            self.assertEqual(sync_r2.validate_enclosures({name: archive, "appcast.xml": feed}), 123)
            with self.assertRaisesRegex(ValueError, "Missing or mismatched"):
                sync_r2.validate_enclosures({"appcast.xml": feed})
            feed.write_bytes(signed_feed(name, 4))
            with self.assertRaisesRegex(ValueError, "Missing or mismatched"):
                sync_r2.validate_enclosures({name: archive, "appcast.xml": feed})

    def test_signed_mode_uses_reviewed_mime_without_pages_and_rejects_rollback(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            name = "Pepper-1.0.0-123-universal.zip"
            archive = root / name
            archive.write_bytes(b"abc")
            feed = root / "appcast.xml"
            feed.write_bytes(signed_feed(name, 3, build=123))
            files = {name: archive, "appcast.xml": feed}
            with mock.patch.object(sync_r2, "compare_pages", side_effect=AssertionError("Pages called")):
                manifest = sync_assets(files, root, signed_artifact=True)
            self.assertEqual(manifest[name]["content_type"], "application/x-zip-compressed")
            s3 = FakeS3({"appcast.xml": (signed_feed(name, 3, build=124), "application/xml")})
            with self.assertRaisesRegex(ValueError, "roll back"):
                sync_r2.check_current_feed_s3(s3, feed, root, 123)
            changed = signed_feed(name, 3, build=123).replace(b"verified by release.py", b"different signed feed")
            s3.objects["appcast.xml"] = (changed, "application/xml")
            with self.assertRaisesRegex(ValueError, "replace the current"):
                sync_r2.check_current_feed_s3(s3, feed, root, 123)

    def test_signed_publisher_uses_only_fixed_bucket_and_appcast_last(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            name = "Pepper-1.0.0-123-universal.zip"
            archive = root / name
            archive.write_bytes(b"abc")
            feed = root / "appcast.xml"
            feed.write_bytes(signed_feed(name, 3, build=123))
            s3 = FakeS3({"appcast.xml": (signed_feed(name, 3, build=122), "application/xml")})
            with mock.patch.object(sync_r2, "s3_client", return_value=s3), \
                    mock.patch.object(sync_r2, "compare_pages", side_effect=AssertionError("Pages called")):
                sync_assets({name: archive, "appcast.xml": feed}, root,
                            signed_artifact=True, publish=True)
            self.assertEqual(s3.put_keys, [name, "appcast.xml"])
            self.assertEqual(s3.objects[name], (b"abc", "application/x-zip-compressed"))
            self.assertEqual(s3.objects["appcast.xml"], (feed.read_bytes(), "application/xml"))
            with self.assertRaisesRegex(ValueError, "Unreviewed R2 object key"):
                sync_r2.stage_s3(s3, "../secret", archive, "application/zip")

    def test_signed_publisher_does_not_advance_feed_after_bad_readback(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            name = "Pepper-1.0.0-123-universal.zip"
            archive = root / name
            archive.write_bytes(b"abc")
            feed = root / "appcast.xml"
            feed.write_bytes(signed_feed(name, 3))

            class CorruptingS3(FakeS3):
                def put_object(self, **kwargs):
                    super().put_object(**kwargs)
                    if kwargs["Key"] == name:
                        self.objects[name] = (b"wrong", kwargs["ContentType"])

            s3 = CorruptingS3({"appcast.xml": (signed_feed(name, 3, build=122), "application/xml")})
            with mock.patch.object(sync_r2, "s3_client", return_value=s3):
                with self.assertRaisesRegex(ValueError, "bytes or MIME differ"):
                    sync_assets({name: archive, "appcast.xml": feed}, root,
                                signed_artifact=True, publish=True)
            self.assertEqual(s3.put_keys, [name])

    def test_signed_s3_requires_explicit_scoped_credentials(self):
        with mock.patch.dict(sync_r2.os.environ, {}, clear=True):
            with self.assertRaisesRegex(ValueError, "bucket-scoped credentials"):
                sync_r2.s3_client()

    def test_live_verifier_requires_exact_head_origin_and_accept(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "index.html"
            path.write_bytes(b"reviewed")
            url = sync_r2.route_url("index.html")
            responses = []
            for target in (url, "https://unexpected.example/index.html"):
                response = io.BytesIO(b"reviewed")
                response.status = 200
                response.headers = {"content-type": "text/html; charset=utf-8",
                                    "content-length": "8"}
                response.geturl = lambda target=target: target
                responses.append(response)

            def opened(request, **_kwargs):
                self.assertEqual(request.get_header("Accept"), "*/*")
                return responses.pop(0)

            with mock.patch.object(sync_r2.urllib.request, "urlopen", side_effect=opened):
                with self.assertRaisesRegex(ValueError, "HEAD differs"):
                    sync_r2.verify_route("index.html", path, "text/html; charset=utf-8")


if __name__ == "__main__":
    unittest.main()
