"""Verification suite for Generative Agents-inspired autonomous life in Life of a Fish."""
from collections import Counter
from copy import deepcopy
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from backend import autonomy, manor, personalities, server
from backend.world import World


def _hkt(year, month, day, hour, minute=0):
    return datetime(year, month, day, hour, minute, tzinfo=manor.ZONE).timestamp()


class GenerativeAutonomyVerification(TestCase):
    def setUp(self):
        self.folder = TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.db = Path(self.folder.name) / "gen_autonomy.sqlite3"
        self.start = _hkt(2027, 4, 1, 6, 50)  # 10 min before 07:00 wake
        self.clock = patch("backend.world.time.time", return_value=self.start).start()
        self.addCleanup(patch.stopall)
        self.world = World(self.db, start_delay=1, duration=2, expanded=True)

    def _step_world(self, world_id, player_id, target_time):
        """Chronologically advance one fish's world to target_time."""
        now = self.clock.return_value
        guard = 0
        with self.world._change(notify=False, world_id=world_id, player_id=player_id) as state:
            while now < target_time and guard < 25000:
                self.world._advance_state(state, now, throttle_absence=False)
                delay = self.world._next_delay(state, now)
                now = min(target_time, now + max(delay, 0.05))
                guard += 1
            self.world._advance_state(state, target_time, throttle_absence=False)
            while self.world._next_delay(state, target_time) == 0:
                self.world._advance_state(state, target_time, throttle_absence=False)
        self.clock.return_value = target_time
        return self.world.debug_state(world_id=world_id, player_id=player_id)

    def _step_many(self, fish_specs, target_time):
        """Advance multiple fish under identical timestamps so conditions match."""
        results = {}
        start_t = self.clock.return_value
        for wid, owner in fish_specs:
            self.clock.return_value = start_t
            results[wid] = self._step_world(wid, owner, target_time)
        self.clock.return_value = target_time
        return results

    def test_01_unique_persistent_identity_concrete_tendencies_and_restart(self):
        # Adopt two fish of the SAME archetype + one 'unique' fish -> each has distinct concrete identity.
        f1 = self.world.create_world("p1", "林探", "explorer", "u-1")
        f2 = self.world.create_world("p2", "海探", "explorer", "u-2")
        f3 = self.world.create_world("p3", "阿独", "unique", "u-3")

        id1 = f1["world"]["character"]["identity"]
        id2 = f2["world"]["character"]["identity"]
        id3 = f3["world"]["character"]["identity"]

        for ident in (id1, id2, id3):
            self.assertIn("innate", ident)
            self.assertIn("learned", ident)
            self.assertIn("aspirations", ident)
            self.assertGreaterEqual(len(ident["innate"]["behavioral_tendencies"]), 3)
            # Concrete tendencies are full behavioral sentences, not single-word adjectives.
            for sentence in ident["innate"]["behavioral_tendencies"]:
                self.assertGreaterEqual(len(sentence), 10)
            self.assertTrue(ident["aspirations"])

        # Same archetype produces unique per-fish identity seeds and temperament offsets.
        self.assertNotEqual(id1["created_seed"], id2["created_seed"])
        self.assertNotEqual(id1["innate"]["temperament"], id2["innate"]["temperament"])

        # Persist across full DB reopen (restart) without regenerating identity.
        reopened = World(self.db, start_delay=1, duration=2, expanded=True)
        snap1 = reopened.snapshot(world_id=f1["world_id"], player_id="p1")
        self.assertEqual(id1, snap1["character"]["identity"])

    def test_02_contrasting_personalities_diverge_in_plans_and_3day_behaviors(self):
        # Adopt 4 contrasting personalities under identical starting conditions.
        adopted = {}
        for idx, (pid, name) in enumerate([
            ("explorer", "阿探"),
            ("craftsman", "阿匠"),
            ("homebody", "阿宅"),
            ("social", "阿暖"),
        ], 1):
            res = self.world.create_world(f"player-{idx}", name, pid, f"adopt-{pid}")
            adopted[pid] = (res["world_id"], f"player-{idx}")

        fish_list = list(adopted.values())

        # 1. Pre-wake morning planning: at 06:55 (while still sleeping before 07:00), plans are already ready!
        prewake = self._step_many(fish_list, _hkt(2027, 4, 1, 6, 55))
        day1_plan_actions = {}
        for pid, (wid, _) in adopted.items():
            plan = prewake[wid]["plan"]
            self.assertIsNotNone(plan, f"{pid} should have generated a morning plan before waking")
            self.assertEqual("2027-04-01", plan["day"])
            self.assertTrue(plan.get("free_time"))
            self.assertTrue(1 <= len(plan["entries"]) <= 6)
            day1_plan_actions[pid] = [e["action"] for e in plan["entries"]]

        # Contrasting personalities produce genuinely different Day-1 daily plans.
        self.assertIn("build_rocket", day1_plan_actions["craftsman"])
        self.assertNotIn("build_rocket", day1_plan_actions["homebody"])
        self.assertNotIn("build_rocket", day1_plan_actions["social"])
        self.assertNotEqual(set(day1_plan_actions["craftsman"]), set(day1_plan_actions["homebody"]))
        self.assertNotEqual(set(day1_plan_actions["explorer"]), set(day1_plan_actions["craftsman"]))
        self.assertNotEqual(set(day1_plan_actions["social"]), set(day1_plan_actions["homebody"]))

        # Snapshot innate identity before multi-day simulation to verify it never drifts/regenerates.
        innate_before = {
            pid: deepcopy(prewake[wid]["character"]["identity"]["innate"])
            for pid, (wid, _) in adopted.items()
        }

        # 2. Simulate 3 full days (through Day 3 evening 22:30) under identical conditions.
        after_3d = self._step_many(fish_list, _hkt(2027, 4, 3, 22, 30))

        counts = {}
        for pid, (wid, _) in adopted.items():
            logs = after_3d[wid]["daily_logs"]
            self.assertGreaterEqual(len(logs), 3)
            completed = [
                rec["action"]
                for day in sorted(logs)
                for rec in logs[day]
                if rec["status"] == "completed"
            ]
            counts[pid] = Counter(completed)

            # Innate personality remained strictly stable across all 3 days!
            self.assertEqual(innate_before[pid], after_3d[wid]["character"]["identity"]["innate"])

            # Evening reflection ran on Day 3, extracting memories & evolving learned traits/preferences.
            plan3 = after_3d[wid]["plan"]
            self.assertIsNotNone(plan3.get("reflection"))
            self.assertTrue(plan3["reflection"]["fact_ids"])
            self.assertTrue(after_3d[wid]["memory_stream"])
            self.assertTrue(any(m["kind"] == "reflection" for m in after_3d[wid]["memory_stream"]))
            learned = after_3d[wid]["character"]["identity"]["learned"]
            self.assertTrue(learned["preferences"]["action_affinity"])
            self.assertTrue(learned["habits"] or learned["traits"])

            # Personal aspirations made genuine progress from actual completed activities!
            asps = after_3d[wid]["character"]["identity"]["aspirations"]
            self.assertTrue(any(a["progress"] >= 1 for a in asps), f"{pid} made no aspiration progress: {asps}")

        # 3. Verify contrasting actual behavior distributions across the 3 simulated days!
        craft_work = counts["craftsman"]["build_rocket"] + counts["craftsman"]["chop_wood"] + counts["craftsman"]["plant_vegetables"]
        home_work = counts["homebody"]["build_rocket"] + counts["homebody"]["chop_wood"] + counts["homebody"]["plant_vegetables"]
        self.assertGreater(craft_work, home_work, f"Craftsman work ({craft_work}) should exceed homebody ({home_work})")
        self.assertGreater(counts["craftsman"]["build_rocket"], counts["homebody"]["build_rocket"])

        home_cozy = counts["homebody"]["read_book"] + counts["homebody"]["rest"] + counts["homebody"]["swing"] + counts["homebody"]["bathe"]
        craft_cozy = counts["craftsman"]["read_book"] + counts["craftsman"]["rest"] + counts["craftsman"]["swing"] + counts["craftsman"]["bathe"]
        self.assertGreater(home_cozy, craft_cozy, f"Homebody cozy ({home_cozy}) should exceed craftsman ({craft_cozy})")

        explorer_explore = counts["explorer"]["fishing"] + counts["explorer"]["use_computer"] + counts["explorer"]["observe_pond"] + counts["explorer"]["stroll"]
        craft_explore = counts["craftsman"]["fishing"] + counts["craftsman"]["use_computer"] + counts["craftsman"]["observe_pond"] + counts["craftsman"]["stroll"]
        self.assertGreater(explorer_explore, craft_explore, f"Explorer exploration ({explorer_explore}) should exceed craftsman ({craft_explore})")

        social_acts = counts["social"]["visit_public_place"] + counts["social"]["use_phone"] + counts["social"]["write_notes"] + counts["social"]["stroll"]
        craft_social = counts["craftsman"]["visit_public_place"] + counts["craftsman"]["use_phone"] + counts["craftsman"]["write_notes"] + counts["craftsman"]["stroll"]
        self.assertGreater(social_acts, craft_social, f"Social acts ({social_acts}) should exceed craftsman ({craft_social})")

        # 4. Restart DB and verify learned traits, memories, reflections, and aspirations all persist cleanly!
        reopened = World(self.db, start_delay=1, duration=2, expanded=True)
        for pid, (wid, owner) in adopted.items():
            dbg_after = reopened.debug_state(world_id=wid, player_id=owner)
            self.assertEqual(after_3d[wid]["character"]["identity"], dbg_after["character"]["identity"])
            self.assertEqual(len(after_3d[wid]["memory_stream"]), len(dbg_after["memory_stream"]))

    def test_03_minor_interruptions_stay_local_and_replan_preserves_completed_and_goals(self):
        wid = self.world.create_world("p1", "阿探", "explorer", "replan-exp")["world_id"]
        self._step_world(wid, "p1", _hkt(2027, 4, 1, 9, 0))
        self.clock.return_value = _hkt(2027, 4, 1, 9, 0)

        # Claim and apply morning plan so plan['request'] is empty.
        job = self.world.claim_plan("stub-model", world_id=wid)
        self.assertIsNotNone(job)
        self.assertEqual("daily", job["kind"])
        self.world.finish_plan(job, raw={
            "primary": "在屋里查资料和看书",
            "secondary": "晚上写随笔",
            "reason": "今天先专注室内阅读。",
            "entries": [
                {"action": "read_book", "window": "morning", "priority": 0.85, "duration_seconds": 1200},
                {"action": "use_computer", "window": "afternoon", "priority": 0.80, "duration_seconds": 1200},
                {"action": "write_notes", "window": "evening", "priority": 0.70, "duration_seconds": 900},
            ],
        })

        # Minor interruptions: gift + casual chat + storm when ALL remaining entries are already indoors!
        self.world.send_gift("tea_set", "gift-minor-1", world_id=wid, player_id="p1")
        self.world.send_chat("今天心情怎么样呀？", "chat-minor-1", world_id=wid, player_id="p1")
        self.world.debug_command({"kind": "weather", "weather": "storm", "request_id": "storm-indoor-only"}, world_id=wid, player_id="p1")

        # None of these should trigger an unnecessary LLM replan!
        self.assertIsNone(self.world.claim_plan("stub-model", world_id=wid))
        dbg = self.world.debug_state(world_id=wid, player_id="p1")
        self.assertEqual(1, len(dbg["llm_calls_today"]))

        # Now put a real outdoor entry + a completed entry + a commitment in the plan, then trigger storm!
        with self.world._change(world_id=wid, player_id="p1") as state:
            routine = state["life"]
            plan = routine["autonomy"]["plans"]["2027-04-01"]
            plan["completed"] = {"read_book": "life-done-read"}
            plan["entries"] = [
                autonomy._plan_entry("read_book", "morning", 0.85),
                autonomy._plan_entry("fishing", "afternoon", 0.90),
                autonomy._plan_entry("use_computer", "evening", 0.70),
            ]
            routine["commitments"].append({"action": "write_notes", "reason": "答应写随笔"})
            routine["autonomy"]["weather"] = "clear"

        self.world.debug_command({"kind": "weather", "weather": "storm", "request_id": "storm-hits-fishing"}, world_id=wid, player_id="p1")
        replan_job = self.world.claim_plan("stub-model", world_id=wid)
        self.assertIsNotNone(replan_job)
        self.assertEqual("replan", replan_job["kind"])

        dbg2 = self.world.debug_state(world_id=wid, player_id="p1")
        # Completed activity is strictly preserved; outdoor fishing was deferred into carryover; commitment kept!
        self.assertEqual("life-done-read", dbg2["plan"]["completed"]["read_book"])
        remaining_actions = {e["action"] for e in dbg2["plan"]["entries"]}
        self.assertNotIn("fishing", remaining_actions)
        self.assertIn("write_notes", remaining_actions)
        self.assertTrue(any(c["action"] == "fishing" for c in dbg2["carryover_intentions"]))

    def test_04_accept_or_decline_player_suggestions_and_social_invitations_by_personality(self):
        wid_craft = self.world.create_world("p-craft", "阿匠", "craftsman", "s-craft")["world_id"]
        wid_home = self.world.create_world("p-home", "阿宅", "homebody", "s-home")["world_id"]
        wid_soc = self.world.create_world("p-soc", "阿暖", "social", "s-soc")["world_id"]

        t0 = _hkt(2027, 4, 1, 10, 0)
        self._step_many([(wid_craft, "p-craft"), (wid_home, "p-home"), (wid_soc, "p-soc")], t0)

        # Normalize identical needs & clear weather for a fair personality comparison.
        for wid, owner in ((wid_craft, "p-craft"), (wid_home, "p-home"), (wid_soc, "p-soc")):
            with self.world._change(world_id=wid, player_id=owner) as state:
                state["life"]["needs"].update(hunger=0.2, fatigue=0.2, curiosity=0.4, social=0.25)
                state["life"]["autonomy"]["weather"] = "clear"
                state["life"]["commitments"] = []
                state["life"]["manor"]["firewood"] = 1

        # Same player suggestion 1: "要不要去荡秋千玩一会儿？" -> homebody accepts, craftsman declines!
        snap_home_swing = self.world.send_chat("要不要去荡秋千玩一会儿？", "sug-swing-h", world_id=wid_home, player_id="p-home")
        snap_craft_swing = self.world.send_chat("要不要去荡秋千玩一会儿？", "sug-swing-c", world_id=wid_craft, player_id="p-craft")
        msg_home_swing = snap_home_swing["chat_messages"][-1]
        msg_craft_swing = snap_craft_swing["chat_messages"][-1]
        self.assertEqual("accept", msg_home_swing.get("suggestion_decision"))
        self.assertEqual("decline", msg_craft_swing.get("suggestion_decision"))
        self.assertTrue(any(c["action"] == "swing" for c in snap_home_swing["life"]["commitments"]))
        self.assertFalse(any(c["action"] == "swing" for c in snap_craft_swing["life"]["commitments"]))

        # Same player suggestion 2: "要不要去劈柴呀？" -> craftsman accepts, homebody declines!
        snap_craft_chop = self.world.send_chat("要不要去劈柴呀？", "sug-chop-c", world_id=wid_craft, player_id="p-craft")
        snap_home_chop = self.world.send_chat("要不要去劈柴呀？", "sug-chop-h", world_id=wid_home, player_id="p-home")
        self.assertEqual("accept", snap_craft_chop["chat_messages"][-1].get("suggestion_decision"))
        self.assertEqual("decline", snap_home_chop["chat_messages"][-1].get("suggestion_decision"))

        # Weather circumstance override: even homebody declines outdoor swing during a storm!
        self.world.debug_command({"kind": "weather", "weather": "storm", "request_id": "storm-sug"}, world_id=wid_home, player_id="p-home")
        snap_storm = self.world.send_chat("再去荡秋千吧", "sug-swing-storm", world_id=wid_home, player_id="p-home")
        self.assertEqual("decline", snap_storm["chat_messages"][-1].get("suggestion_decision"))

        # Same acquaintance social invitation: social fish accepts, craftsman (busy on rocket) declines!
        with self.world._change(world_id=wid_craft, player_id="p-craft") as state:
            state["life"]["activity"] = {
                "id": "work-1", "action": "build_rocket", "status": "acting",
                "start_at": t0 - 60, "act_at": t0 - 50, "leave_at": t0 + 600, "end_at": t0 + 610,
                "approach": [[0, 0]], "depart": [[0, 0]], "exit": "yard",
            }
        with self.world._change(world_id=wid_soc, player_id="p-soc") as state:
            state["life"]["activity"] = {
                "id": "idle-1", "action": "stroll", "status": "acting",
                "start_at": t0 - 60, "act_at": t0 - 50, "leave_at": t0 + 600, "end_at": t0 + 610,
                "approach": [[0, 0]], "depart": [[0, 0]], "exit": "yard",
            }

        dbg_soc = self.world.debug_command(
            {"kind": "invitation", "name": "新邻居", "relationship": 0.35, "request_id": "inv-soc"},
            world_id=wid_soc, player_id="p-soc",
        )
        dbg_craft = self.world.debug_command(
            {"kind": "invitation", "name": "新邻居", "relationship": 0.35, "request_id": "inv-craft"},
            world_id=wid_craft, player_id="p-craft",
        )
        ev_soc = next(e for e in dbg_soc["events"] if e["id"] == "debug-inv-soc")
        ev_craft = next(e for e in dbg_craft["events"] if e["id"] == "debug-inv-craft")
        self.assertEqual("accepted", ev_soc["status"])
        self.assertEqual("declined", ev_craft["status"])

        # Autonomous private courtyard visit consent also reflects personality!
        t_v = t0 + 3600
        v_to_soc = self.world.propose_private_visit(wid_soc, wid_home, wid_home, "p-home", t_v, 1800, "来喝茶吗", "pv-auto-1")
        dec_soc = self.world.decide_private_visit(v_to_soc["id"], wid_soc, "p-soc", decision=None, now=t0 + 60)
        self.assertEqual("accept", "accept" if dec_soc["status"] == "accepted" else "decline")

        v_to_craft = self.world.propose_private_visit(wid_craft, wid_home, wid_home, "p-home", t_v, 1800, "来串门吗", "pv-auto-2")
        dec_craft = self.world.decide_private_visit(v_to_craft["id"], wid_craft, "p-craft", decision=None, now=t0 + 60)
        self.assertEqual("declined", dec_craft["status"])

    def test_05_two_routine_llm_calls_per_day_multi_world_and_unified_persona_context(self):
        wid_a = self.world.create_world("alice", "阿探", "explorer", "llm-a")["world_id"]
        wid_b = self.world.create_world("bob", "阿匠", "craftsman", "llm-b")["world_id"]

        seen_contexts = []

        class RecordingEngine:
            model_name = "test-gen-llm"

            def plan_day(self, ctx):
                seen_contexts.append(ctx)
                if ctx["mode"] == "review":
                    completed = [f["id"] for f in ctx["facts"] if f["status"] == "completed"][-2:]
                    active_act = (ctx.get("active") or {}).get("action")
                    carry_pick = "read_book" if active_act == "write_notes" else "write_notes"
                    return {
                        "reflection": f"{ctx['character']}今天按自己的步调过得很充实。",
                        "fact_ids": completed,
                        "key_memories": [f"{ctx['character']}记住今天亲手完成的事情很踏实"],
                        "goal_assessment": "个人心愿稳步推进了一步。",
                        "carryover": [carry_pick],
                        "emerging_interest": "手记",
                    }
                if ctx["persona"]["archetype"] == "explorer":
                    return {
                        "primary": "去池边钓鱼和查资料",
                        "secondary": "顺便散散步",
                        "reason": "好奇心很旺，想先去池塘和书桌看看。",
                        "entries": [
                            {"action": "fishing", "window": "morning", "priority": 0.9, "duration_seconds": 900},
                            {"action": "use_computer", "window": "afternoon", "priority": 0.85, "duration_seconds": 1200},
                            {"action": "stroll", "window": "evening", "priority": 0.7, "duration_seconds": 600},
                        ],
                    }
                return {
                    "primary": "专注组装火箭和整理庭院",
                    "secondary": "劈柴与写工序笔记",
                    "reason": "上午精力充沛，先把火箭段装扎实。",
                    "entries": [
                        {"action": "build_rocket", "window": "morning", "priority": 0.95, "duration_seconds": 600},
                        {"action": "chop_wood", "window": "afternoon", "priority": 0.75, "duration_seconds": 360},
                        {"action": "write_notes", "window": "evening", "priority": 0.70, "duration_seconds": 900},
                    ],
                }

        engine = RecordingEngine()

        # Pre-wake 06:55: morning planning claimed for BOTH adopted worlds (1st call/day each).
        self._step_many([(wid_a, "alice"), (wid_b, "bob")], _hkt(2027, 4, 1, 6, 55))
        for wid in (wid_a, wid_b):
            job = self.world.claim_plan(engine.model_name, world_id=wid)
            self.assertIsNotNone(job)
            self.assertEqual("daily", job["kind"])
            server.plan_in_background(self.world, job, engine)

        # Verify zero extra LLM calls during normal daytime activities (08:00 -> 19:00)!
        for h in (9, 13, 17):
            self._step_many([(wid_a, "alice"), (wid_b, "bob")], _hkt(2027, 4, 1, h, 0))
            for wid in (wid_a, wid_b):
                self.assertIsNone(self.world.claim_plan(engine.model_name, world_id=wid))

        # Evening 22:50 (right before bedtime): evening reflection claimed once per fish (2nd call/day each).
        self._step_many([(wid_a, "alice"), (wid_b, "bob")], _hkt(2027, 4, 1, 22, 50))
        for wid in (wid_a, wid_b):
            rev = self.world.claim_plan(engine.model_name, world_id=wid)
            self.assertIsNotNone(rev)
            self.assertEqual("review", rev["kind"])
            server.plan_in_background(self.world, rev, engine)
            # No 3rd call!
            self.assertIsNone(self.world.claim_plan(engine.model_name, world_id=wid))

        # Verify exactly 2 routine LLM calls per fish for the entire day, with real per-fish identity!
        for wid, owner, expected_name in ((wid_a, "alice", "阿探"), (wid_b, "bob", "阿匠")):
            dbg = self.world.debug_state(world_id=wid, player_id=owner)
            self.assertEqual(2, len(dbg["llm_calls_today"]))
            self.assertEqual(["daily", "review"], [c["kind"] for c in dbg["llm_calls_today"]])
            self.assertEqual("llm", dbg["plan"]["reflection"]["source"])
            self.assertIn(expected_name, dbg["plan"]["reflection"]["reflection"])
            self.assertTrue(any("亲手完成的事情很踏实" in m["summary"] for m in dbg["memory_stream"]))
            self.assertIn("手记", self.world.snapshot(world_id=wid, player_id=owner)["life"]["interests"])

        # Verify unified persona context is non-hardcoded across planning & chat!
        names_seen = {c["character"] for c in seen_contexts}
        self.assertEqual({"阿探", "阿匠"}, names_seen)
        for ctx in seen_contexts:
            self.assertIn("persona", ctx)
            self.assertEqual(ctx["character"], ctx["persona"]["name"])
            self.assertTrue(ctx["persona"]["innate_tendencies"])
            self.assertTrue(ctx["persona"]["aspirations"])

        # Chat context shares the exact same persistent identity and memory stream!
        with self.world._change(world_id=wid_a, player_id="alice") as state_a:
            chat_ctx = self.world._chat_context(state_a, state_a["life"], "你今天计划做什么？", _hkt(2027, 4, 1, 22, 20), "r1", "m1", wid_a)
        self.assertEqual("阿探", chat_ctx["persona"]["name"])
        self.assertEqual("explorer", chat_ctx["persona"]["archetype"])
        self.assertTrue(chat_ctx["persona"]["relevant_memories"])

        # Next morning (Day 2 06:55): yesterday's reflection & carryover intentions feed into Day 2 plan!
        day2 = self._step_many([(wid_a, "alice"), (wid_b, "bob")], _hkt(2027, 4, 2, 6, 55))
        for wid in (wid_a, wid_b):
            plan2 = day2[wid]["plan"]
            self.assertEqual("2027-04-02", plan2["day"])
            day2_actions = [e["action"] for e in plan2["entries"]]
            self.assertTrue("write_notes" in day2_actions or "read_book" in day2_actions)
            job2 = self.world.claim_plan(engine.model_name, world_id=wid)
            self.assertIsNotNone(job2)
            self.assertTrue(job2["context"]["yesterday"].get("reflection"))
            self.assertTrue(job2["context"]["memories"])
