import unittest
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from backend import autonomy, flowerpots, manor
from backend.world import World


class FlowerpotActivities(unittest.TestCase):
    def test_autonomous_care_is_independent_and_persists_across_offline_days(self):
        start = datetime(2026, 12, 4, 7, tzinfo=manor.ZONE).timestamp()
        now = start
        with TemporaryDirectory() as directory, patch('backend.world.time.time', lambda: now):
            path = Path(directory) / 'world.sqlite3'
            world = World(path, 0, 1, expanded=True, threejs=True)
            world.advance()
            with world._change() as state:
                routine = state['life']
                routine['autonomy']['seed'] = 'ornamental-tests'
                routine['manor']['crop'] = {'sown_at': start, 'sprouts_at': start + 240}

            # Run the normal resident chooser and phase executor against the simulation clock.
            for elapsed in range(0, 12 * 3600, 300):
                now = start + elapsed
                world.advance(throttle_absence=False)
            before = world.snapshot()['life']['manor']
            pots = before['flowerpots']
            self.assertTrue(all(pot['planted_at'] and pot['watered_at'] for pot in pots.values()))
            self.assertEqual(len({pot['planted_at'] for pot in pots.values()}), 3)
            for key, pot in pots.items():
                self.assertEqual(pot['development'], .043, key)
                self.assertEqual(pot['moisture'], 1., key)

            reopened = World(path, 0, 1, expanded=True, threejs=True)
            self.assertEqual(pots, reopened.snapshot()['life']['manor']['flowerpots'])
            now += 86400
            progressed = reopened.snapshot()['life']['manor']
            for key, pot in progressed['flowerpots'].items():
                rate = flowerpots.VARIETIES[key][1]
                self.assertAlmostEqual(pot['development'], .043 + rate * 1.34)
                self.assertGreater(pot['development'], .043 + rate * .70)
                self.assertAlmostEqual(pot['moisture'], .58)
            self.assertEqual(before['crop'], progressed['crop'])
            now += 14 * 86400
            reopened.advance()
            mature = reopened.snapshot()['life']['manor']['flowerpots']
            self.assertTrue(all(pot['development'] == 1. and pot['moisture'] == 0. for pot in mature.values()))
            self.assertEqual({key: pot['watered_at'] for key, pot in pots.items()},
                             {key: pot['watered_at'] for key, pot in mature.items()})

    def test_legacy_manor_keeps_its_activity_catalog_and_save_shape(self):
        with TemporaryDirectory() as directory:
            world = World(Path(directory) / 'world.sqlite3', 0, 1, expanded=True)
            world.advance()
            routine = world._read()['life']
            self.assertNotIn('flowerpots', routine['manor'])
            self.assertFalse(autonomy.available('plant_flowers', routine, world.game_time({'life': routine})))
            self.assertNotIn('plant_flowers', world.debug_state()['registry'])
