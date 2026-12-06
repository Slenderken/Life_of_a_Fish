import argparse
import json
import logging
import math
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from . import courtyard, outdoor_nav, personalities
from .decision import ChatGenerator, DecisionEngine, DecisionError
from .world import ACTIONS, DEFER, DEFAULT_WORLD_ID, ForbiddenAccess, InvalidDecision, World
from .zhihu import SourceError as ZhihuSourceError, ZhihuSource


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".wasm": "application/wasm",
        ".glb": "model/gltf-binary",
        ".gltf": "model/gltf+json",
        ".ttf": "font/ttf",
        ".otf": "font/otf",
        ".woff2": "font/woff2",
        ".svg": "image/svg+xml",
        ".mjs": "application/javascript",
    }

    def _cors_origin(self):
        origin = (self.headers.get("Origin") or "").strip()
        if not origin:
            return None
        if origin == "null":
            return "null"
        parts = urlsplit(origin)
        if parts.scheme in {"http", "https"} and parts.hostname in {"127.0.0.1", "localhost", "::1"}:
            return origin
        return None

    def _send_cors_headers(self):
        origin = self._cors_origin()
        if origin is not None:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Player-Id")
            self.send_header("Vary", "Origin")

    def do_OPTIONS(self):
        self.send_response(204)
        self._send_cors_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def send_json(self, status, payload):
        encoded = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self._send_cors_headers()
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def _route_and_query(self):
        parts = urlsplit(self.path)
        query = parse_qs(parts.query, keep_blank_values=False)
        return parts.path, query

    def _player_id(self):
        raw = self.headers.get("X-Player-Id")
        return raw.strip() if raw and raw.strip() else None

    def _world_id(self, query, payload=None):
        if isinstance(payload, dict) and payload.get("world_id"):
            return str(payload["world_id"])
        vals = query.get("world_id")
        if vals:
            return vals[0]
        return DEFAULT_WORLD_ID

    def do_GET(self):
        route, query = self._route_and_query()
        player_id = self._player_id()
        try:
            if route == "/api/world":
                wid = self._world_id(query)
                self.send_world(200, self.server.world.snapshot(world_id=wid, player_id=player_id))
            elif route == "/api/pond":
                wid = self._world_id(query)
                self.send_json(200, {"pond": self.server.world.pond_state(world_id=wid, player_id=player_id)})
            elif route == "/api/personalities":
                self.send_json(200, {"personalities": personalities.catalog()})
            elif route == "/api/worlds":
                self.send_json(200, {"worlds": self.server.world.list_worlds(player_id)})
            elif route.startswith("/api/worlds/") and "/" not in route[len("/api/worlds/"):]:
                wid = route[len("/api/worlds/"):]
                self.send_world(200, self.server.world.snapshot(world_id=wid, player_id=player_id))
            elif route == "/api/public/place":
                place_id = (query.get("place_id") or ["lakeside_plaza"])[0]
                self.send_json(200, self.server.world.public_place(place_id))
            elif route == "/api/zhihu/status":
                refresh = (query.get("refresh") or ["0"])[0] in {"1", "true", "yes"}
                conn = self.server.world.zhihu_connection_status(player_id, refresh_quota=refresh)
                state = self.server.world.knowledge_state()
                state.update(conn)
                state["cli_available"] = False
                state["api_mode"] = "http"
                state["model_configured"] = self.server.engine is not None
                state["baidu_enabled"] = False
                self.send_json(200, state)
            elif route == "/api/social/visits":
                wid = self._world_id(query)
                self.send_json(200, {"visits": self.server.world.list_private_visits(wid, player_id)})
            elif route == "/api/test/autonomy" and self.server.controlled:
                wid = self._world_id(query)
                self.send_json(200, self.server.world.debug_state(world_id=wid, player_id=player_id))
            elif self.static_allowed():
                super().do_GET()
            else:
                self.send_json(404, {"error": "没有这个页面。"})
        except ForbiddenAccess as error:
            self.send_json(403, {"error": str(error)})
        except KeyError as error:
            self.send_json(404, {"error": str(error).strip("'")})
        except ValueError as error:
            self.send_json(400, {"error": str(error)})

    def do_HEAD(self):
        if self.static_allowed():
            super().do_HEAD()
        else:
            self.send_error(404)

    def static_allowed(self):
        if self.server.web_root is None or self.path.startswith("/api/"):
            return False
        target = Path(self.translate_path(self.path)).resolve()
        return target.is_relative_to(self.server.web_root)

    def list_directory(self, path):
        self.send_error(404)

    def do_POST(self):
        route, query = self._route_and_query()
        player_id = self._player_id()
        allowed = {
            "/api/start", "/api/postcards", "/api/chat", "/api/explore/public",
            "/api/zhihu/connect", "/api/zhihu/disconnect", "/api/zhihu/explore",
            "/api/visits", "/api/gifts", "/api/placements", "/api/pond/feed",
            "/api/worlds", "/api/playstyle", "/api/courtyard/grid", "/api/furnishings", "/api/furnishings/preview",
            "/api/social/outings", "/api/social/outings/cancel",
            "/api/social/visits/propose", "/api/social/visits/decide",
            "/api/social/visits/revoke", "/api/social/visits/unavailable",
            "/api/interests",
        }
        controlled_routes = {"/api/test/decision", "/api/test/life", "/api/test/autonomy", "/api/social/settle", "/api/courtyard/renovation"}
        if route not in allowed and not (route in controlled_routes and self.server.controlled):
            self.send_json(404, {"error": "没有这个入口。"})
            return
        try:
            payload = self.read_json()
            wid = self._world_id(query, payload)
            if route == "/api/worlds":
                if not player_id:
                    raise ValueError("领养角色需要通过 X-Player-Id 提供玩家身份。")
                if payload.keys() - {"name", "personality", "request_id", "appearance"}:
                    raise ValueError("领养请求包含未知字段。")
                created = self.server.world.create_world(
                    player_id, payload.get("name"), payload.get("personality"),
                    payload.get("request_id"), appearance=payload.get("appearance"),
                )
                self.send_json(201, created)
                return
            if route == "/api/playstyle":
                if payload.keys() - {"mode", "request_id", "world_id"}:
                    raise ValueError("切换玩法偏好只接受 mode 和 request_id。")
                result = self.server.world.set_play_style(
                    payload.get("mode"), payload.get("request_id"), world_id=wid, player_id=player_id
                )
                self.send_world(200, result)
                return
            if route == "/api/interests":
                if payload.keys() - {"interests", "world_id"}:
                    raise ValueError("设置兴趣只接受 interests。")
                result = self.server.world.set_interests(
                    payload.get("interests"), world_id=wid, player_id=player_id
                )
                self.send_world(200, result)
                return
            if route == "/api/furnishings/preview":
                if payload.keys() - {"kind", "grid", "turns", "object_id", "world_id"}:
                    raise ValueError("摆放预览包含未知字段。")
                self.send_json(200, self.server.world.furnishing_preview(payload, world_id=wid, player_id=player_id))
                return
            if route == "/api/furnishings":
                if payload.keys() - {"action", "kind", "target", "turns", "object_id", "revision", "request_id", "world_id"}:
                    raise ValueError("摆放请求包含未知字段。")
                self.send_world(202, self.server.world.edit_furnishing(payload, world_id=wid, player_id=player_id))
                return
            if route == "/api/courtyard/grid":
                if payload.keys() - {"kind", "x", "y", "request_id", "world_id"}:
                    raise ValueError("网格摆放只接受 kind、x、y 和 request_id。")
                result = self.server.world.place_on_grid(
                    payload.get("kind"), payload.get("x"), payload.get("y"),
                    payload.get("request_id"), world_id=wid, player_id=player_id,
                )
                self.send_world(202, result)
                return
            if route == "/api/courtyard/renovation":
                if payload.keys() - {"action", "trigger_reason", "force", "world_id"}:
                    raise ValueError("庭院改造包含未知参数。")
                op = payload.get("action", "start")
                if op == "start":
                    result = self.server.world.start_renovation(
                        world_id=wid, player_id=player_id,
                        trigger_reason=payload.get("trigger_reason"), force=bool(payload.get("force")),
                    )
                elif op == "step":
                    result = self.server.world.step_renovation(world_id=wid, player_id=player_id)
                else:
                    raise ValueError("庭院改造只支持 start 或 step。")
                self.send_world(202, result)
                return
            if route == "/api/social/outings":
                if payload.keys() - {"place_id", "start_at", "end_at", "reason", "request_id", "world_id"}:
                    raise ValueError("外出行程包含未知参数。")
                if payload.get("start_at") is None or payload.get("end_at") is None:
                    raise ValueError("外出行程需要 start_at 和 end_at。")
                outing = self.server.world.schedule_outing(
                    wid, player_id, payload.get("place_id", "lakeside_plaza"),
                    payload["start_at"], payload["end_at"],
                    reason=payload.get("reason", ""), request_id=payload.get("request_id"),
                )
                self.send_json(202, {"outing": outing})
                return
            if route == "/api/social/outings/cancel":
                if payload.keys() - {"outing_id", "reason", "world_id"} or not payload.get("outing_id"):
                    raise ValueError("取消外出需要 outing_id。")
                outing = self.server.world.cancel_outing(
                    wid, player_id, payload["outing_id"],
                    reason=payload.get("reason", "临时改了主意，取消了这次外出。"),
                )
                self.send_json(200, {"outing": outing})
                return
            if route == "/api/social/visits/propose":
                allowed_keys = {"host_world_id", "guest_world_id", "initiator_world_id", "scheduled_at",
                                "duration", "reason", "request_id", "world_id"}
                if payload.keys() - allowed_keys:
                    raise ValueError("发起拜访包含未知参数。")
                initiator = payload.get("initiator_world_id") or wid
                visit = self.server.world.propose_private_visit(
                    payload.get("host_world_id"), payload.get("guest_world_id"), initiator, player_id,
                    payload.get("scheduled_at"), payload.get("duration"),
                    reason=payload.get("reason", ""), request_id=payload.get("request_id"),
                )
                self.send_json(202, {"visit": visit})
                return
            if route == "/api/social/visits/decide":
                if payload.keys() - {"visit_id", "decision", "reason", "world_id"} or not payload.get("visit_id"):
                    raise ValueError("回应拜访需要 visit_id。")
                visit = self.server.world.decide_private_visit(
                    payload["visit_id"], wid, player_id,
                    decision=payload.get("decision"), reason=payload.get("reason"),
                )
                self.send_json(200, {"visit": visit})
                return
            if route == "/api/social/visits/revoke":
                if payload.keys() - {"visit_id", "reason", "world_id"} or not payload.get("visit_id"):
                    raise ValueError("撤销拜访需要 visit_id。")
                visit = self.server.world.revoke_private_visit(
                    payload["visit_id"], wid, player_id,
                    reason=payload.get("reason", "临时有别的安排，撤销了这次拜访同意。"),
                )
                self.send_json(200, {"visit": visit})
                return
            if route == "/api/social/visits/unavailable":
                if payload.keys() - {"visit_id", "reason", "world_id"} or not payload.get("visit_id"):
                    raise ValueError("标记拜访受阻需要 visit_id。")
                visit = self.server.world.mark_visit_unavailable(
                    payload["visit_id"], wid, player_id,
                    reason=payload.get("reason", "到访前临时受阻，未能成行。"),
                )
                self.send_json(200, {"visit": visit})
                return
            if route == "/api/social/settle":
                self.send_json(200, self.server.world.settle_social(now=payload.get("now")))
                return
            if route == "/api/test/autonomy":
                self.send_json(200, self.server.world.debug_command(payload, world_id=wid, player_id=player_id))
                return
            if route == "/api/visits":
                if payload.keys() - {"seen_ids", "world_id"} or "seen_ids" not in payload:
                    raise ValueError("回访只接受已见事件编号。")
                self.send_world(200, self.server.world.mark_visit(payload["seen_ids"], world_id=wid, player_id=player_id))
                return
            if route == "/api/test/life":
                request_id = payload.get("request_id")
                if set(payload) != {"request_id"} or not isinstance(request_id, str) or not 1 <= len(request_id) <= 100:
                    raise ValueError("生活验收需要有效的请求编号。")
                self.send_world(202, self.server.world.start_life_demo(request_id))
                return
            if route == "/api/postcards":
                if payload.keys() - {"text", "request_id", "world_id"} or not {"text", "request_id"} <= payload.keys():
                    raise ValueError("寄信需要正文和请求编号。")
                result = self.server.world.send_postcard(payload["text"], payload["request_id"], world_id=wid, player_id=player_id)
                self.send_world(202, result)
                return
            if route == "/api/chat":
                if payload.keys() - {"text", "request_id", "world_id"} or not {"text", "request_id"} <= payload.keys():
                    raise ValueError("聊天需要正文和请求编号。")
                result = self.server.world.send_chat(payload["text"], payload["request_id"], world_id=wid, player_id=player_id)
                self.send_world(200, result)
                return
            if route == "/api/explore/public":
                if payload.keys() - {"query", "request_id", "world_id"} or "request_id" not in payload:
                    raise ValueError("公开网络探索需要请求编号。")
                result = self.server.world.explore_public(
                    payload["request_id"], query=payload.get("query"), world_id=wid, player_id=player_id
                )
                self.send_world(200, result)
                return
            if route == "/api/zhihu/connect":
                if payload.keys() - {"access_secret"} or "access_secret" not in payload:
                    raise ValueError("连接知乎只接受 access_secret 字段。")
                secret = payload.get("access_secret")
                if not isinstance(secret, str) or not 1 <= len(secret.strip()) <= 512:
                    raise ValueError("请粘贴有效的知乎 Access Secret。")
                clean_secret = secret.strip()
                try:
                    source = ZhihuSource(clean_secret, base_url=self.server.world.zhihu_base_url)
                    quota = source.check_quota()
                except ZhihuSourceError as exc:
                    status_code = {
                        "auth": 401,
                        "rate_limited": 429,
                        "timeout": 504,
                    }.get(exc.kind, 502)
                    self.send_json(status_code, {"error": str(exc), "kind": exc.kind})
                    return
                status = self.server.world.set_zhihu_credential(player_id, clean_secret, quota=quota)
                if not self.server.controlled:
                    threading.Thread(
                        target=self.server.world.refresh_hot_list,
                        args=(source,),
                        kwargs={"force": True},
                        daemon=True,
                    ).start()
                self.send_json(200, status)
                return
            if route == "/api/zhihu/disconnect":
                if payload:
                    raise ValueError("断开知乎连接不接受附加参数。")
                status = self.server.world.clear_zhihu_credential(player_id)
                self.send_json(200, status)
                return
            if route == "/api/zhihu/explore":
                if payload.keys() - {"query", "request_id", "world_id"} or "request_id" not in payload:
                    raise ValueError("知乎探索需要请求编号。")
                result = self.server.world.explore_zhihu(
                    payload["request_id"], query=payload.get("query"), world_id=wid, player_id=player_id
                )
                self.send_world(200, result)
                return
            if route == "/api/gifts":
                if payload.keys() - {"kind", "request_id", "world_id"} or not {"kind", "request_id"} <= payload.keys():
                    raise ValueError("送礼需要礼物类型和请求编号。")
                result = self.server.world.send_gift(payload["kind"], payload["request_id"], world_id=wid, player_id=player_id)
                self.send_world(202, result)
                return
            if route == "/api/placements":
                if payload.keys() - {"anchor", "kind", "request_id", "world_id"} or not {"anchor", "kind", "request_id"} <= payload.keys():
                    raise ValueError("摆放需要锚点、物件类型和请求编号。")
                result = self.server.world.place_object(
                    payload["anchor"], payload["kind"], payload["request_id"], world_id=wid, player_id=player_id)
                self.send_world(202, result)
                return
            if route == "/api/pond/feed":
                allowed_keys = {"request_id", "fed_fish_ids", "ration_count", "target", "scatter_only", "source", "world_id"}
                if payload.keys() - allowed_keys:
                    raise ValueError("喂鱼请求包含未知参数。")
                result = self.server.world.feed_pond(
                    request_id=payload.get("request_id"),
                    fed_fish_ids=payload.get("fed_fish_ids"),
                    ration_count=payload.get("ration_count"),
                    target=payload.get("target"),
                    scatter_only=bool(payload.get("scatter_only", False)),
                    source=payload.get("source", "player"),
                    world_id=wid,
                    player_id=player_id,
                )
                self.send_world(200, result)
                return
            if route == "/api/start":
                if payload.keys() - {"world_id"}:
                    raise ValueError("开始探索的请求只接受空 JSON 对象或 world_id。")
                self.start_exploration(world_id=wid, player_id=player_id)
                return
            if payload.keys() - {"action", "request_id"}:
                raise ValueError("这个动作不接受附加参数。")
            action, request_id = payload.get("action"), payload.get("request_id")
            if not isinstance(action, str) or (action != DEFER and action not in ACTIONS):
                raise ValueError("请提供已知的动作。")
            if not isinstance(request_id, str) or not request_id.strip() or len(request_id) > 100:
                raise ValueError("请提供有效的请求编号。")
            result = self.server.world.submit_controlled(action, request_id)
        except ForbiddenAccess as error:
            self.send_json(403, {"error": str(error)})
        except KeyError as error:
            self.send_json(404, {"error": str(error).strip("'")})
        except InvalidDecision as error:
            self.send_json(409, {"error": str(error)})
        except ValueError as error:
            self.send_json(400, {"error": str(error)})
        else:
            self.send_world(202, result)

    def read_json(self):
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if self.headers.get_content_type() != "application/json" or not 0 < size <= 4096:
                raise ValueError
            payload = json.loads(self.rfile.read(size))
            if isinstance(payload, dict):
                return payload
        except (ValueError, RecursionError):
            pass
        raise ValueError("请提供有效的 JSON 对象。")

    def send_world(self, status, world):
        payload = {
            **world,
            "live_available": self.server.engine is not None,
            "controlled_available": self.server.controlled,
        }
        if self.server.world.threejs and not payload.get("courtyard_catalog", {}).get("ground", {}).get("dynamic_navigation"):
            payload["courtyard_catalog"] = courtyard.catalog(dynamic_navigation=True)
        if self.server.world.threejs or world.get("life", {}).get("autonomy", {}).get("clock_offset", 0):
            payload["game_time"] = World.game_time(world)
        self.send_json(status, payload)

    def start_exploration(self, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        engine = self.server.engine
        if engine is None:
            self.send_json(503, {"error": "试玩服务尚未配置模型，无法开始自主探索。"})
            return
        world = self.server.world
        snapshot, allowed = world.begin_exploration(world_id=world_id, player_id=player_id)
        if allowed is not None:
            threading.Thread(
                target=explore,
                args=(world, engine, snapshot, allowed),
                kwargs={"world_id": world_id, "player_id": player_id},
                daemon=True,
            ).start()
        self.send_world(202, snapshot)

    def log_message(self, format, *args):
        pass


def explore(world, engine, snapshot, allowed, *, world_id=DEFAULT_WORLD_ID, player_id=None):
    try:
        decision = engine.decide(snapshot["character"], snapshot["events"], allowed_actions=allowed)
        if decision["selected"] not in allowed:
            raise InvalidDecision("选到的动作当前无法执行。")
        world.finish_exploration(decision, world_id=world_id, player_id=player_id)
    except DecisionError as error:
        world.fail_exploration(str(error), error.source, world_id=world_id, player_id=player_id)
    except InvalidDecision as error:
        world.fail_exploration(str(error), world_id=world_id, player_id=player_id)
    except Exception:
        logging.exception("Exploration could not finish")
        world.fail_exploration("探索没有完成，请重试。", world_id=world_id, player_id=player_id)


def plan_in_background(world, claim, engine):
    try:
        if claim['simulated_failure']:
            raise DecisionError("开发调试模拟了模型服务超时。")
        reply = engine.plan_day(claim['context'])
    except DecisionError as exc:
        world.finish_plan(claim, error=str(exc))
    except Exception:
        logging.exception("Daily planning could not finish")
        world.finish_plan(claim, error="模型请求未完成。")
    else:
        world.finish_plan(claim, raw=reply)


def read_in_background(world, claim, engine, source):
    """One real desk read: the shared list topic, plus its answer summaries when the budget allows.

    Every network call stays on this worker thread. A failure keeps what was really returned and
    never invents a view; only the topic's own public link is ever sent to the CLI.
    """
    from .insight import form_opinion

    topic, generation = claim['topic'], claim['generation']
    materials = [dict(topic)]
    error = decision_error = None
    answers = world.cached_answers(topic['id'])
    if not answers:
        if world.claim_supplement(generation):
            if source is None:
                world.release_supplement(generation)
            else:
                try:
                    answers = source.read_answers(topic['url'], limit=2)
                    world.store_answers(topic['id'], answers)
                except ValueError as exc:
                    # Offline / rate-limited / auth: give the slot back and keep only what she has.
                    world.release_supplement(generation)
                    error = world.record_source_error(exc, topic['id'])
    materials += answers
    note = None
    try:
        note = form_opinion(materials, claim['context'], claim['context'], claim.get('now', time.time()), model=engine)
    except Exception:
        logging.exception('Resident reading could not form a view')
        decision_error = '这次没有形成读后记录，已有见闻仍保留。'
    try:
        world.finish_reading(claim, {'materials': materials, 'note': note, 'error': error,
                                     'decision_error': decision_error})
    except Exception:
        logging.exception('Resident reading could not finish')


def main():
    parser = argparse.ArgumentParser(description="Run the Life of a Fish world server.")
    parser.add_argument("--db", type=Path, required=True)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--web-root", type=Path)
    parser.add_argument("--controlled", action="store_true")
    parser.add_argument("--expanded", action="store_true", help="Force expanded 3D manor autonomy even when serving --web-root.")
    parser.add_argument("--threejs", action="store_true", help="Enable the Three.js manor when Vite serves the frontend.")
    parser.add_argument("--life-demo", action="store_true", help="Start the repeatable life sequence (requires --controlled).")
    parser.add_argument("--start-delay", type=float, default=2)
    parser.add_argument("--duration", type=float, default=8)
    parser.add_argument('--manor-demo', choices=('fish', 'rocket', 'house'),
                        help='Run one controlled 3D scenario in its own save.')
    args = parser.parse_args()
    if args.manor_demo and (not args.controlled or args.life_demo or args.web_root is not None):
        parser.error('--manor-demo requires --controlled and a standalone 3D server')
    if args.life_demo and not args.controlled:
        parser.error("--life-demo requires --controlled")
    if not math.isfinite(args.start_delay) or args.start_delay < 0:
        parser.error("--start-delay must be nonnegative and finite")
    if not math.isfinite(args.duration) or args.duration <= 0:
        parser.error("--duration must be positive and finite")
    web_root = args.web_root.resolve() if args.web_root is not None else None
    if web_root is not None and not (web_root / "index.html").is_file():
        parser.error("--web-root must point to a Godot Web export containing index.html")

    args.db.parent.mkdir(parents=True, exist_ok=True)
    is_three_web = web_root is not None and (web_root / "models" / "Estate.glb").is_file()
    expanded_mode = not args.life_demo and (args.expanded or web_root is None or is_three_web)
    world = World(args.db, args.start_delay, args.duration, expanded=expanded_mode,
                  threejs=expanded_mode and (is_three_web or args.threejs))
    if world.threejs:
        outdoor_nav.terrain()
    if args.life_demo:
        world.start_life_demo("startup-life-demo")
    if args.manor_demo:
        try:
            world.start_manor_demo(args.manor_demo)
        except ValueError as error:
            parser.error(str(error))
    stop = threading.Event()
    engine = DecisionEngine.from_env(load_file=not args.controlled)
    last_hot_check = 0.0
    cold_start = True
    # 不再从 CLI 或共享开发者密钥回退：每位玩家只通过自己的 Access Secret 直连知乎 HTTP API。
    world.zhihu_source = None
    world.chat_generator = ChatGenerator(engine) if engine is not None else None

    def maybe_refresh_hot_list():
        # 仅当存在已连接自己知乎密钥的玩家时，才使用对应玩家的 Access Secret 刷新热榜。
        # --controlled 是受控/测试入口，不触发真实知乎拉取。
        nonlocal last_hot_check, cold_start
        if args.controlled:
            return
        now_real = time.monotonic()
        if cold_start or now_real - last_hot_check >= 60:
            last_hot_check = now_real
            force, cold_start = cold_start, False
            connected_players = world.connected_zhihu_players()
            if not connected_players:
                return
            player_source = world.zhihu_source_for(connected_players[0])
            if player_source is None:
                return
            threading.Thread(target=world.refresh_hot_list, args=(player_source,),
                             kwargs={'force': force}, daemon=True).start()

    def advance_world():
        while not stop.is_set():
            world.changed.clear()
            delay = world.advance()
            maybe_refresh_hot_list()
            if world.expanded and not args.manor_demo and (engine or args.controlled):
                for world_id, _owner_id in world.reading_worlds():
                    job = world.claim_plan(engine.model_name if engine else None, world_id=world_id)
                    if job:
                        threading.Thread(target=plan_in_background, args=(world, job, engine), daemon=True).start()
            if not args.manor_demo:
                # 每条鱼只使用对应玩家自己连接的知乎 Access Secret 进行桌前阅读。
                for world_id, owner_id in world.reading_worlds():
                    player_source = world.zhihu_source_for(owner_id)
                    if player_source is None:
                        continue
                    claim = world.claim_reading(world_id)
                    if claim is not None:
                        threading.Thread(target=read_in_background, args=(world, claim, engine, player_source), daemon=True).start()
            world.changed.wait(max(.01, delay))

    with ThreadingHTTPServer((args.host, args.port), partial(Handler, directory=web_root)) as server:
        server.world = world
        server.controlled = args.controlled
        server.engine = engine
        server.source = None
        server.web_root = web_root
        world.recover_exploration()
        world.advance()
        scheduler = threading.Thread(target=advance_world, daemon=True)
        scheduler.start()
        print(f"Listening on http://{args.host}:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            stop.set()
            world.changed.set()
            scheduler.join()


if __name__ == "__main__":
    main()
