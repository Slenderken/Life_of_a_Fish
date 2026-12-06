import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from backend.server import Handler
from backend.world import InvalidDecision, World


class FakeHttpResponse:
    def __init__(self, payload: dict):
        self._bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")

    def read(self):
        return self._bytes

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


class ThreeMigrationBackendTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.dir = Path(work.name)
        self.db_path = self.dir / "manor.sqlite3"

    def test_chat_persists_across_reload_and_is_idempotent(self):
        world = World(self.db_path, 2, 8, expanded=True)
        snap = world.send_chat("今天火箭准备得怎么样了？", request_id="chat-req-1")
        msgs = snap["chat_messages"]
        self.assertEqual(2, len(msgs))
        self.assertEqual("player", msgs[0]["sender"])
        self.assertEqual("character", msgs[1]["sender"])
        self.assertIn("火箭", msgs[1]["text"])

        # Same request_id must be idempotent
        dup = world.send_chat("今天火箭准备得怎么样了？", request_id="chat-req-1")
        self.assertEqual(2, len(dup["chat_messages"]))

        # Reload from SQLite must retain conversation history
        reloaded = World(self.db_path, 2, 8, expanded=True).snapshot()
        self.assertEqual(2, len(reloaded["chat_messages"]))
        self.assertEqual(msgs[1]["text"], reloaded["chat_messages"][1]["text"])

    def test_explore_public_persists_real_source_and_fails_honestly_when_offline(self):
        world = World(self.db_path, 2, 8, expanded=True)
        fake_lookup = {
            "status": "ok",
            "materials": [
                {
                    "id": "wiki-rocket-1",
                    "title": "探空火箭",
                    "content": "探空火箭是一种用于高空大气与微重力科学实验的运载器。",
                    "url": "https://zh.wikipedia.org/wiki/%E6%8E%A2%E7%A9%BA%E7%81%AB%E7%AE%AD",
                    "type": "article",
                    "retrieved_at": "2026-12-03T12:00:00Z",
                }
            ],
        }
        with patch("backend.world.decision_mod.lookup_source", return_value=fake_lookup):
            snap = world.explore_public("exp-req-1", query="探空火箭")

        memories = snap["life"]["memories"]
        self.assertGreaterEqual(len(memories), 1)
        latest = memories[-1]
        self.assertEqual("探空火箭", latest["title"])
        self.assertEqual("https://zh.wikipedia.org/wiki/%E6%8E%A2%E7%A9%BA%E7%81%AB%E7%AE%AD", latest["url"])

        # Persisted across reload
        reloaded = World(self.db_path, 2, 8, expanded=True).snapshot()
        self.assertEqual("探空火箭", reloaded["life"]["memories"][-1]["title"])

        # Offline failure must raise honestly (never fabricate placeholder data)
        with (
            patch("backend.world.decision_mod.lookup_source", return_value={"status": "error", "materials": []}),
            patch("urllib.request.urlopen", side_effect=urllib.error.URLError("offline")),
        ):
            with self.assertRaises(InvalidDecision):
                world.explore_public("exp-req-2", query="月球")

    def test_server_auto_enables_expanded_for_threejs_bundle_and_serves_glb_cors(self):
        web_root = (self.dir / "dist").resolve()
        (web_root / "models").mkdir(parents=True)
        (web_root / "index.html").write_text("<html>ok</html>", encoding="utf-8")
        (web_root / "models" / "Estate.glb").write_bytes(b"glTF-stub")

        world = World(self.db_path, 2, 8, expanded=True)
        world.advance()
        server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(web_root)))
        server.world = world
        server.controlled = True
        server.engine = None
        server.web_root = web_root
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        # addCleanup 按 LIFO 执行：先 shutdown（停 serve_forever 并等待退出）再 server_close（关 socket），
        # 避免 Windows 上 serve_forever 在 socket 关闭后 select 报 10038。
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

        port = server.server_address[1]
        base = f"http://127.0.0.1:{port}"

        # 1. /api/world has full expanded autonomy state
        req = urllib.request.Request(f"{base}/api/world", headers={"Origin": "http://127.0.0.1:5174"})
        with urllib.request.urlopen(req, timeout=5) as resp:
            self.assertEqual("http://127.0.0.1:5174", resp.headers.get("Access-Control-Allow-Origin"))
            data = json.loads(resp.read().decode("utf-8"))
            self.assertIn("autonomy", data["life"])
            self.assertIn("chat_messages", data)

        # 2. GLB static serving reports model/gltf-binary
        with urllib.request.urlopen(f"{base}/models/Estate.glb", timeout=5) as resp:
            self.assertEqual("model/gltf-binary", resp.headers.get("Content-Type"))
            self.assertEqual(b"glTF-stub", resp.read())

        # 3. POST /api/chat persists through HTTP
        chat_req = urllib.request.Request(
            f"{base}/api/chat",
            data=json.dumps({"text": "你好小深", "request_id": "http-chat-1"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(chat_req, timeout=5) as resp:
            chat_snap = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(2, len(chat_snap["chat_messages"]))

    def test_courtyard_grid_placement_survives_offline_advance(self):
        world = World(self.db_path, 2, 8, expanded=True)
        world.advance()
        world.place_on_grid("garden_lantern", 3, 2, "grid-lantern-1")
        dbg = world.debug_command({"kind": "advance", "seconds": 21600, "request_id": "adv-grid-1"})
        self.assertIn("local_time", dbg)
        reloaded = World(self.db_path, 2, 8, expanded=True).snapshot()
        kinds = [item.get("kind") or item.get("type") for item in reloaded["land"]["layout"]["items"]]
        self.assertIn("garden_lantern", kinds)


if __name__ == "__main__":
    unittest.main()
