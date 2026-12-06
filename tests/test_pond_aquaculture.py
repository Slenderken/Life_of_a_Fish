import json
import sqlite3
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

from backend import autonomy, life, manor, playstyle, pond, resident
from backend.world import World


class PondAquacultureTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "pond_test.sqlite3"
        self.base_ts = datetime(2026, 6, 1, 9, 0, 0, tzinfo=manor.ZONE).timestamp()

    def tearDown(self):
        self.tmp.cleanup()

    def _make_life(self, ts=None):
        now = self.base_ts if ts is None else ts
        state = {"objects": [], "rounds": [], "events": []}
        routine = life.initialize(state, now)
        autonomy.initialize(routine, now)
        return state, routine

    def test_35_day_aquaculture_simulation_growth_breeding_and_capacity_cap(self):
        state, routine = self._make_life()
        p = routine["pond"]
        self.assertEqual(len(p["fish"]), 9)
        self.assertEqual(p["capacity"], 30)
        initial_avg_growth = sum(f["growth"] for f in p["fish"]) / len(p["fish"])

        first_hatch_day = None
        reached_capacity_day = None
        daily_records = []

        for day_offset in range(35):
            day_ts = self.base_ts + day_offset * 86400
            pond.settle_to_time(routine, day_ts)
            # Feed full ration every day
            res = pond.record_feeding(routine, day_ts + 3600, source="ai", request_id=f"sim-day-{day_offset}")
            self.assertEqual(res["fed_today"], len(p["fish"]))
            self.assertTrue(res["well_fed"])

            # Roll over to next day morning
            next_ts = self.base_ts + (day_offset + 1) * 86400
            settled = pond.settle_to_time(routine, next_ts)
            self.assertEqual(len(settled), 1)
            ev = settled[0]
            if ev["hatched_batch"] > 0 and first_hatch_day is None:
                first_hatch_day = ev["day"]
            if len(p["fish"]) >= p["capacity"] and reached_capacity_day is None:
                reached_capacity_day = ev["day"]
            daily_records.append({
                "day": ev["day"],
                "day_key": ev["day_key"],
                "stock": len(p["fish"]),
                "mature": sum(1 for f in p["fish"] if pond.is_mature(f)),
                "juvenile": sum(1 for f in p["fish"] if not pond.is_mature(f)),
                "streak": p["streak"],
                "spawn": p["spawn"],
                "hatched": ev["hatched_batch"],
                "grew": ev["grew"],
                "avg_growth": round(sum(f["growth"] for f in p["fish"]) / len(p["fish"]), 4),
            })

        # Verify significant growth on original fish
        original_fish = [f for f in p["fish"] if f["id"] <= 9]
        self.assertTrue(all(f["growth"] >= 0.99 for f in original_fish))
        self.assertGreater(sum(f["growth"] for f in original_fish) / len(original_fish), initial_avg_growth + 0.25)

        # Verify spawning occurred on schedule (3 valid days -> spawn set -> 2 days later hatch on day 6)
        self.assertIsNotNone(first_hatch_day)
        self.assertEqual(first_hatch_day, 6)

        # Verify population grew and capped cleanly at CAPACITY = 30
        self.assertEqual(len(p["fish"]), 30)
        self.assertIsNotNone(reached_capacity_day)
        self.assertLessEqual(len(p["fish"]), 30)
        self.assertIsNone(p["spawn"])

        # Verify history ring buffer capped at 7 days
        self.assertEqual(len(p["history"]), 7)
        self.assertTrue(all(h["good"] for h in p["history"]))

    def test_75_percent_threshold_and_stop_feeding_cancels_spawn(self):
        state, routine = self._make_life()
        p = routine["pond"]
        # 9 fish -> ceil(9 * 0.75) = 7 required
        self.assertEqual(pond.valid_feed_target(9), 7)

        # Day 1: feed only 6 fish (< 75%) -> invalid feeding day
        pond.record_feeding(routine, self.base_ts + 100, fed_fish_ids=[1, 2, 3, 4, 5, 6], source="player")
        s1 = pond.settle_to_time(routine, self.base_ts + 86400)[0]
        self.assertFalse(s1["good"])
        self.assertEqual(p["streak"], 0)
        # Only the 6 fish that ate grew
        self.assertEqual(s1["grew"], 6)

        # Days 2, 3, 4: feed 7 fish (>= 75%) -> triggers spawning on Day 5 rollover
        for d in (1, 2, 3):
            ts = self.base_ts + d * 86400
            pond.record_feeding(routine, ts + 100, fed_fish_ids=[1, 2, 3, 4, 5, 6, 7], source="player")
            pond.settle_to_time(routine, ts + 86400)
        self.assertIsNotNone(p["spawn"])
        self.assertEqual(p["streak"], 3)

        # Day 5: stop feeding -> spawn must cancel and no fish grow
        growth_before = [f["growth"] for f in p["fish"]]
        s_stop = pond.settle_to_time(routine, self.base_ts + 5 * 86400)[0]
        self.assertFalse(s_stop["good"])
        self.assertTrue(s_stop["spawn_cancelled"])
        self.assertIsNone(p["spawn"])
        self.assertEqual(p["streak"], 0)
        self.assertEqual([f["growth"] for f in p["fish"]], growth_before)

    def test_idempotent_day_settlement_pause_and_save_restore(self):
        world = World(self.db_path, start_delay=1, duration=2, expanded=True)
        world.advance()
        snap1 = world.snapshot()
        p1 = snap1["life"]["pond"]
        self.assertEqual(p1["total"], 9)
        self.assertEqual(p1["day"], 1)

        # Feed via API method with idempotent request_id
        snap2 = world.feed_pond(request_id="req-feed-1", fed_fish_ids=[1, 2, 3, 4, 5, 6, 7], source="player")
        self.assertEqual(snap2["life"]["pond"]["fed_today"], 7)
        snap2_dup = world.feed_pond(request_id="req-feed-1", fed_fish_ids=[1, 2, 3, 4, 5, 6, 7], source="player")
        self.assertEqual(snap2_dup["life"]["pond"]["fed_today"], 7)

        # Repeated advance on same game day must NOT settle again
        world.advance()
        world.advance()
        snap_same = world.snapshot()
        self.assertEqual(snap_same["life"]["pond"]["day"], 1)
        self.assertEqual(snap_same["life"]["pond"]["fed_today"], 7)

        # Reload fresh World instance from SQLite -> state restored intact
        world_reloaded = World(self.db_path, start_delay=1, duration=2, expanded=True)
        snap_restored = world_reloaded.snapshot()
        self.assertEqual(snap_restored["life"]["pond"]["day"], 1)
        self.assertEqual(snap_restored["life"]["pond"]["fed_today"], 7)
        self.assertEqual(
            [f["id"] for f in snap_restored["life"]["pond"]["fish"]],
            [f["id"] for f in snap2["life"]["pond"]["fish"]],
        )

        # Pause pond -> advancing 2 days must NOT advance aquaculture day
        world_reloaded.debug_command({"kind": "pond_pause", "paused": True, "request_id": "pause-1"})
        world_reloaded.debug_command({"kind": "advance", "seconds": 2 * 86400, "request_id": "adv-paused"})
        snap_paused = world_reloaded.snapshot()
        self.assertEqual(snap_paused["life"]["pond"]["day"], 1)
        self.assertTrue(snap_paused["life"]["pond"]["paused"])

        # Unpause -> subsequent day advance settles normally once per day
        world_reloaded.debug_command({"kind": "pond_pause", "paused": False, "request_id": "pause-0"})
        world_reloaded.debug_command({"kind": "advance", "seconds": 86400, "request_id": "adv-live-1"})
        snap_next = world_reloaded.snapshot()
        self.assertEqual(snap_next["life"]["pond"]["day"], 2)

    def test_offline_progression_respects_actual_activities_no_free_autofeed(self):
        # Case A: Stormy 3-day absence -> AI does NOT feed outdoors -> missed days, zero growth, streak 0
        state_storm, routine_storm = self._make_life()
        routine_storm["autonomy"]["weather"] = "storm"
        growth_start = [f["growth"] for f in routine_storm["pond"]["fish"]]
        playstyle.settle_long_absence(
            state_storm, routine_storm, self.base_ts, self.base_ts + 3 * 86400, expanded=True
        )
        self.assertEqual(routine_storm["pond"]["day"], 4)
        self.assertEqual(routine_storm["pond"]["streak"], 0)
        self.assertEqual([f["growth"] for f in routine_storm["pond"]["fish"]], growth_start)
        self.assertTrue(all(not h["good"] for h in routine_storm["pond"]["history"]))

        # Case B: Clear 3-day absence -> AI executes feed_fish during daytime blocks -> fish grow & streak rises
        state_clear, routine_clear = self._make_life()
        routine_clear["autonomy"]["weather"] = "clear"
        growth_start_c = [f["growth"] for f in routine_clear["pond"]["fish"]]
        blocks = playstyle.settle_long_absence(
            state_clear, routine_clear, self.base_ts, self.base_ts + 3 * 86400, expanded=True
        )
        fed_blocks = [b for b in blocks if "feed_fish" in b["activities_executed"]]
        self.assertGreaterEqual(len(fed_blocks), 3)
        self.assertEqual(routine_clear["pond"]["day"], 4)
        self.assertGreater(sum(f["growth"] for f in routine_clear["pond"]["fish"]), sum(growth_start_c))
        self.assertGreaterEqual(routine_clear["pond"]["streak"], 3)

    def test_ai_autonomous_feed_fish_and_fishing_stock_consistency(self):
        state, routine = self._make_life()
        # Ensure daytime clear weather and non-urgent needs so AI chooses feed_fish naturally
        routine["needs"] = {"hunger": 0.1, "fatigue": 0.1, "curiosity": 0.2, "social": 0.1, "mood": 0.7}
        routine["manor"]["rocket"]["status"] = "displayed"
        routine["next_at"] = self.base_ts

        # Advance 4 hours and verify AI autonomously schedules and completes feed_fish
        saw_feed_fish = False
        now = self.base_ts
        for step in range(40):
            now += 180
            life.advance(state, now, busy=False, expanded=True)
            act = routine.get("activity")
            if act and act["action"] == "feed_fish":
                saw_feed_fish = True
            if any(h.get("action") == "feed_fish" for h in routine.get("history", [])):
                saw_feed_fish = True
                break
        self.assertTrue(saw_feed_fish, "AI should autonomously plan and execute feed_fish")
        self.assertTrue(pond.is_well_fed_today(routine["pond"]))

        # Test fishing harvest consistency: catching a fish decrements pond stock by 1 and adds 1 to manor.fish
        stock_before = len(routine["pond"]["fish"])
        tank_before = len(routine["manor"]["fish"])
        harvested = pond.harvest_fish(routine, now, seed="test-catch-1")
        self.assertIsNotNone(harvested)
        self.assertEqual(len(routine["pond"]["fish"]), stock_before - 1)
        # Simulate full fishing activity drop
        routine["manor"]["fish"].append(f"catch-{harvested['id']}")
        self.assertEqual(len(routine["manor"]["fish"]), tank_before + 1)
        self.assertEqual(len(routine["pond"]["fish"]) + len(routine["manor"]["fish"]), stock_before + tank_before)

        # Empty pond blocks fishing cleanly (no phantom fish!)
        routine["pond"]["fish"].clear()
        self.assertFalse(manor.available("fishing", routine, now))
        self.assertIsNone(pond.harvest_fish(routine, now, seed="empty-test"))

    def test_legacy_save_migration_without_pond_field(self):
        # Insert a legacy SQLite row without any 'pond' field
        import time as _time
        now_ts = _time.time()
        world = World(self.db_path, start_delay=1, duration=2, expanded=True)
        legacy_state = {
            "objects": [],
            "rounds": [],
            "events": [],
            "life": {
                "activity": None,
                "node": "yard",
                "next_at": now_ts + 120,
                "meals_eaten": 2,
                "computer_sessions": 1,
                "fishing_sessions": 1,
                "history": [],
                "demo": None,
            },
        }
        conn = sqlite3.connect(self.db_path)
        try:
            conn.execute("UPDATE world SET state = ? WHERE id = 1", (json.dumps(legacy_state),))
            conn.commit()
        finally:
            conn.close()  # Windows 上显式关闭句柄，避免 tearDown 清理临时文件时仍被占用
        world.advance()
        snap = world.snapshot()
        self.assertIn("pond", snap["life"])
        self.assertEqual(snap["life"]["pond"]["total"], 9)
        self.assertEqual(snap["life"]["meals_eaten"], 2)


if __name__ == "__main__":
    unittest.main()
