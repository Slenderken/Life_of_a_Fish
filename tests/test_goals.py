"""Cross-day goal decisions in temporary SQLite worlds with a controlled clock."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from backend import life, resident
from backend.world import World


MATERIAL = {'title': '池边垂钓', 'url': 'https://example.org/fishing',
            'content': '在相同的地点再次钓鱼，留心平静的水面。'}
DAY_ONE = datetime(2026, 12, 1, 12, tzinfo=resident.MANOR_TIMEZONE).timestamp()
DAY_TWO = DAY_ONE + 86400
DAY_THREE = DAY_TWO + 86400


class CrossDayGoals(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / 'manor.sqlite3'
        self.world = World(self.path, 2, 8)

    def advance(self, when):
        with patch('backend.world.time.time', return_value=when):
            self.world.advance()
        return self.world.snapshot()

    def set_conditions(self, when, **needs):
        with self.world._change() as state:
            routine = life.initialize(state, when)
            routine.update(next_at=when, needs_at=when, computer_sessions=1, fishing_sessions=1,
                           last_fishing_sessions_at=when)
            routine['needs'].update(hunger=.05, fatigue=.12, curiosity=.7)
            routine['needs'].update(needs)

    def experience(self):
        self.set_conditions(DAY_ONE)
        with self.world._change() as state:
            resident.remember(state['life'], [MATERIAL], DAY_ONE, '改天可以再看看。')
        activity = self.advance(DAY_ONE)['life']['activity']
        self.assertEqual('fishing', activity['action'])
        self.assertIsNone(self.world.snapshot()['life']['goal'])
        first = self.advance(activity['end_at'])
        source = first['return_events'][-1]
        self.assertEqual(MATERIAL['url'], source['source']['url'])
        self.assertEqual(source['id'], first['life']['goal']['source_event_id'])
        self.assertIsNone(first['life']['goal']['last_decision'])
        return first

    def test_two_returns_and_counterfactual_use_a_finished_experience(self):
        first = self.experience()
        seen = first['visit_cursor']['ids']
        self.world.mark_visit(seen)
        self.set_conditions(DAY_ONE + 3600)
        self.assertNotIn('goal_decision', self.advance(DAY_ONE + 3600)['life']['activity'])
        self.assertIsNone(self.world.snapshot()['life']['goal']['last_decision'])
        current = self.world.snapshot()['life']['activity']
        self.advance(current['end_at'])
        self.world = World(self.path, 2, 8)
        self.set_conditions(DAY_TWO)
        with self.world._change() as state:
            control = deepcopy(state)
        control['life']['goal'] = None
        life.advance(control, DAY_TWO, False)
        self.assertEqual('use_computer', control['life']['activity']['action'])
        plan = self.advance(DAY_TWO)['life']['activity']
        self.assertEqual('fishing', plan['action'])
        self.assertIsNone(self.world.snapshot()['life']['goal']['last_decision'])
        self.assertEqual(control['life']['activity']['action'], plan['goal_decision']['baseline_action'])
        second = self.advance(plan['end_at'])
        decision = second['life']['goal']['last_decision']
        self.assertTrue(decision['changed_selection'])
        self.assertEqual('continuing', decision['status'])
        self.assertNotIn(seen[0], {event['id'] for event in second['return_events']})
        decision_event = next(e for e in second['return_events'] if e['id'] == decision['event_id'])
        self.assertEqual(seen[0], decision_event['goal_decision']['source_event_id'])
        self.assertEqual('找机会再去池边试试', second['character']['goal'])
        self.assertEqual(second, World(self.path, 2, 8).snapshot())

    def test_pause_then_resume(self):
        self.experience()
        self.set_conditions(DAY_TWO, fatigue=.9)
        plan = self.advance(DAY_TWO)['life']['activity']
        self.assertEqual('rest', plan['action'])
        paused = self.advance(plan['end_at'])['life']['goal']
        self.assertEqual(('paused', 1), (paused['status'], paused['pauses']))
        self.assertIn('眼前的生活需要', paused['reason'])
        self.assertEqual(paused, World(self.path, 2, 8).snapshot()['life']['goal'])
        self.set_conditions(DAY_THREE)
        plan = self.advance(DAY_THREE)['life']['activity']
        resumed = self.advance(plan['end_at'])['life']['goal']
        self.assertEqual(('continuing', 0), (resumed['status'], resumed['pauses']))

    def test_two_pauses_abandon_only_once_with_concurrent_settlement(self):
        self.experience()
        for when in (DAY_TWO, DAY_THREE):
            self.set_conditions(when, fatigue=.9)
            plan = self.advance(when)['life']['activity']
            with patch('backend.world.time.time', return_value=plan['end_at']):
                with ThreadPoolExecutor(8) as pool:
                    list(pool.map(lambda _: self.world.advance(), range(8)))
        recovered = World(self.path, 2, 8).snapshot()
        goal = recovered['life']['goal']
        self.assertEqual(('abandoned', 2), (goal['status'], goal['pauses']))
        self.assertIn('决定放下', goal['reason'])
        self.assertEqual(1, sum(e['id'] == goal['last_decision']['event_id'] for e in recovered['life_events']))
        self.set_conditions(DAY_THREE + 86400)
        self.assertNotIn('goal_decision', self.advance(DAY_THREE + 86400)['life']['activity'])

    def test_interruption_does_not_commit_a_planned_review(self):
        self.experience()
        self.set_conditions(DAY_TWO)
        activity = self.advance(DAY_TWO)['life']['activity']
        with self.world._change() as state:
            life.interrupt(state, activity['act_at'])
        at = activity['act_at'] + 20
        retry = self.advance(at)['life']['activity']
        self.assertNotEqual(activity['id'], retry['id'])
        self.assertEqual(activity['goal_decision']['day'], retry['goal_decision']['day'])
        decision = self.advance(retry['end_at'])['life']['goal']['last_decision']
        self.assertEqual('life-' + retry['id'], decision['event_id'])

    def test_late_reading_is_not_the_cause_of_an_already_planned_activity(self):
        self.set_conditions(DAY_ONE, curiosity=.05)
        with self.world._change() as state:
            state['life']['fishing_sessions'] = 0
        activity = self.advance(DAY_ONE)['life']['activity']
        self.assertEqual('fishing', activity['action'])
        with self.world._change() as state:
            resident.remember(state['life'], [MATERIAL], activity['act_at'])
        settled = self.advance(activity['end_at'])
        self.assertIsNone(settled['life']['goal'])
        self.assertNotIn('goal_started', settled['life_events'][-1])

    def test_game_day_uses_hong_kong_midnight(self):
        midnight = DAY_ONE + 12 * 3600
        self.assertEqual('2026-12-01', resident.game_day(midnight - 1))
        self.assertEqual('2026-12-02', resident.game_day(midnight))

    def test_v3_get_is_read_only_and_migration_preserves_inventory(self):
        self.set_conditions(DAY_ONE)
        with self.world._change() as state:
            routine = state['life']
            routine.pop('goal')
            routine.update(schema_version=3, next_at=DAY_ONE + 60)
            routine['inventory'] = {'example': {'kind': 'story_book', 'state': 'collected'}}
        before = self.path.read_bytes()
        old = World(self.path, 2, 8).snapshot()['life']
        self.assertEqual(3, old['schema_version'])
        self.assertNotIn('goal', old)
        self.assertEqual(before, self.path.read_bytes())
        upgraded = self.advance(DAY_ONE)['life']
        self.assertEqual(resident.VERSION, upgraded['schema_version'])
        self.assertIsNone(upgraded['goal'])
        self.assertEqual(old['inventory'], upgraded['inventory'])

    def test_older_activity_rollover_preserves_origin_and_latest_review(self):
        self.experience()
        for when in (DAY_TWO, DAY_THREE):
            self.set_conditions(when)
            plan = self.advance(when)['life']['activity']
            snapshot = self.advance(plan['end_at'])
        with self.world._change() as state:
            # Simulate the ordinary history window having rolled over.
            state['life']['history'].clear()
        goal = snapshot['life']['goal']
        retained = {event['id'] for event in self.world.snapshot()['life_events']}
        self.assertEqual({goal['source_event_id'], goal['last_decision']['event_id']}, retained)
