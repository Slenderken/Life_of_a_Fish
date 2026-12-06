"""Gift delivery, anchored placement and the resident's response, on temporary worlds."""
import json
import threading
import unittest
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from backend import life, resident
from backend.server import Handler
from backend.world import InvalidDecision, World


# A schema-2 era life dict: no gifts_pending / inventory / placement_attention yet.
LEGACY_LIFE = {
    'activity': None, 'node': 'yard', 'next_at': 152, 'meals_eaten': 1,
    'computer_sessions': 1, 'fishing_sessions': 0, 'history': [], 'demo': None,
    'schema_version': 2, 'needs': {'hunger': .2, 'fatigue': .2, 'curiosity': .2}, 'needs_at': 100,
    'objects': {'fish': {'state': 'none'}, 'meal': {'state': 'ready', 'kind': 'home_meal'},
                'dish': {'state': 'clean', 'at': 'cupboard'}, 'pantry': {'meals': 3}},
    'wash_defer': 0, 'interests': ['自然', '生活'], 'memories': [], 'insights_used': [],
    'insight_pending': None, 'construction': None, 'venues': [], 'reading': {},
    'next_read_at': 100, 'last_build_at': 0, 'last_visit_at': 0, 'commitments': [],
}


class GiftAndPlacementFlow(unittest.TestCase):
    def setUp(self):
        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.path = Path(work.name) / 'manor.sqlite3'
        self.world = World(self.path, start_delay=2, duration=8)
        clock = patch('backend.world.time.time', return_value=100)
        self.clock = clock.start()
        self.addCleanup(clock.stop)

    def advance(self, now):
        self.clock.return_value = now
        self.world.advance()
        return self.world.snapshot()

    def calm(self, at=112, fatigue=.1, hunger=0, curiosity=0, computer_sessions=1):
        """Quiet urgent needs so gift or placement attention is what chooses next."""
        with self.world._change() as state:
            routine = life.initialize(state, at)
            routine['needs'].update(hunger=hunger, fatigue=fatigue, curiosity=curiosity)
            routine['needs_at'] = at
            routine['computer_sessions'] = computer_sessions
            routine['activity'] = None
            routine['demo'] = None
            routine['next_at'] = at
        return at

    def run_activity(self, at):
        """Schedule one activity with the real chooser, run it to its settle boundary."""
        first = self.advance(at)
        activity = first['life']['activity']
        self.assertIsNotNone(activity, '生活没有安排出活动')
        self.advance(activity['leave_at'])
        settled = self.world.snapshot()
        self.advance(activity['end_at'])
        return settled

    def event_of(self, snapshot, event_id):
        return next(e for e in snapshot['life_events'] if e['id'] == event_id)

    def test_gift_delivery_is_validated_idempotent_and_atomic(self):
        for kind, key in (('golden_statue', 'a'), (None, 'a'), ('tea_set', ' '), ('tea_set', None),
                          ('tea_set', 'x' * 101)):
            with self.subTest(kind=kind, key=key), self.assertRaises(ValueError):
                self.world.send_gift(kind, key)
        self.assertEqual([], self.world.snapshot()['gifts'])
        first = self.world.send_gift('tea_set', 'gift-a')
        gift, = first['gifts']
        self.assertEqual(('delivered', '一套粗陶茶具', None),
                         (gift['status'], gift['label'], gift['destination']))
        self.assertEqual(first, self.world.send_gift('tea_set', 'gift-a'))
        self.assertEqual(1, len(self.world.snapshot()['gifts']))
        with self.assertRaises(InvalidDecision):
            self.world.send_gift('story_book', 'gift-a')
        self.assertEqual(first, self.world.snapshot())
        self.assertEqual(1, len(self.world.snapshot()['life']['gifts_pending']))

    def test_concurrent_duplicate_gifts_commit_one_delivery(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            deliveries = list(pool.map(lambda _: self.world.send_gift('tea_set', 'retry'), range(8)))
        self.assertEqual(1, len({s['gifts'][0]['id'] for s in deliveries}))
        current = self.world.snapshot()
        self.assertEqual(1, len(current['gifts']))
        self.assertEqual(1, len(current['life']['gifts_pending']))
        self.assertEqual(current, self.world.snapshot())

    def test_used_tea_set_traces_its_destination_in_events_and_snapshot(self):
        receipt = self.world.send_gift('tea_set', 'gift-use')
        gift = receipt['gifts'][0]
        self.calm(fatigue=.5)
        settled = self.run_activity(112)
        activity = settled['life']['activity']
        self.assertEqual(('rest', 'use'), (activity['action'], activity.get('gift_intent')))
        self.assertEqual(gift['id'], activity.get('gift_id'))
        event = self.event_of(settled, 'life-' + activity['id'])
        self.assertEqual(gift['id'], event['gift_id'])
        self.assertIn('茶具', event['summary'])
        after = self.world.snapshot()
        settled_gift, = after['gifts']
        self.assertEqual('in_use', settled_gift['status'])
        self.assertEqual('院子里的茶歇处', settled_gift['destination'])
        self.assertEqual(event['id'], settled_gift['disposition_event_id'])
        inventory = after['life']['inventory'][gift['id']]
        self.assertEqual(('gift', 'in_use'), (inventory['origin'], inventory['state']))
        self.assertEqual([], after['life']['gifts_pending'])
        self.assertEqual(0, after['life']['needs']['fatigue'])
        self.assertEqual(after, self.world.send_gift('tea_set', 'gift-use'))

    def test_she_shelves_a_tea_set_she_cannot_use_yet(self):
        self.world.send_gift('tea_set', 'gift-shelve')
        settled = self.run_activity(self.calm(fatigue=0))
        activity = settled['life']['activity']
        self.assertEqual(('rest', 'unbox'), (activity['action'], activity.get('gift_intent')))
        self.assertIn('搁', activity['summary'])
        after = self.world.snapshot()
        self.assertEqual(('shelved', '置物架'), (after['gifts'][0]['status'], after['gifts'][0]['destination']))
        self.assertEqual('shelved', after['life']['inventory'][after['gifts'][0]['id']]['state'])

    def test_she_collects_a_story_book_when_curiosity_is_still_awake(self):
        self.world.send_gift('story_book', 'gift-keep')
        settled = self.run_activity(self.calm(fatigue=.1, curiosity=.3))
        activity = settled['life']['activity']
        self.assertEqual(('rest', 'unbox'), (activity['action'], activity.get('gift_intent')))
        self.assertIn('收', activity['summary'])
        after = self.world.snapshot()
        self.assertEqual(('collected', '书架'), (after['gifts'][0]['status'], after['gifts'][0]['destination']))
        self.assertEqual('collected', after['life']['inventory'][after['gifts'][0]['id']]['state'])

    def test_flower_seeds_are_planted_in_an_existing_garden_corner(self):
        with self.world._change() as state:
            routine = life.initialize(state, 100)
            routine['venues'] = [{'id': 'manor-garden-corner', 'kind': 'garden',
                                  'anchor': 'garden_corner', 'state': 'dry', 'built_at': 100}]
        self.world.send_gift('flower_seeds', 'seeds-use')
        settled = self.run_activity(self.calm(fatigue=.1))
        activity = settled['life']['activity']
        self.assertEqual(('tend_garden', 'use'), (activity['action'], activity.get('gift_intent')))
        after = self.world.snapshot()
        self.assertIn('花种', after['life_events'][-1]['summary'])
        self.assertEqual('in_use', after['gifts'][0]['status'])
        venue, = after['life']['venues']
        self.assertEqual(1, venue['seeds'])
        self.assertEqual('watered', venue['state'])

    def test_flower_seeds_wait_shelved_without_a_garden_corner(self):
        self.world.send_gift('flower_seeds', 'seeds-shelf')
        settled = self.run_activity(self.calm(fatigue=.1))
        activity = settled['life']['activity']
        self.assertEqual(('rest', 'unbox'), (activity['action'], activity.get('gift_intent')))
        after = self.world.snapshot()
        self.assertEqual('shelved', after['gifts'][0]['status'])
        self.assertEqual('置物架', after['gifts'][0]['destination'])

    def test_story_book_is_read_at_the_desk_when_curious(self):
        self.world.send_gift('story_book', 'book-use')
        settled = self.run_activity(self.calm(fatigue=.05, curiosity=.6))
        activity = settled['life']['activity']
        self.assertEqual(('use_computer', 'use'), (activity['action'], activity.get('gift_intent')))
        after = self.world.snapshot()
        self.assertEqual('in_use', after['gifts'][0]['status'])
        self.assertEqual(0, after['life']['needs']['curiosity'])
        self.assertIn('故事集', after['life_events'][-1]['summary'])

    def test_urgent_meal_outranks_a_pending_gift(self):
        self.world.send_gift('tea_set', 'gift-later')
        first = self.advance(self.calm(hunger=.9, fatigue=.1))
        activity = first['life']['activity']
        self.assertEqual('eat_stir_fry', activity['action'])
        self.assertIsNone(activity.get('gift_id'))
        self.assertEqual(1, len(first['life']['gifts_pending']))
        self.assertEqual('delivered', first['gifts'][0]['status'])

    def test_gift_and_placement_survive_restart_and_settle_once(self):
        self.world.send_gift('tea_set', 'keep-me')
        self.world.place_object('porch', 'wind_chime', 'keep-chime')
        self.calm(fatigue=.5)
        before = self.advance(112)
        reopened = World(self.path, 2, 8)
        self.assertEqual(before, reopened.snapshot())
        activity = before['life']['activity']
        self.clock.return_value = activity['leave_at']
        reopened.advance()
        settled = reopened.snapshot()
        reopened.advance()
        self.assertEqual(settled, reopened.snapshot())
        self.clock.return_value = activity['end_at']
        reopened.advance()
        after = reopened.snapshot()
        self.assertEqual('in_use', after['gifts'][0]['status'])
        chime, = after['land']['objects']
        self.assertEqual('kept', chime['disposition'])
        event = self.event_of(after, chime['disposition_event_id'])
        self.assertIn('茶具', event['summary'])
        self.assertIn('风铃', event['summary'])
        self.assertEqual(after, World(self.path, 2, 8).snapshot())

    def test_snapshot_reads_do_not_advance_the_world(self):
        self.world.send_gift('tea_set', 'read-only')
        self.world.place_object('porch', 'wind_chime', 'read-only-place')
        first = self.world.snapshot()
        for _ in range(3):
            self.assertEqual(first, self.world.snapshot())
        self.assertEqual('delivered', first['gifts'][0]['status'])
        self.assertEqual(False, first['land']['objects'][0]['noticed'])
        self.assertEqual([], first['life_events'])
        self.assertEqual('一套粗陶茶具', first['gift_kinds']['tea_set'])
        self.assertEqual('一串贝壳风铃', first['placement_catalog']['kinds']['wind_chime']['label'])
        self.assertIn('porch', first['placement_catalog']['anchors'])

    def test_legacy_life_upgrades_in_place_with_new_defaults(self):
        with self.world._change() as state:
            state['life'] = deepcopy(LEGACY_LIFE)
        self.assertEqual(LEGACY_LIFE, self.world.snapshot()['life'])
        with self.world._change() as state:
            upgraded = life.initialize(state, 100)
        self.assertEqual(resident.VERSION, upgraded['schema_version'])
        for key, value in LEGACY_LIFE.items():
            if key != 'schema_version':
                self.assertEqual(value, upgraded[key], key)
        self.assertEqual([], upgraded['gifts_pending'])
        self.assertEqual({}, upgraded['inventory'])
        self.assertEqual([], upgraded['placement_attention'])
        self.world.send_gift('tea_set', 'legacy-gift')
        self.assertEqual(1, len(self.world.snapshot()['life']['gifts_pending']))

    def test_placement_lands_immediately_and_is_idempotent(self):
        receipt = self.world.place_object('porch', 'wind_chime', 'place-a')
        obj, = receipt['land']['objects']
        self.assertEqual(('wind_chime', 'porch', 'player', False),
                         (obj['type'], obj['anchor'], obj['origin'], obj['noticed']))
        record, = receipt['placements']
        self.assertEqual(('place-a', 'wind_chime', 'porch'),
                         (record['request_id'], record['kind'], record['anchor']))
        self.assertEqual(receipt, self.world.place_object('porch', 'wind_chime', 'place-a'))
        self.assertEqual(1, len(self.world.snapshot()['land']['objects']))
        with self.assertRaises(InvalidDecision):
            self.world.place_object('window_sill', 'wind_chime', 'place-a')
        self.assertEqual(receipt, self.world.snapshot())

    def test_concurrent_duplicate_placements_commit_one_object(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: self.world.place_object('porch', 'wind_chime', 'same'), range(8)))
        self.assertEqual(1, len({s['land']['objects'][0]['id'] for s in results}))
        current = self.world.snapshot()
        self.assertEqual(1, len(current['land']['objects']))
        self.assertEqual(1, len(current['placements']))
        self.assertEqual(current, self.world.snapshot())

    def test_placement_rejects_unknown_inputs_and_occupied_anchors(self):
        for anchor, kind, key in (('roof', 'wind_chime', 'a'), ('porch', 'garden_gnome', 'a'),
                                  ('porch', 'wind_chime', ' '), (None, 'wind_chime', 'a'),
                                  ('porch', None, 'a'), ('porch', 'wind_chime', 'x' * 101)):
            with self.subTest(anchor=anchor, kind=kind, key=key), self.assertRaises(ValueError):
                self.world.place_object(anchor, kind, key)
        self.assertEqual([], self.world.snapshot()['land']['objects'])
        with self.assertRaises(InvalidDecision):
            self.world.place_object('garden_corner', 'wind_chime', 'b')
        self.world.submit_controlled('place_pitcher_plant', 'plant-task')
        settled = self.advance(140)
        self.assertEqual('window_sill', settled['land']['objects'][0]['anchor'])
        with self.assertRaises(InvalidDecision):
            self.world.place_object('window_sill', 'flower_pot', 'c')
        placed = self.world.place_object('garden_corner', 'flower_pot', 'd')
        self.assertEqual('garden_corner', placed['land']['objects'][-1]['anchor'])
        moved = self.world.place_object('porch', 'flower_pot', 'e')
        self.assertEqual(['porch'], [o['anchor'] for o in moved['land']['objects']
                                     if o['type'] == 'flower_pot'])
        self.assertEqual(1, len([o for o in moved['land']['objects'] if o['type'] == 'flower_pot']))
        with self.assertRaises(InvalidDecision):
            self.world.place_object('porch', 'flower_pot', 'f')

    def test_she_keeps_a_wind_chime_at_her_preferred_porch(self):
        self.world.place_object('porch', 'wind_chime', 'chime-a')
        settled = self.run_activity(self.calm())
        self.assertEqual('rest', settled['life']['activity']['action'])
        after = self.world.snapshot()
        obj, = after['land']['objects']
        self.assertEqual(('kept', True, 'porch'), (obj['disposition'], obj['noticed'], obj['anchor']))
        event = self.event_of(after, obj['disposition_event_id'])
        self.assertIn('风铃', event['summary'])
        self.assertIn('正合适', event['summary'])
        self.assertEqual('kept', after['life']['inventory'][obj['id']]['state'])
        self.assertEqual([], after['life']['placement_attention'])

    def test_she_moves_a_window_wind_chime_to_her_preferred_porch(self):
        self.world.place_object('window_sill', 'wind_chime', 'chime-b')
        settled = self.run_activity(self.calm())
        self.assertEqual('use_computer', settled['life']['activity']['action'])
        after = self.world.snapshot()
        obj, = after['land']['objects']
        self.assertEqual(('moved', 'porch'), (obj['disposition'], obj['anchor']))
        event = self.event_of(after, obj['disposition_event_id'])
        self.assertIn('挪到了门廊', event['summary'])
        self.assertEqual('moved', after['life']['inventory'][obj['id']]['state'])

    def test_she_returns_a_player_moved_object_to_her_accepted_spot(self):
        self.world.place_object('porch', 'wind_chime', 'chime-c')
        self.run_activity(self.calm())  # noticed and kept at the porch
        moved = self.world.place_object('window_sill', 'wind_chime', 'chime-c2')
        obj, = moved['land']['objects']
        self.assertEqual((False, 'porch', 'porch'),
                         (obj['noticed'], obj['previous_anchor'], obj['accepted_anchor']))
        self.run_activity(self.calm(at=200))
        after = self.world.snapshot()
        obj, = after['land']['objects']
        self.assertEqual(('returned', 'porch'), (obj['disposition'], obj['anchor']))
        event = self.event_of(after, obj['disposition_event_id'])
        self.assertIn('搬回', event['summary'])
        self.assertEqual('returned', after['life']['inventory'][obj['id']]['state'])

    def test_placements_survive_restart_until_she_next_walks_the_yard(self):
        self.world.place_object('dock_side', 'flower_pot', 'dock-pot')
        before = self.world.snapshot()
        reopened = World(self.path, 2, 8)
        self.assertEqual(before, reopened.snapshot())
        self.calm(fatigue=.1)
        self.clock.return_value = 112
        reopened.advance()
        self.assertEqual('rest', reopened.snapshot()['life']['activity']['action'])
        activity = reopened.snapshot()['life']['activity']
        self.clock.return_value = activity['leave_at']
        reopened.advance()
        after = reopened.snapshot()
        obj, = after['land']['objects']
        self.assertEqual(('moved', 'window_sill'), (obj['disposition'], obj['anchor']))
        self.assertIn('雏菊', self.event_of(after, obj['disposition_event_id'])['summary'])


class GiftRoutes(unittest.TestCase):
    def setUp(self):
        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.world = World(Path(work.name) / 'routes.sqlite3', 2, 8)
        server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=None))
        server.world = self.world
        server.controlled = False
        server.engine = None
        server.web_root = None
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.base = 'http://127.0.0.1:' + str(server.server_port)

    def post(self, path, payload):
        request = urllib.request.Request(
            self.base + path, data=json.dumps(payload).encode(),
            headers={'Content-Type': 'application/json'}, method='POST')
        try:
            with urllib.request.urlopen(request, timeout=5) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as error:
            with error:
                return error.code, json.loads(error.read())

    def test_new_routes_follow_the_narrow_whitelist_and_error_semantics(self):
        status, body = self.post('/api/gifts', {'kind': 'tea_set', 'request_id': 'http-a'})
        self.assertEqual(202, status)
        self.assertEqual('delivered', body['gifts'][0]['status'])
        self.assertEqual(202, self.post('/api/gifts', {'kind': 'tea_set', 'request_id': 'http-a'})[0])
        self.assertEqual(400, self.post('/api/gifts', {'kind': 'nope', 'request_id': 'b'})[0])
        self.assertEqual(400, self.post('/api/gifts', {'kind': 'tea_set'})[0])
        self.assertEqual(409, self.post('/api/gifts', {'kind': 'story_book', 'request_id': 'http-a'})[0])

        status, body = self.post('/api/placements',
                                  {'anchor': 'porch', 'kind': 'wind_chime', 'request_id': 'p1'})
        self.assertEqual(202, status)
        self.assertEqual('wind_chime', body['land']['objects'][0]['type'])
        self.assertEqual(202, self.post('/api/placements',
                                        {'anchor': 'porch', 'kind': 'wind_chime', 'request_id': 'p1'})[0])
        self.assertEqual(409, self.post('/api/placements',
                                        {'anchor': 'porch', 'kind': 'table_lamp', 'request_id': 'p2'})[0])
        self.assertEqual(400, self.post('/api/placements',
                                        {'anchor': 'roof', 'kind': 'wind_chime', 'request_id': 'p3'})[0])
        self.assertEqual(400, self.post('/api/placements', {'kind': 'wind_chime', 'request_id': 'p4'})[0])
        self.assertEqual(404, self.post('/api/teleport', {})[0])

        request = urllib.request.Request(self.base + '/api/world')
        with urllib.request.urlopen(request, timeout=5) as response:
            self.assertEqual(200, response.status)
            world = json.loads(response.read())
        self.assertEqual(world['gifts'], body['gifts'])


if __name__ == '__main__':
    unittest.main()
