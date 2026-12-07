import json
import logging
import math
import sqlite3
import threading
import time
from contextlib import closing, contextmanager
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from . import autonomy, courtyard, decision as decision_mod, expression, flowerpots, insight, life, manor, outdoor_nav, personalities, planning, playstyle, pond, resident, social
from .credential_vault import CredentialVault
from .zhihu import DEFAULT_BASE_URL as ZHIHU_DEFAULT_BASE_URL, SourceError as ZhihuSourceError, ZhihuSource, filter_topics, mask_secret, rank_topics


DEFAULT_WORLD_ID = "default"
DEFAULT_OWNER_ID = "local-player"

CHARACTER = {
    "id": "xiaoshen",
    "name": "小深",
    "goal": "想让今天的庄园更舒服一点",
    "traits": ["好奇", "爱收拾自己的小屋"],
}

ACTIONS = {
    "pull_out_chair": ("manor-chair", "desk_chair_pulled_out", "desk_chair",
                       "小深把电脑桌的椅子拉了出来。", "椅子已经拉出来了。"),
    "place_pitcher_plant": ("manor-pitcher-plant", "potted_pitcher_plant", "window_sill",
                            "小深在窗边摆了一盆猪笼草。", "窗台已经摆好一盆猪笼草。"),
}
DEFER = "defer"


class InvalidDecision(ValueError):
    pass


class ForbiddenAccess(PermissionError):
    pass


class World:
    def __init__(self, database, start_delay, duration, *, expanded=False, threejs=False):
        self.database = Path(database).resolve()
        self.start_delay = start_delay
        self.duration = duration
        self.expanded = expanded
        self.threejs = threejs
        self.changed = threading.Event()

        # Injected only by tests; production resolves per-player credentials from player_zhihu_credentials.
        self.zhihu_source = None
        self.zhihu_base_url = ZHIHU_DEFAULT_BASE_URL
        self._vault = CredentialVault(self.database.parent / f".{self.database.name}.vault.key")
        self.chat_generator = None
        self.wiki_url = decision_mod.DEFAULT_WIKI_URL
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("CREATE TABLE IF NOT EXISTS world (id INTEGER PRIMARY KEY, state TEXT NOT NULL)")
            connection.execute("INSERT OR IGNORE INTO world VALUES (1, ?)", (json.dumps({
                "objects": [], "rounds": [], "events": [],
            }, ensure_ascii=False),))
            connection.execute(
                "CREATE TABLE IF NOT EXISTS worlds ("
                "world_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, created_at REAL NOT NULL, state TEXT NOT NULL)"
            )
            connection.execute("CREATE TABLE IF NOT EXISTS social_state (id INTEGER PRIMARY KEY, state TEXT NOT NULL)")
            connection.execute("INSERT OR IGNORE INTO social_state VALUES (1, ?)", (json.dumps(
                social.empty_social(), ensure_ascii=False),))
            connection.execute("CREATE TABLE IF NOT EXISTS zhihu_cache (id INTEGER PRIMARY KEY, state TEXT NOT NULL)")
            connection.execute("INSERT OR IGNORE INTO zhihu_cache VALUES (1, ?)", (json.dumps(
                {"fetched_at": None, "items": []}, ensure_ascii=False),))
            connection.execute(
                "CREATE TABLE IF NOT EXISTS player_zhihu_credentials ("
                "player_id TEXT PRIMARY KEY, secret_enc TEXT NOT NULL, masked_hint TEXT NOT NULL, "
                "connected_at TEXT NOT NULL, last_verified_at TEXT NOT NULL, quota_json TEXT NOT NULL)"
            )

    @staticmethod
    def _effective_player(player_id, world_id):
        if player_id is None and world_id == DEFAULT_WORLD_ID:
            return DEFAULT_OWNER_ID
        return player_id

    @staticmethod
    def _read_social_conn(connection):
        row = connection.execute("SELECT state FROM social_state WHERE id = 1").fetchone()
        return json.loads(row[0]) if row else social.empty_social()

    @staticmethod
    def _read_all_worlds_conn(connection):
        worlds_by_id = {}
        owners = {}
        default_row = connection.execute("SELECT state FROM world WHERE id = 1").fetchone()
        if default_row:
            default_state = json.loads(default_row[0])
            # 默认院角色名兜底：social 侧取 host/guest 显示名时，避免落入 world_id "default"。
            if not default_state.get("character"):
                default_state["character"] = dict(CHARACTER)
            worlds_by_id[DEFAULT_WORLD_ID] = default_state
            owners[DEFAULT_WORLD_ID] = DEFAULT_OWNER_ID
        for wid, owner_id, encoded in connection.execute("SELECT world_id, owner_id, state FROM worlds").fetchall():
            worlds_by_id[wid] = json.loads(encoded)
            owners[wid] = owner_id
        return worlds_by_id, owners

    def _authorize_write_conn(self, connection, world_id, player_id):
        actor = self._effective_player(player_id, world_id)
        if world_id == DEFAULT_WORLD_ID:
            if actor != DEFAULT_OWNER_ID:
                raise ForbiddenAccess("无权操作其他玩家的私人庭院。")
            return DEFAULT_OWNER_ID
        row = connection.execute("SELECT owner_id FROM worlds WHERE world_id = ?", (world_id,)).fetchone()
        if row is None:
            raise KeyError("找不到对应的角色世界。")
        if row[0] != actor:
            raise ForbiddenAccess("只能操作自己领养角色的私人庭院。")
        return row[0]

    def _authorize_read_conn(self, connection, world_id, player_id):
        actor = self._effective_player(player_id, world_id)
        if world_id == DEFAULT_WORLD_ID:
            owner_id = DEFAULT_OWNER_ID
        else:
            row = connection.execute("SELECT owner_id FROM worlds WHERE world_id = ?", (world_id,)).fetchone()
            if row is None:
                raise KeyError("找不到对应的角色世界。")
            owner_id = row[0]
        if actor == owner_id:
            return owner_id, "owner"
        social_data = self._read_social_conn(connection)
        _, owners = self._read_all_worlds_conn(connection)
        if social.has_private_visit_read_access(social_data, world_id, actor, owners):
            return owner_id, "visitor"
        raise ForbiddenAccess("无权查看其他玩家的私人庭院。")

    @contextmanager
    def _change(self, *, notify=True, world_id=DEFAULT_WORLD_ID, player_id=None):
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            self._authorize_write_conn(connection, world_id, player_id)
            if world_id == DEFAULT_WORLD_ID:
                original, = connection.execute("SELECT state FROM world WHERE id = 1").fetchone()
            else:
                original, = connection.execute("SELECT state FROM worlds WHERE world_id = ?", (world_id,)).fetchone()
            state = json.loads(original)
            yield state
            updated = json.dumps(state, ensure_ascii=False)
            if updated != original:
                if world_id == DEFAULT_WORLD_ID:
                    connection.execute("UPDATE world SET state = ? WHERE id = 1", (updated,))
                else:
                    connection.execute("UPDATE worlds SET state = ? WHERE world_id = ?", (updated, world_id))
        if notify and updated != original:
            self.changed.set()

    @contextmanager
    def _change_multi(self, *, notify=True):
        changed = False
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            worlds_by_id, owners = self._read_all_worlds_conn(connection)
            originals = {wid: json.dumps(st, ensure_ascii=False) for wid, st in worlds_by_id.items()}
            social_data = self._read_social_conn(connection)
            social_orig = json.dumps(social_data, ensure_ascii=False)
            yield worlds_by_id, owners, social_data
            for wid, st in worlds_by_id.items():
                encoded = json.dumps(st, ensure_ascii=False)
                if encoded != originals.get(wid):
                    changed = True
                    if wid == DEFAULT_WORLD_ID:
                        connection.execute("UPDATE world SET state = ? WHERE id = 1", (encoded,))
                    else:
                        connection.execute("UPDATE worlds SET state = ? WHERE world_id = ?", (encoded, wid))
            social_new = json.dumps(social_data, ensure_ascii=False)
            if social_new != social_orig:
                changed = True
                connection.execute("UPDATE social_state SET state = ? WHERE id = 1", (social_new,))
        if notify and changed:
            self.changed.set()

    def _read(self, world_id=DEFAULT_WORLD_ID, player_id=None):
        read_uri = f"{self.database.as_uri()}?mode=ro"
        with closing(sqlite3.connect(read_uri, uri=True)) as connection:
            self._authorize_read_conn(connection, world_id, player_id)
            if world_id == DEFAULT_WORLD_ID:
                encoded, = connection.execute("SELECT state FROM world WHERE id = 1").fetchone()
            else:
                encoded, = connection.execute("SELECT state FROM worlds WHERE world_id = ?", (world_id,)).fetchone()
        return json.loads(encoded)

    def _read_context(self, world_id=DEFAULT_WORLD_ID, player_id=None):
        read_uri = f"{self.database.as_uri()}?mode=ro"
        with closing(sqlite3.connect(read_uri, uri=True)) as connection:
            owner_id, access_role = self._authorize_read_conn(connection, world_id, player_id)
            worlds_by_id, _ = self._read_all_worlds_conn(connection)
            social_data = self._read_social_conn(connection)
        return worlds_by_id[world_id], owner_id, access_role, worlds_by_id, social_data

    def snapshot(self, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        state, owner_id, access_role, worlds_by_id, social_data = self._read_context(world_id, player_id)
        return self._snapshot(
            state,
            world_id=world_id,
            owner_id=owner_id,
            access_role=access_role,
            worlds_by_id=worlds_by_id,
            social_data=social_data,
            dynamic_navigation=self.threejs,
        )

    @staticmethod
    def _sanitize_default_visit_summary(event):
        """窄兼容：旧来访/相遇事件文案把默认院显示名写成了 'default'，仅显示时修正。

        只在事件明确以默认院为参与者（host/guest/participants 含 'default'）时，把 summary 中
        的「世界显示槽」（来到default的私人庭院 / 拜访default庭院 / default和…等）替换为默认
        居民名；不做全局 replace，避免误改访客名（如「default花」）或话题等其它文本。
        """
        summary = event.get("summary")
        if not summary or "default" not in summary:
            return event
        if (event.get("host_world_id") != "default"
                and event.get("guest_world_id") != "default"
                and "default" not in (event.get("participants") or [])):
            return event
        name = CHARACTER["name"]
        fixed = (
            summary
            .replace("来到default的私人庭院", f"来到{name}的私人庭院")
            .replace("拜访default庭院", f"拜访{name}庭院")
            .replace("前往default私人庭院", f"前往{name}私人庭院")
            .replace("default在执行前", f"{name}在执行前")
            .replace("default和", f"{name}和")
            .replace("default的私人庭院", f"{name}的私人庭院")
        )
        return {**event, "summary": fixed} if fixed != summary else event

    @staticmethod
    def _snapshot(state, latest=None, *, world_id=DEFAULT_WORLD_ID, owner_id=DEFAULT_OWNER_ID,
                  access_role="owner", worlds_by_id=None, social_data=None, dynamic_navigation=False):
        rounds = state["rounds"]
        if latest is None:
            latest = rounds[-1] if rounds else {"decision": None, "task": None}
        character = deepcopy(state.get("character") or CHARACTER)
        if latest["decision"]:
            character["goal"] = latest["decision"]["goal"]
        goal = state.get("life", {}).get("goal")
        if goal and goal["status"] != "abandoned":
            character["goal"] = ("暂缓 · " if goal["status"] == "paused" else "") + goal["title"]
        if isinstance(character.get("identity"), dict):
            character["identity_summary"] = personalities.identity_summary(character)
        exploration = state.get("exploration") or {}
        life_events = [World._sanitize_default_visit_summary(e) for e in life.events(state)]
        all_events = sorted(state["events"] + life_events, key=lambda event: event.get("occurred_at", 0))
        prior = state.get("visit", {"at": 0, "ids": []})
        return_events = [event for event in all_events if event.get("occurred_at", 0) > prior["at"]
                         or (event.get("occurred_at", 0) == prior["at"] and event["id"] not in prior["ids"])]
        latest_at = max((event.get("occurred_at", 0) for event in all_events), default=0)
        cursor_ids = [event["id"] for event in all_events if event.get("occurred_at", 0) == latest_at]
        raw_life = state.get("life", {})
        game_now = World.game_time(state)
        if isinstance(raw_life, dict) and ("autonomy" in raw_life or "pond" in raw_life or raw_life.get("activity")):
            life_view = dict(raw_life)
            if isinstance(life_view.get("activity"), dict):
                act_v = dict(life_view["activity"])
                act_id = act_v.get("id", "")
                act_name = act_v.get("action", "")
                if act_v.get("label"):
                    act_v["label"] = expression.sanitize_activity_label(act_v["label"], action=act_name)
                if act_v.get("reason"):
                    act_v["reason"] = expression.sanitize_player_text(
                        act_v["reason"], action=act_name, char=character, seed=act_id
                    )
                life_view["activity"] = act_v
            if "autonomy" in raw_life:
                life_view["autonomy"] = autonomy.public_view(raw_life, game_now)
            if "pond" in raw_life:
                life_view["pond"] = pond.public_view(raw_life, game_now)
        else:
            life_view = raw_life
        area = raw_life.get("manor", {})
        if "flowerpots" in area:
            life_view = {**life_view, "manor": {**area, "flowerpots": flowerpots.snapshot(
                area["flowerpots"], manor.day(raw_life, game_now))}}
        is_owner = access_role == "owner"
        if not is_owner and isinstance(life_view, dict):
            life_view = {
                k: v for k, v in life_view.items()
                if k not in {"notes", "memories", "told_topics", "unverified_leads", "intentions", "experiences", "materials"}
            }
        worlds_map = worlds_by_id if worlds_by_id is not None else {world_id: state}
        relationships = social.relationships_for(social_data or {}, world_id, worlds_map)
        active_visit = social.active_visit_for_host(social_data or {}, world_id, worlds_map)
        play_style_mode = state.get("play_style", "observe")
        play_style_view = playstyle.build_view(
            play_style_mode,
            {**state, "character": character, "life": life_view},
            life_events,
            relationships=relationships,
            active_visit=active_visit,
        )
        return {
            "world_id": world_id,
            "owner_id": owner_id,
            "access_role": access_role,
            "character": character,
            "land": {
                "id": "manor" if world_id == DEFAULT_WORLD_ID else f"manor-{world_id[:8]}",
                "objects": state["objects"],
                "layout": courtyard.normalize_layout(state),
            },
            "postcards": state.get("postcards", []) if is_owner else [],
            "chat_messages": state.get("chat_messages", [])[-60:] if is_owner else [],
            "gifts": state.get("gifts", []),
            "gift_kinds": resident.gift_catalog(),
            "placements": state.get("placements", []),
            "placement_catalog": resident.placement_catalog(),
            "courtyard_catalog": courtyard.catalog(dynamic_navigation=dynamic_navigation),
            "task": latest["task"],
            "decision": latest["decision"],
            "tasks": [round_["task"] for round_ in rounds if round_["task"] is not None],
            "decisions": [round_["decision"] for round_ in rounds],
            "events": state["events"],
            "status": exploration.get("status", "active" if rounds else "idle"),
            "error": exploration.get("error"),
            "source": exploration.get("source"),
            "life": life_view,
            "life_events": life_events,
            "return_events": return_events,
            "visit_cursor": {"at": latest_at, "ids": cursor_ids},
            "relationships": relationships,
            "active_visit": active_visit,
            "play_style": play_style_view,
        }

    def mark_visit(self, seen_ids, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        if (not isinstance(seen_ids, list) or len(seen_ids) > 256
                or any(not isinstance(i, str) or not i or len(i) > 100 for i in seen_ids)):
            raise ValueError("回访需要有效的已见事件编号。")
        with self._change(world_id=world_id, player_id=player_id) as state:
            events = {event["id"]: event for event in state["events"] + life.events(state)}
            if any(i not in events for i in seen_ids):
                raise ValueError("回访只能标记实际存在的事件。")
            if not seen_ids:
                return self.snapshot(world_id=world_id, player_id=player_id)
            at = max(events[i].get("occurred_at", 0) for i in seen_ids)
            previous = state.get("visit", {"at": 0, "ids": []})
            if at >= previous["at"]:
                ids = {i for i in seen_ids if events[i].get("occurred_at", 0) == at}
                if at == previous["at"]:
                    ids.update(previous["ids"])
                state["visit"] = {"at": at, "ids": sorted(ids)}
        return self.snapshot(world_id=world_id, player_id=player_id)

    @staticmethod
    def game_time(state):
        return time.time() + state.get('life', {}).get('autonomy', {}).get('clock_offset', 0)

    def _event(self, state, kind, at, identifier, **details):
        if self.expanded and not state.get('life', {}).get('manor_demo'):
            autonomy.request_event(life.initialize(state, at), kind, at, identifier, **details)

    def _remember(self, state, routine, materials, now, interpretation, *, allow_pending=True):
        known = {m['id'] for m in routine['memories']}
        resident.remember(routine, materials, now, interpretation, allow_pending=allow_pending)
        if not allow_pending:
            return
        for memory in routine['memories']:
            if memory['id'] not in known:
                if isinstance(routine.get('autonomy'), dict):
                    autonomy.record_memory(
                        routine, kind='reading', at=now, importance=6,
                        summary=f"读到了「{memory.get('title', '一篇资料')}」：{(memory.get('interpretation') or '')[:100]}",
                        tags=['reading', memory.get('title', '')[:16]],
                        fact_ids=[memory['id']], valence=0.2,
                        dedupe_key='read-' + memory['id'],
                    )
                pending = routine.get('insight_pending') or {}
                self._event(state, 'discovery', now, 'read-' + memory['id'], title=memory['title'],
                            memory_id=memory['id'], important=memory['id'] == pending.get('id'))

    def claim_plan(self, model_name, *, world_id=DEFAULT_WORLD_ID):
        if not self.expanded:
            return None
        owner_id = self._owner_of(world_id)
        if owner_id is None:
            return None
        with self._change(notify=False, world_id=world_id, player_id=owner_id) as state:
            routine = state.get('life', {})
            if isinstance(routine, dict) and isinstance(routine.get('autonomy'), dict):
                char = state.setdefault('character', dict(CHARACTER))
                personalities.ensure_identity(char, routine)
            return planning.claim(routine, self.game_time(state), model_name, world_id=world_id)

    def finish_plan(self, claim, raw=None, error=None):
        world_id = claim.get('world_id', DEFAULT_WORLD_ID)
        owner_id = self._owner_of(world_id)
        with self._change(world_id=world_id, player_id=owner_id) as state:
            routine = state['life']
            char = state.setdefault('character', dict(CHARACTER))
            personalities.ensure_identity(char, routine)
            planning.finish(routine, claim, self.game_time(state), raw, error)

    def debug_state(self, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        if player_id is None and world_id != DEFAULT_WORLD_ID:
            player_id = self._owner_of(world_id)
        state = self._read(world_id=world_id, player_id=player_id)
        now = self.game_time(state)
        routine = state.get('life', {})
        data = routine.get('autonomy', {})
        day = resident.game_day(now)
        plan = data.get('plans', {}).get(day)
        activity = routine.get('activity') or {}
        char = state.get('character') or CHARACTER
        return {'world_id': world_id, 'character': char,
                'identity': personalities.identity_summary(deepcopy(char)) if isinstance(char, dict) else None,
                'game_time': now, 'local_time': autonomy.local(now).isoformat(),
                'activity': activity, 'remaining_seconds': max(0, activity.get('end_at', 0) - now),
                'plan': plan, 'needs': routine.get('needs'), 'weather': data.get('weather'),
                'profile': data.get('profile'), 'unavailable_anchors': data.get('unavailable_anchors', []),
                'goals': autonomy.goals(routine) if routine else [],
                'choices': data.get('choices', []), 'events': data.get('events', []),
                'last_replan': plan and plan.get('last_replan'), 'llm_calls_today': plan['calls'] if plan else [],
                'paused': data.get('paused'), 'history': routine.get('history', []),
                'daily_logs': data.get('daily_logs', {}), 'today_log': data.get('daily_logs', {}).get(day, []),
                'memory_stream': data.get('memory_stream', []),
                'carryover_intentions': data.get('carryover_intentions', []),
                'pond': pond.public_view(routine, now) if routine else None,
                'registry': autonomy.describe_registry(ornamental=bool(routine.get('manor', {}).get('flowerpots'))),
                **({'navigation': outdoor_nav.metrics()} if self.threejs else {})}

    def debug_command(self, payload, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        if not self.expanded or not isinstance(payload, dict):
            raise ValueError('自主生活调试需要独立的 Unity 庄园存档。')
        kind = payload.get('kind')
        identifier = payload.get('request_id')
        if not isinstance(identifier, str) or not 1 <= len(identifier.strip()) <= 100:
            raise ValueError('调试指令需要有效的请求编号。')
        body = {k: v for k, v in payload.items() if k != 'request_id'}
        if player_id is None and world_id != DEFAULT_WORLD_ID:
            player_id = self._owner_of(world_id)
        with self._change(world_id=world_id, player_id=player_id) as state:
            at = self.game_time(state)
            routine = life.initialize(state, at)
            if routine.get('manor_demo') or routine.get('demo'):
                raise ValueError('自主生活调试需要普通庄园存档。')
            data = autonomy.initialize(routine, at)
            char = state.setdefault('character', dict(CHARACTER))
            personalities.ensure_identity(char, routine)
            seen = data.setdefault('debug_requests', {})
            if identifier in seen:
                if seen[identifier] != body:
                    raise InvalidDecision('这个编号已经用于另一条调试指令。')
            else:
                self._advance_state(state, at)
                if kind == 'advance':
                    seconds = body.get('seconds')
                    if type(seconds) not in (int, float) or not 0 < seconds <= 7 * 86400:
                        raise ValueError('一次可前进 0 到 7 天。')
                    data['clock_offset'] += seconds
                elif kind in {'needs', 'profile'}:
                    values = body.get(kind)
                    target = routine['needs'] if kind == 'needs' else data['profile']
                    if (not isinstance(values, dict) or not values or values.keys() - target.keys()
                            or any(type(v) not in (int,float) or not 0 <= v <= 1 for v in values.values())):
                        raise ValueError('请指定已有的字段，数值介于 0 和 1。')
                    target.update(values)
                    if kind == 'profile':
                        data['profile_overridden'] = True
                    if kind == 'needs':
                        self._event(state, 'need', at, 'debug-' + identifier, reason='开发调试修改了需求。')
                elif kind == 'facility':
                    anchor, enabled = body.get('anchor'), body.get('available')
                    if not isinstance(anchor, str) or anchor not in manor.YARD_MILEAGE or type(enabled) is not bool:
                        raise ValueError('需要已知设施和布尔可用状态。')
                    blocked = set(data.get('unavailable_anchors', []))
                    blocked.discard(anchor) if enabled else blocked.add(anchor)
                    data['unavailable_anchors'] = sorted(blocked)
                elif kind == 'llm_failure' and type(body.get('enabled')) is bool:
                    data['simulate_llm_failure'] = body['enabled']
                elif kind == 'weather' and body.get('weather') in ('clear', 'rain', 'storm'):
                    self._event(state, kind, at, 'debug-' + identifier, weather=body['weather'])
                elif kind in ('visitor', 'invitation'):
                    relationship = body.get('relationship', .5)
                    if type(relationship) not in (int, float) or not 0 <= relationship <= 1:
                        raise ValueError('关系亲疏的数值应介于 0 和 1。')
                    name = body.get('name', '朋友')
                    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 30:
                        raise ValueError('来访者称呼无效。')
                    self._event(state, kind, at, 'debug-' + identifier, relationship=relationship, name=name.strip())
                elif kind == 'player_message':
                    text = body.get('text', '')
                    if not isinstance(text, str) or not 1 <= len(text.strip()) <= 200:
                        raise ValueError('消息正文需为 1 至 200 字。')
                    self._event(state, kind, at, 'debug-' + identifier, text=text.strip(), reason='收到玩家发来的消息。')
                elif kind == 'goal_changed':
                    reason_text = body.get('reason', '长期目标发生了变化。')
                    if not isinstance(reason_text, str) or not 1 <= len(reason_text.strip()) <= 120:
                        raise ValueError('目标变化原因无效。')
                    self._event(state, kind, at, 'debug-' + identifier, reason=reason_text.strip())
                elif kind == 'pond_pause' and type(body.get('paused')) is bool:
                    pond.set_paused(routine, body['paused'], at)
                elif kind == 'pond_feed':
                    fed_ids = body.get('fed_fish_ids')
                    if fed_ids is not None and (not isinstance(fed_ids, list) or any(type(i) is not int for i in fed_ids)):
                        raise ValueError('fed_fish_ids 必须是整数列表。')
                    pond.record_feeding(
                        routine, at,
                        source=str(body.get('source') or 'player'),
                        fed_fish_ids=fed_ids,
                        ration_count=body.get('ration_count'),
                        request_id='dbg-' + identifier,
                    )
                elif kind == 'force_activity' and body.get('action') in ('feed_fish', 'observe_pond', 'fishing'):
                    act_name = body['action']
                    dur = body.get('duration')
                    if dur is not None and (type(dur) not in (int, float) or not 10 <= dur <= 1800):
                        raise ValueError('活动时长需在 10 到 1800 秒之间。')
                    life.interrupt(state, at, '调试切换到指定鱼塘活动。', 'debug-' + identifier)
                    spec = autonomy.REGISTRY[act_name]
                    chosen_dur = int(dur) if dur is not None else spec.duration[0]
                    target_node, exit_node, label = manor.ACTIONS.get(act_name, ('dock', 'yard', autonomy.LABELS.get(act_name, act_name)))
                    forced = {
                        'id': uuid4().hex, 'action': act_name, 'origin': 'routine', 'label': label,
                        'reason': expression.choice_thought(act_name, factor='plan', char=state.get('character'), seed=identifier)[0],
                        'internal_reason': '调试触发的鱼塘活动。',
                        'food': None, 'status': 'approaching',
                        'approach': [life.NODES[routine['node']]], 'depart': [life.NODES[exit_node]],
                        'exit': exit_node, 'start_at': at, 'act_at': at, 'leave_at': at + chosen_dur,
                        'end_at': at + chosen_dur, 'autonomous_duration': chosen_dur,
                        'affordance': spec.anchor, 'review_at': at, 'lifecycle': 'pending',
                        'weather_at_start': data['weather'],
                    }
                    resident.prepare(routine, forced, {o['anchor'] for o in state.get('objects', [])})
                    navigate = (lambda source, target, now, carrying: outdoor_nav.motion(state, source, target, now, carrying)
                                ) if self.threejs else None
                    manor.configure(routine, forced, navigate=navigate)
                    routine['activity'] = forced
                else:
                    raise ValueError('未知调试指令或参数无效。')
                seen[identifier] = body
                now = self.game_time(state)
                self._advance_state(state, now)
                while self._next_delay(state, now) == 0:
                    self._advance_state(state, now)
        return self.debug_state(world_id=world_id, player_id=player_id)

    def start_life_demo(self, request_id):
        with self._change() as state:
            if any(r["task"] and r["task"]["status"] in {"scheduled", "running"} for r in state["rounds"]):
                raise InvalidDecision("小深还有庭院任务未完成。")
            try:
                life.start_demo(state, self.game_time(state), request_id)
            except ValueError as error:
                raise InvalidDecision(str(error)) from error
            return self._snapshot(state)

    def start_manor_demo(self, mode):
        with self._change() as state:
            now = self.game_time(state)
            manor.start_demo(life.initialize(state, now), mode, now)

    def pond_state(self, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        state = self._read(world_id=world_id, player_id=player_id)
        now = self.game_time(state)
        routine = state.get("life") or {}
        return pond.public_view(routine, now)

    def feed_pond(
        self,
        *,
        request_id=None,
        fed_fish_ids=None,
        ration_count=None,
        target=None,
        scatter_only=False,
        source="player",
        world_id=DEFAULT_WORLD_ID,
        player_id=None,
    ):
        if request_id is not None and (not isinstance(request_id, str) or not 1 <= len(request_id.strip()) <= 100):
            raise ValueError("请提供有效的投喂请求编号。")
        if fed_fish_ids is not None:
            if not isinstance(fed_fish_ids, list) or len(fed_fish_ids) > 64 or any(type(i) is not int or i < 1 for i in fed_fish_ids):
                raise ValueError("进食鱼群编号列表无效。")
        if ration_count is not None and (type(ration_count) is not int or not 0 <= ration_count <= 60):
            raise ValueError("投喂数量无效。")
        if target is not None:
            if (not isinstance(target, list) or len(target) != 2
                    or any(type(v) not in (int, float) or not math.isfinite(v) for v in target)):
                raise ValueError("投喂落点坐标无效。")
        if source not in ("player", "ai"):
            raise ValueError("未知投喂来源。")
        with self._change(world_id=world_id, player_id=player_id) as state:
            now = self.game_time(state)
            routine = life.initialize(state, now)
            result = pond.record_feeding(
                routine,
                now,
                source=source,
                fed_fish_ids=fed_fish_ids,
                ration_count=ration_count,
                target=target,
                request_id=request_id.strip() if request_id else None,
                scatter_only=bool(scatter_only),
            )
        snap = self.snapshot(world_id=world_id, player_id=player_id)
        snap["pond_feed_result"] = result
        return snap

    def send_postcard(self, text, request_id, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        if not isinstance(text, str) or not 1 <= len(text.strip()) <= 240:
            raise ValueError("明信片正文需为 1 至 240 字。")
        if not isinstance(request_id, str) or not request_id.strip() or len(request_id) > 100:
            raise ValueError("请提供有效的请求编号。")
        text = text.strip()
        try:
            text.encode("utf-8")
            request_id.encode("utf-8")
        except UnicodeEncodeError:
            raise ValueError("明信片中含有无法读取的字符。") from None
        with self._change(world_id=world_id, player_id=player_id) as state:
            postcards = state.setdefault("postcards", [])
            for card in postcards:
                if card["request_id"] == request_id:
                    if card["text"] != text:
                        raise InvalidDecision("这次寄信的请求编号已经用于另一封明信片。")
                    break
            else:
                delivered_at = self.game_time(state)
                char = state.get("character") or CHARACTER
                postcards.append({
                    "id": uuid4().hex,
                    "request_id": request_id,
                    "sender_id": self._effective_player(player_id, world_id),
                    "recipient_id": char["id"],
                    "text": text,
                    "delivered_at": delivered_at,
                    "read_after": delivered_at + self.start_delay,
                    "read_at": None,
                    "status": "delivered",
                    "decision_id": None,
                    "reply": "",
                })
                self._event(state, 'postcard', delivered_at, 'mail-' + postcards[-1]['id'], postcard_id=postcards[-1]['id'])
        return self.snapshot(world_id=world_id, player_id=player_id)

    def send_gift(self, kind, request_id, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        if not isinstance(kind, str) or kind not in resident.GIFT_KINDS:
            raise ValueError("请提供已知的礼物类型。")
        if not isinstance(request_id, str) or not request_id.strip() or len(request_id) > 100:
            raise ValueError("请提供有效的请求编号。")
        try:
            request_id.encode("utf-8")
        except UnicodeEncodeError:
            raise ValueError("请求编号中含有无法读取的字符。") from None
        with self._change(world_id=world_id, player_id=player_id) as state:
            gifts = state.setdefault("gifts", [])
            for gift in gifts:
                if gift["request_id"] == request_id:
                    if gift["kind"] != kind:
                        raise InvalidDecision("这次送礼的请求编号已经用于另一种礼物。")
                    break
            else:
                now = self.game_time(state)
                char = state.get("character") or CHARACTER
                gift = {
                    "id": uuid4().hex,
                    "request_id": request_id,
                    "sender_id": self._effective_player(player_id, world_id),
                    "recipient_id": char["id"],
                    "kind": kind,
                    "label": resident.GIFT_KINDS[kind]["label"],
                    "delivered_at": now,
                    "status": "delivered",
                    "destination": None,
                    "settled_at": None,
                    "disposition_event_id": None,
                }
                gifts.append(gift)
                routine = life.initialize(state, now)
                routine["gifts_pending"].append({"id": gift["id"], "kind": kind, "delivered_at": now})
                self._event(state, 'gift', now, 'gift-' + gift['id'], gift_id=gift['id'])
        return self.snapshot(world_id=world_id, player_id=player_id)

    def place_object(self, anchor, kind, request_id, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        if not isinstance(anchor, str) or anchor not in resident.ANCHOR_LABELS:
            raise ValueError("请提供已知的锚点。")
        if not isinstance(kind, str) or kind not in resident.PLACEMENT_KINDS:
            raise ValueError("请提供已知的物件类型。")
        if anchor not in resident.PLACEMENT_KINDS[kind]["anchors"]:
            raise InvalidDecision(resident.PLACEMENT_KINDS[kind]["label"]
                                  + "放不到" + resident.ANCHOR_LABELS[anchor] + "。")
        if not isinstance(request_id, str) or not request_id.strip() or len(request_id) > 100:
            raise ValueError("请提供有效的请求编号。")
        try:
            request_id.encode("utf-8")
        except UnicodeEncodeError:
            raise ValueError("请求编号中含有无法读取的字符。") from None
        with self._change(world_id=world_id, player_id=player_id) as state:
            records = state.setdefault("placements", [])
            for record in records:
                if record["request_id"] == request_id:
                    if (record["kind"], record["anchor"]) != (kind, anchor):
                        raise InvalidDecision("这次摆放的请求编号已经用于另一处摆放。")
                    break
            else:
                now = self.game_time(state)
                objects = state.setdefault("objects", [])
                existing = next((o for o in objects if o.get("type") == kind and o.get("origin") == "player"), None)
                if any(o["anchor"] == anchor and o is not existing and not o.get("stored") for o in objects):
                    raise InvalidDecision(resident.ANCHOR_LABELS[anchor] + "已经有物件。")
                if existing is not None:
                    if existing["anchor"] == anchor:
                        raise InvalidDecision("这件物件本来就在" + resident.ANCHOR_LABELS[anchor] + "。")
                    existing.update(previous_anchor=existing["anchor"], anchor=anchor, noticed=False,
                                    disposition=None, disposition_event_id=None, moved_at=now,
                                    request_id=request_id)
                else:
                    existing = {
                        "id": uuid4().hex, "type": kind, "anchor": anchor, "origin": "player",
                        "request_id": request_id, "label": resident.PLACEMENT_KINDS[kind]["label"],
                        "placed_at": now, "moved_at": now, "previous_anchor": None, "noticed": False,
                        "disposition": None, "disposition_event_id": None, "accepted_anchor": None,
                    }
                    objects.append(existing)
                records.append({"request_id": request_id, "kind": kind, "anchor": anchor,
                                "object_id": existing["id"], "placed_at": now})
                routine = life.initialize(state, now)
                attention = routine.setdefault("placement_attention", [])
                entry = next((e for e in attention if e["object_id"] == existing["id"]), None)
                if entry is None:
                    attention.append({"object_id": existing["id"], "kind": kind, "anchor": anchor})
                else:
                    entry.update(kind=kind, anchor=anchor)
        return self.snapshot(world_id=world_id, player_id=player_id)

    def submit_controlled(self, action, request_id):
        with self._change() as state:
            for round_ in state["rounds"]:
                if round_["request_id"] == request_id:
                    if round_["decision"]["selected"] != action:
                        raise InvalidDecision("请求编号已用于另一个动作。")
                    return self._snapshot(state, round_)
            if (state.get("exploration") or {}).get("status") == "exploring":
                raise InvalidDecision("小深正在查资料，请等它做完这次决定。")
            state.pop("exploration", None)
            decision = {
                "origin": "controlled",
                "goal": CHARACTER["goal"],
                "reason": "本轮由本地试玩指定，用于观察一次庭院变化。",
                "query": None,
                "materials": [],
                "candidates": [],
                "selected": action,
            }
            if action == DEFER:
                decision["reason"] = "本轮受控试玩选择暂缓，小深先保留庄园现状。"
            self._append_round(state, decision, request_id)
            return self._snapshot(state)

    def _append_round(self, state, decision, request_id):
        action = decision["selected"]
        decision = {**decision, "id": uuid4().hex}
        task = None
        if action != DEFER:
            _, _, anchor, _, occupied = ACTIONS[action]
            if any(item["anchor"] == anchor and not item.get("stored") for item in state["objects"]):
                raise InvalidDecision(occupied)
            start_at = self.game_time(state) + self.start_delay
            task = {
                "id": uuid4().hex,
                "decision_id": decision["id"],
                "status": "scheduled",
                "action": action,
                "start_at": start_at,
                "due_at": start_at + self.duration,
                "finished_at": None,
                "reason": "",
            }
        state["rounds"].append({"request_id": request_id, "decision": decision, "task": task})
        return decision["id"]

    def begin_exploration(self, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        with self._change(world_id=world_id, player_id=player_id) as state:
            current = self._snapshot(state, world_id=world_id)
            if current["status"] == "exploring":
                return current, None
            char_name = (state.get("character") or CHARACTER).get("name", "小深")
            if any(task["status"] in {"scheduled", "running"} for task in current["tasks"]):
                raise InvalidDecision(f"{char_name}还有一件事没做完，之后可以再开始探索。")
            occupied_anchors = {item["anchor"] for item in state["objects"] if not item.get("stored")}
            allowed = {DEFER, *(action for action, details in ACTIONS.items() if details[2] not in occupied_anchors)}
            state["exploration"] = {"status": "exploring"}
            return self._snapshot(state, world_id=world_id), allowed

    def finish_exploration(self, decision, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        with self._change(world_id=world_id, player_id=player_id) as state:
            previous = state["rounds"][-1] if state["rounds"] else None
            state.pop("exploration", None)
            if previous is not None:
                decision["previous_decision_id"] = previous["decision"]["id"]
                task = previous["task"]
                if task is not None and task["status"] == "blocked":
                    decision["trigger"] = f"上轮行动受阻：{task['reason']}"
                elif state["events"]:
                    decision["trigger"] = f"带着已有经历继续探索：{state['events'][-1]['summary']}"
                else:
                    decision["trigger"] = "继续上轮探索。"
            else:
                decision["trigger"] = "开始庄园探索。"
            routine = life.initialize(state, self.game_time(state))
            self._remember(state, routine, decision.get("materials", []), self.game_time(state), decision.get("interpretation", ""))
            self._append_round(state, decision, None)

    # ---------------- Knowledge: shared hot-list cache, per-fish reading, budget ----------------

    DEEP_TOPICS_PER_PERIOD = 3      # per save, per 12-hour list period
    AUTO_SUPPLEMENTS_PER_PERIOD = 1  # automatic answer fetches per save per period (manual §四)
    CHAT_LOOKUPS_PER_PERIOD = 3      # explicit follow-ups that need one read-back per save per period
    REFRESH_SECONDS = 12 * 3600

    @staticmethod
    def _normalize_cache(cache):
        for key, value in (('fetched_at', None), ('items', []), ('generation', 0), ('deep_topics', []),
                           ('supplements', 0), ('fish_reads', {}), ('answers', {}), ('errors', []),
                           ('chat_lookups', 0), ('cold_starts', 0)):
            cache.setdefault(key, value)
        return cache

    def _read_cache(self):
        read_uri = f"{self.database.as_uri()}?mode=ro"
        with closing(sqlite3.connect(read_uri, uri=True)) as connection:
            row = connection.execute("SELECT state FROM zhihu_cache WHERE id = 1").fetchone()
        return self._normalize_cache(json.loads(row[0]) if row else {})

    def _update_cache(self, change):
        """Short write on the shared cache. Never call while a world transaction is open (same file lock)."""
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute("SELECT state FROM zhihu_cache WHERE id = 1").fetchone()
            cache = self._normalize_cache(json.loads(row[0]) if row else {})
            result = change(cache)
            connection.execute("UPDATE zhihu_cache SET state = ? WHERE id = 1",
                               (json.dumps(cache, ensure_ascii=False),))
            connection.commit()
        return result

    @staticmethod
    def _cache_age(cache, now_dt):
        fetched = cache.get('fetched_at')
        if not fetched:
            return None
        try:
            fetched_at = datetime.fromisoformat(fetched)
            if fetched_at.tzinfo is None:
                fetched_at = fetched_at.replace(tzinfo=timezone.utc)
            return (now_dt - fetched_at).total_seconds()
        except (TypeError, ValueError):
            return None

    def refresh_hot_list(self, source, *, now_fn=None, force=False):
        """Cold start always reads a new list; while running, refresh once every 12 real hours.

        Restoring a window is not a restart and never lands here. Returns whether a fetch happened.
        """
        if source is None:
            return False
        now_dt = (now_fn or (lambda: datetime.now(timezone.utc)))()
        now_ts = now_dt.isoformat(timespec='seconds')

        def due(cache):
            age = self._cache_age(cache, now_dt)
            return force or age is None or age >= self.REFRESH_SECONDS

        if not due(self._read_cache()):
            return False
        # Network read stays outside any write transaction so the world scheduler is never blocked.
        try:
            items = source.read_hot_raw()
        except ValueError as exc:
            self.record_source_error(exc)
            return False

        def accept(cache):
            if not due(cache):
                return False  # another thread refreshed first
            cache.update(fetched_at=now_ts, items=items, generation=int(cache['generation']) + 1,
                         deep_topics=[], supplements=0, fish_reads={}, answers={}, chat_lookups=0,
                         cold_starts=int(cache['cold_starts']) + (1 if force else 0))
            return True
        return self._update_cache(accept)

    def hot_materials(self, interests):
        """From the shared cache by interest (no fetch). Kept for callers that only list topics."""
        return filter_topics(self._read_cache()['items'], interests)

    def knowledge_state(self):
        cache = self._read_cache()
        return {'fetched_at': cache['fetched_at'], 'count': len(cache['items']), 'generation': cache['generation'],
                'deep_topics': list(cache['deep_topics']), 'supplements': cache['supplements'],
                'fish_reads': dict(cache['fish_reads']), 'chat_lookups': cache['chat_lookups'],
                'deep_topic_limit': self.DEEP_TOPICS_PER_PERIOD,
                'supplement_limit': self.AUTO_SUPPLEMENTS_PER_PERIOD, 'chat_lookup_limit': self.CHAT_LOOKUPS_PER_PERIOD,
                'baidu_enabled': False, 'last_error': cache['errors'][-1] if cache['errors'] else None}

    def zhihu_cache_state(self):
        """Diagnostic view of the shared cache."""
        state = self.knowledge_state()
        return {'fetched_at': state['fetched_at'], 'count': state['count'], 'generation': state['generation'],
                'last_error': state['last_error']}

    @staticmethod
    def _resolve_player_id(player_id):
        raw = str(player_id or '').strip()
        return raw if raw else DEFAULT_OWNER_ID

    def set_zhihu_credential(self, player_id, access_secret, quota=None):
        """Encrypt and persist a player's own Zhihu Access Secret; never returns the secret."""
        pid = self._resolve_player_id(player_id)
        clean = str(access_secret or '').strip()
        if not clean:
            raise ValueError("请填写有效的知乎 Access Secret。")
        now_ts = datetime.now(timezone.utc).isoformat(timespec='seconds')
        secret_enc = self._vault.encrypt(pid, clean)
        hint = mask_secret(clean)
        quota_list = list(quota) if isinstance(quota, list) else []
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            existing = connection.execute(
                "SELECT connected_at FROM player_zhihu_credentials WHERE player_id = ?", (pid,)
            ).fetchone()
            connected_at = existing[0] if existing else now_ts
            connection.execute(
                "INSERT OR REPLACE INTO player_zhihu_credentials "
                "(player_id, secret_enc, masked_hint, connected_at, last_verified_at, quota_json) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (pid, secret_enc, hint, connected_at, now_ts, json.dumps(quota_list, ensure_ascii=False)),
            )
            connection.commit()
        self.changed.set()
        return {
            'connected': True,
            'player_id': pid,
            'masked_hint': hint,
            'connected_at': connected_at,
            'last_verified_at': now_ts,
            'quota': quota_list,
            'api_mode': 'http',
        }

    def clear_zhihu_credential(self, player_id):
        """Remove a player's stored Zhihu Access Secret."""
        pid = self._resolve_player_id(player_id)
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute("DELETE FROM player_zhihu_credentials WHERE player_id = ?", (pid,))
            connection.commit()
        self.changed.set()
        return {
            'connected': False,
            'player_id': pid,
            'masked_hint': None,
            'connected_at': None,
            'last_verified_at': None,
            'quota': [],
            'api_mode': 'http',
        }

    def zhihu_connection_status(self, player_id=None, *, refresh_quota=False):
        """Return safe connection metadata for this player (never exposes credentials)."""
        pid = self._resolve_player_id(player_id)
        read_uri = f"{self.database.as_uri()}?mode=ro"
        with closing(sqlite3.connect(read_uri, uri=True)) as connection:
            row = connection.execute(
                "SELECT masked_hint, connected_at, last_verified_at, quota_json "
                "FROM player_zhihu_credentials WHERE player_id = ?",
                (pid,),
            ).fetchone()
        if not row:
            return {
                'connected': False,
                'player_id': pid,
                'masked_hint': None,
                'connected_at': None,
                'last_verified_at': None,
                'quota': [],
                'api_mode': 'http',
            }
        masked_hint, connected_at, last_verified_at, quota_json = row
        try:
            quota = json.loads(quota_json) if quota_json else []
        except ValueError:
            quota = []
        if refresh_quota:
            source = self.zhihu_source_for(pid)
            if source is not None:
                try:
                    quota = source.check_quota()
                    now_ts = datetime.now(timezone.utc).isoformat(timespec='seconds')
                    with closing(sqlite3.connect(self.database)) as connection, connection:
                        connection.execute("BEGIN IMMEDIATE")
                        connection.execute(
                            "UPDATE player_zhihu_credentials SET last_verified_at = ?, quota_json = ? WHERE player_id = ?",
                            (now_ts, json.dumps(quota, ensure_ascii=False), pid),
                        )
                        connection.commit()
                    last_verified_at = now_ts
                except ZhihuSourceError as exc:
                    if exc.kind == 'auth':
                        return {
                            'connected': False,
                            'needs_reconnect': True,
                            'auth_error': str(exc),
                            'player_id': pid,
                            'masked_hint': masked_hint,
                            'connected_at': connected_at,
                            'last_verified_at': last_verified_at,
                            'quota': quota,
                            'api_mode': 'http',
                        }
        return {
            'connected': True,
            'player_id': pid,
            'masked_hint': masked_hint,
            'connected_at': connected_at,
            'last_verified_at': last_verified_at,
            'quota': quota,
            'api_mode': 'http',
        }

    def zhihu_source_for(self, player_id=None):
        """Return a ZhihuSource bound strictly to this player's own Access Secret.

        Never falls back to another player's credential or a shared developer key.
        ``self.zhihu_source`` is only used when explicitly injected by unit tests.
        """
        pid = self._resolve_player_id(player_id)
        read_uri = f"{self.database.as_uri()}?mode=ro"
        with closing(sqlite3.connect(read_uri, uri=True)) as connection:
            row = connection.execute(
                "SELECT secret_enc FROM player_zhihu_credentials WHERE player_id = ?",
                (pid,),
            ).fetchone()
        if row:
            secret = self._vault.decrypt(pid, row[0])
            if secret:
                return ZhihuSource(secret, base_url=self.zhihu_base_url)
            return None
        return self.zhihu_source

    def connected_zhihu_players(self):
        read_uri = f"{self.database.as_uri()}?mode=ro"
        with closing(sqlite3.connect(read_uri, uri=True)) as connection:
            rows = connection.execute("SELECT player_id FROM player_zhihu_credentials").fetchall()
        return [str(r[0]) for r in rows]

    def record_source_error(self, error, topic_id=None):
        detail = {'source': getattr(error, 'source', 'unknown'), 'kind': getattr(error, 'kind', 'unavailable'),
                  'message': str(error), 'at': datetime.now(timezone.utc).isoformat(timespec='seconds')}
        if topic_id:
            detail['topic_id'] = topic_id
        self._update_cache(lambda cache: cache.update(errors=(cache['errors'] + [detail])[-5:]))
        return detail

    def _owner_of(self, world_id):
        if world_id == DEFAULT_WORLD_ID:
            return DEFAULT_OWNER_ID
        read_uri = f"{self.database.as_uri()}?mode=ro"
        with closing(sqlite3.connect(read_uri, uri=True)) as connection:
            row = connection.execute("SELECT owner_id FROM worlds WHERE world_id = ?", (world_id,)).fetchone()
        return row[0] if row else None

    def reading_worlds(self):
        read_uri = f"{self.database.as_uri()}?mode=ro"
        with closing(sqlite3.connect(read_uri, uri=True)) as connection:
            rows = connection.execute("SELECT world_id, owner_id FROM worlds").fetchall()
        return [(DEFAULT_WORLD_ID, DEFAULT_OWNER_ID), *[(str(w), str(o)) for w, o in rows]]

    def claim_reading(self, world_id=DEFAULT_WORLD_ID):
        """Reserve one real desk session for at most one deep read of one topic by this fish.

        Each fish reads at most one topic per list period; the whole save deep-reads at most three.
        Using the computer to read a gifted story book is not going online and is never claimed.
        """
        owner = self._owner_of(world_id)
        if owner is None:
            return None
        cache = self._read_cache()
        generation = cache['generation']
        if not generation or cache['fish_reads'].get(world_id) == generation or len(cache['deep_topics']) >= self.DEEP_TOPICS_PER_PERIOD:
            return None
        with self._change(world_id=world_id, player_id=owner) as state:
            now = self.game_time(state)
            routine = state.get('life')
            if not routine:
                return None
            activity = routine.get('activity') or {}
            if (activity.get('action') != "use_computer" or activity.get('origin') not in {"routine", "autonomy"}
                    or activity.get('gift_id')  # a gifted story book at the same desk is not the internet
                    or activity.get('status') in autonomy.TERMINAL
                    or not activity["act_at"] <= now < activity["leave_at"]
                    or now < routine.get("next_read_at", 0)
                    or routine.get("reading", {}).get("status") == "reading"
                    or (state.get("exploration") or {}).get("status") == "exploring"):
                return None
            if any(r["task"] and r["task"]["status"] in {"scheduled", "running"} for r in state["rounds"]):
                return None
            interests = list(routine.get('interests') or ['自然', '生活'])
            read_topics = {n['topic_id'] for n in routine.get('notes') or []}
            ranked = rank_topics(cache['items'], interests, exclude=read_topics)
            topic = ranked[0] if ranked else None
            if topic is None:
                return None
            attempt = uuid4().hex
            claim_at = now
            routine['reading'] = {'id': attempt, 'activity_id': activity['id'], 'status': 'reading', 'started_at': now,
                                  'topic_id': topic['id'], 'topic_title': topic['title'], 'generation': generation}
            routine['next_read_at'] = now + 600
            allowed = {DEFER, *(a for a, details in ACTIONS.items() if details[2] not in {item['anchor'] for item in state['objects'] if not item.get('stored')})}
            character = dict(state.get('character') or CHARACTER)
            persona = autonomy.persona_context(state, routine, now, purpose='reading', query_tags=[topic.get('title', '')], memory_limit=4) if isinstance(routine.get('autonomy'), dict) else None
            context = {
                'id': character.get('id', 'xiaoshen'), 'name': character.get('name', '小深'),
                'profile': dict((routine.get('autonomy') or {}).get('profile') or character.get('profile') or {}),
                'history': [{k: r.get(k) for k in ('action', 'status', 'outcome', 'event_id', 'id')}
                            for r in (routine.get('history') or [])[-60:]],
                'interests': interests, 'venues': bool(routine.get('venues')),
                'persona': persona,
            }
        # Budget is reserved at claim time (outside the world transaction) so two fish cannot overrun it.
        def reserve(cache):
            if (cache['generation'] != generation or cache['fish_reads'].get(world_id) == generation
                    or len(cache['deep_topics']) >= self.DEEP_TOPICS_PER_PERIOD):
                return False
            cache['deep_topics'].append(topic['id'])
            cache['fish_reads'][world_id] = generation
            return True
        if not self._update_cache(reserve):
            with self._change(world_id=world_id, player_id=owner, notify=False) as state:
                routine = state.get('life') or {}
                if (routine.get('reading') or {}).get('id') == attempt:
                    routine['reading'] = {}
            return None
        return {'id': attempt, 'allowed': allowed, 'topic': topic, 'world_id': world_id,
                'owner_id': owner, 'generation': generation, 'context': context, 'now': claim_at}

    def claim_supplement(self, generation, *, chat=False):
        def take(cache):
            if cache['generation'] != generation:
                return False
            if chat:
                if cache['chat_lookups'] >= self.CHAT_LOOKUPS_PER_PERIOD:
                    return False
                cache['chat_lookups'] += 1
                return True
            if cache['supplements'] >= self.AUTO_SUPPLEMENTS_PER_PERIOD:
                return False
            cache['supplements'] += 1
            return True
        return self._update_cache(take)

    def release_supplement(self, generation):
        # A failed automatic fetch (offline, rate limit, auth) hands the slot back for a later attempt.
        def release(cache):
            if cache['generation'] == generation:
                cache['supplements'] = max(0, int(cache['supplements']) - 1)
            return None
        self._update_cache(release)

    def cached_answers(self, topic_id):
        return list(self._read_cache()['answers'].get(topic_id) or [])

    def store_answers(self, topic_id, answers):
        def store(cache):
            cache['answers'][topic_id] = answers
            cache['answers'] = dict(sorted(cache['answers'].items())[-12:])
        self._update_cache(store)

    def finish_reading(self, claim, result):
        """Commit one desk read: the materials really returned, and the note derived from exactly those."""
        with self._change(world_id=claim['world_id'], player_id=claim['owner_id']) as state:
            now = self.game_time(state)
            routine = life.initialize(state, now)
            reading = routine.get('reading', {})
            if reading.get('id') != claim['id'] or reading.get('status') != 'reading':
                return
            error = result.get('error')
            reading.update(status='error' if error and not result.get('note') else 'completed', finished_at=now)
            if error:
                reading['error'] = error
            materials = [m for m in (result.get('materials') or []) if isinstance(m, dict)]
            if materials:
                store = routine.setdefault('materials', {})
                for material in materials:
                    store[material['id']] = insight.normalize(material)
                for key in list(store)[:-80]:
                    del store[key]
            note = result.get('note')
            if note is not None:
                main = next((m for m in materials if m['id'] == note['topic_id']), materials[0] if materials else None)
                if main is not None:
                    self._remember(state, routine, [main], now, note['view'], allow_pending=False)
                routine['notes'] = (routine.get('notes') or []) + [note]
                routine['notes'] = routine['notes'][-40:]
                reading['note_id'] = note['id']
                intention = insight.start_intention(routine, note, now)
                if intention is not None:
                    self._event(state, 'discovery', now, 'note-' + note['id'], title=note['title'],
                                memory_id=note['id'], important=True)
            if result.get('decision_error'):
                reading['decision_error'] = result['decision_error']

    def fail_exploration(self, message, source=None, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        with self._change(world_id=world_id, player_id=player_id) as state:
            state["exploration"] = {"status": "error", "error": message, "source": source}

    def recover_exploration(self):
        interrupted_reads = []
        with self._change_multi() as (worlds_by_id, _owners, _social):
            for wid, state in worlds_by_id.items():
                if (state.get("exploration") or {}).get("status") == "exploring":
                    state["exploration"] = {"status": "error", "error": "服务重启时探索被中断，可以重新开始。"}
                routine = state.get("life", {})
                if isinstance(routine, dict):
                    planning.recover(routine, self.game_time(state))
                    reading = routine.get("reading") or {}
                    if reading.get("status") == "reading":
                        interrupted_reads.append((wid, reading.get("generation")))
                        reading.update(status="error", error="服务重启时阅读中断，已有见闻仍保留。")
        if interrupted_reads:
            def release_reads(cache):
                gen = cache.get("generation")
                for wid, read_gen in interrupted_reads:
                    if read_gen == gen or read_gen is None:
                        cache.get("fish_reads", {}).pop(wid, None)
            self._update_cache(release_reads)

    def advance(self, *, world_id=None, throttle_absence=True, llm_callback=None):
        if world_id is not None:
            with self._change(notify=False, world_id=world_id) as state:
                now = self.game_time(state)
                self._advance_state(state, now, throttle_absence=throttle_absence)
                return self._next_delay(state, now)
        with self._change_multi(notify=False) as (worlds_by_id, owners, social_data):
            delays = []
            # Settle cross-fish scheduled events first using the latest simulation clock across worlds.
            social_now = max((self.game_time(st) for st in worlds_by_id.values()), default=time.time())
            social.settle_public_place(social_data, worlds_by_id, social_now, llm_callback=llm_callback)
            social.settle_private_visits(social_data, worlds_by_id, social_now, owners=owners)
            insight.share_after_visit(social_data, worlds_by_id, social_now)
            for wid, state in worlds_by_id.items():
                now = self.game_time(state)
                self._advance_state(state, now, throttle_absence=throttle_absence)
                delays.append(self._next_delay(state, now))
            return min(delays) if delays else 30

    @staticmethod
    def _next_delay(state, now):
        routine = state['life']
        activity = routine.get('activity') or {}
        next_times = [now + 30]
        for r in state['rounds']:
            task = r.get('task')
            if task and task['status'] in ('scheduled', 'running'):
                next_times.extend((task['start_at'], task['due_at']))
        next_times.extend(c['read_after'] for c in state.get('postcards', []) if c['status'] == 'delivered')
        active = activity and activity['status'] not in autonomy.TERMINAL
        due = activity['end_at'] if active else routine['next_at']
        if due <= now:
            return 0
        next_times.append(due)
        if active:
            next_times.extend((activity['act_at'], activity['leave_at']))
            next_times.extend(p['end_at'] for p in activity.get('phases', []))
        return min(at - now for at in next_times if at > now)

    def _advance_state(self, state, now, *, throttle_absence=False):
        settled = False
        for round_ in state["rounds"]:
            task = round_["task"]
            if task is None or task["status"] not in {"scheduled", "running"}:
                continue
            if now >= task["due_at"]:
                settled = True
                object_id, kind, anchor, summary, occupied = ACTIONS[task["action"]]
                if any(item["anchor"] == anchor and not item.get("stored") for item in state["objects"]):
                    task.update(status="blocked", finished_at=now, reason=occupied)
                    continue
                event_id = uuid4().hex
                result = {"id": object_id, "type": kind, "anchor": anchor, "event_id": event_id}
                event = {
                    "id": event_id,
                    "task_id": task["id"],
                    "decision_id": task["decision_id"],
                    "summary": summary,
                    "object_id": object_id,
                    "occurred_at": now,
                    "changes": {"before": None, "after": result},
                }
                state["objects"].append(result)
                state["events"].append(event)
                task.update(status="completed", finished_at=now)
            elif now >= task["start_at"]:
                task["status"] = "running"
        self._read_next_postcard(state, now)
        busy = (state.get("exploration") or {}).get("status") == "exploring" or any(
            r["task"] and r["task"]["status"] in {"scheduled", "running"} for r in state["rounds"])
        if settled:
            routine = life.initialize(state, now)
            routine["next_at"] = max(routine["next_at"], now + 12)
        if self.threejs:
            area = life.initialize(state, now)["manor"]
            if "flowerpots" not in area:
                area["flowerpots"] = flowerpots.initialize()
        if throttle_absence and self.expanded and not busy:
            existing_life = state.get("life")
            if existing_life and existing_life.get("needs_at") is not None:
                prev_at = existing_life["needs_at"]
                if now - prev_at >= playstyle.LONG_ABSENCE_THRESHOLD:
                    activity = existing_life.get("activity") or {}
                    if (activity.get("action") in flowerpots.ACTIONS
                            and activity["status"] not in autonomy.TERMINAL
                            and not activity.get("effect_applied") and activity["leave_at"] <= now):
                        # Settle already scheduled pot care at its actual time before merging routine logs.
                        life.advance(state, activity["leave_at"], False, expanded=True)
                        prev_at = existing_life["needs_at"]
                    playstyle.settle_long_absence(state, existing_life, prev_at, now, expanded=self.expanded)
        life.advance(state, now, busy, expanded=self.expanded, courtyard_autonomy=self.threejs)

    def _read_next_postcard(self, state, now):
        cards = state.get("postcards", [])
        pending = next((i for i, item in enumerate(cards) if item["status"] == "delivered"), None)
        if pending is None:
            return
        card = cards[pending]
        earliest = card["read_after"]
        if pending:
            earliest = max(earliest, cards[pending - 1]["read_at"] + self.start_delay)
        if now < earliest:
            return
        if (state.get("exploration") or {}).get("status") == "exploring":
            return
        if any(r["task"] and r["task"]["status"] in {"scheduled", "running"} for r in state["rounds"]):
            return

        activity = state.get("life", {}).get("activity") or {}
        if (activity.get("action") in {"prepare_meal", "wash_dishes"}
                and activity.get("status") not in autonomy.TERMINAL
                and now >= activity["leave_at"]):
            # Settle the kitchen result before answering a question about it.
            life.advance(state, now, False, expanded=self.expanded, courtyard_autonomy=self.threejs)
            activity = state.get("life", {}).get("activity") or {}
        if (activity.get("action") in {"prepare_meal", "wash_dishes"}
                and activity.get("status") not in autonomy.TERMINAL
                and activity["act_at"] <= now < activity["leave_at"]):
            card["waiting_reason"] = "小深先把厨房里的事做完，再来看这封信。"
            return
        card.pop("waiting_reason", None)
        candidates = []
        personality_explanation = None
        if any(word in card["text"] for word in ("看了什么", "最近看到", "见闻", "读了什么")):
            notes = state.get("life", {}).get("notes") or []
            memories = state.get("life", {}).get("memories", [])
            if notes:
                note = notes[-1]
                reply = "我之前读过「" + note["title"] + "」。" + note.get("view", "") + "\n" + note["url"]
                card["source_id"] = note["id"]
                card["source_read_at"] = note["read_at"]
            elif memories:
                memory = memories[-1]
                reply = "我之前读过「" + memory["title"] + "」。" + memory.get("interpretation", "") + "\n" + memory["url"]
                card["source_id"] = memory["id"]
                card["source_read_at"] = memory["read_at"]
            else:
                reply = "这阵子还没有读到并保存下来的外界材料。"
            status, action = "answered", DEFER
        elif any(word in card["text"] for word in ("刚才", "刚刚", "做了什么", "做了啥", "干了什么", "干了啥", "做过什么", "做了哪些", "忙了什么")):
            history = state.get("life", {}).get("history", [])
            facts = [record for record in history if record.get("status") == "completed"]
            if "今天" in card["text"]:
                facts = [record for record in facts if resident.game_day(record['occurred_at']) == resident.game_day(now)]
                facts = facts[-4:]
            else:
                facts = facts[-1:]
            reply = " ".join(record.get("summary", "") for record in facts) or "还没有做完的日常记录。"
            card["fact_ids"] = [record['event_id'] for record in facts]
            status, action = "answered", DEFER
        elif any(word in card["text"] for word in ("再钓一次", "再抛一竿")):
            routine = life.initialize(state, now)
            char = state.setdefault("character", dict(CHARACTER))
            if self.expanded and isinstance(routine.get("autonomy"), dict):
                weather = routine["autonomy"].get("weather", "clear")
                avail = autonomy.available("fishing", routine, now)
                verdict = personalities.evaluate_suggestion(
                    char, routine, "fishing", now, text=card["text"], weather=weather,
                    available_now=avail, outdoors=autonomy.OUTDOORS,
                )
                card["suggestion_decision"] = verdict["decision"]
                if verdict["decision"] == "accept":
                    if not any(item.get("postcard_id") == card["id"] for item in routine["commitments"]):
                        routine["commitments"].append({"action": "fishing", "postcard_id": card["id"],
                            "reason": "想起信里说再抛一竿，去池边试一次吧。"})
                    autonomy.record_memory(
                        routine, kind="commitment", at=now, importance=6,
                        summary=f"明信片里提议再钓一次，我答应找空再去池边试试。",
                        tags=["fishing", "postcard", "accepted"], valence=0.2,
                        dedupe_key="pc-sug-" + card["id"],
                    )
                    reply = verdict["reply"]
                else:
                    autonomy.record_memory(
                        routine, kind="episode", at=now, importance=5,
                        summary=f"明信片里提议再钓一次，但我婉拒了：{verdict['reason']}",
                        tags=["fishing", "postcard", "declined"], valence=0.0,
                        dedupe_key="pc-sug-" + card["id"],
                    )
                    reply = verdict["reply"]
            else:
                if not any(item.get("postcard_id") == card["id"] for item in routine["commitments"]):
                    routine["commitments"].append({"action": "fishing", "postcard_id": card["id"],
                        "reason": "想起信里说再抛一竿，去池边试一次吧。"})
                reply = "我记着啦，先把手头的事做完，再找空去池边试一次。"
            status, action = "answered", DEFER
        elif (state.get("character") or {}).get("personality"):
            char = state["character"]
            seed = personalities.deterministic_seed(char["id"], card["text"], len(state["rounds"]))
            status, action, reply, candidates, personality_explanation = personalities.evaluate_postcard(
                char, state, card["text"], ACTIONS, DEFER, seed=seed
            )
        else:
            status, action, reply = self._consider_postcard(card["text"], state["objects"])
        char = state.get("character") or CHARACTER
        previous = state["rounds"][-1]["decision"] if state["rounds"] else char
        decision_payload = {
            "origin": "postcard",
            "postcard_id": card["id"],
            "postcard_text": card["text"],
            "goal": previous["goal"],
            "selected": action,
            "reason": reply,
            "materials": [],
            "query": None,
            "candidates": candidates,
        }
        if personality_explanation:
            decision_payload["personality_explanation"] = personality_explanation
        decision_id = self._append_round(state, decision_payload, None)
        state.pop("exploration", None)
        card.update(status=status, reply=reply, read_at=now, decision_id=decision_id)
        if candidates:
            card["candidates"] = candidates
            card["personality_explanation"] = personality_explanation

    @staticmethod
    def _consider_postcard(text, objects):
        # A narrow set of familiar subjects for the resident's ordinary local routine.
        if any(word in text for word in ("休息", "歇", "暂缓", "不急", "不要", "不用", "别", "先不")):
            return "deferred", DEFER, "今天想让屋子静一会儿，先把信收在身边。"
        interests = (
            ("好奇", ("窗", "猪笼草", "盆栽", "植物"), "place_pitcher_plant",
             "看到你写的这些，我又有点好奇猪笼草的样子了。想把它放在窗边慢慢看。"),
            ("爱收拾自己的小屋", ("椅", "书桌", "电脑桌"), "pull_out_chair",
             "读到这里，才想起坐到桌前每次都要挪椅子。我想先把它拉出来。"),
        )
        occupied = {item["anchor"] for item in objects}
        for trait, words, action, reply in interests:
            if trait in CHARACTER["traits"] and any(word in text for word in words):
                if ACTIONS[action][2] in occupied:
                    return "deferred", DEFER, ACTIONS[action][4] + "我挺喜欢现在这样，先留着吧。"
                return "adopted", action, reply
        return "ignored", DEFER, "读过啦。我把这张明信片收好，今天还是照自己的安排过。"

    # ---------------- P3: Multi-Character Adoption & Isolation (Issue 05) ----------------

    def create_world(self, player_id, name, personality, request_id, *, appearance=None):
        if not isinstance(player_id, str) or not 1 <= len(player_id.strip()) <= 80:
            raise ValueError("领养需要有效的玩家身份编号。")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 24:
            raise ValueError("角色名字需为 1 至 24 字。")
        if not isinstance(request_id, str) or not 1 <= len(request_id.strip()) <= 100:
            raise ValueError("请提供有效的请求编号。")
        player_id = player_id.strip()
        name = name.strip()
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            rows = connection.execute("SELECT world_id, owner_id, state FROM worlds").fetchall()
            for wid, owner_id, encoded in rows:
                st = json.loads(encoded)
                if st.get("adopt_request_id") == request_id:
                    req_pers = st.get("adopt_personality_arg", st["character"]["personality"])
                    if owner_id != player_id or st["character"]["name"] != name or (personality not in (req_pers, st["character"]["personality"])):
                        raise InvalidDecision("这个领养请求编号已经用于另一条角色。")
                    return {"world_id": wid, "owner_id": owner_id, "world": self.snapshot(world_id=wid, player_id=player_id)}
            wid = "w-" + uuid4().hex[:12]
            now = time.time()
            character = personalities.make_character(wid, name, personality, appearance=appearance)
            state = {
                "world_id": wid,
                "owner_id": player_id,
                "adopt_request_id": request_id,
                "adopt_personality_arg": personality,
                "character": character,
                "play_style": "observe",
                "objects": [],
                "rounds": [],
                "events": [],
            }
            routine = life.initialize(state, now)
            routine["interests"] = list(character["interests"])
            if self.threejs and "flowerpots" not in routine["manor"]:
                routine["manor"]["flowerpots"] = flowerpots.initialize()
            if self.expanded:
                data = autonomy.initialize(routine, now)
                data["profile"] = dict(character["profile"])
                personalities.ensure_identity(character, routine)
                data["social_enabled"] = True
                autonomy.prepare_morning_plan(routine, now)
            connection.execute(
                "INSERT INTO worlds (world_id, owner_id, created_at, state) VALUES (?, ?, ?, ?)",
                (wid, player_id, now, json.dumps(state, ensure_ascii=False)),
            )
        self.changed.set()
        return {"world_id": wid, "owner_id": player_id, "world": self.snapshot(world_id=wid, player_id=player_id)}

    def list_worlds(self, player_id=None):
        actor = player_id or DEFAULT_OWNER_ID
        read_uri = f"{self.database.as_uri()}?mode=ro"
        with closing(sqlite3.connect(read_uri, uri=True)) as connection:
            items = []
            if actor == DEFAULT_OWNER_ID:
                row = connection.execute("SELECT state FROM world WHERE id = 1").fetchone()
                if row:
                    st = json.loads(row[0])
                    char = st.get("character") or CHARACTER
                    items.append({
                        "world_id": DEFAULT_WORLD_ID,
                        "owner_id": DEFAULT_OWNER_ID,
                        "name": char["name"],
                        "personality": char.get("personality", "default"),
                        "personality_label": char.get("personality_label", "默认"),
                    })
            for wid, owner_id, encoded in connection.execute(
                "SELECT world_id, owner_id, state FROM worlds WHERE owner_id = ? ORDER BY created_at ASC", (actor,)
            ).fetchall():
                st = json.loads(encoded)
                char = st.get("character") or CHARACTER
                items.append({
                    "world_id": wid,
                    "owner_id": owner_id,
                    "name": char["name"],
                    "personality": char.get("personality", "default"),
                    "personality_label": char.get("personality_label", "默认"),
                })
        return items

    # ---------------- P4: Public Place Encounters & Private Courtyard Visits (Issues 08 & 09) ----------------

    def public_place(self, place_id="lakeside_plaza", *, now=None):
        read_uri = f"{self.database.as_uri()}?mode=ro"
        with closing(sqlite3.connect(read_uri, uri=True)) as connection:
            social_data = self._read_social_conn(connection)
            worlds_by_id, _ = self._read_all_worlds_conn(connection)
        at = now if now is not None else max((self.game_time(st) for st in worlds_by_id.values()), default=time.time())
        return social.public_place_view(social_data, place_id, at)

    def schedule_outing(self, world_id, player_id, place_id, start_at, end_at, reason="", request_id=None):
        with self._change_multi() as (worlds_by_id, owners, social_data):
            actor = self._effective_player(player_id, world_id)
            if world_id not in worlds_by_id:
                raise KeyError("找不到对应的角色世界。")
            if owners[world_id] != actor:
                raise ForbiddenAccess("只能为自己的角色安排外出行程。")
            char = worlds_by_id[world_id].get("character") or CHARACTER
            try:
                outing = social.schedule_outing(
                    social_data, world_id, char, place_id, start_at, end_at, reason=reason, request_id=request_id
                )
            except RuntimeError as err:
                if str(err).startswith("conflict:"):
                    raise InvalidDecision(str(err).split(":", 1)[1]) from err
                raise
            return outing

    def cancel_outing(self, world_id, player_id, outing_id, reason="临时改了主意，取消了这次外出。"):
        with self._change_multi() as (worlds_by_id, owners, social_data):
            actor = self._effective_player(player_id, world_id)
            if world_id not in worlds_by_id:
                raise KeyError("找不到对应的角色世界。")
            if owners[world_id] != actor:
                raise ForbiddenAccess("只能取消自己角色的外出行程。")
            outing = next((o for o in social_data["outings"] if o["id"] == outing_id), None)
            if outing is None or outing["world_id"] != world_id:
                raise ValueError("找不到该角色的外出行程。")
            return social.cancel_outing(social_data, outing_id, reason=reason)

    def settle_social(self, *, now=None, llm_callback=None):
        with self._change_multi() as (worlds_by_id, owners, social_data):
            at = now if now is not None else max((self.game_time(st) for st in worlds_by_id.values()), default=time.time())
            encounters = social.settle_public_place(social_data, worlds_by_id, at, llm_callback=llm_callback)
            social.settle_private_visits(social_data, worlds_by_id, at, owners=owners)
            insight.share_after_visit(social_data, worlds_by_id, at)
            return {"encounters": encounters, "private_visits": list(social_data["private_visits"])}

    def propose_private_visit(self, host_world_id, guest_world_id, initiator_world_id, player_id,
                              scheduled_at, duration, reason="", request_id=None):
        with self._change_multi() as (worlds_by_id, owners, social_data):
            actor = self._effective_player(player_id, initiator_world_id)
            if initiator_world_id not in worlds_by_id:
                raise KeyError("找不到发起方的角色世界。")
            if owners[initiator_world_id] != actor:
                raise ForbiddenAccess("只能由自己领养的角色发起私人拜访邀约。")
            try:
                return social.propose_private_visit(
                    social_data, host_world_id, guest_world_id, initiator_world_id,
                    scheduled_at, duration, worlds_by_id, reason=reason, request_id=request_id,
                )
            except RuntimeError as err:
                if str(err).startswith("conflict:"):
                    raise InvalidDecision(str(err).split(":", 1)[1]) from err
                raise

    def decide_private_visit(self, visit_id, responder_world_id, player_id, *, decision=None, reason=None, now=None):
        with self._change_multi() as (worlds_by_id, owners, social_data):
            actor = self._effective_player(player_id, responder_world_id)
            if responder_world_id not in worlds_by_id:
                raise KeyError("找不到回应方的角色世界。")
            if owners[responder_world_id] != actor:
                raise ForbiddenAccess("只有受邀角色的拥有者可以确认这次拜访回应。")
            visit = next((v for v in social_data["private_visits"] if v["id"] == visit_id), None)
            if visit is None:
                raise ValueError("找不到对应的私人拜访邀约。")
            if visit["responder_world_id"] != responder_world_id:
                raise ForbiddenAccess("当前角色不是这封拜访邀约的回应方。")
            at = now if now is not None else self.game_time(worlds_by_id[responder_world_id])
            return social.decide_private_visit(social_data, visit_id, worlds_by_id, at, decision=decision, reason=reason)

    def revoke_private_visit(self, visit_id, actor_world_id, player_id, reason="临时有别的安排，撤销了这次拜访同意。", *, now=None):
        with self._change_multi() as (worlds_by_id, owners, social_data):
            actor = self._effective_player(player_id, actor_world_id)
            if actor_world_id not in worlds_by_id:
                raise KeyError("找不到对应的角色世界。")
            if owners[actor_world_id] != actor:
                raise ForbiddenAccess("只能由拜访双方之一撤销同意。")
            at = now if now is not None else self.game_time(worlds_by_id[actor_world_id])
            try:
                return social.revoke_private_visit(social_data, visit_id, actor_world_id, worlds_by_id, at, reason=reason)
            except PermissionError as err:
                raise ForbiddenAccess(str(err)) from err

    def mark_visit_unavailable(self, visit_id, actor_world_id, player_id, reason="到访前临时受阻，未能成行。"):
        with self._change_multi() as (worlds_by_id, owners, social_data):
            actor = self._effective_player(player_id, actor_world_id)
            if actor_world_id not in worlds_by_id or owners[actor_world_id] != actor:
                raise ForbiddenAccess("无权修改这次拜访状态。")
            return social.mark_guest_unavailable(social_data, visit_id, reason=reason)

    def list_private_visits(self, world_id, player_id):
        state, _owner, _role, _worlds, social_data = self._read_context(world_id, player_id)
        return [
            v for v in social_data.get("private_visits", [])
            if v["host_world_id"] == world_id or v["guest_world_id"] == world_id
        ]

    # ---------------- P5: Free Grid Placement & Multi-Step Courtyard Renovation (Issue 10) ----------------

    def place_on_grid(self, kind, x, y, request_id, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        with self._change(world_id=world_id, player_id=player_id) as state:
            now = self.game_time(state)
            try:
                courtyard.place_on_grid(
                    state, kind, x, y, request_id, now, origin="player", dynamic_navigation=self.threejs)
            except RuntimeError as err:
                if str(err).startswith("conflict:"):
                    raise InvalidDecision(str(err).split(":", 1)[1]) from err
                raise
        return self.snapshot(world_id=world_id, player_id=player_id)

    def edit_furnishing(self, edit, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        with self._change(world_id=world_id, player_id=player_id) as state:
            now = self.game_time(state)
            try:
                courtyard.edit_furnishing(state, life.initialize(state, now), edit, now, dynamic_navigation=self.threejs)
            except RuntimeError as err:
                if str(err).startswith("conflict:"):
                    raise InvalidDecision(str(err).split(":", 1)[1]) from err
                raise
        return self.snapshot(world_id=world_id, player_id=player_id)

    def furnishing_preview(self, edit, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        state, _, access, _, _ = self._read_context(world_id, player_id)
        if access != "owner":
            raise ForbiddenAccess("做客时可以看看这里的布置。")
        return {"reason": courtyard.preview_furnishing(state, edit, self.game_time(state),
                                                      dynamic_navigation=self.threejs)}

    def start_renovation(self, *, world_id=DEFAULT_WORLD_ID, player_id=None, trigger_reason=None, force=False):
        with self._change(world_id=world_id, player_id=player_id) as state:
            now = self.game_time(state)
            routine = life.initialize(state, now)
            courtyard.start_renovation_plan(state, routine, now, trigger_reason=trigger_reason, force=force,
                                            dynamic_navigation=self.threejs)
        return self.snapshot(world_id=world_id, player_id=player_id)

    def step_renovation(self, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        with self._change(world_id=world_id, player_id=player_id) as state:
            now = self.game_time(state)
            routine = life.initialize(state, now)
            courtyard.execute_renovation_step(state, routine, now, dynamic_navigation=self.threejs)
        return self.snapshot(world_id=world_id, player_id=player_id)

    # ---------------- P6: Playstyle Preferences (Issue 11) ----------------

    def set_play_style(self, mode, request_id, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        normalized = playstyle.normalize_mode(mode)
        if not isinstance(request_id, str) or not 1 <= len(request_id.strip()) <= 100:
            raise ValueError("请提供有效的请求编号。")
        with self._change(world_id=world_id, player_id=player_id) as state:
            seen = state.setdefault("play_style_requests", {})
            if request_id in seen:
                if seen[request_id] != normalized:
                    raise InvalidDecision("这个请求编号已经用于另一种玩法偏好。")
            else:
                state["play_style"] = normalized
                seen[request_id] = normalized
        return self.snapshot(world_id=world_id, player_id=player_id)

    def set_interests(self, interests, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        """玩家可多选并随时修改当前角色的兴趣；兴趣只影响选题，不改底层人格或事实。"""
        if not isinstance(interests, list) or not 1 <= len(interests) <= 12:
            raise ValueError("兴趣需为 1 至 12 个词。")
        cleaned = []
        for interest in interests:
            if not isinstance(interest, str) or not 1 <= len(interest.strip()) <= 16:
                raise ValueError("每个兴趣需为 1 至 16 字的词。")
            value = interest.strip()
            if value not in cleaned:
                cleaned.append(value)
        if not cleaned:
            raise ValueError("兴趣不能为空。")
        with self._change(world_id=world_id, player_id=player_id) as state:
            life.initialize(state, self.game_time(state))["interests"] = cleaned
        return self.snapshot(world_id=world_id, player_id=player_id)

    # ---------------- Real-time Chat & Public Internet Exploration ----------------

    def send_chat(self, text, request_id, *, world_id=DEFAULT_WORLD_ID, player_id=None):
        if not isinstance(text, str) or not 1 <= len(text.strip()) <= 240:
            raise ValueError("聊天内容需为 1 至 240 字。")
        if not isinstance(request_id, str) or not 1 <= len(request_id.strip()) <= 100:
            raise ValueError("请提供有效的请求编号。")
        cleaned = text.strip()
        # 1) Short write: record the player's turn once and read this character's own context.
        ctx = self._chat_begin(cleaned, request_id, world_id, player_id)
        if ctx is None:
            return self.snapshot(world_id=world_id, player_id=player_id)
        # 2) Outside any transaction: the map, gifts and world switches never wait for the reply.
        reply = self._generate_reply(ctx)
        # 3) Short write: same world, same request id, at most one reply.
        self._chat_finish(ctx, reply, world_id, player_id)
        return self.snapshot(world_id=world_id, player_id=player_id)

    def _chat_begin(self, cleaned, request_id, world_id, player_id):
        with self._change(world_id=world_id, player_id=player_id) as state:
            messages = state.setdefault("chat_messages", [])
            existing = next((m for m in messages if m.get("request_id") == request_id and m.get("sender") == "player"), None)
            if existing is not None:
                if existing.get("text") != cleaned:
                    raise InvalidDecision("这个请求编号已经用于另一条聊天消息。")
                has_reply = any(m.get("request_id") == request_id and m.get("sender") == "character" for m in messages)
                if has_reply:
                    return None
                now = self.game_time(state)
                routine = life.initialize(state, now)
                return self._chat_context(state, routine, cleaned, existing.get("at", now), request_id, existing["id"], world_id)
            now = self.game_time(state)
            routine = life.initialize(state, now)
            msg_id = uuid4().hex
            messages.append({
                "id": msg_id,
                "request_id": request_id,
                "sender": "player",
                "text": cleaned,
                "at": now,
            })
            needs = routine.get("needs") or {}
            if isinstance(needs, dict):
                char_c = state.get("character") or CHARACTER
                soc_trait = float(((routine.get("autonomy") or {}).get("profile") or char_c.get("profile") or {}).get("sociability", 0.55))
                needs["social"] = max(0.0, round(float(needs.get("social", 0.35)) - (0.08 + 0.12 * soc_trait), 5))
                needs["mood"] = min(1.0, round(float(needs.get("mood", 0.65)) + (0.025 + 0.05 * soc_trait), 5))
            if isinstance(routine.get("autonomy"), dict) and len(cleaned) >= 4:
                autonomy.record_memory(
                    routine, kind="social", at=now, importance=4,
                    summary=f"玩家找我聊天说：「{cleaned[:60]}」",
                    tags=["chat", "player"], valence=0.15,
                    dedupe_key="chat-player-" + msg_id,
                )
            self._event(state, "player_message", now, "chat-" + msg_id, text=cleaned, reason="收到玩家聊天消息。")
            return self._chat_context(state, routine, cleaned, now, request_id, msg_id, world_id)

    @staticmethod
    def _chat_context(state, routine, text, now, request_id, msg_id, world_id):
        """Only this character's own save: her notes, intentions, real records and this conversation."""
        state_copy, routine_copy = deepcopy(state), deepcopy(routine)
        char = state.get("character") or CHARACTER
        chat = state_copy.get("chat") or {}
        activity = routine.get("activity") or {}
        corpus = {key: m.get("content", '') for key, m in (routine.get('materials') or {}).items()}
        for note in routine.get('notes') or []:
            for point in note.get('points') or []:
                corpus.setdefault('quote:' + point['material_id'], point['quote'])
        persona = (
            autonomy.persona_context(state_copy, routine_copy, now, purpose='chat', query_tags=[text], memory_limit=5)
            if isinstance(routine_copy.get('autonomy'), dict)
            else None
        )
        return {
            'world_id': world_id, 'request_id': request_id, 'msg_id': msg_id, 'text': text, 'now': now,
            'name': char.get("name", "小深"), 'generation': 0,
            'persona': persona,
            'notes': routine_copy.get('notes') or [],
            'told': (routine_copy.get('told_topics') or [])[-6:],
            'memories': (routine_copy.get('memories') or [])[-12:],
            'life': {'intentions': routine_copy.get('intentions') or [],
                     'history': [{k: r.get(k) for k in ('action', 'reason', 'summary', 'occurred_at', 'leave_at',
                                                       'planned_insight_id', 'planned_topic_id', 'note_id',
                                                       'intention_id', 'status', 'outcome', 'ingredient',
                                                       'event_id', 'id')}
                                 | {'source': bool(r.get('source'))} for r in (routine_copy.get('history') or [])[-60:]],
                     'experiences': (routine_copy.get('experiences') or [])[-20:]},
            'topic_note_id': chat.get('topic_note_id'),
            'activity': {'label': activity.get('label'), 'status': activity.get('status')},
            'chat': [{k: m.get(k) for k in ('sender', 'text', 'topic_note_id', 'kind')}
                     for m in (state_copy.get('chat_messages') or [])[-8:]],
            'material_texts': [corpus.get('quote:' + p['material_id'], '') for n in routine_copy.get('notes') or []
                               for p in n.get('points') or []]
                              + [n.get('title', '') for n in routine_copy.get('notes') or []]
                              + [m.get('title', '') for m in (routine.get('materials') or {}).values()]
                              + list(corpus.values()),
            'corpus': corpus,
            'self_labels': routine_copy.get('self_labels') or [],
            '_state': state_copy, '_routine': routine_copy,
        }

    def _public_verifier(self, generation, player_id=None):
        """Read back one public link, or one concept word that appeared in material she read.

        Nothing of the player's own words is sent: only the link, or a term copied from her reading.
        """
        source, wiki_url = self.zhihu_source_for(player_id), self.wiki_url

        def verify(target):
            is_link = bool(insight.LINK.fullmatch(target))
            if is_link and source is None:
                return None
            if not self.claim_supplement(generation, chat=True):
                return None
            if is_link:
                try:
                    return source.verify_answer(target)
                except ValueError as error:
                    self.record_source_error(error)
                    return None
            result = decision_mod.lookup_source(target, wiki_url)
            if not isinstance(result, dict):
                return None
            material = (result.get('materials') or [None])[0]
            if material is None:
                self.record_source_error(ValueError(result.get('error') or '百科没有返回这个词条。'), target)
                return None
            normalized = insight.normalize({**material, 'provider': 'wiki', 'kind': 'extract'})
            point = insight.derive_points([normalized])[0]
            return {'material': normalized, 'quote': point['quote'], 'citation': {**point}}
        return verify

    def _generate_reply(self, ctx):
        if any(phrase in ctx["text"] for phrase in ("院子", "庭院", "香草", "新布置")):
            routine = ctx["_routine"]
            plan = routine.get("renovation") or {}
            steps = plan.get("steps", [])
            changes = [s["label"] for s in steps if s["status"] == "completed"]
            if changes:
                listing = "、".join(changes)
                tail = "等有空我还想再布置一会儿。" if plan["status"] == "in_progress" else "傍晚一起去看看吧。"
                return self._maybe_polish_casual_reply(ctx, {"kind": "renovation", "text": f"我这几天在院子里添了{listing}。{tail}"})
            if plan.get("status") == "planned":
                return self._maybe_polish_casual_reply(ctx, {"kind": "renovation", "text": "我在院子里看中了一小块地方，想先种点香草。等有空我就动手。"})
        cache = self._read_cache()
        ctx['generation'] = cache['generation']
        reply, failure = None, None
        try:
            owner_id = self._owner_of(ctx.get('world_id', DEFAULT_WORLD_ID))
            reply = insight.answer(ctx, verifier=self._public_verifier(cache['generation'], player_id=owner_id))
        except Exception:  # a broken reply must never leave the player without an answer
            logging.exception('Insight reply could not be generated')
            failure = '生成中断'
        if self.chat_generator is not None and reply is not None and not reply.get('fallthrough'):
            try:
                accepted = insight.validate_model_text(self.chat_generator(self._model_context(ctx, reply)), ctx, reply)
            except Exception:
                logging.exception('Chat model request failed')
                accepted = None
            if accepted:
                reply = {**reply, 'text': accepted, 'model': getattr(self.chat_generator, 'model_name', '')}
            else:
                reply = {**reply, 'fallback': True}
        if failure:
            reply = None
        if reply is None or reply.get('fallthrough'):
            # Check if the player is making a concrete activity suggestion and evaluate against personality & state.
            suggested_action = personalities.detect_suggested_action(ctx['text'])
            if suggested_action and isinstance(ctx['_routine'].get('autonomy'), dict):
                routine_c = ctx['_routine']
                char_c = ctx['_state'].get('character') or CHARACTER
                weather = routine_c['autonomy'].get('weather', 'clear')
                avail = autonomy.available(suggested_action, routine_c, ctx['now'])
                verdict = personalities.evaluate_suggestion(
                    char_c, routine_c, suggested_action, ctx['now'],
                    text=ctx['text'], weather=weather, available_now=avail, outdoors=autonomy.OUTDOORS,
                )
                prior_effects = list((reply or {}).get('effects') or [])
                prior_effects.append({
                    'op': 'suggestion_decision',
                    'action': suggested_action,
                    'decision': verdict['decision'],
                    'reason': verdict['reason'],
                    'should_replan': verdict['should_replan'],
                    'msg_id': ctx['msg_id'],
                    'at': ctx['now'],
                })
                sug_reply = {
                    'text': verdict['reply'],
                    'kind': 'suggestion',
                    'suggestion_decision': verdict['decision'],
                    'suggestion_action': suggested_action,
                    'suggestion_factors': verdict['factors'],
                    'topic_note_id': None, 'citations': [], 'sources': [], 'source_url': '',
                    'update': None, 'effects': prior_effects, 'fallback': False,
                }
                return self._maybe_polish_casual_reply(ctx, sug_reply)
            base = self._compose_chat_reply(ctx['_state'], ctx['_routine'], ctx['text'], ctx['now'])
            if reply is None:
                reply = {'text': base, 'kind': 'legacy', 'topic_note_id': None, 'citations': [], 'sources': [],
                         'source_url': self._chat_source(ctx['_state'], ctx['_routine'], ctx['text']),
                         'update': None, 'effects': [], 'fallback': bool(failure)}
                memories = ctx['_routine'].get('memories') or []
                if reply['source_url'] and memories:
                    last = memories[-1]
                    reply['citations'] = [{'material_id': last.get('id'), 'who': 'unknown', 'url': last.get('url', ''),
                                           'quote': str(last.get('content', ''))[:56],
                                           'provider': insight.provider_of(last), 'retrieved_at': last.get('retrieved_at', '')}]
            else:
                # The player changed the subject: the topic pointer is already cleared by the effects.
                reply['text'] = base
            reply = self._maybe_polish_casual_reply(ctx, reply)
        return reply

    def _maybe_polish_casual_reply(self, ctx, reply):
        """Optionally render ordinary/suggestion chat via LLM using unified persona + memory context."""
        if self.chat_generator is None or not hasattr(self.chat_generator, 'casual'):
            return reply
        if reply.get('source_url') or reply.get('citations'):
            return reply
        try:
            routine_c = ctx['_routine']
            auto_c = routine_c.get('autonomy') or {}
            plan_c = (auto_c.get('plans') or {}).get(resident.game_day(ctx['now'])) or {}
            payload = {
                'name': ctx['name'],
                'player_text': ctx['text'],
                'persona': ctx.get('persona'),
                'doing': ctx['activity'],
                'weather': auto_c.get('weather', 'clear'),
                'today_plan': {k: plan_c.get(k) for k in ('primary', 'secondary', 'reason') if plan_c.get(k)},
                'reflection': (plan_c.get('reflection') or {}).get('reflection'),
                'recent_chat': ctx['chat'][-6:],
                'rule_reply': reply.get('text'),
            }
            if reply.get('suggestion_decision'):
                payload['suggestion_decision'] = reply['suggestion_decision']
                payload['suggestion_action'] = reply.get('suggestion_action')
            out = self.chat_generator.casual(payload)
            if isinstance(out, dict) and isinstance(out.get('text'), str) and 2 <= len(out['text'].strip()) <= 320:
                return {**reply, 'text': out['text'].strip(), 'model': getattr(self.chat_generator, 'model_name', '')}
        except Exception:
            logging.exception('Casual chat model request failed')
        return reply

    @staticmethod
    def _model_context(ctx, reply):
        """The least data a model may see: this character's grounded state, never another fish's."""
        note = next((n for n in ctx['notes'] if n['id'] == reply.get('topic_note_id')), None)
        intention = insight.active_intention(ctx['life'], note['id']) if note else None
        experience = next((e for e in reversed(ctx['life']['experiences']) if note and e['note_id'] == note['id']), None)
        told = next((t for t in ctx['told'] if t['topic_id'] == reply.get('topic_told_id')), None)
        return {
            'name': ctx['name'], 'player_text': ctx['text'], 'reply_kind': reply.get('kind'),
            'persona': ctx.get('persona'),
            'topic': ({'title': note['title'], 'scope': note['read_scope'], 'view': note['view'],
                       'points': [{'material_id': p['material_id'], 'who': p['who'], 'quote': p['quote']} for p in note['points']],
                       'care_reason': note.get('care_reason'), 'question': note.get('question'),
                       'hypotheses': [h['text'] for h in note.get('hypotheses') or []],
                       'revisions': len(note.get('revisions') or []), 'takeaway': note.get('takeaway'),
                       'intention': ({'status': intention['status'], 'why': intention['why'],
                                      'drop_reason': intention.get('drop_reason'),
                                      'last_deferral': (intention['deferrals'] or [None])[-1]} if intention else None),
                       'experience': experience} if note else None),
            'told': ({'title': told['title'], 'sharer': told['sharer_name'], 'points': told['points']} if told else None),
            'self_labels': ctx['self_labels'], 'doing': ctx['activity'],
            'recent_chat': ctx['chat'], 'rule_reply': reply.get('text'),
        }

    def _chat_finish(self, ctx, reply, world_id, player_id):
        with self._change(world_id=world_id, player_id=player_id) as state:
            messages = state.setdefault("chat_messages", [])
            request_id = ctx['request_id']
            if any(m.get("request_id") == request_id and m.get("sender") == "character" for m in messages):
                return
            index = next((i for i, m in enumerate(messages) if m.get("id") == ctx['msg_id']), None)
            if index is None:
                return
            now = self.game_time(state)
            routine = life.initialize(state, now)
            raw_effects = list(reply.get('effects') or [])
            insight_effects = [ef for ef in raw_effects if ef.get('op') != 'suggestion_decision']
            insight.apply_effects(routine, state, insight_effects)
            for ef in raw_effects:
                if ef.get('op') == 'suggestion_decision':
                    act = ef['action']
                    dec = ef['decision']
                    reason_txt = ef.get('reason', '')
                    label = autonomy.LABELS.get(act, act)
                    if dec == 'accept':
                        if not any(c.get('chat_msg_id') == ef['msg_id'] for c in routine['commitments']):
                            phrase = expression.SHORT_PHRASES.get(act, label)
                            routine['commitments'].append({
                                'action': act, 'chat_msg_id': ef['msg_id'],
                                'reason': f"之前答应过要{phrase}，趁现在正好有空。",
                            })
                        if isinstance(routine.get('autonomy'), dict):
                            autonomy.record_memory(
                                routine, kind='commitment', at=now, importance=6,
                                summary=f"接受了玩家提议去{label}：{reason_txt}",
                                tags=[act, 'suggestion', 'accepted'], valence=0.25,
                                dedupe_key='chat-sug-' + ef['msg_id'],
                            )
                            self._event(
                                state, 'player_suggestion', now, 'sug-' + ef['msg_id'],
                                action=act, decision='accept', should_replan=bool(ef.get('should_replan')),
                                reason=reason_txt,
                            )
                            autonomy.handle_events(routine, now, routine.get('activity'))
                    else:
                        if isinstance(routine.get('autonomy'), dict):
                            autonomy.record_memory(
                                routine, kind='episode', at=now, importance=5,
                                summary=f"婉拒了玩家去{label}的提议：{reason_txt}",
                                tags=[act, 'suggestion', 'declined'], valence=0.0,
                                dedupe_key='chat-sug-' + ef['msg_id'],
                            )
                            self._event(
                                state, 'player_suggestion', now, 'sug-' + ef['msg_id'],
                                action=act, decision='decline', should_replan=False,
                                reason=reason_txt,
                            )
                            autonomy.handle_events(routine, now, routine.get('activity'))
            msg_record = {
                "id": uuid4().hex,
                "request_id": request_id,
                "sender": "character",
                "text": reply.get('text') or '',
                "at": now,
                "reply_to": ctx['msg_id'],
                "kind": reply.get('kind'),
                "topic_note_id": reply.get('topic_note_id'),
                "citations": reply.get('citations') or [],
                "source_url": reply.get('source_url', ''),
                "sources": reply.get('sources') or [],
                "update": reply.get('update'),
                "event_id": reply.get('event_id'),
                "sharer": reply.get('sharer'),
                "fallback": bool(reply.get('fallback')),
                "model": reply.get('model'),
                "turn_shift": len(messages) - index - 1,
            }
            if reply.get('suggestion_decision'):
                msg_record["suggestion_decision"] = reply['suggestion_decision']
                msg_record["suggestion_action"] = reply.get('suggestion_action')
                msg_record["suggestion_factors"] = reply.get('suggestion_factors')
            messages.append(msg_record)
            if len(messages) > 120:
                del messages[:-120]

    @staticmethod
    def _chat_source(state, routine, text):
        """Legacy fallback: the link of the most recent reading when the turn is about what she read."""
        if any(k in text for k in ("看了什么", "看到什么", "读了什么", "读到什么", "见闻", "上网", "资料", "新闻", "知乎", "热榜", "昨天那件事", "上次聊到")):
            memories = routine.get("memories") or []
            if memories:
                return memories[-1].get("url", "")
        return ""

    @staticmethod
    def _compose_chat_reply(state, routine, text, now):
        char = state.get("character") or CHARACTER
        name = char.get("name", "小深")
        activity = routine.get("activity") or {}
        act_label = activity.get("label") or "在庄园里按自己的节奏歇一会儿"
        act_status = activity.get("status")
        doing = act_label if act_status not in autonomy.TERMINAL and activity else "刚忙完手头的事，正四处看看"
        manor_state = routine.get("manor") or {}
        rocket = manor_state.get("rocket") or {}
        rocket_stage = int(rocket.get("stage", 0))
        rocket_status = rocket.get("status", "idle")
        fish_count = len(manor_state.get("fish") or [])
        firewood = int(manor_state.get("firewood", 0))
        weather = (routine.get("autonomy") or {}).get("weather", "clear")
        weather_text = {"rain": "下着小雨", "light_rain": "飘着细雨", "storm": "外面刮风下暴雨"}.get(weather, "天色挺清朗")
        memories = routine.get("memories") or []
        auto_data = routine.get("autonomy") or {}
        plan = (auto_data.get("plans") or {}).get(resident.game_day(now)) or auto_data.get("today_plan") or {}
        needs = routine.get("needs") or {}

        pid = char.get("personality", "default")
        if any(k in text for k in ("火箭", "发射", "太空", "航天")):
            if rocket_status == "displayed":
                return f"小火箭已经飞上去过啦，纪念手办现在摆在阁楼书架上。我正{doing}。"
            if rocket_status == "ready":
                return f"火箭已经装到第 {rocket_stage} 段准备就绪了，挑个好天气我就去点火发射！"
            if pid == "craftsman":
                return f"火箭眼下装到 {rocket_stage}/4 阶段，零件和步骤我都记着呢，腾出手就继续把它敲扎实。我这会儿正{doing}。"
            if pid == "homebody":
                return f"火箭目前还在 {rocket_stage}/4 阶段，我不太急着赶工，还是先把日子过舒服再说。现在正{doing}。"
            if pid == "social":
                return f"火箭刚到 {rocket_stage}/4 阶段呢！等哪天真做好了，我一定叫上邻居们一块儿看发射。眼下正{doing}。"
            if pid == "explorer":
                return f"火箭现在完成了 {rocket_stage}/4 阶段，真好奇它飞上去能看到多远的湖面和森林！眼下我正{doing}。"
            return f"火箭目前完成了 {rocket_stage}/4 阶段，刚才还惦记着去工棚继续敲零件呢。眼下我正{doing}。"
        gift_hint = None
        for label_keywords, kind in (
            (("茶具", "茶壶"), "tea_set"),
            (("故事集", "故事书", "短篇"), "story_book"),
            (("花种", "花籽"), "flower_seeds"),
        ):
            if any(k in text for k in label_keywords):
                gift_hint = kind
                break
        if gift_hint is not None or any(k in text for k in ("礼物", "送你的", "送我的", "我送的", "送给你")):
            gifts = state.get("gifts", [])
            relevant = gifts if gift_hint is None else [g for g in gifts if g.get("kind") == gift_hint]
            if relevant:
                return World._gift_follow_up_reply(relevant, routine)
            if gift_hint is not None:
                return f"我还没收到{resident.GIFT_KINDS[gift_hint]['label']}呢。"
            return "我还没收到你提到的礼物，等送到了会拆开看看。"
        if any(k in text for k in ("看了什么", "看到什么", "读了什么", "读到什么", "见闻", "上网", "资料", "新闻")):
            if memories:
                last = memories[-1]
                excerpt = (last.get("interpretation") or last.get("excerpt") or "")[:90]
                return f"最近查到了「{last.get('title', '一篇资料')}」。{excerpt}"
            return f"我这阵子还没来得及去电脑前查新资料，等手头{doing}完，有空去看看。"
        if any(k in text for k in ("天气", "下雨", "暴雨", "晴")):
            if pid == "explorer":
                return f"外面{weather_text}。要是放晴我就去水边和树下多转转，雨大了就在屋里查资料记笔记。"
            if pid == "craftsman":
                return f"现在外面{weather_text}。只要不是暴雨，院子里的活儿就能照常推进；雨大了就回屋收拾整理。"
            if pid == "homebody":
                return f"外面{weather_text}呢。其实下雨天窝在屋里听雨看书也挺惬意的，不急着出门折腾。"
            if pid == "social":
                return f"现在外面{weather_text}！天好最适合去湖畔茶亭广场碰碰邻居，下雨就在屋里发消息聊聊近况。"
            return f"现在庄园外面{weather_text}。要是雨大，我就先待在屋里看书或收拾房间。"
        # 社交/来访/邻居语义优先于宽泛"鱼"关键词（"另一条鱼""来访的鱼"指有名字的邻居，不是鱼塘）。
        if any(k in text for k in ("另一条鱼", "来访", "做客", "串门", "邻居", "聊了什么", "碰面", "相遇", "认识", "拜访", "来过")):
            return World._social_follow_up_reply(routine, text)
        if any(k in text for k in ("鱼塘", "鱼缸", "池塘", "钓")):
            if pid == "explorer":
                return f"露台鱼缸里有 {fish_count} 条鱼游着呢！我最爱去栈桥看不同时段水面和鱼群的动静，回头还想再甩两竿。"
            if pid == "craftsman":
                return f"鱼缸里现在有 {fish_count} 条鱼，按时喂食、有空再去钓几尾添进库存，打理得挺稳当。"
            if pid == "homebody":
                return f"露台鱼缸里游着 {fish_count} 条鱼，慢悠悠看着它们吐泡泡挺解压的，兴致来了再慢慢去池边坐坐。"
            if pid == "social":
                return f"露台鱼缸里有 {fish_count} 条鱼啦，下次朋友来院子里做客，我打算先带他们去池边看看！"
            return f"露台鱼缸里现在有 {fish_count} 条鱼游着呢，等有兴致再去池塘栈桥甩一竿。"
        if any(k in text for k in ("在做", "干嘛", "忙什么", "近况", "计划", "心愿", "目标")):
            primary = plan.get("primary") or "按心情慢慢过"
            ident = char.get("identity") if isinstance(char.get("identity"), dict) else None
            asp = next((a["title"] for a in (ident.get("aspirations") or []) if a.get("status") == "active"), None) if ident else None
            asp_tail = f"，心里一直惦记着「{asp}」" if asp else ""
            return f"我现在正{doing}，今天主要打算「{primary}」{asp_tail}，柴火还剩 {firewood} 捆。"
        if any(k in text for k in ("饿", "吃", "饭", "做饭")):
            hunger = float(needs.get("hunger", 0.3))
            if hunger > 0.55:
                if pid == "homebody":
                    return "听你一提真有点馋热乎饭菜了，一会儿就去厨房慢慢生火做顿好吃的。"
                if pid == "craftsman":
                    return "确实该补点体力了，手头这段告一段落我就去厨房麻利做顿饭。"
                return "听你一提肚子确实有点饿了，忙完这会儿我就去厨房生火做饭。"
            if pid == "homebody":
                return "这会儿还不算饿，不过待会儿也想琢磨下顿做什么才香，厨房都收拾妥当了。"
            return "暂时还不算太饿，厨房里炉灶和锅碗都收拾好了。"
        if any(k in text for k in ("建议", "去钓鱼", "去建火箭", "去看书", "去种菜", "去荡秋千")):
            return f"收到你的提议啦！我先把眼下「{doing}」照自己的节奏做完，待会儿看看天气和精力再决定要不要去。"
        if any(k in text for k in ("性格", "习惯", "喜欢做什么", "喜欢干嘛", "爱好")):
            ident = char.get("identity") if isinstance(char.get("identity"), dict) else None
            if ident:
                tend = (ident.get("innate", {}).get("behavioral_tendencies") or [""])[0]
                learned_t = [t["text"] for t in (ident.get("learned", {}).get("traits") or [])[-2:]]
                tail = f"最近也慢慢养成了新习惯：{learned_t[0]}。" if learned_t else ""
                return f"我骨子里就是那种性格——{tend}。{tail}"
        if any(k in text for k in ("复盘", "总结", "昨天", "记住", "记忆")):
            ref = (plan.get("reflection") or {}).get("reflection")
            if ref:
                return f"说到复盘，我刚记下：{ref}"
            mems = autonomy.retrieve_memories(routine, now, query_tags=[text], limit=2) if isinstance(routine.get("autonomy"), dict) else []
            if mems:
                return f"最近心里记得最清楚的一件事是：{mems[0]['summary']}"
        pid = char.get("personality", "default")
        if pid == "explorer":
            return f"嘿，我在呢！外面{weather_text}，我正{doing}，心里还琢磨着待会儿去水边或书桌找点新鲜线索呢。"
        if pid == "craftsman":
            return f"嗯，我在。这会儿庄园{weather_text}，我正{doing}，等把手里这段活做扎实再歇。"
        if pid == "homebody":
            return f"我在屋里慢悠悠地呢～外面{weather_text}，我正{doing}，不着急，按自己的步调慢慢来。"
        if pid == "social":
            return f"来啦来啦！庄园里{weather_text}，我正{doing}呢，你来找{name}聊天真开心，最近有什么新鲜事吗？"
        return f"我在呢～这会儿庄园{weather_text}，我正{doing}。谢谢你来陪{name}说说话。"

    @staticmethod
    def _gift_follow_up_reply(gifts, routine):
        """Answer a gift follow-up from the gift's real record: delivered vs in_use/collected/shelved."""
        active_gift_id = (routine.get("activity") or {}).get("gift_id")
        gift = next((g for g in gifts if g.get("id") == active_gift_id), None) or gifts[-1]
        label = gift.get("label") or "礼物"
        status = gift.get("status")
        destination = gift.get("destination")
        prefix = f"你送过我{len(gifts)}份{label}，最近这份：" if len(gifts) > 1 else ""
        if status == "in_use":
            return f"{prefix}那{label}我已经用过了，在{destination}。"
        if status == "collected":
            return f"{prefix}那{label}我收进{destination}了，想用的时候再取出来。"
        if status == "shelved":
            return f"{prefix}那{label}我先搁在{destination}了，眼下用不上。"
        return f"{prefix}已经送到啦，我还没拆开。"

    @staticmethod
    def _social_follow_up_reply(routine, text):
        """区分已相遇(广场)/实际到访(庭院)/拒绝/未到；只答有证据的事实。"""
        events = [World._sanitize_default_visit_summary(e) for e in routine.get("retained_events", [])]

        # 名字过滤：若文本提到某位邻居的名字，只保留与该名字相关的事件。
        named = None
        for event in events:
            for key in ("host_name", "guest_name"):
                candidate = event.get(key)
                if candidate and candidate in text:
                    named = candidate
                    break
            if named:
                break
        if named is None:
            for event in events:
                for candidate in event.get("participant_names") or []:
                    if candidate and candidate in text:
                        named = candidate
                        break
                if named:
                    break
        if named:
            events = [e for e in events if named in (e.get("summary") or "")]

        prefix = f"{named} " if named else ""
        visit_asked = any(k in text for k in ("来过", "做客", "拜访", "串门", "到访", "来访"))
        if visit_asked:
            visits = [e for e in events if e.get("origin") == "private_visit"]
            if visits:
                latest = max(visits, key=lambda e: e.get("occurred_at", 0))
                status = latest.get("status")
                if status == "completed":
                    return latest.get("summary") or f"{prefix}上次来院子里做过客。"
                if status == "declined":
                    return latest.get("summary") or f"{prefix}上次邀约被婉拒了，没能来成。"
                if status == "revoked":
                    return latest.get("summary") or f"{prefix}那次拜访在成行前撤销了。"
                if status == "missed":
                    return latest.get("summary") or f"{prefix}那次约好了但没能成行。"
                return latest.get("summary") or f"{prefix}那次拜访还没有最终确认。"
            return f"{prefix}还没到院子里做过客，等熟络了再邀约吧。"

        social = [e for e in events if e.get("origin") == "social_encounter"]
        if social:
            latest = max(social, key=lambda e: e.get("occurred_at", 0))
            return latest.get("summary") or "我们上次聊得挺开心。"
        return f"{prefix}最近还没碰过面，等有机会在湖畔广场偶遇吧。"

    def explore_zhihu(self, request_id, *, query=None, world_id=DEFAULT_WORLD_ID, player_id=None):
        """Explore real Zhihu content using ONLY this player's own connected Access Secret."""
        if not isinstance(request_id, str) or not 1 <= len(request_id.strip()) <= 100:
            raise ValueError("请提供有效的请求编号。")
        actor = self._effective_player(player_id, world_id)
        snap = self.snapshot(world_id=world_id, player_id=player_id)
        source = self.zhihu_source_for(actor)
        if source is None:
            raise InvalidDecision("尚未连接你的知乎 Access Secret，请先点亮知乎书灯后再探索。")
        routine_view = snap.get("life") or {}
        existing_urls = {m.get("url", "") for m in (routine_view.get("memories") or [])}
        existing_urls.update(
            m.get("url", "")
            for n in (routine_view.get("notes") or [])
            for m in (n.get("materials") or [])
        )
        interests = list(routine_view.get("interests") or ["自然", "生活"])
        topic = (query or "").strip()

        try:
            if topic:
                candidates = source.search_results(topic, count=6)
                if not candidates:
                    candidates = source.read(interests)
            else:
                hot_items = source.read_hot_raw(limit=20)
                candidates = rank_topics(hot_items, interests)
        except ZhihuSourceError as exc:
            self.record_source_error(exc)
            raise InvalidDecision(str(exc))

        if not candidates:
            raise InvalidDecision("知乎这次没有返回可读取的内容，换个关键词试试吧。")

        picked = next((c for c in candidates if c.get("url") and c["url"] not in existing_urls), candidates[0])
        materials = [picked]
        if picked.get("url", "").startswith("https://www.zhihu.com/question/"):
            try:
                answers = source.read_answers(picked["url"], limit=2)
                materials.extend(answers)
            except ZhihuSourceError:
                pass

        with self._change(world_id=world_id, player_id=player_id) as state:
            now = self.game_time(state)
            routine = life.initialize(state, now)
            character = dict(state.get("character") or CHARACTER)
            persona = autonomy.persona_context(state, routine, now, purpose='reading', query_tags=[picked.get('title', '')], memory_limit=4) if isinstance(routine.get('autonomy'), dict) else None
            ctx = {
                'id': character.get('id', 'xiaoshen'),
                'name': character.get('name', '小深'),
                'profile': dict((routine.get('autonomy') or {}).get('profile') or character.get('profile') or {}),
                'interests': interests,
                'persona': persona,
            }
            note = insight.form_opinion(materials, ctx, ctx, now, model=None)
            if note:
                notes = [n for n in (routine.get('notes') or []) if n.get('topic_id') != note.get('topic_id')]
                notes.append(note)
                routine['notes'] = notes[-24:]
                mats = dict(routine.get('materials') or {})
                for m in materials:
                    if m.get('id'):
                        mats[m['id']] = m
                routine['materials'] = mats
            label = f"「{topic}」" if topic else "知乎热榜"
            interp = f"用你的知乎额度翻看{label}时读到了《{picked['title']}》，记进了庄园见闻笔记。"
            self._remember(state, routine, materials, now, interp)
        return self.snapshot(world_id=world_id, player_id=player_id)

    def explore_public(self, request_id, *, query=None, world_id=DEFAULT_WORLD_ID, player_id=None):
        """Fetch a REAL live article: uses the player's own Zhihu API if connected, else public Wikipedia/Spaceflight."""
        if not isinstance(request_id, str) or not 1 <= len(request_id.strip()) <= 100:
            raise ValueError("请提供有效的请求编号。")
        actor = self._effective_player(player_id, world_id)
        if self.zhihu_source_for(actor) is not None and self.zhihu_source is None:
            return self.explore_zhihu(request_id, query=query, world_id=world_id, player_id=player_id)
        snap = self.snapshot(world_id=world_id, player_id=player_id)
        routine_view = snap.get("life") or {}
        existing_titles = {m.get("title", "") for m in (routine_view.get("memories") or [])}
        interests = list(routine_view.get("interests") or ["探空火箭", "森林生态", "海洋生物", "天文望远镜"])

        topic = (query or "").strip()
        if not topic:
            char_view = snap.get("character") or {}
            sig_likes = ((char_view.get("identity_summary") or {}).get("signature_likes") or [])
            sig_topics = [personalities.ACTION_INTEREST_MAP[a] for a in sig_likes if a in personalities.ACTION_INTEREST_MAP]
            candidates = list(dict.fromkeys(interests + sig_topics + ["探空火箭", "火星探测器", "森林生态", "金鱼", "天文望远镜", "木工"]))
            topic = candidates[len(existing_titles) % len(candidates)]

        materials = []
        # Source 1: Real Chinese Wikipedia Action API
        wiki_res = decision_mod.lookup_source(topic, decision_mod.DEFAULT_WIKI_URL)
        if wiki_res.get("status") == "ok" and wiki_res.get("materials"):
            fresh = [m for m in wiki_res["materials"] if m.get("title") not in existing_titles]
            materials = (fresh or wiki_res["materials"])[:1]

        # Source 2: Real Spaceflight News API v4 (public aerospace journalism)
        if not materials:
            from datetime import datetime, timezone
            from urllib.request import Request, urlopen
            try:
                req = Request(
                    "https://api.spaceflightnewsapi.net/v4/articles/?limit=6",
                    headers={"User-Agent": "FishLifeManor/1.0", "Accept": "application/json"},
                )
                with urlopen(req, timeout=8) as resp:
                    payload = json.loads(resp.read(256 * 1024))
                items = payload.get("results") or []
                picked = next((it for it in items if it.get("title") and it.get("title") not in existing_titles), None)
                if picked is None and items:
                    picked = items[0]
                if picked and picked.get("title") and picked.get("url"):
                    materials = [{
                        "id": f"sf-{picked.get('id', uuid4().hex[:8])}",
                        "title": str(picked["title"]).strip()[:120],
                        "url": str(picked["url"]).strip(),
                        "type": "article", "kind": "article", "provider": "spaceflight",
                        "content": str(picked.get("summary") or picked.get("news_site") or "").strip()[:420],
                        "retrieved_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                    }]
            except Exception:
                pass

        if not materials:
            raise InvalidDecision("当前无法连接到公开互联网来源（维基百科 / Spaceflight News API），请确认网络连接后再试。")

        with self._change(world_id=world_id, player_id=player_id) as state:
            now = self.game_time(state)
            routine = life.initialize(state, now)
            article = materials[0]
            article.setdefault('provider', 'wiki')
            article.setdefault('kind', article.get('type', 'unknown'))
            interp = f"上网查「{topic}」时读到了《{article['title']}》，记进了庄园见闻笔记。"
            self._remember(state, routine, materials, now, interp)
        return self.snapshot(world_id=world_id, player_id=player_id)
