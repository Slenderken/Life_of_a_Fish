"""Acceptance tests for the autonomous life, daily planner, Utility AI, events and offline simulation."""
from datetime import datetime
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from backend import autonomy, autonomy_cli, life, manor, planning, resident, server
from backend.world import World


def _hkt(year, month, day, hour, minute=0):
    return datetime(year, month, day, hour, minute, tzinfo=manor.ZONE).timestamp()


class AutonomousLifeAcceptance(TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.db = Path(folder.name) / 'autonomy.sqlite3'
        self.start = _hkt(2027, 2, 1, 6, 55)  # 5 minutes before natural wake
        self.clock = patch('backend.world.time.time', return_value=self.start).start()
        self.addCleanup(patch.stopall)
        self.world = World(self.db, 2, 8, expanded=True)
        self.world.advance()

    def step_to(self, target_time):
        """Advance simulation chronologically to target_time inside one SQLite transaction."""
        now = self.clock.return_value
        guard = 0
        with self.world._change(notify=False) as state:
            while now < target_time and guard < 20000:
                self.world._advance_state(state, now)
                delay = self.world._next_delay(state, now)
                now = min(target_time, now + max(delay, 0.05))
                guard += 1
            self.world._advance_state(state, target_time)
            while self.world._next_delay(state, target_time) == 0:
                self.world._advance_state(state, target_time)
        self.clock.return_value = target_time
        return self.world.debug_state()

    def test_01_wake_generates_plan_once_and_restart_never_resets(self):
        # At 06:55 -> sleeps (minimum 20 min) and wakes naturally, generating today's plan once.
        info = self.step_to(_hkt(2027, 2, 1, 7, 25))
        plan = info['plan']
        self.assertIsNotNone(plan)
        self.assertEqual('2027-02-01', plan['day'])
        self.assertTrue(1 <= len(plan['entries']) <= 7)
        created_at = plan['created_at']

        # Reopen database (simulates client refresh & server restart)
        reopened = World(self.db, 2, 8, expanded=True)
        reopened.recover_exploration()
        reopened.advance()
        info_after = reopened.debug_state()
        self.assertEqual(created_at, info_after['plan']['created_at'])
        self.assertEqual(plan['entries'], info_after['plan']['entries'])
        # Public /api/world snapshot must be compact (no raw candidate score arrays or full plans map).
        snap_auto = reopened.snapshot()['life']['autonomy']
        self.assertIn('today_plan', snap_auto)
        self.assertIn('clock_offset', snap_auto)
        self.assertNotIn('choices', snap_auto)
        self.assertNotIn('plans', snap_auto)

    def test_02_three_autonomous_days_no_oscillation_and_cross_day_rocket(self):
        # Run 3.5 simulated days with zero player input.
        info = self.step_to(_hkt(2027, 2, 4, 18, 0))
        logs = info['daily_logs']
        self.assertGreaterEqual(len(logs), 3)
        all_records = [rec for day in sorted(logs) for rec in logs[day]]
        actions = [rec['action'] for rec in all_records if rec['status'] == 'completed']
        unique_actions = set(actions)
        # Diverse real activities executed across multiple categories
        self.assertGreaterEqual(len(unique_actions), 10)
        self.assertIn('sleep', unique_actions)
        self.assertIn('eat_stir_fry', unique_actions)
        self.assertIn('build_rocket', unique_actions)

        # No ping-pong oscillation (same activity repeated immediately or A-B-A-B loop)
        for i in range(1, len(actions)):
            if actions[i] == actions[i - 1]:
                # Only build_rocket after resume or separate days could ever repeat, never back-to-back leisure
                self.assertNotIn(actions[i], {'read_book', 'use_computer', 'stroll', 'swing', 'rest', 'write_notes'})
        for i in range(3, len(actions)):
            self.assertFalse(actions[i] == actions[i - 2] and actions[i - 1] == actions[i - 3],
                             f'Detected A-B-A-B oscillation: {actions[i-3:i+1]}')

        # Reasonable daily meal count (2-4 meals per full day) and rocket progressed across days
        day2_meals = sum(1 for r in logs['2027-02-02'] if r['action'] == 'eat_stir_fry' and r['status'] == 'completed')
        self.assertTrue(2 <= day2_meals <= 4, f'Unexpected meal count on day 2: {day2_meals}')
        rocket_goal = next(g for g in info['goals'] if g['id'] == 'rocket')
        self.assertGreaterEqual(rocket_goal['stage'], 3)

        # Needs stay realistic: mood and social are dynamic, not frozen
        self.assertLess(info['needs']['social'], 0.95)
        self.assertNotEqual(0.62, info['needs']['mood'])

    def test_03_different_needs_drive_different_activity_choices(self):
        self.step_to(_hkt(2027, 2, 1, 9, 0))

        def pick_with(needs_override):
            with self.world._change() as state:
                routine = state['life']
                routine['needs'].update(needs_override)
                routine['objects']['meal'] = {'state': 'ready', 'kind': 'home_meal'}
                routine['autonomy']['cooldowns'] = {}
                return autonomy.choose(routine, _hkt(2027, 2, 1, 12, 30), set())

        hungry_action, _, _ = pick_with({'hunger': 0.90, 'fatigue': 0.10, 'curiosity': 0.10})
        tired_action, _, _ = pick_with({'hunger': 0.10, 'fatigue': 0.92, 'curiosity': 0.10})
        curious_action, _, _ = pick_with({'hunger': 0.10, 'fatigue': 0.10, 'curiosity': 0.95})
        self.assertEqual('eat_stir_fry', hungry_action)
        self.assertEqual('sleep', tired_action)
        self.assertNotIn(curious_action, {'eat_stir_fry', 'sleep'})

    def test_04_same_plan_different_weather_and_personality_diverge(self):
        at = _hkt(2027, 2, 1, 14, 0)
        # Clear weather vs storm weather with identical daily plan containing outdoor fishing
        self.step_to(at)
        with self.world._change() as state:
            routine = state['life']
            routine['autonomy']['cooldowns'] = {}
            routine['needs'].update(hunger=0.15, fatigue=0.15, curiosity=0.55)
            plan = autonomy.plan_for(routine, at)
            plan['entries'] = [autonomy._plan_entry('fishing', 'afternoon', 0.95)]
            plan['completed'] = {}
            routine['autonomy']['weather'] = 'clear'
            clear_choice, _, _ = autonomy.choose(routine, at, set())

            routine['autonomy']['weather'] = 'storm'
            storm_choice, _, _ = autonomy.choose(routine, at, set())
        self.assertNotIn(storm_choice, autonomy.OUTDOORS)
        self.assertNotEqual(clear_choice, storm_choice)

        # Personality effect: diligent profile vs relaxed leisure profile
        with self.world._change() as state:
            routine = state['life']
            routine['autonomy']['weather'] = 'clear'
            routine['autonomy']['cooldowns'] = {}
            routine['manor']['rocket']['last_day'] = None
            routine['needs'].update(hunger=0.1, fatigue=0.2, curiosity=0.5, social=0.2)
            routine['autonomy']['profile'] = {'curiosity': 0.2, 'sociability': 0.2, 'diligence': 0.98, 'flexibility': 0.5}
            diligent_action, _, _ = autonomy.choose(routine, at, set())
            diligent_scores = {r['action']: r['utility'] for r in routine['autonomy']['choices'][-1]['candidates']}

            routine['autonomy']['profile'] = {'curiosity': 0.95, 'sociability': 0.2, 'diligence': 0.10, 'flexibility': 0.5}
            autonomy.choose(routine, at, set())
            curious_scores = {r['action']: r['utility'] for r in routine['autonomy']['choices'][-1]['candidates']}

        self.assertGreater(diligent_scores['build_rocket'], curious_scores['build_rocket'])
        self.assertGreater(curious_scores['read_book'], diligent_scores['read_book'])
        self.assertIsNotNone(diligent_action)

    def test_05_visitor_pauses_rocket_triggers_replan_and_resumes_progress(self):
        # Start build_rocket cleanly around 10:00
        self.step_to(_hkt(2027, 2, 1, 7, 5))
        t0 = _hkt(2027, 2, 1, 10, 0)
        with self.world._change() as state:
            routine = state['life']
            routine['activity'] = None
            routine['next_at'] = t0
            routine['needs'].update(hunger=0.1, fatigue=0.1, curiosity=0.1, social=0.5)
            routine['manor']['at'] = 'site'
            routine['manor']['rocket']['box_at_site'] = True
            plan = autonomy.plan_for(routine, t0)
            plan['completed']['use_computer'] = 'life-precompleted-1'
            plan['entries'] = [
                autonomy._plan_entry('build_rocket', 'morning', 0.95, 600),
                autonomy._plan_entry('fishing', 'afternoon', 0.65),
            ]
        with patch('backend.autonomy.choose', return_value=('build_rocket', '组装火箭第一段。', 600)):
            info = self.step_to(t0 + 1)
        act = info['activity']
        self.assertEqual('build_rocket', act['action'])
        construct = next(p for p in act['phases'] if p['kind'] == 'construct')

        # Advance 180s into construct (> minimum_seconds), then send a close friend visitor!
        visit_at = construct['start_at'] + 180
        self.step_to(visit_at)
        self.world.debug_command({'kind': 'visitor', 'name': '阿青', 'relationship': 0.85, 'request_id': 'vis-1'})
        after_visit_arrived = self.step_to(visit_at + 10)

        # Verify: build_rocket paused with ~180s preserved, replan happened, pre-completed activity preserved!
        self.assertIsNotNone(after_visit_arrived['paused'])
        self.assertEqual('build_rocket', after_visit_arrived['paused']['action'])
        self.assertGreaterEqual(after_visit_arrived['paused']['worked_seconds'], 175)
        self.assertEqual(0, self.world.snapshot()['life']['manor']['rocket']['stage'])
        self.assertIsNotNone(after_visit_arrived['last_replan'])
        self.assertEqual('visitor', after_visit_arrived['last_replan']['kind'])
        self.assertEqual('life-precompleted-1', after_visit_arrived['plan']['completed']['use_computer'])
        # Fish should now be greeting the visitor!
        self.assertEqual('greet_visitor', after_visit_arrived['activity']['action'])

        # Finish greeting visitor and let her resume build_rocket automatically
        greet_end = after_visit_arrived['activity']['end_at']
        after_greet = self.step_to(greet_end + 15)
        resumed = after_greet['activity']
        self.assertEqual('build_rocket', resumed['action'])
        self.assertEqual(act['id'], resumed['resumed_from'])
        resumed_construct = next(p for p in resumed['phases'] if p['kind'] == 'construct')
        # Remaining construct duration must be strictly less than original 600s (~420s left)!
        self.assertLess(resumed_construct['end_at'] - resumed_construct['start_at'], 440)

        # Complete resumed build -> rocket stage advances to 1, paused cleared
        done = self.step_to(resumed['end_at'] + 2)
        self.assertIsNone(done['paused'])
        self.assertEqual(1, self.world.snapshot()['life']['manor']['rocket']['stage'])

    def test_06_visitor_declined_when_asleep_or_low_sociability(self):
        # Visitor arrives at 02:00 while sleeping -> declined, sleep continues undisturbed
        night = _hkt(2027, 2, 2, 2, 0)
        self.step_to(night)
        info = self.world.debug_command({'kind': 'visitor', 'name': '夜访者', 'relationship': 0.9, 'request_id': 'vis-night'})
        ev = next(e for e in info['events'] if e['id'] == 'debug-vis-night')
        self.assertEqual('declined', ev['status'])
        self.assertEqual('sleep', info['activity']['action'])

    def test_07_llm_planning_validation_replan_limit_and_fallback(self):
        self.step_to(_hkt(2027, 2, 1, 7, 25))

        # 1. Valid LLM daily plan replaces local plan while keeping completed items intact
        job = self.world.claim_plan('test-model')
        self.assertIsNotNone(job)
        self.assertEqual('daily', job['kind'])
        self.world.finish_plan(job, raw={
            'primary': '推进火箭底座组装',
            'secondary': '下午去钓鱼并在晚上查航天资料',
            'reason': '趁精力充沛先干正事，下午放松。',
            'entries': [
                {'action': 'build_rocket', 'window': 'morning', 'priority': 0.92, 'duration_seconds': 600},
                {'action': 'fishing', 'window': 'afternoon', 'priority': 0.70, 'duration_seconds': 900},
                {'action': 'use_computer', 'window': 'evening', 'priority': 0.65, 'duration_seconds': 1200},
            ],
        })
        info = self.world.debug_state()
        self.assertEqual('llm', info['plan']['source'])
        self.assertEqual('applied', info['llm_calls_today'][-1]['status'])

        # 2. Invalid LLM payload (unknown action) is rejected without corrupting plan
        self.world.debug_command({'kind': 'weather', 'weather': 'storm', 'request_id': 'w-storm'})
        replan_job = self.world.claim_plan('test-model')
        self.assertIsNotNone(replan_job)
        self.assertEqual('replan', replan_job['kind'])
        self.world.finish_plan(replan_job, raw={
            'primary': '去火星',
            'secondary': '胡乱行动',
            'reason': '测试非法输出',
            'entries': [{'action': 'fly_to_mars', 'window': 'afternoon', 'priority': 0.9, 'duration_seconds': 600}],
        })
        info2 = self.world.debug_state()
        self.assertEqual('invalid', info2['llm_calls_today'][-1]['status'])

        # 3. Simulate LLM failure -> fish still lives autonomously using local plan & Utility AI
        self.world.debug_command({'kind': 'llm_failure', 'enabled': True, 'request_id': 'llm-fail-on'})
        self.world.debug_command({'kind': 'weather', 'weather': 'clear', 'request_id': 'w-clear'})
        self.world.debug_command({'kind': 'visitor', 'name': '小周', 'relationship': 0.8, 'request_id': 'vis-llm-fail'})
        fail_job = self.world.claim_plan('test-model')
        self.assertIsNotNone(fail_job)
        self.assertTrue(fail_job['simulated_failure'])
        self.world.finish_plan(fail_job, error='模拟超时')
        after = self.step_to(_hkt(2027, 2, 1, 15, 0))
        self.assertGreaterEqual(len(after['today_log']), 4)
        self.assertLessEqual(len(after['llm_calls_today']), autonomy.CALL_LIMIT)

    def test_08_offline_catchup_return_events_and_postcard_facts(self):
        # Mark initial visit seen
        self.step_to(_hkt(2027, 2, 1, 7, 15))
        initial = self.world.snapshot()
        if initial['visit_cursor']['ids']:
            self.world.mark_visit(initial['visit_cursor']['ids'])

        # Simulate client offline for 8 hours in one single jump (no client polling at all!)
        self.world.debug_command({'kind': 'advance', 'seconds': 8 * 3600, 'request_id': 'offline-8h'})
        reopened = World(self.db, 2, 8, expanded=True)
        snap = reopened.snapshot()
        self.assertGreaterEqual(len(snap['return_events']), 4)
        # Re-querying snapshot does not duplicate events
        self.assertEqual(len(snap['life_events']), len(reopened.snapshot()['life_events']))

        # Player asks what the fish did today via postcard -> answer is grounded in real fact_ids
        reopened.send_postcard('你今天做了什么？', 'ask-today-1')
        now = reopened.game_time(reopened._read())
        self.clock.return_value = now + 20
        reopened.advance()
        card = reopened.snapshot()['postcards'][-1]
        self.assertEqual('answered', card['status'])
        self.assertTrue(card.get('fact_ids'))
        known_ids = {e['id'] for e in reopened.snapshot()['life_events']}
        self.assertTrue(set(card['fact_ids']) <= known_ids)

    def test_09_unavailable_facility_refusal_and_storm_interruption_partial_relief(self):
        t0 = _hkt(2027, 2, 1, 14, 0)
        self.step_to(t0)
        # Disable dock -> fishing & stroll must be refused as unavailable
        self.world.debug_command({'kind': 'facility', 'anchor': 'dock', 'available': False, 'request_id': 'no-dock'})
        with self.world._change() as state:
            self.assertFalse(autonomy.available('fishing', state['life'], t0))
            self.assertFalse(autonomy.available('stroll', state['life'], t0))
            # Re-enable dock and start outdoor swing, then hit it with a storm mid-activity
            state['life']['autonomy']['unavailable_anchors'] = []
            state['life']['activity'] = None
            state['life']['next_at'] = t0 + 10
            state['life']['needs'].update(hunger=0.1, fatigue=0.5, curiosity=0.1)
        with patch('backend.autonomy.choose', return_value=('swing', '荡秋千放松。', 600)):
            info = self.step_to(t0 + 12)
        self.assertEqual('swing', info['activity']['action'])
        swing_step = next(p for p in info['activity']['phases'] if p['kind'] == 'swing')
        fatigue_before = info['needs']['fatigue']
        # Storm hits 200s into swing -> interrupts cleanly and applies partial fatigue relief
        storm_at = swing_step['start_at'] + 200
        self.step_to(storm_at)
        after_storm = self.world.debug_command({'kind': 'weather', 'weather': 'storm', 'request_id': 'storm-mid-swing'})
        after_storm = self.step_to(storm_at + 10)
        interrupted_rec = next((r for r in after_storm['history'] if r['id'] == info['activity']['id']), None)
        self.assertIsNotNone(interrupted_rec)
        self.assertEqual('interrupted', interrupted_rec['status'])
        self.assertTrue(interrupted_rec['interrupted'])
        self.assertGreater(interrupted_rec.get('partial_ratio', 0), 0)
        self.assertLess(after_storm['needs']['fatigue'], fatigue_before + 0.05)

    def test_10_legacy_save_compatibility_and_cli_tool(self):
        # Create a legacy pre-autonomy v4 save (no autonomy key, no manor key)
        with TemporaryDirectory() as folder:
            legacy_db = Path(folder) / 'legacy.sqlite3'
            w = World(legacy_db, 2, 8, expanded=True)
            with w._change() as state:
                state['life'] = {
                    'schema_version': 4, 'activity': None, 'node': 'yard', 'next_at': self.start + 10,
                    'meals_eaten': 2, 'computer_sessions': 1, 'fishing_sessions': 1, 'history': [],
                    'needs': {'hunger': 0.2, 'fatigue': 0.2, 'curiosity': 0.4}, 'needs_at': self.start,
                    'objects': {'fish': {'state': 'kept'}, 'meal': {'state': 'ready', 'kind': 'home_meal'},
                                'dish': {'state': 'clean', 'at': 'cupboard'}, 'pantry': {'meals': 2}},
                }
            # Read-only snapshot succeeds on legacy save without modifying DB
            raw_before = legacy_db.read_bytes()
            snap = w.snapshot()
            self.assertEqual(4, snap['life']['schema_version'])
            self.assertEqual(raw_before, legacy_db.read_bytes())
            # Advance upgrades smoothly into full autonomous mode
            self.clock.return_value = _hkt(2027, 2, 1, 8, 0)
            w.advance()
            upgraded = w.debug_state()
            self.assertIsNotNone(upgraded['plan'])
            self.assertEqual('kept', w.snapshot()['life']['objects']['fish']['state'])

            # CLI tool works directly against SQLite DB
            buf = StringIO()
            with patch('sys.stdout', buf):
                code = autonomy_cli.main(['--db', str(legacy_db), 'status'])
            self.assertEqual(0, code)
            out = buf.getvalue()
            self.assertIn('今日计划', out)
            self.assertIn('长期目标', out)

    def test_11_background_planner_worker_and_evening_review(self):
        # Run a full day until 22:15 so evening reflection is due
        self.step_to(_hkt(2027, 2, 1, 7, 25))
        daily_job = self.world.claim_plan('fake-llm')
        self.assertEqual('daily', daily_job['kind'])

        class StubEngine:
            def __init__(self):
                self.calls = 0

            def plan_day(self, ctx):
                self.calls += 1
                if ctx['mode'] == 'review':
                    completed = [f['id'] for f in ctx['facts'] if f['status'] == 'completed'][-2:]
                    return {'reflection': '今天装好了火箭底座，也抽空读了书。', 'fact_ids': completed}
                return {
                    'primary': '完成今日火箭底座组装',
                    'secondary': '阅读与上网查资料',
                    'reason': '趁早上精神好先推进火箭。',
                    'entries': [
                        {'action': 'build_rocket', 'window': 'morning', 'priority': 0.9, 'duration_seconds': 600},
                        {'action': 'read_book', 'window': 'afternoon', 'priority': 0.7, 'duration_seconds': 1200},
                        {'action': 'use_computer', 'window': 'evening', 'priority': 0.65, 'duration_seconds': 1200},
                    ],
                }

        engine = StubEngine()
        server.plan_in_background(self.world, daily_job, engine)
        self.assertEqual('llm', self.world.debug_state()['plan']['source'])

        # Advance to 22:15 -> evening reflection job claimed and applied citing real fact_ids
        self.step_to(_hkt(2027, 2, 1, 22, 15))
        review_job = self.world.claim_plan('fake-llm')
        self.assertIsNotNone(review_job)
        self.assertEqual('review', review_job['kind'])
        server.plan_in_background(self.world, review_job, engine)
        plan = self.world.debug_state()['plan']
        self.assertIn('reflection', plan)
        self.assertTrue(plan['reflection']['fact_ids'])
        self.assertEqual(2, len(plan['calls']))
        self.assertLessEqual(len(plan['calls']), autonomy.CALL_LIMIT)

    def test_12_unity_layout_anchors_and_choreography_contract(self):
        import json
        res_dir = Path(__file__).resolve().parents[1] / 'fish-manor-three/public/data'
        layout = json.loads((res_dir / 'Layout.json').read_text())
        chores = json.loads((res_dir / 'Chores.json').read_text())
        unity_anchors = set(layout['anchors'].keys())
        direct_kinds = {'walk', 'carry', 'meal', 'sleep_enter', 'sleep', 'wake', 'privacy', 'rest', 'look_pond', 'visit', 'idle'}

        # 1. Every registered activity's anchor & required_stops must exist in Unity Layout.json
        for action, spec in autonomy.REGISTRY.items():
            self.assertIn(spec.anchor, unity_anchors, f'{action} anchor missing in Unity Layout.json')
            for stop in spec.required_stops:
                self.assertIn(stop, unity_anchors, f'{action} stop {stop} missing in Unity Layout.json')

            # 2. Every phase generated by manor.configure in autonomous mode must be playable by Unity ManorResident.cs
        for idx, (action, spec) in enumerate(autonomy.REGISTRY.items(), 1):
            state = {'objects': [], 'rounds': [], 'events': []}
            routine = life.initialize(state, self.start)
            autonomy.initialize(routine, self.start)
            routine['objects']['dish'] = {'state': 'dirty', 'at': 'table', 'dirty_at': self.start}
            routine['objects']['meal'] = {'state': 'ready', 'kind': 'home_meal'}
            if action == 'prepare_meal':
                routine['objects']['meal'] = {'state': 'none'}
            elif action == 'launch_rocket':
                routine['manor']['rocket'] = {'stage': 4, 'status': 'ready', 'last_day': 0}
            elif action == 'collect_rocket':
                routine['manor']['rocket'] = {'stage': 4, 'status': 'mailbox', 'last_day': 0}
            elif action == 'tend_garden':
                routine['venues'] = [{'id': 'v1', 'kind': 'garden', 'anchor': 'garden_corner', 'state': 'dry', 'built_at': self.start}]
            activity = {
                'id': f'{idx:08x}', 'action': action, 'origin': 'routine', 'label': action,
                'reason': 'contract', 'status': 'approaching', 'exit': 'yard',
                'start_at': self.start, 'act_at': self.start, 'leave_at': self.start, 'end_at': self.start,
                'autonomous_duration': spec.duration[0], 'affordance': spec.anchor,
            }
            resident.prepare(routine, activity, set())
            manor.configure(routine, activity)
            self.assertFalse(activity.get('blocked_reason'), f'{action} unexpectedly blocked: {activity.get("blocked_reason")}')
            self.assertTrue(activity.get('phases'), f'{action} emitted no phases')
            for phase in activity['phases']:
                kind = phase['kind']
                to = phase['to']
                prop = phase.get('prop', '')
                self.assertIn(to, unity_anchors, f'{action} phase {kind} target {to} missing in Unity Layout.json')
                if kind in direct_kinds:
                    continue
                mapped = ('dig' if action == 'build_garden' else 'sow') if kind == 'garden' else kind
                track = mapped + '_' + to + ('' if not prop else '_' + prop)
                self.assertIn(track, chores, f'{action} phase {kind} expects missing Unity track {track}')

    def test_13_spatial_continuity_across_all_six_transitions(self):
        # Verify all 6 required transitions have zero hub-return phases and start directly from actual end anchor.
        def run_sequence(start_anchor, pairs, *, weather='clear', caught=True):
            t = _hkt(2027, 2, 1, 10, 0)
            state = {'objects': [], 'rounds': [], 'events': []}
            routine = life.initialize(state, t)
            autonomy.initialize(routine, t)
            routine['manor']['at'] = start_anchor
            routine['autonomy']['weather'] = weather
            routine['objects']['meal'] = {'state': 'ready', 'kind': 'home_meal'}
            routine['next_at'] = t
            results = []
            for action, dur in pairs:
                if action == 'prepare_meal':
                    routine['objects']['meal'] = {'state': 'none'}
                with patch('backend.autonomy.choose', return_value=(action, '连续性验证', dur)):
                    with patch('backend.manor.fishing_attempt', return_value=2 if caught else None):
                        life.advance(state, t, False, expanded=True)
                act = routine['activity']
                self.assertEqual(action, act['action'])
                results.append(act)
                t = act['end_at']
                life.advance(state, t, False, expanded=True)
                self.assertEqual('completed', act['status'])
                # No autonomous activity may append a hub-return exit walk!
                self.assertNotIn(act['phases'][-1]['kind'], {'walk', 'carry'})
                self.assertEqual(act['phases'][-1]['to'], routine['manor']['at'])
                t = routine['next_at']
            return results, routine

        # 1. 阅读 -> 钓鱼 (read_book ends at shelf -> fishing walks directly shelf -> dock)
        acts, _ = run_sequence('sofa', [('read_book', 1200), ('fishing', 600)], caught=False)
        self.assertEqual('shelf', acts[0]['phases'][-1]['to'])
        self.assertEqual(('walk', 'shelf', 'dock'), (acts[1]['phases'][0]['kind'], acts[1]['phases'][0]['from'], acts[1]['phases'][0]['to']))

        # 2a. 钓鱼(钓到鱼) -> 做饭 (fishing ends at tank -> prepare_meal lifts at tank with ZERO walk, carries tank -> stove)
        acts, _ = run_sequence('dock', [('fishing', 600), ('prepare_meal', 300)], caught=True)
        self.assertEqual('tank', acts[0]['phases'][-1]['to'])
        self.assertEqual(('lift', 'tank', 'tank'), (acts[1]['phases'][0]['kind'], acts[1]['phases'][0]['from'], acts[1]['phases'][0]['to']))
        self.assertEqual(('carry', 'tank', 'stove'), (acts[1]['phases'][1]['kind'], acts[1]['phases'][1]['from'], acts[1]['phases'][1]['to']))

        # 2b. 钓鱼(空手) -> 做饭 (fishing ends at dock -> prepare_meal walks directly dock -> stove)
        acts, _ = run_sequence('dock', [('fishing', 600), ('prepare_meal', 300)], caught=False)
        self.assertEqual('dock', acts[0]['phases'][-1]['to'])
        self.assertEqual(('walk', 'dock', 'stove'), (acts[1]['phases'][0]['kind'], acts[1]['phases'][0]['from'], acts[1]['phases'][0]['to']))

        # 3. 吃饭 -> 建造火箭 (eat_stir_fry ends at table -> build_rocket walks directly table -> workshop)
        acts, _ = run_sequence('table', [('eat_stir_fry', 300), ('build_rocket', 600)])
        self.assertEqual('table', acts[0]['phases'][-1]['to'])
        self.assertEqual(('walk', 'table', 'workshop'), (acts[1]['phases'][0]['kind'], acts[1]['phases'][0]['from'], acts[1]['phases'][0]['to']))

        # 4. 建造火箭 -> 睡觉 (build_rocket ends at site -> sleep walks directly site -> bed)
        acts, _ = run_sequence('workshop', [('build_rocket', 600), ('sleep', 1800)])
        self.assertEqual('site', acts[0]['phases'][-1]['to'])
        self.assertEqual(('walk', 'site', 'bed'), (acts[1]['phases'][0]['kind'], acts[1]['phases'][0]['from'], acts[1]['phases'][0]['to']))

        # 5. 任意活动 -> 原地待机 (rest at site stays at site with ZERO walk!)
        acts, routine = run_sequence('site', [('rest', 720)])
        self.assertEqual('site', routine['manor']['at'])
        self.assertFalse(any(p['kind'] == 'walk' for p in acts[0]['phases']))
        # Same-anchor execution (eat_stir_fry at table -> write_notes at table: ZERO walk!)
        acts, _ = run_sequence('table', [('eat_stir_fry', 300), ('write_notes', 720)])
        self.assertFalse(any(p['kind'] == 'walk' for p in acts[1]['phases']))

        # 6. 任意活动 -> 临时事件 (storm interrupts swing at swing -> read_book starts directly from swing -> shelf)
        t0 = _hkt(2027, 2, 1, 14, 0)
        state = {'objects': [], 'rounds': [], 'events': []}
        routine = life.initialize(state, t0)
        autonomy.initialize(routine, t0)
        routine['manor']['at'] = 'swing'
        routine['next_at'] = t0
        with patch('backend.autonomy.choose', return_value=('swing', '荡秋千', 600)):
            life.advance(state, t0, False, expanded=True)
        swing_act = routine['activity']
        swing_step = next(p for p in swing_act['phases'] if p['kind'] == 'swing')
        storm_t = swing_step['start_at'] + 180
        autonomy.request_event(routine, 'weather', storm_t, 'storm-cont', weather='storm')
        life.advance(state, storm_t + 5, False, expanded=True)
        self.assertEqual('interrupted', swing_act['status'])
        # Next indoor activity starts directly from 'swing' (no yard/room hub return!)
        next_act = routine['activity']
        self.assertNotEqual(swing_act['id'], next_act['id'])
        self.assertNotIn(next_act['action'], autonomy.OUTDOORS)
        self.assertEqual('walk', next_act['phases'][0]['kind'])
        self.assertEqual('swing', next_act['phases'][0]['from'])
        self.assertIn(next_act['phases'][0]['to'], manor.INDOORS)

        # Cross-lawn outdoor shortcut: dock <-> swing & dock <-> vegetables are strictly shorter than via yard
        via_yard_ds = 1.05 + (manor.YARD_MILEAGE['dock'] + manor.YARD_MILEAGE['swing']) / manor.WALK_SPEED
        self.assertLess(manor.travel_seconds('dock', 'swing'), via_yard_ds - 8)
        via_yard_dv = 1.05 + (manor.YARD_MILEAGE['dock'] + manor.YARD_MILEAGE['vegetables']) / manor.WALK_SPEED
        self.assertLess(manor.travel_seconds('dock', 'vegetables'), via_yard_dv - 8)


class AutonomousRoutes(TestCase):
    def test_world_snapshot_and_debug_http_routes(self):
        import json
        import threading
        from functools import partial
        from http.server import ThreadingHTTPServer
        from urllib.error import HTTPError
        from urllib.request import Request, urlopen

        with TemporaryDirectory() as folder:
            db = Path(folder) / 'http.sqlite3'
            world = World(db, 2, 8, expanded=True)
            world.advance()
            httpd = ThreadingHTTPServer(('127.0.0.1', 0), partial(server.Handler, directory=None))
            httpd.world = world
            httpd.controlled = True
            httpd.engine = None
            httpd.web_root = None
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            base = f'http://127.0.0.1:{httpd.server_port}'
            try:
                with urlopen(base + '/api/world', timeout=5) as resp:
                    snap = json.loads(resp.read())
                self.assertIn('autonomy', snap['life'])
                self.assertNotIn('choices', snap['life']['autonomy'])

                with urlopen(base + '/api/test/autonomy', timeout=5) as resp:
                    dbg = json.loads(resp.read())
                self.assertIn('registry', dbg)
                self.assertIn('needs', dbg)

                req = Request(
                    base + '/api/test/autonomy',
                    data=json.dumps({'kind': 'advance', 'seconds': 3600, 'request_id': 'http-adv-1'}).encode(),
                    headers={'Content-Type': 'application/json'},
                    method='POST',
                )
                with urlopen(req, timeout=5) as resp:
                    after = json.loads(resp.read())
                self.assertGreater(after['game_time'], dbg['game_time'] + 3500)
                with urlopen(base + '/api/world', timeout=5) as resp:
                    accelerated = json.loads(resp.read())
                self.assertGreater(accelerated['game_time'], dbg['game_time'] + 3500)
            finally:
                httpd.shutdown()
                httpd.server_close()
                thread.join(timeout=5)
