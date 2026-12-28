#!/usr/bin/env python3
"""Exercise the audit gate with cargo-audit 0.22.2 diagnostics."""

import runpy
import subprocess
import unittest
from contextlib import redirect_stdout
from io import StringIO
from unittest.mock import patch


audit = runpy.run_path("ci/audit-cargo.py")["audit"]


class CargoAudit(unittest.TestCase):
    def run_audit(self, message, status=0):
        result = subprocess.CompletedProcess([], status, stdout=message)
        with patch("subprocess.run", return_value=result), redirect_stdout(StringIO()):
            return audit("Cargo.lock")

    def test_incomplete_registry_check_fails_even_with_zero_exit(self):
        for message in (
            "    Updating crates.io index\nwarning: couldn't update crates.io index: offline",
            "    Updating crates.io index\nerror: couldn't check if the package is yanked: not found",
            "    Scanning Cargo.lock for vulnerabilities",
        ):
            with self.subTest(message=message):
                self.assertFalse(self.run_audit(message))

    def test_rustsec_exit_and_allowed_warnings_are_preserved(self):
        self.assertFalse(self.run_audit("    Updating crates.io index", status=1))
        self.assertTrue(self.run_audit("    Updating crates.io index\nwarning: 1 allowed warning found"))


if __name__ == "__main__":
    unittest.main()
