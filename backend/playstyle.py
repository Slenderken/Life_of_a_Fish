"""Three playstyle preference views (Issue 11) and long-absence throttled catch-up (Issue 12)."""
from . import autonomy, expression, manor, pond, resident

_STATUS_ZH = {
    "active": "进行中",
    "completed": "已完成",
    "paused": "先放着",
    "continuing": "惦记着",
    "abandoned": "已放下",
    "pending": "待处理",
    "answered": "已回信",
    "replied": "已回信",
    "delivered": "刚收到",
    "in_use": "在用着",
    "collected": "收好了",
    "shelved": "搁着呢",
}


PLAY_STYLES = {
    "observe": {
        "id": "observe",
        "label": "观察",
        "summary": "静静看它过自己的日子，优先展示近期自主生活发现、天气与今日计划。",
    },
    "nurture": {
        "id": "nurture",
        "label": "养成",
        "summary": "关注跨天成长与长期目标，优先展示目标进展、庭院改造与性格轨迹。",
    },
    "interact": {
        "id": "interact",
        "label": "互动",
        "summary": "注重书信礼物与社交回音，优先展示明信片回应、礼物去向、摆件反应与邻居关系。",
    },
}

LONG_ABSENCE_THRESHOLD = 12 * 3600
ABSENCE_BLOCK_SECONDS = 6 * 3600
MAX_ABSENCE_BLOCKS = 48  # Up to 12 days bounded catch-up in one sweep.


def normalize_mode(mode):
    if mode not in PLAY_STYLES:
        raise ValueError("玩法偏好只能选择 observe（观察）、nurture（养成）或 interact（互动）。")
    return mode


def build_view(mode, state, life_events, relationships=None, active_visit=None):
    """Build a read-only focus digest tailored to the player's current playstyle without mutating state."""
    mode = mode if mode in PLAY_STYLES else "observe"
    spec = PLAY_STYLES[mode]
    routine = state.get("life", {})
    auto = routine.get("autonomy") or {}
    character = state.get("character") or {}
    relationships = relationships or []
    focus = []

    if mode == "observe":
        activity = routine.get("activity") or {}
        if activity:
            act_label = activity.get("label") or expression.activity_label(activity.get("action", ""))
            focus.append({
                "kind": "current_activity",
                "title": act_label,
                "detail": activity.get("reason") or "正按自己的节奏过日子。",
            })
        plan = auto.get("today_plan") or {}
        if plan:
            focus.append({
                "kind": "today_plan",
                "title": f"今日想法：{plan.get('primary', '自在过一天')}",
                "detail": plan.get("reason") or "",
            })
        for ev in life_events[-5:]:
            focus.append({
                "kind": "life_event",
                "id": ev.get("id"),
                "title": expression.activity_label(ev.get("action", "")) if ev.get("action") else "日常",
                "detail": ev.get("summary") or "",
            })
    elif mode == "nurture":
        goal = routine.get("goal")
        if goal:
            focus.append({
                "kind": "cross_day_goal",
                "title": f"惦记着的事（{_STATUS_ZH.get(goal.get('status'), goal.get('status'))}）：{goal.get('title')}",
                "detail": goal.get("reason") or "",
            })
        for lg in auto.get("goals") or []:
            focus.append({
                "kind": "long_term_goal",
                "title": f"{expression.present_goal_title(lg)}（{_STATUS_ZH.get(lg.get('status'), lg.get('status'))}）",
                "detail": f"进度：{lg.get('stage', lg.get('progress'))}/{lg.get('total', lg.get('target', ''))}".rstrip('/'),
            })
        reno = routine.get("renovation")
        if reno:
            done = sum(1 for s in reno.get("steps", []) if s.get("status") == "completed")
            focus.append({
                "kind": "renovation",
                "title": f"庭院改造（{reno.get('status')} {done}/{len(reno.get('steps', []))}）",
                "detail": reno.get("origin_reason") or "",
            })
        focus.append({
            "kind": "personality",
            "title": f"性格与兴趣：{character.get('personality_label', '默认')}",
            "detail": "、".join(routine.get("interests") or character.get("interests") or character.get("traits") or []),
        })
    else:  # interact
        for card in state.get("postcards", [])[-4:]:
            focus.append({
                "kind": "postcard",
                "id": card.get("id"),
                "title": f"明信片（{card.get('status')}）：{card.get('text', '')[:24]}",
                "detail": card.get("reply") or card.get("waiting_reason") or "等待阅读。",
            })
        for gift in state.get("gifts", [])[-4:]:
            focus.append({
                "kind": "gift",
                "id": gift.get("id"),
                "title": f"礼物「{gift.get('label', gift.get('kind'))}」（{gift.get('status')}）",
                "detail": f"去向：{gift.get('destination') or '等待拆看'}",
            })
        for obj in state.get("objects", []):
            if obj.get("origin") == "player":
                focus.append({
                    "kind": "placement",
                    "id": obj.get("id"),
                    "title": f"摆件「{obj.get('label', obj.get('type'))}」在 {obj.get('anchor')}",
                    "detail": f"回应：{obj.get('disposition') or '尚未留意'}",
                })
        for rel in relationships[:4]:
            focus.append({
                "kind": "relationship",
                "title": f"邻居「{rel['other_name']}」（熟悉度 {rel['familiarity']:.2f}）",
                "detail": rel.get("next_intent") or f"共同经历 {rel['shared_count']} 次。",
            })
        if active_visit:
            focus.append({
                "kind": "active_visit",
                "title": f"正在做客：{active_visit['guest']['name']}",
                "detail": "双方同意的私人庭院拜访进行中。",
            })

    return {
        "mode": mode,
        "label": spec["label"],
        "summary": spec["summary"],
        "available_modes": list(PLAY_STYLES.values()),
        "focus_items": focus,
    }


def settle_long_absence(state, routine, start_at, end_at, *, expanded=True):
    """Low-frequency throttled simulation for a long player absence, merging routine logs idempotently."""
    gap = end_at - start_at
    if gap < LONG_ABSENCE_THRESHOLD or routine.get("demo") or routine.get("manor_demo"):
        return []
    data = autonomy.initialize(routine, start_at) if expanded else None
    name = (state.get("character") or {}).get("name", "小深")
    profile = (data or {}).get("profile") or (state.get("character") or {}).get("profile") or {}
    blocks = []

    cursor = start_at
    count = 0
    while cursor < end_at and count < MAX_ABSENCE_BLOCKS:
        block_end = min(end_at, cursor + ABSENCE_BLOCK_SECONDS)
        if block_end - cursor < 1800 and count > 0:
            break
        event_id = f"life-absence-{int(cursor)}-{int(block_end)}"
        if any(item.get("event_id") == event_id for item in routine.get("history", [])):
            cursor = block_end
            count += 1
            continue

        mid = (cursor + block_end) / 2
        clock = autonomy.hour(mid)
        pond.settle_to_time(routine, mid)
        executed = []
        if clock < 6.5 or clock >= 23.0:
            executed.append("sleep")
            routine["needs"]["fatigue"] = max(0.05, routine["needs"].get("fatigue", 0.5) - 0.65)
            routine["needs"]["hunger"] = min(0.85, routine["needs"].get("hunger", 0.3) + 0.18)
        else:
            pantry = routine.setdefault("objects", {}).setdefault("pantry", {"meals": 0})
            if int(pantry.get("meals", 0)) > 0:
                pantry["meals"] = int(pantry["meals"]) - 1
                executed.append("eat_stir_fry")
                routine["meals_eaten"] = int(routine.get("meals_eaten", 0)) + 1
                routine["last_meals_eaten_at"] = mid
                routine["needs"]["hunger"] = 0.20
            weather = (data or {}).get("weather", "clear")
            pond_state = routine.get("pond") or {}
            # Offline pond feeding only occurs when the resident actually executes feed_fish
            # (never auto-feeding during storms, paused time, or outside daytime care hours).
            if (expanded and weather != "storm" and 7.5 <= clock <= 19.5
                    and pond.can_harvest(routine) and not pond.is_well_fed_today(pond_state)
                    and not pond_state.get("paused") and profile.get("diligence", 0.5) >= 0.45):
                executed.append("feed_fish")
                pond.record_feeding(
                    routine,
                    mid,
                    source="ai",
                    event_id=f"absence-feed-{int(cursor)}",
                )
            # Pick 1-2 meaningful personality/goal-aligned activities for this throttled block.
            if profile.get("diligence", 0.5) >= 0.75:
                executed.append("write_notes")
            elif profile.get("curiosity", 0.5) >= 0.75:
                executed.append("use_computer")
            elif profile.get("sociability", 0.5) >= 0.75:
                executed.append("observe_pond")
            else:
                executed.append("read_book")
            executed.append("rest")
            routine["needs"]["curiosity"] = max(0.15, routine["needs"].get("curiosity", 0.5) - 0.25)
            routine["needs"]["fatigue"] = min(0.75, max(0.15, routine["needs"].get("fatigue", 0.3) + 0.08))

        labels = [expression.SHORT_PHRASES.get(a, autonomy.LABELS.get(a, a)) for a in executed]
        summary = (
            f"你不在的这段时间里，{name}照常过着自己的日子，"
            f"陆续做了{'、'.join(labels)}。"
        )
        record = {
            "event_id": event_id,
            "activity_id": f"absence-{int(cursor)}",
            "action": executed[0],
            "status": "completed",
            "origin": "long_absence_merged",
            "throttled": True,
            "merged_count": len(executed),
            "activities_executed": executed,
            "window_start": cursor,
            "window_end": block_end,
            "occurred_at": block_end,
            "summary": summary,
            "reason": "照着平时的节奏过完了这段日子。",
            "changes": {
                "before": None,
                "after": {"throttled": True, "merged_count": len(executed), "activities": executed},
            },
        }
        routine.setdefault("history", []).append(record)
        if data is not None:
            autonomy.record_daily_log(routine, record)
        blocks.append(record)
        cursor = block_end
        count += 1

    if blocks:
        pond.settle_to_time(routine, end_at)
        routine["needs_at"] = end_at
        routine["next_at"] = end_at
        routine["activity"] = None
        if data is not None:
            data["last_absence_summary"] = {
                "from": start_at,
                "to": end_at,
                "blocks": len(blocks),
                "merged_activities": sum(b["merged_count"] for b in blocks),
            }
            data["absence_throttled"] = True
    return blocks
