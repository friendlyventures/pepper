"""Run with python3 -m unittest test_pepper_ui from this directory."""

import base64
import unittest

from pepper_ui import Collection, Edit, Option, Search, Shelf, Tile


class CollectionTests(unittest.TestCase):
    def setUp(self):
        self.search = Search("gear", "add", field="item", placeholder="Find gear",
                             options=[Option("Tripod", aliases=["stand"])])
        self.camera = Tile("pack.c7", "Camera", checked=False, edit=Edit(
            "count.c7", field="count", title="Edit Camera", label="Quantity", value="2"))

    def test_move_ids_survive_reordering_but_change_direction_on_restore(self):
        other = Tile("pack.m8", "Microphone")
        for items in ([self.camera, other], [other, self.camera]):
            search, grid = Collection(
                self.search, primary=items, secondary_caption="Recently used",
            ).blocks()
            cell = next(b for b in grid["blocks"] if b["label"] == "Camera")
            self.assertEqual(cell["actionId"], "move.v1.secondary.recent.pack.c7")
            self.assertEqual(cell["style"], "primary")
            self.assertEqual(cell["tile"]["edit"]["actionId"], "count.c7")
            self.assertEqual(cell["tile"]["edit"]["prompt"]["value"], "2")
            self.assertEqual(search["field"], "item")

        _, caption, grid = Collection(
            self.search, secondary=[Tile("unpack.c7", "Camera", checked=True)],
            secondary_caption="Recently used",
        ).blocks()
        self.assertEqual(caption["text"], "Recently used")
        self.assertEqual(grid["blocks"][0]["actionId"], "move.v1.primary.unpack.c7")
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
        self.assertEqual(cell["actionId"], "move.v1.primary.add.m8")
        # A worker may trim one audience's view without changing the next one.
        search["options"][0]["aliases"].clear()
        self.assertEqual(collection.blocks()[0]["options"][0]["aliases"], ["stand"])

    def test_action_conflicts_and_prefix_budget_fail_before_publication(self):
        for conflict in [
            Tile("pack.c7", "Second camera"),
            Tile("pack.c8", "Second camera", edit=self.camera.edit),
            Tile("pack.c8", "Second camera", edit=Edit(
                "add", title="Edit", label="Count", field="count", value="1")),
            Tile("a" * 64, "Lens"),
        ]:
            with self.subTest(conflict=conflict), self.assertRaises(ValueError):
                Collection(self.search, primary=[self.camera, conflict]).blocks()

    def test_local_catalog_is_an_input_id_and_preserves_custom_submission(self):
        search = Search("catalog.grocery.v1.pantry", "record", field="line",
                        placeholder="Find", options=[{"label": "Tea", "value": "tea.2"}])
        block, = Collection(search).blocks()
        self.assertEqual(block["id"], "catalog.grocery.v1.pantry")
        self.assertEqual(block["options"], [{"label": "Tea", "value": "tea.2"}])
        self.assertEqual((block["field"], block["actionId"]), ("line", "record"))
        self.assertTrue(block["allowCustom"])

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


if __name__ == "__main__":
    unittest.main()
