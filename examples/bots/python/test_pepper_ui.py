"""Run with python3 -m unittest test_pepper_ui from this directory."""

import base64
import unittest
from pathlib import Path

import studio
import pepper_ui as ui

from pepper_ui import Collection, Edit, Option, Search, Shelf, Tile


class CollectionTests(unittest.TestCase):
    def setUp(self):
        self.search = Search("gear", "add", field="item", placeholder="Find gear",
                             options=[Option("Tripod", aliases=["stand"])],
                             collection={"moves": True, "secondaryCaption": "Packed"})
        self.camera = Tile("pack.c7", "Camera", checked=False, edit=Edit(
            "count.c7", field="count", title="Edit Camera", label="Quantity", value="2"))

    def test_move_destinations_are_separate_from_action_ids(self):
        other = Tile("pack.m8", "Microphone")
        for items in ([self.camera, other], [other, self.camera]):
            search, grid = Collection(
                self.search, primary=items, secondary_caption="Recently used",
            ).blocks()
            cell = next(b for b in grid["blocks"] if b["label"] == "Camera")
            self.assertEqual(cell["actionId"], "pack.c7")
            self.assertEqual(cell["tile"]["move"], "secondary")
            self.assertEqual(cell["style"], "primary")
            self.assertEqual(cell["tile"]["edit"]["actionId"], "count.c7")
            self.assertEqual(cell["tile"]["edit"]["prompt"]["value"], "2")
            self.assertEqual(search["field"], "item")

        _, caption, grid = Collection(
            self.search, secondary=[Tile("unpack.c7", "Camera", checked=True)],
            secondary_caption="Recently used",
        ).blocks()
        self.assertEqual(caption["text"], "Recently used")
        self.assertEqual(grid["blocks"][0]["actionId"], "unpack.c7")
        self.assertEqual(grid["blocks"][0]["tile"]["move"], "primary")
        self.assertEqual(grid["blocks"][0]["style"], "secondary")

    def test_empty_hint_and_shelf_render_without_phantom_grids(self):
        collection = Collection(
            self.search, empty_hint="Choose gear", primary_caption="Needed",
            shelves=[Shelf("Cameras", []), Shelf("Audio", [Tile("add.m8", "Microphone")])],
        )
        search, hint, shelf = collection.tab("kit", "Shoot", "Choose gear")["blocks"]
        self.assertEqual(hint, {"type": "text", "text": "Choose gear", "style": "caption"})
        self.assertEqual(shelf["label"], "Audio")
        cell, = shelf["blocks"][0]["blocks"]
        self.assertNotIn("style", cell)
        self.assertEqual(cell["actionId"], "add.m8")
        self.assertEqual(cell["tile"]["move"], "primary")
        # A worker may trim one audience's view without changing the next one.
        search["options"][0]["aliases"].clear()
        self.assertEqual(collection.blocks()[0]["options"][0]["aliases"], ["stand"])

    def test_action_conflicts_and_length_limits_fail_before_publication(self):
        for conflict in [
            Tile("pack.c7", "Second camera"),
            Tile("pack.c8", "Second camera", edit=self.camera.edit),
            Tile("pack.c8", "Second camera", edit=Edit(
                "add", title="Edit", label="Count", field="count", value="1")),
            Tile("a" * 81, "Lens"),
        ]:
            with self.subTest(conflict=conflict), self.assertRaises(ValueError):
                Collection(self.search, primary=[self.camera, conflict]).blocks()

    def test_search_without_collection_preserves_custom_submission(self):
        search = Search("library", "record", field="line",
                        placeholder="Find", options=[{"label": "Tea", "value": "tea.2"}])
        block, = Collection(search).blocks()
        self.assertEqual(block["id"], "library")
        self.assertEqual(block["options"], [{"label": "Tea", "value": "tea.2"}])
        self.assertEqual((block["field"], block["actionId"]), ("line", "record"))
        self.assertTrue(block["allowCustom"])
        self.assertNotIn("collection", block)

    def test_reject_invalid_controls_and_oversize_views(self):
        for collection in [
            Collection(Search("q", "add", field="constructor", placeholder="Find")),
            Collection(Search("q", "add", field="item", placeholder="Find", recent=["x\ny"])),
            Collection(self.search, primary=[Tile("x", "é" * 129)]),
            Collection(self.search, primary=[Tile("x", "Lens", mask=base64.b64encode(
                b"\0" * 225).decode())]),
            Collection(self.search, primary=[Tile(str(i), "Lens") for i in range(127)]),
            Collection(Search("q", "add", field="item", placeholder="Find",
                              options=[Option("é" * 120 + str(i)) for i in range(210)])),
        ]:
            with self.subTest(), self.assertRaises(ValueError):
                collection.tab("kit", "Shoot", "Choose gear")

    def test_stable_order_in_both_lanes_and_shelves(self):
        for order in (0, 1_000_000):
            cell = Tile("restore", "Sony", order=order)
            for kwargs in (dict(primary=[cell]), dict(secondary=[cell]),
                           dict(shelves=[Shelf("Cameras", [cell])])):
                _, group = Collection(self.search, **kwargs).blocks()
                grid = group if group["type"] == "grid" else group["blocks"][0]
                self.assertEqual(grid["blocks"][0]["tile"]["order"], order)
        for order in (True, -1, 1_000_001, "1", 1.5):
            with self.assertRaises(ValueError):
                Collection(self.search, primary=[Tile("a", "Sony", order=order)]).blocks()

    def test_collection_rejects_ambiguous_settings(self):
        for settings in ({}, {"moves": 1}, {"pack": "F"*64}, {"secondaryCaption": "Done"},
                         {"quantity": ""}, {"descriptions": False}, {"unsafe": True}):
            with self.assertRaises(ValueError):
                Collection(Search("s", "a", field="f", placeholder="Go",
                                  collection=settings)).blocks()
        with self.assertRaises(ValueError):
            Collection(self.search, primary=[Tile("go", "Body", move="primary")]).blocks()


class NativeTests(unittest.TestCase):
    def test_fixture_snapshots(self):
        here = Path(__file__).resolve().parent
        fixtures = here.parents[2] / "docs/bots/v1/fixtures"
        if not fixtures.exists():
            fixtures = here.parents[1] / "fixtures"
        for name in ("gear", "gear-pack", "home", "home-active"):
            self.assertEqual(studio.preview(name), (fixtures / (name + ".json")).read_bytes())

    def test_full_scene_cycle(self):
        scene = studio.Scene.apply({"reading": "true", "brightness": "70"})
        self.assertEqual(scene, studio.Scene(True, 70))
        self.assertIn("70%", studio.home(scene)["fallback"])
        for bad in ("-0", "00", "+10", "71", "101"):
            with self.assertRaises(ValueError):
                studio.Scene.apply({"reading": "false", "brightness": bad})

    def test_pack_rejects_invalid_rows_and_policies(self):
        row = {"id": "a", "label": "Camera"}
        valid = {"version": 1, "rows": [row]}
        for invalid in [
            dict(valid, version=True), dict(valid, rows=[row, row]), dict(valid, rows=[]),
            dict(valid, policy={"initials": {"AA": "no"}}), dict(valid, policy={"url": "x"}),
            dict(valid, rows=[dict(row, label="é"*49)]), dict(valid, rows=[dict(row, art="bad")]),
            dict(valid, rows=[dict(row, related=["unknown"])]),
            dict(valid, rows=[dict(row, aliases=["a"]*33)]),
            dict(valid, rows=[dict(row, rank=False)]), dict(valid, art={"a": "bad"}),
            dict(valid, rows=[dict(row, id="constructor")]),
        ]:
            with self.assertRaises(ValueError):
                ui.Pack(invalid)

    def test_component_reuse_and_validation(self):
        text = ui.Text("Demo")
        form = ui.View("demo", "Demo", ui.Panel(text, ui.Input("name", "Name", lines=2),
                       ui.Choice("source", "Source", {"a": "A"}, value="a")), fallback="Ready")
        text["text"] = "Changed"
        self.assertEqual(form.wire()["blocks"][0]["blocks"][0]["text"], "Demo")
        for build in (
            lambda: ui.Panel(text, gap=33), lambda: ui.Shape("oval", 0, 1, 2, 3, "accent", thickness=2),
            lambda: ui.Range("x", "Gain", min=0, max=9, step=2, value=4),
            lambda: ui.Range("x", "Gain", min=0, max=10, step=2, value=3),
            lambda: ui.View("x", "Form", ui.Toggle("x", "A"), ui.Toggle("x", "B"), fallback="A"),
            lambda: ui.View("x", "Form", ui.When("x", "a", ui.Button("b", "A")), fallback="A"),
            lambda: ui.View("x", "Form", ui.Panel(ui.Panel(ui.Panel(ui.Panel(text)))), fallback="A"),
        ):
            with self.assertRaises(ValueError):
                build()


if __name__ == "__main__":
    unittest.main()
