"""Offline checks for the stable decision. No GitHub access."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("candidate", Path(__file__).with_name("stable-candidate.py"))
candidate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(candidate)
SHA = "a" * 40
VERSION = "1.2.0"


class CandidateTests(unittest.TestCase):
    def test_version_and_checkout(self):
        with patch.object(candidate.subprocess, "check_output") as command:
            for version in ["1.0.1", "1.1.2", "1.3.0", "1.2.0-rc.1", "1.02.0"]:
                with self.assertRaises(ValueError):
                    candidate.validate_version(version, SHA)
            with self.assertRaises(ValueError):
                candidate.validate_version(VERSION, SHA[:7])
            command.assert_not_called()
            command.return_value = b'{"track":"stable","version":"1.2.1"}'
            with self.assertRaises(ValueError):
                candidate.validate_version(VERSION, SHA)
            command.return_value = b'{"track":"stable","version":"1.2.0"}'
            candidate.validate_version(VERSION, SHA)
            self.assertEqual(command.call_args.args[0][-4:], ["--ref", SHA, "--stable", VERSION])

    def test_draft_records_distinct_windows_runs_and_never_overwrites(self):
        calls = []

        def dispatch(args, **kwargs):
            calls.append((args[3], json.loads(kwargs["input"])))
            return candidate.RUN_URL + str(100 + len(calls))

        guard = {"total_count": 1, "workflow_runs": [{"id": 99}]}
        with (tempfile.TemporaryDirectory() as directory, patch.object(candidate, "check_main"),
              patch.object(candidate, "api", return_value=guard),
              patch.object(candidate.subprocess, "check_output", side_effect=dispatch)):
            path = Path(directory) / "candidate.json"
            candidate.draft(path, VERSION, SHA)
            with self.assertRaises(FileExistsError):
                candidate.draft(path, VERSION, SHA)
            runs = json.loads(path.read_text())["runs"]
            self.assertEqual(runs["public-source-guard"], 99)
            self.assertNotEqual(runs["windows"], runs["windows-playback"])
            self.assertEqual([i for f, i in calls if f == "windows.yml"], [{}, {"gallery_only": "true"}])
            self.assertIn(("security-ci.yml", {}), calls)
            self.assertIn(("node-docker-context.yml", {"candidate": "true"}), calls)
            self.assertIn(("codeql-swift.yml", {"candidate": "true"}), calls)

    def test_successful_run_must_cover_the_candidate(self):
        repo = {"id": candidate.REPO_ID}
        success = dict(status="completed", conclusion="success", head_sha=SHA)
        run = dict(id=12, repository=repo, head_repository=repo, path=".github/workflows/codeql-swift.yml",
                   event="workflow_dispatch", head_branch="main", run_attempt=1, **success)
        steps = [dict(name=name, conclusion="success") for name in
                 ["Check Mac types and shared desktop behavior", "Verify macOS Swift extraction"]]
        job = dict(name="analyze", steps=steps, run_id=12, **success)

        def verify(result=run, jobs=(job,)):
            page = dict(jobs=jobs, total_count=len(jobs))
            with patch.object(candidate, "api", side_effect=[result, page]):
                candidate.verify_run("codeql-swift", 12, SHA)

        verify()
        for change in [dict(head_sha="b" * 40), dict(run_attempt=2), dict(head_repository={"id": 1}),
                       dict(event="push"), dict(path=".github/workflows/ios-native-build.yml"),
                       dict(conclusion="failure"), dict(status="in_progress")]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                verify(run | change)
        for jobs in [[], [job, job], [job | dict(conclusion="skipped")], [job | dict(steps=steps[:1])],
                     [job | dict(steps=[steps[0], steps[1] | dict(conclusion="skipped")])]]:
            with self.subTest(jobs=jobs), self.assertRaises(ValueError):
                verify(jobs=jobs)

    def test_no_partial_evidence_or_moved_main(self):
        runs = dict(zip(candidate.SUITE, range(1, 100)))
        record = dict(version=VERSION, sha=SHA, runs=runs)
        with patch.object(candidate, "verify_run") as check:
            with self.assertRaises(ValueError):
                candidate.verify(record | dict(runs={}), VERSION, SHA)
            with self.assertRaises(ValueError):
                candidate.verify(record | dict(runs=runs | {"windows": runs["windows-playback"]}), VERSION, SHA)
            check.assert_not_called()
            source = dict(id=candidate.REPO_ID, full_name=candidate.REPO, default_branch="main",
                          private=False, archived=False)
            branch = dict(protected=True, commit={"sha": "b" * 40})
            with patch.object(candidate, "api", side_effect=[source, branch]), self.assertRaises(ValueError):
                candidate.verify(record, VERSION, SHA)
            self.assertEqual(check.call_count, len(runs))


if __name__ == "__main__":
    unittest.main()
