import http.client
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from threading import Thread
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from harness import wait_for_announcement  # noqa: E402


PROJECT = Path(__file__).resolve().parents[1]
EXTRACT = "猪笼草是一类具有捕虫笼的食虫植物。"
ARTICLE = {
    "index": 1,
    "pageid": 1357,
    "title": "猪笼草",
    "fullurl": "https://zh.wikipedia.org/wiki/猪笼草",
    "extract": EXTRACT,
}


class ControlledProvider(BaseHTTPRequestHandler):
    def do_GET(self):
        query = parse_qs(urlsplit(self.path).query).get("gsrsearch", [""])[0]
        if query == "连接错了入口":
            self.respond({"wrong_service": "success"})
            return
        pages = [ARTICLE] if query == "猪笼草" else []
        self.respond({"query": {"pages": pages}})

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.headers.get("Authorization") != "Bearer fixture-api-key":
            self.send_error(401)
            return
        user = json.loads(request["messages"][-1]["content"])
        if self.server.previous_event not in user.get("history", []):
            self.send_error(422)
            return
        if any(material.get("content") == EXTRACT for material in user.get("materials", [])):
            candidate = {
                "action": "place_pitcher_plant",
                "tendency": 0.75,
                "attraction": 0.8,
                "pullback": 0.25,
                "reason": "我想在窗边观察捕虫笼。",
                "source_id": "wiki-1357",
                "evidence": "具有捕虫笼",
            }
            reply = {
                "interpretation": "捕虫笼是我想近看这盆植物的原因。",
                "candidates": [candidate, {**candidate, "action": "paint_the_house"}],
            }
        elif "materials" not in user:
            reply = {"goal": "在窗边观察一盆有趣的植物", "query": "猪笼草"}
        else:
            self.send_error(422)
            return
        self.respond({"choices": [{"message": {"content": json.dumps(reply, ensure_ascii=False)}}]})

    def respond(self, payload):
        body = json.dumps(payload).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class DecisionTests(unittest.TestCase):
    def setUp(self):
        self.provider = ThreadingHTTPServer(("127.0.0.1", 0), ControlledProvider)
        self.thread = Thread(target=self.provider.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.provider.server_close)
        self.addCleanup(self.thread.join, 3)
        self.addCleanup(self.provider.shutdown)
        self.base_url = f"http://127.0.0.1:{self.provider.server_port}"

    def probe_source(self, query):
        return subprocess.run(
            [sys.executable, "-m", "backend.decision", "source", query],
            cwd=PROJECT,
            env={**os.environ, "FISH_WIKI_API_URL": f"{self.base_url}/w/api.php"},
            capture_output=True,
            text=True,
            timeout=15,
        )

    def test_source_probe_returns_actual_query_material_and_link(self):
        probe = self.probe_source("猪笼草")
        self.assertEqual(probe.returncode, 0, probe.stderr)
        result = json.loads(probe.stdout)
        self.assertEqual(result["query"], "猪笼草")
        self.assertEqual(result["status"], "ok")
        material, = result["materials"]
        self.assertEqual(material["type"], "extract")
        self.assertEqual(material["content"], EXTRACT)
        self.assertEqual(material["url"], ARTICLE["fullurl"])
        self.assertTrue(material["retrieved_at"])

    def test_incompatible_source_response_preserves_the_failed_query(self):
        probe = self.probe_source("连接错了入口")
        self.assertNotEqual(probe.returncode, 0)
        result = json.loads(probe.stdout)
        self.assertEqual((result["query"], result["status"], result["materials"]), ("连接错了入口", "error", []))
        self.assertTrue(result["error"])

    def test_courtyard_decision_uses_source_and_prior_experience_with_controlled_providers(self):
        env = {
            **os.environ,
            "FISH_MODEL_URL": f"{self.base_url}/v1/chat/completions",
            "FISH_MODEL_NAME": "controlled-test-fixture",
            "FISH_MODEL_API_KEY": "fixture-api-key",
            "FISH_WIKI_API_URL": f"{self.base_url}/w/api.php",
        }
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        server = subprocess.Popen(
            [sys.executable, "-m", "backend.server", "--db", str(Path(temp.name) / "demo.sqlite3"),
             "--port", "0", "--controlled", "--start-delay", "0", "--duration", "0.1"],
            cwd=PROJECT, env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        )
        self.addCleanup(server.stdout.close)
        self.addCleanup(server.wait, timeout=5)
        self.addCleanup(server.terminate)
        announcement = wait_for_announcement(server)
        self.assertTrue(announcement.startswith("Listening on http://127.0.0.1:"), announcement)
        port = int(announcement.rsplit(":", 1)[-1])

        def request(method, path, body=None):
            client = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
            try:
                encoded = json.dumps(body).encode() if body is not None else None
                client.request(method, path, encoded, {"Content-Type": "application/json"})
                response = client.getresponse()
                return response.status, json.load(response)
            finally:
                client.close()

        def wait_for_transition(predicate):
            stop = time.monotonic() + 5
            while time.monotonic() < stop:
                status, world = request("GET", "/api/world")
                self.assertEqual(status, 200)
                if predicate(world):
                    return world
                time.sleep(0.03)
            self.fail(f"World did not reach the expected transition: {world}")

        status, _ = request("POST", "/api/test/decision", {"action": "pull_out_chair", "request_id": "earlier-work"})
        self.assertEqual(status, 202)
        before = wait_for_transition(lambda world: bool(world["events"]))
        event, = before["events"]
        self.provider.previous_event = {"id": event["id"], "summary": event["summary"]}

        status, accepted = request("POST", "/api/start", {})
        self.assertEqual(status, 202, accepted)
        after = wait_for_transition(lambda world: len(world["events"]) == 2 or world["status"] == "error")
        self.assertNotEqual(after["status"], "error", after.get("error"))
        decision = after["decision"]
        self.assertEqual(decision["query"], "猪笼草")
        self.assertEqual(decision["materials"][0]["content"], EXTRACT)
        self.assertEqual(decision["context"]["history"][0]["id"], event["id"])
        self.assertEqual(decision["previous_decision_id"], before["decision"]["id"])
        self.assertIn(event["summary"], decision["trigger"])
        self.assertEqual(after["decisions"][0], before["decision"])
        candidate, = decision["candidates"]
        self.assertEqual(candidate["action"], "place_pitcher_plant")
        self.assertEqual(candidate["evidence"], "具有捕虫笼")
        self.assertAlmostEqual(candidate["weight"], 0.45)
        self.assertEqual(decision["selected"], "place_pitcher_plant")
        placed = [item for item in after["land"]["objects"] if item["anchor"] == "window_sill"]
        plant, = placed
        placement = after["events"][-1]
        self.assertEqual(placement["id"], plant["event_id"])
        self.assertEqual(placement["decision_id"], decision["id"])
