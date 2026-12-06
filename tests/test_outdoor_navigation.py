import math
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

from backend import courtyard, life, manor, outdoor_nav as nav
from backend.world import InvalidDecision, World


TIME = 1796605200


class OutdoorNavigationTests(unittest.TestCase):
    def test_outdoor_route_uses_lawn_without_a_mandatory_hub(self):
        self.assertIsNone(nav.route("bed", "stove", ()))
        outdoor = nav.route("vegetables", "dock", ())
        vertices = outdoor["points"]
        self.assertNotIn(tuple(nav.terrain().anchors["yard"]["position"]), vertices)
        self.assertLess(outdoor["lengths"][-1], 365)
        self.assertEqual(tuple(nav.terrain().anchors["dock"]["position"]), vertices[-1])
        self.assertIn((823., 2.40000009536743, 112.), vertices)  # authored pond ramp
        hybrid = nav.route("bed", "dock", ())
        self.assertTrue(any(pt[1] == 41 for pt in hybrid["points"]))  # authored indoor stair
        self.assertEqual(hybrid["points"][hybrid["lawn"][0]], tuple(nav.terrain().anchors["yard"]["position"]))

    def test_visible_stone_route_has_preference_and_is_clear_of_furnishings(self):
        route = nav.route("yard", "mailbox", ())
        walk = {**route, "at": 0., "speed": 1.}
        a, b = [round(route["lengths"][i]) for i in route["lawn"]]
        samples = [nav._position(walk, distance)[0] for distance in range(a, b, 8)]
        self.assertGreater(sum(nav.terrain().weight(nav._xz(p)) == nav.STONE_WEIGHT for p in samples)
                           / len(samples), .85)
        for turns in range(4):
            self.assertIn("石板路", courtyard.preview_furnishing(
                {"objects": []}, {"kind":"wooden_bench", "grid":[7, -3], "turns":turns}, TIME,
                dynamic_navigation=True,
            ))

    def test_mid_walk_change_preserves_position_and_shifts_only_remaining_phases(self):
        state = {"objects": []}
        routine = life.initialize(state, TIME)
        routine["manor"]["at"] = "workshop"
        activity = {"action": "observe_pond", "autonomous_duration": 20, "affordance": "dock",
                    "start_at": TIME, "review_at": TIME, "status": "approaching"}
        manor.configure(routine, activity, navigate=lambda *args: nav.motion(state, *args))
        routine["activity"] = activity
        first, second, *_ = activity["phases"]
        old = deepcopy(first["motion"])
        before_work = second["end_at"] - second["start_at"]
        before_end = activity["end_at"]
        at = TIME + 2.
        x, y = 8, -6
        self.assertFalse(nav.stone_overlap("wooden_bench", (x, y), 0))
        self.assertFalse(courtyard.preview_furnishing(
            state, {"kind": "wooden_bench", "grid": [x, y]}, at, dynamic_navigation=True))
        courtyard.edit_furnishing(state, routine, {"kind": "wooden_bench", "grid": [x, y],
            "target": {"grid": [x, y]}, "action": "place", "request_id": "during-walk"}, at, dynamic_navigation=True)
        move = first["motion"]
        expected, walked, _ = nav._position(old, at)
        self.assertEqual(expected, move["points"][0])
        self.assertEqual(walked, move["offset"])
        self.assertEqual(move["at"], at)
        self.assertEqual(first["end_at"], second["start_at"])
        self.assertAlmostEqual(before_work, second["end_at"] - second["start_at"], places=5)
        self.assertAlmostEqual(activity["end_at"] - before_end, first["end_at"] - TIME - old["lengths"][-1] / old["speed"], places=5)
        shape = nav._rectangle("wooden_bench", (x, y), 0)
        self.assertTrue(any(nav._crosses(nav._xz(a), nav._xz(b), shape)
                            for a, b in zip(old["points"], old["points"][1:])))
        self.assertFalse(any(nav._crosses(nav._xz(a), nav._xz(b), shape)
                             for a, b in zip(move["points"], move["points"][1:])))

    def test_a_shortcut_placement_can_trap_the_live_actor_without_touching_it(self):
        point = (500., 1., -420.)
        finish = (500., 1., -400.)
        current = {**nav._path((point, finish), 0, 1), "at": TIME, "speed": 1., "offset": 0.}
        step = {"kind": "walk", "from": "yard", "to": "yard", "start_at": TIME,
                "end_at": TIME + 20, "motion": current}
        state = {"objects": [], "life": {"manor": {"at": "yard"},
                 "activity": {"status": "approaching", "phases": [step]}}}
        self.assertTrue(nav._reachable((nav._rectangle("wooden_bench", (-2, -4), 1),)))
        self.assertEqual("这样摆会把小深困住",
                         nav.placement_reason(state, "wooden_bench", [-2, -4], 1, None, TIME + 1))
        self.assertIn("入口", nav.placement_reason(state, "wooden_bench", [2, 5], 0, None, TIME + 1))

    def test_preview_does_not_write_and_removed_footprints_do_not_block_future_routes(self):
        with tempfile.TemporaryDirectory() as directory:
            db = Path(directory) / "manor.sqlite3"
            world = World(db, 2, 8, expanded=True, threejs=True)
            candidate = {"kind": "wooden_bench", "grid": [8, -6], "turns": 0}
            with patch.object(World, "game_time", return_value=TIME):
                before = world._read()
                self.assertEqual({"reason": ""}, world.furnishing_preview(candidate))
                self.assertEqual(world._read(), before)
                self.assertIn("石板路", world.furnishing_preview({**candidate, "grid": [7, -3]})["reason"])
                self.assertIn("入口", world.furnishing_preview({**candidate, "grid": [5, 3]})["reason"])
                with self.assertRaisesRegex(InvalidDecision, "石板路"):
                    world.edit_furnishing({"kind": "wooden_bench", "target": {"grid": [2, 5]},
                                           "action": "place", "request_id": "blocked"})
                world.edit_furnishing({"kind": "wooden_bench", "target": {"grid": [8, -6]},
                                       "action": "place", "request_id": "added"})
                obj, = world._read()["objects"]
                detour = nav.motion(world._read(), "workshop", "dock", TIME)
                world.edit_furnishing({"kind": "wooden_bench", "object_id": obj["id"], "revision": "added",
                                       "action": "store", "request_id": "stored"})
                recovered = nav.motion(World(db, 2, 8)._read(), "workshop", "dock", TIME)
                self.assertNotEqual(detour["points"], recovered["points"])
                self.assertEqual(recovered["points"], nav.route("workshop", "dock", ())["points"])
                self.assertTrue(all(math.isfinite(pt[0]) for pt in recovered["points"]))
