import tempfile
import unittest
from pathlib import Path

from backend import courtyard, life, resident
from backend.world import InvalidDecision, World


class FurnishingTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.db = Path(folder.name) / "manor.sqlite3"
        self.world = World(self.db, 2, 8, expanded=True, threejs=True)

    def edit(self, request, *, kind="wooden_bench", target=None, turns=0, action="place", previous=None):
        edit = dict(action=action, kind=kind, request_id=request, turns=turns)
        if target is not None:
            edit["target"] = target
        if previous is not None:
            edit.update(object_id=previous["id"], revision=previous["request_id"])
        return self.world.edit_furnishing(edit)["land"]["objects"]

    def test_extended_furniture_move_rotate_store_and_restore(self):
        bench, = self.edit("place", target={"grid": [12, -6]}, turns=1)
        repeat, = self.edit("place", target={"grid": [12, -6]}, turns=1)
        self.assertEqual(bench["id"], repeat["id"])
        moved, = self.edit("move", previous=bench, target={"grid": [-4, 10]}, turns=2)
        self.assertEqual(bench["id"], moved["id"])
        self.assertEqual([-4, 10], moved["grid"])
        self.assertEqual(2, moved["turns"])
        with self.assertRaises(InvalidDecision):
            self.edit("stale", previous=bench, action="store")
        self.world = World(self.db, 2, 8, expanded=True, threejs=True)
        saved, = self.world.snapshot()["land"]["layout"]["items"]
        self.assertEqual(([-4, 10], 2), (saved["grid"], saved["turns"]))
        stored, = self.edit("store", previous=moved, action="store")
        self.assertTrue(stored["stored"])
        restored, = self.edit("undo", previous=stored, target={"grid": [-4, 10]}, turns=2)
        self.assertFalse(restored["stored"])
        self.assertEqual(bench["id"], restored["id"])

    def test_water_static_props_routes_boundaries_and_occupied_cells_are_rejected(self):
        for i, (cell, reason) in enumerate([
            ([3, 10], "鱼塘"), ([-1, 2], "菜地"), ([3, -4], "秋千"),
            ([8, -9], "工棚"), ([11, -7], "木墩"), ([2, 5], "石板路"), ([5, 3], "入口"), ([12, -14], "边界外"),
        ]):
            with self.subTest(cell=cell), self.assertRaisesRegex(InvalidDecision, reason):
                self.edit(f"blocked-{i}", target={"grid": cell})
        self.assertEqual([], self.world.snapshot()["land"]["objects"])
        self.edit("bench", target={"grid": [12, -6]})
        with self.assertRaisesRegex(InvalidDecision, "已经摆着"):
            self.edit("occupied", kind="tea_stool", target={"grid": [12, -6]})

    def test_anchor_compatibility_and_player_arrangement_survive_a_resident_notice(self):
        with self.assertRaisesRegex(ValueError, "放不到这里"):
            self.edit("bad-anchor", kind="table_lamp", target={"anchor": "porch"})
        lamp, = self.edit("lamp", kind="table_lamp", target={"anchor": "dining_table"})
        with self.world._change() as state:
            now = self.world.game_time(state)
            routine = life.initialize(state, now)
            notes = resident._notice_placements(state, routine, {"action": "eat_stir_fry"}, now, "visit-lamp")
        self.assertIn("端详", notes[0])
        actual, = self.world.snapshot()["land"]["objects"]
        self.assertEqual((lamp["id"], "dining_table"), (actual["id"], actual["anchor"]))

    def test_autonomous_renovation_replans_if_a_player_takes_its_spot(self):
        at = 1796605200
        with self.world._change() as state:
            plan = courtyard.start_renovation_plan(state, life.initialize(state, at), at, autonomous=True)
            target = plan["steps"][0]["target_grid"]
        player, = self.edit("claim", kind="tea_stool", target={"grid": target})
        with self.world._change() as state:
            result = courtyard.execute_renovation_step(state, state["life"], at + 300)
            self.assertEqual("completed", result["status"])
            self.assertNotEqual(target, result["target_grid"])
        objects = self.world.snapshot()["land"]["objects"]
        self.assertEqual(player, next(o for o in objects if o["id"] == player["id"]))
        self.assertTrue(any(o["origin"] == "resident_renovation" for o in objects))
