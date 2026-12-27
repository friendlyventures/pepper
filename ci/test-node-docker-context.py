#!/usr/bin/env python3
"""Regression cases for the Node image input trigger guard."""

import runpy
import unittest


guard = runpy.run_path("ci/check-node-docker-context.py")


class DockerInputTriggers(unittest.TestCase):
    def test_valid_copy_spellings_cannot_hide_new_source(self):
        for instruction in (
            "copy new/tree /dst",
            "  CoPy\tnew/tree /dst",
            'ADD ["new/tree", "/dst"]',
        ):
            with self.subTest(instruction=instruction):
                sources = guard["copy_sources"](instruction)
                self.assertIn("new/tree", sources)
                for event in ("pull_request", "push"):
                    self.assertFalse(guard["covered"]("new/tree", guard["event_paths"](event)))

    def test_alternate_escape_directive_fails_closed(self):
        with self.assertRaisesRegex(ValueError, "escape directive"):
            guard["copy_sources"]("# escape=`\nCOPY new/tree `\n /dst\n")


if __name__ == "__main__":
    unittest.main()
