"""Tests for direct HTTP Zhihu API integration, per-player credential vault, and connection routes."""
import ast
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import threading
import unittest
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.server import Handler
from backend.world import World
from backend.zhihu import ZhihuSource


class _MockZhihuOpenPlatform:
    """Local HTTP test double for https://developer.zhihu.com."""

    def __init__(self, valid_secrets):
        self.valid_secrets = set(valid_secrets)
        self.requests = []
        self.server = None
        self.thread = None

    def start(self):
        parent = self

        class ZhihuHandler(BaseHTTPRequestHandler):
            def do_GET(self):
                parts = urlsplit(self.path)
                query = parse_qs(parts.query)
                auth = self.headers.get('Authorization', '')
                ts = self.headers.get('X-Request-Timestamp', '')
                secret = auth[len('Bearer '):] if auth.startswith('Bearer ') else ''
                parent.requests.append({
                    'path': parts.path,
                    'query': query,
                    'secret': secret,
                    'has_timestamp': bool(ts and ts.isdigit()),
                })
                if secret not in parent.valid_secrets or not ts:
                    self._reply(200, {'Code': 20001, 'Message': '鉴权失败', 'Data': None})
                    return
                if parts.path == '/api/v1/quota':
                    self._reply(200, {
                        'Code': 0,
                        'Message': 'success',
                        'Data': [
                            {'APIID': 'hot_list', 'APIName': '热榜', 'TotalQuota': 100, 'TotalUsed': 2, 'RemainingQuota': 98},
                            {'APIID': 'zhihu_search', 'APIName': '知乎搜索', 'TotalQuota': 50, 'TotalUsed': 1, 'RemainingQuota': 49},
                        ],
                    })
                    return
                if parts.path == '/api/v1/content/hot_list':
                    self._reply(200, {
                        'Code': 0,
                        'Message': 'success',
                        'Data': {
                            'Total': 1,
                            'Items': [{
                                'Title': '为什么雨后的森林会有泥土清香？',
                                'Url': 'https://www.zhihu.com/question/660012345',
                                'ThumbnailUrl': '',
                                'Summary': '植物分泌的芳香油与土壤放线菌产生的土臭素在雨滴撞击后挥发到空气中。',
                            }],
                        },
                    })
                    return
                if parts.path == '/api/v1/content/zhihu_search':
                    self._reply(200, {
                        'Code': 0,
                        'Message': 'success',
                        'Data': {
                            'HasMore': False,
                            'SearchHashId': 'hash-1',
                            'Items': [{
                                'Title': '室内木屋如何照料蕨类植物？',
                                'ContentType': 'Answer',
                                'ContentID': '99001',
                                'ContentText': '散射光与高湿度是蕨类植物健康生长的关键。',
                                'Url': 'https://www.zhihu.com/question/660098765/answer/99001',
                                'AuthorName': '林间植物志',
                            }],
                        },
                    })
                    return
                if parts.path == '/api/v1/content/question_answers':
                    qurl = (query.get('QuestionUrl') or ['https://www.zhihu.com/question/660012345'])[0]
                    self._reply(200, {
                        'Code': 0,
                        'Message': 'success',
                        'Data': {
                            'Items': [{
                                'ContentType': 'Answer',
                                'ContentToken': 'ans-1',
                                'Url': f'{qurl}/answer/77001',
                                'Summary': '雨滴落到干燥土壤时捕获微小气泡并破裂形成气溶胶，带出土臭素气味。',
                            }],
                            'Paging': {'IsEnd': True},
                        },
                    })
                    return
                self._reply(404, {'Code': 90001, 'Message': 'not found'})

            def _reply(self, status, payload):
                raw = json.dumps(payload, ensure_ascii=False).encode('utf-8')
                self.send_response(status)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def log_message(self, format, *args):
                pass

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), ZhihuHandler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        return f'http://127.0.0.1:{self.server.server_port}'

    def stop(self):
        if self.server:
            self.server.shutdown()
            self.server.server_close()


def _http_json(url, *, method='GET', payload=None, player_id=None):
    headers = {}
    if player_id:
        headers['X-Player-Id'] = player_id
    data = None
    if payload is not None:
        headers['Content-Type'] = 'application/json'
        data = json.dumps(payload).encode('utf-8')
    req = Request(url, data=data, headers=headers, method=method)
    try:
        with urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode('utf-8'))
    except HTTPError as exc:
        try:
            body = exc.read().decode('utf-8')
            return exc.code, json.loads(body) if body else {}
        finally:
            exc.close()


class ZhihuConnectionTests(unittest.TestCase):
    def test_zhihu_module_has_zero_cli_dependency(self):
        source_text = (ROOT / 'backend' / 'zhihu.py').read_text(encoding='utf-8')
        tree = ast.parse(source_text)
        imported = set()
        defined = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported.update(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and node.module:
                imported.add(node.module)
            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                defined.add(node.name)
        self.assertNotIn('subprocess', imported)
        self.assertNotIn('shutil', imported)
        self.assertNotIn('discover_executable', defined)
        self.assertNotIn('zhihu-cli', source_text)

    def test_end_to_end_connect_encrypt_isolate_explore_and_disconnect(self):
        alice_secret = 'zhihu-alice-secret-99887766'
        bad_secret = 'zhihu-invalid-secret-0000'
        mock_zhihu = _MockZhihuOpenPlatform({alice_secret})
        zhihu_base = mock_zhihu.start()
        self.addCleanup(mock_zhihu.stop)

        with TemporaryDirectory() as tmp:
            db_path = Path(tmp) / 'manor.sqlite3'
            world = World(db_path, 2, 8, expanded=True, threejs=True)
            world.zhihu_base_url = zhihu_base

            # Create a second player world for strict isolation testing
            bob_world = world.create_world('player-bob', '阿波', 'explorer', 'req-bob-adopt')['world_id']

            app_server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=None))
            app_server.world = world
            app_server.controlled = True
            app_server.engine = None
            app_server.source = None
            app_server.web_root = None
            t = threading.Thread(target=app_server.serve_forever, daemon=True)
            t.start()
            self.addCleanup(app_server.server_close)
            self.addCleanup(app_server.shutdown)
            base = f'http://127.0.0.1:{app_server.server_port}'

            # 1. Initially disconnected
            code, status = _http_json(f'{base}/api/zhihu/status', player_id='local-player')
            self.assertEqual(200, code)
            self.assertFalse(status['connected'])
            self.assertEqual('http', status['api_mode'])
            self.assertFalse(status['cli_available'])

            # 2. Invalid secret rejected with 401 and never echoed
            code, err = _http_json(
                f'{base}/api/zhihu/connect',
                method='POST',
                payload={'access_secret': bad_secret},
                player_id='local-player',
            )
            self.assertEqual(401, code)
            self.assertEqual('auth', err.get('kind'))
            self.assertNotIn(bad_secret, json.dumps(err))

            # 3. Valid secret validated via official /api/v1/quota ONLY (no business quota consumed)
            mock_zhihu.requests.clear()
            code, connected = _http_json(
                f'{base}/api/zhihu/connect',
                method='POST',
                payload={'access_secret': alice_secret},
                player_id='local-player',
            )
            self.assertEqual(200, code)
            self.assertTrue(connected['connected'])
            self.assertEqual('••••7766', connected['masked_hint'])
            self.assertNotIn(alice_secret, json.dumps(connected))
            self.assertEqual(['/api/v1/quota'], [r['path'] for r in mock_zhihu.requests])
            self.assertTrue(mock_zhihu.requests[0]['has_timestamp'])
            self.assertEqual(alice_secret, mock_zhihu.requests[0]['secret'])

            # 4. Plaintext secret never appears in SQLite file or world snapshot
            db_bytes = db_path.read_bytes()
            self.assertNotIn(alice_secret.encode('utf-8'), db_bytes)
            _, snap = _http_json(f'{base}/api/world', player_id='local-player')
            self.assertNotIn(alice_secret, json.dumps(snap))

            # 5. Strict per-player isolation: player-bob is still disconnected and CANNOT use Alice's secret
            code, bob_status = _http_json(f'{base}/api/zhihu/status', player_id='player-bob')
            self.assertEqual(200, code)
            self.assertFalse(bob_status['connected'])
            mock_zhihu.requests.clear()
            code, bob_err = _http_json(
                f'{base}/api/zhihu/explore?world_id={bob_world}',
                method='POST',
                payload={'request_id': 'bob-exp-1', 'query': '蕨类植物'},
                player_id='player-bob',
            )
            self.assertEqual(409, code)
            self.assertEqual([], mock_zhihu.requests)

            # 6. Connected player's AI character explores Zhihu using her own secret
            mock_zhihu.requests.clear()
            code, explored = _http_json(
                f'{base}/api/zhihu/explore',
                method='POST',
                payload={'request_id': 'alice-exp-1', 'query': '蕨类植物'},
                player_id='local-player',
            )
            self.assertEqual(200, code)
            self.assertTrue(any(r['path'] == '/api/v1/content/zhihu_search' and r['secret'] == alice_secret for r in mock_zhihu.requests))
            memories = explored.get('life', {}).get('memories') or []
            self.assertTrue(any('蕨类植物' in m.get('title', '') for m in memories))
            self.assertNotIn(alice_secret, json.dumps(explored))

            # 7. Disconnect removes credential cleanly
            code, disc = _http_json(
                f'{base}/api/zhihu/disconnect',
                method='POST',
                payload={},
                player_id='local-player',
            )
            self.assertEqual(200, code)
            self.assertFalse(disc['connected'])
            self.assertIsNone(world.zhihu_source_for('local-player'))


if __name__ == '__main__':
    unittest.main()
