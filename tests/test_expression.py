"""Tests for player-facing character expressions, personality voice, stability, and legacy compatibility."""
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from backend import autonomy, expression, manor, personalities
from backend.world import World


BANNED_MECHANICAL_TERMS = (
    '性格倾向',
    '临界值',
    '长期目标',
    '生活安排',
    'Utility AI',
    '本地决策',
    '本地跳过',
    '本地插入',
    '降频合并',
    '低频模式',
    '好奇探索',
    '专注匠心',
    '慵懒居家',
    '热络社交',
    '好奇笃行',
)


def _hkt(year, month, day, hour, minute=0):
    return datetime(year, month, day, hour, minute, tzinfo=manor.ZONE).timestamp()


class ExpressionLayerTest(TestCase):
    def test_no_mechanical_language_across_actions_factors_and_personalities(self):
        archetypes = ('default', 'explorer', 'craftsman', 'homebody', 'social')
        factors = ('plan', 'need', 'goal', 'event', 'social', 'weather', 'novelty', 'personality', '')
        for arch in archetypes:
            char = {'id': f'fish-{arch}', 'personality': arch}
            for action in autonomy.MANOR_ACTIVITIES:
                for factor in factors:
                    for weather in ('clear', 'rain', 'storm'):
                        thought, internal = expression.choice_thought(
                            action,
                            factor=factor,
                            char=char,
                            weather=weather,
                            clock=14.0,
                            needs={'hunger': 0.5, 'fatigue': 0.5, 'curiosity': 0.5, 'social': 0.5},
                            rocket={'stage': 1, 'status': 'building'},
                            visitor={'name': '阿暖', 'prompt': True} if action == 'greet_visitor' else None,
                            seed=f'{arch}:{action}:{factor}:{weather}',
                        )
                        self.assertTrue(thought.strip(), f'Empty thought for {arch}/{action}/{factor}')
                        self.assertTrue(internal.strip(), f'Empty internal reason for {arch}/{action}/{factor}')
                        for banned in BANNED_MECHANICAL_TERMS:
                            self.assertNotIn(
                                banned,
                                thought,
                                f'Leaked "{banned}" in thought "{thought}" for {arch}/{action}/{factor}/{weather}',
                            )

    def test_urgent_and_fallback_thoughts_are_clean(self):
        for arch in ('default', 'explorer', 'craftsman', 'homebody', 'social'):
            char = {'personality': arch}
            for kind, act in (
                ('hunger', 'eat_stir_fry'),
                ('hunger', 'prepare_meal'),
                ('hunger', 'fishing'),
                ('sleep_night', 'sleep'),
                ('sleep_tired', 'sleep'),
                ('sleep_pre_bed', 'sleep'),
                ('rest_fallback', 'rest'),
            ):
                thought, internal = expression.urgent_thought(kind, act, char=char, seed='s1')
                self.assertTrue(thought and internal)
                for banned in BANNED_MECHANICAL_TERMS:
                    self.assertNotIn(banned, thought)
            for fb_kind in ('pre_sleep', 'gap_action', 'rest', 'none'):
                thought, internal = expression.fallback_thought(fb_kind, action='read_book', char=char, seed='s1')
                self.assertTrue(thought and internal)
                for banned in BANNED_MECHANICAL_TERMS:
                    self.assertNotIn(banned, thought)

    def test_variants_are_diverse_across_seeds_and_frozen_for_same_seed(self):
        char = {'personality': 'explorer'}
        first, _ = expression.choice_thought('read_book', factor='personality', char=char, seed='act-42')
        again, _ = expression.choice_thought('read_book', factor='personality', char=char, seed='act-42')
        self.assertEqual(first, again)

        variants = {
            expression.choice_thought('read_book', factor='personality', char=char, seed=f'act-{i}')[0]
            for i in range(25)
        }
        self.assertGreaterEqual(len(variants), 2)

    def test_distinct_personality_voices_for_same_activity(self):
        seen = set()
        for arch in ('explorer', 'craftsman', 'homebody', 'social'):
            thought, _ = expression.choice_thought(
                'read_book', factor='personality', char={'personality': arch}, seed='same-seed'
            )
            seen.add(thought)
        self.assertGreaterEqual(len(seen), 3)

    def test_weather_grounding_never_invents_rain_on_clear_day(self):
        for i in range(20):
            thought, _ = expression.choice_thought(
                'read_book', factor='plan', char={'personality': 'homebody'}, weather='clear', seed=f's-{i}'
            )
            self.assertNotIn('雨', thought)

    def test_plan_expression_avoids_personality_labels(self):
        for arch in ('default', 'explorer', 'craftsman', 'homebody', 'social'):
            for weather in ('clear', 'rain', 'storm'):
                primary, secondary, reason = expression.plan_expression(
                    top_action='read_book',
                    secondary_actions=['fishing', 'write_notes'],
                    char={'personality': arch},
                    weather=weather,
                    seed=f'{arch}:{weather}',
                )
                self.assertTrue(primary and secondary and reason)
                for text in (primary, secondary, reason):
                    for banned in BANNED_MECHANICAL_TERMS:
                        self.assertNotIn(banned, text)

    def test_world_snapshot_separates_internal_reason_and_sanitizes_legacy_saves(self):
        with TemporaryDirectory() as folder:
            db = Path(folder) / 'expr.sqlite3'
            start = _hkt(2027, 2, 1, 10, 0)
            with patch('backend.world.time.time', return_value=start) as clock:
                world = World(db, 2, 8, expanded=True)
                world.advance()
                clock.return_value = start + 15
                world.advance()
                snap = world.snapshot()
                # Goal uses personal wish phrasing & preserves accurate numerical stage/total
                goals = snap['life']['autonomy']['goals']
                rocket_goal = next(g for g in goals if g['id'] == 'rocket')
                self.assertEqual('想亲手造一枚小火箭', rocket_goal['title'])
                self.assertEqual((0, 4), (rocket_goal['stage'], rocket_goal['total']))

                # Current activity has clean player-facing text and frozen reason across repeated polls
                act1 = snap['life']['activity']
                self.assertIsNotNone(act1)
                for banned in BANNED_MECHANICAL_TERMS:
                    self.assertNotIn(banned, act1['reason'])
                snap2 = world.snapshot()
                self.assertEqual(act1['reason'], snap2['life']['activity']['reason'])

                # Internal reason is recorded separately in persisted state
                dbg = world.debug_state()
                self.assertTrue(dbg['choices'] and dbg['choices'][-1].get('internal_reason'))

                # Simulate legacy saved robotic text in DB and verify snapshot sanitizes it cleanly
                with world._change(notify=False) as state:
                    state['life']['activity']['label'] = '吃炒菜和米饭'
                    state['life']['activity']['reason'] = '出于「好奇探索」的性格倾向，眼下正好想去看书。'
                sanitized = world.snapshot()
                self.assertEqual('吃热菜米饭', sanitized['life']['activity']['label'])
                for banned in BANNED_MECHANICAL_TERMS:
                    self.assertNotIn(banned, sanitized['life']['activity']['reason'])
