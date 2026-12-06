import json
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from backend.world import InvalidDecision, World


class PostcardVisits(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.path = Path(work.name) / "manor.sqlite3"
        self.world = World(self.path, start_delay=2, duration=8)
        clock = patch("backend.world.time.time", return_value=100)
        self.clock = clock.start()
        self.addCleanup(clock.stop)

    def advance(self, now):
        self.clock.return_value = now
        self.world.advance()
        return self.world.snapshot()

    def test_legacy_save_accepts_one_postcard_then_recovers_action_and_reason(self):
        self.world.submit_controlled("pull_out_chair", "old-chair")
        original = self.advance(110)
        with closing(sqlite3.connect(self.path)) as conn:
            state = json.loads(conn.execute("SELECT state FROM world WHERE id=1").fetchone()[0])
        self.assertNotIn("postcards", state)

        text = "窗边种一盆猪笼草怎么样？"
        receipt = self.world.send_postcard(text, "card-one")
        card, = receipt["postcards"]
        self.assertEqual("delivered", card["status"])
        self.assertIsNone(card["decision_id"])
        self.assertEqual(receipt, self.advance(111))
        self.world = World(self.path, 2, 8)
        reading = self.advance(113)
        card_read, = reading["postcards"]
        self.assertEqual((card["id"], 113, "adopted"), (card_read["id"], card_read["read_at"], card_read["status"]))
        decision = reading["decision"]
        self.assertEqual((decision["id"], text, card["id"], "postcard"),
                         (card_read["decision_id"], decision["postcard_text"], decision["postcard_id"], decision["origin"]))
        self.assertEqual("scheduled", reading["task"]["status"])
        self.world = World(self.path, 2, 8)
        returned = self.advance(130)
        self.assertEqual(original["land"]["objects"], returned["land"]["objects"][:1])
        chair_event, plant_event = returned["events"]
        self.assertEqual(original["events"][0], chair_event)
        self.assertEqual((decision["id"], returned["task"]["id"], returned["land"]["objects"][1]["event_id"]),
                         (plant_event["decision_id"], plant_event["task_id"], plant_event["id"]))
        self.assertEqual(returned, self.world.send_postcard(text, "card-one"))
        self.assertEqual(returned, self.advance(140))

    def test_pending_mail_survives_exploration_and_waits_for_an_open_slot(self):
        self.world.begin_exploration()
        self.world.send_postcard("说起书桌椅，你觉得舒适吗？", "mail")
        self.assertEqual("delivered", self.advance(150)["postcards"][0]["status"])
        self.world.fail_exploration("公开来源未返回资料")
        self.world.submit_controlled("pull_out_chair", "prior-action")
        self.assertEqual("delivered", self.advance(155)["postcards"][0]["status"])
        after = self.advance(161)
        self.assertEqual("deferred", after["postcards"][0]["status"])
        self.assertIn("椅子已经拉出来", after["postcards"][0]["reply"])
        self.assertEqual(1, len(after["tasks"]))
        self.assertEqual(1, len(after["events"]))

    def test_reading_greetings_and_suggestions_to_rest_preserves_the_layout(self):
        for key, text in (("greeting", "今天过得好吗？"), ("rest", "今天休息，不急着摆盆栽。")):
            self.world.send_postcard(text, key)
        self.advance(105)
        self.assertEqual("delivered", self.advance(106)["postcards"][1]["status"])
        returned = self.advance(115)
        self.assertEqual(["ignored", "deferred"], [card["status"] for card in returned["postcards"]])
        self.assertEqual([card["decision_id"] for card in returned["postcards"]],
                         [decision["id"] for decision in returned["decisions"]])
        self.assertEqual([], returned["events"])
        self.assertEqual([], returned["tasks"])
        self.assertEqual([], returned["land"]["objects"])

    def test_concurrent_duplicate_delivery_and_ticks_commit_one_effect(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            deliveries = list(pool.map(lambda _: self.world.send_postcard("椅子舒服吗？", "retry"), range(8)))
            self.assertEqual(1, len({snapshot["postcards"][0]["id"] for snapshot in deliveries}))
            self.clock.return_value = 110
            list(pool.map(lambda _: self.world.advance(), range(8)))
            self.clock.return_value = 125
            list(pool.map(lambda _: self.world.advance(), range(8)))
        current = self.world.snapshot()
        for key in ("postcards", "decisions", "tasks", "events"):
            self.assertEqual(1, len(current[key]), key)
        with self.assertRaises(InvalidDecision):
            self.world.send_postcard("换一个内容", "retry")
        self.assertEqual(current, self.world.snapshot())

    def test_invalid_delivery_is_atomic(self):
        for text, key in (("  ", "a"), ("长" * 241, "a"), (None, "a"), ("你好", " "), ("你好", False)):
            with self.subTest(text=text, key=key), self.assertRaises(ValueError):
                self.world.send_postcard(text, key)
        self.assertEqual([], self.world.snapshot()["postcards"])
