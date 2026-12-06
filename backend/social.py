"""Cross-fish public place encounters (Issue 08) and mutual-consent private courtyard visits (Issue 09)."""
from copy import deepcopy
from hashlib import sha256
from uuid import uuid4

from . import personalities


PUBLIC_PLACES = {
    "lakeside_plaza": {
        "id": "lakeside_plaza",
        "name": "湖畔茶亭广场",
        "description": "庄园外湖畔的一处安静茶亭，附近的鱼常会散步或偶遇。",
    },
}


def empty_social():
    return {
        "version": 1,
        "places": deepcopy(PUBLIC_PLACES),
        "outings": [],
        "encounters": [],
        "relationships": {},
        "private_visits": [],
        "requests": {},
    }


def _pair_key(world_a, world_b):
    a, b = sorted((world_a, world_b))
    return f"{a}::{b}"


def _relationship(social, world_a, world_b):
    key = _pair_key(world_a, world_b)
    rel = social["relationships"].get(key)
    if rel is None:
        a, b = sorted((world_a, world_b))
        rel = {
            "pair": [a, b],
            "familiarity": 0.0,
            "warmth": 0.5,
            "shared_count": 0,
            "visit_count": 0,
            "last_met_at": None,
            "shared_topics": [],
            "next_intent": None,
        }
        social["relationships"][key] = rel
    return rel


def relationships_for(social, world_id, worlds_by_id):
    result = []
    for rel in social.get("relationships", {}).values():
        if world_id not in rel["pair"]:
            continue
        other_id = rel["pair"][1] if rel["pair"][0] == world_id else rel["pair"][0]
        other_char = (worlds_by_id.get(other_id) or {}).get("character") or {"id": other_id, "name": other_id}
        result.append({
            "other_world_id": other_id,
            "other_name": other_char.get("name", other_id),
            "other_personality": other_char.get("personality_label") or other_char.get("personality") or "默认",
            "familiarity": round(rel["familiarity"], 3),
            "warmth": round(rel["warmth"], 3),
            "shared_count": rel["shared_count"],
            "visit_count": rel.get("visit_count", 0),
            "last_met_at": rel["last_met_at"],
            "shared_topics": list(rel["shared_topics"]),
            "next_intent": rel["next_intent"],
        })
    result.sort(key=lambda r: (-(r["last_met_at"] or 0), r["other_world_id"]))
    return result


def _append_world_social_event(world_state, event_record):
    routine = world_state.setdefault("life", {})
    history = routine.setdefault("history", [])
    if any(item.get("event_id") == event_record["event_id"] for item in history):
        return False
    history.append(deepcopy(event_record))
    retained = routine.setdefault("retained_events", [])
    if not any(item.get("event_id") == event_record["event_id"] for item in retained):
        retained.append(deepcopy(event_record))
    return True


def schedule_outing(social, world_id, character, place_id, start_at, end_at, reason="", request_id=None):
    """Record a fish's autonomous outing intent; match compatible opportunities without faking an encounter."""
    if place_id not in PUBLIC_PLACES:
        raise ValueError("未知的公共场所。")
    if end_at <= start_at:
        raise ValueError("外出结束时间必须晚于开始时间。")
    if request_id:
        existing = next((o for o in social["outings"] if o.get("request_id") == request_id), None)
        if existing is not None:
            if (existing["world_id"], existing["place_id"], existing["start_at"], existing["end_at"]) != (
                world_id, place_id, start_at, end_at
            ):
                raise RuntimeError("conflict:这次外出的请求编号已用于另一项行程。")
            return existing

    outing = {
        "id": "out-" + uuid4().hex[:10],
        "request_id": request_id,
        "world_id": world_id,
        "character_name": character.get("name", "小深"),
        "personality": character.get("personality", "default"),
        "place_id": place_id,
        "start_at": float(start_at),
        "end_at": float(end_at),
        "reason": reason or f"{character.get('name', '小深')}想去{PUBLIC_PLACES[place_id]['name']}走走。",
        "status": "planned",
        "arrived_at": None,
        "matched_opportunity_id": None,
        "matched_with": [],
        "encounter_ids": [],
        "cancelled_reason": None,
    }

    # Check compatible overlapping outings to register an opportunity ONLY (never a shared experience).
    for other in social["outings"]:
        if other["world_id"] == world_id or other["place_id"] != place_id:
            continue
        if other["status"] not in ("planned", "arrived"):
            continue
        overlap_start = max(outing["start_at"], other["start_at"])
        overlap_end = min(outing["end_at"], other["end_at"])
        if overlap_end > overlap_start:
            opp_id = other.get("matched_opportunity_id") or ("opp-" + uuid4().hex[:8])
            if not other.get("matched_opportunity_id"):
                other["matched_opportunity_id"] = opp_id
            # Only explicitly match up to the first compatible partner; a third fish remains unmatched
            # so it can trigger a genuine serendipitous encounter upon actual overlap!
            if len(other.get("matched_with", [])) == 0 and outing["matched_opportunity_id"] is None:
                outing["matched_opportunity_id"] = opp_id
                outing["matched_with"].append(other["world_id"])
                other.setdefault("matched_with", []).append(world_id)
                break

    social["outings"].append(outing)
    return outing


def cancel_outing(social, outing_id, reason="临时改了主意，取消了这次外出。"):
    outing = next((o for o in social["outings"] if o["id"] == outing_id), None)
    if outing is None:
        raise ValueError("找不到对应的外出行程。")
    if outing["status"] in ("completed", "cancelled"):
        return outing
    outing["status"] = "cancelled"
    outing["cancelled_reason"] = reason
    return outing


def settle_public_place(social, worlds_by_id, now, *, llm_callback=None):
    """Advance outings at `now`; generate idempotent shared experiences ONLY on real overlap."""
    created_encounters = []
    # 1. Update arrival / completion status of each outing based on `now`.
    for outing in social["outings"]:
        if outing["status"] == "cancelled":
            continue
        if outing["status"] == "planned" and outing["start_at"] <= now:
            world_state = worlds_by_id.get(outing["world_id"]) or {}
            activity = (world_state.get("life") or {}).get("activity") or {}
            is_sleeping = (
                activity.get("action") == "sleep"
                and activity.get("status") not in ("completed", "interrupted", "failed")
                and activity.get("start_at", float("inf")) <= now < activity.get("end_at", 0)
            )
            if is_sleeping:
                if now >= outing["end_at"]:
                    outing["status"] = "cancelled"
                    outing["cancelled_reason"] = "当时正在睡觉，没能出门。"
                continue
            outing["status"] = "arrived"
            outing["arrived_at"] = outing["start_at"]

    # 2. Check all pairs of arrived/recently-finished outings that actually overlapped in [start_at, min(end_at, now)].
    active_or_arrived = [
        o for o in social["outings"]
        if o["status"] in ("arrived", "completed") and o.get("arrived_at") is not None
    ]
    for i in range(len(active_or_arrived)):
        for j in range(i + 1, len(active_or_arrived)):
            a, b = active_or_arrived[i], active_or_arrived[j]
            if a["world_id"] == b["world_id"] or a["place_id"] != b["place_id"]:
                continue
            overlap_start = max(a["arrived_at"], b["arrived_at"])
            overlap_end = min(a["end_at"], b["end_at"], now)
            if overlap_end < overlap_start:
                continue
            # Require actual presence overlap (strictly >= overlap_start and both started before other ended).
            if min(a["end_at"], b["end_at"]) <= overlap_start:
                continue

            pair = sorted((a["world_id"], b["world_id"]))
            outings_pair = sorted((a["id"], b["id"]))
            digest = sha256(f"{a['place_id']}:{outings_pair[0]}:{outings_pair[1]}".encode("utf-8")).hexdigest()[:12]
            enc_id = f"enc-{digest}"
            if any(e["id"] == enc_id for e in social["encounters"]):
                continue

            wa = worlds_by_id.get(pair[0])
            wb = worlds_by_id.get(pair[1])
            if wa is None or wb is None:
                continue

            matched = (
                a.get("matched_opportunity_id") is not None
                and a.get("matched_opportunity_id") == b.get("matched_opportunity_id")
                and b["world_id"] in a.get("matched_with", [])
            )
            kind = "matched_encounter" if matched else "serendipitous"
            place_name = PUBLIC_PLACES[a["place_id"]]["name"]
            na = (wa.get("character") or {}).get("name", pair[0])
            nb = (wb.get("character") or {}).get("name", pair[1])
            topic = _pick_shared_topic(wa, wb)

            llm_calls = 0
            if llm_callback is not None:
                llm_calls = 1
                summary = llm_callback(wa, wb, place_name, kind, topic)
            else:
                if kind == "serendipitous":
                    summary = f"{na}和{nb}在{place_name}意外偶遇，顺便聊起了「{topic}」。"
                else:
                    summary = f"{na}和{nb}在{place_name}如期碰面，一起聊起了「{topic}」。"

            rel = _relationship(social, pair[0], pair[1])
            rel["shared_count"] += 1
            rel["familiarity"] = min(1.0, round(rel["familiarity"] + (0.28 if kind == "matched_encounter" else 0.22), 3))
            rel["warmth"] = min(1.0, round(rel["warmth"] + 0.12, 3))
            rel["last_met_at"] = overlap_start
            if topic not in rel["shared_topics"]:
                rel["shared_topics"].append(topic)
                rel["shared_topics"] = rel["shared_topics"][-8:]
            rel["next_intent"] = (
                f"下次想约对方去私人庭院喝茶聊聊「{topic}」"
                if rel["familiarity"] >= 0.25
                else f"下次还想在{place_name}再碰面"
            )

            encounter = {
                "id": enc_id,
                "kind": kind,
                "place_id": a["place_id"],
                "place_name": place_name,
                "participants": pair,
                "participant_names": [na, nb],
                "outing_ids": outings_pair,
                "occurred_at": overlap_start,
                "topic": topic,
                "summary": summary,
                "llm_calls": llm_calls,
                "relationship_after": {
                    "familiarity": rel["familiarity"],
                    "warmth": rel["warmth"],
                    "next_intent": rel["next_intent"],
                },
            }
            social["encounters"].append(encounter)
            if enc_id not in a["encounter_ids"]:
                a["encounter_ids"].append(enc_id)
            if enc_id not in b["encounter_ids"]:
                b["encounter_ids"].append(enc_id)

            event_record = {
                "event_id": f"life-{enc_id}",
                "activity_id": enc_id,
                "action": "visit_public_place",
                "status": "completed",
                "origin": "social_encounter",
                "occurred_at": overlap_start,
                "encounter_id": enc_id,
                "encounter_kind": kind,
                "place_id": a["place_id"],
                "participants": pair,
                "summary": summary,
                "reason": f"在{place_name}{'偶遇' if kind == 'serendipitous' else '相遇'}后，留下了共同经历。",
                "next_intent": rel["next_intent"],
                "changes": {"before": None, "after": {"encounter_id": enc_id, "familiarity": rel["familiarity"]}},
            }
            _append_world_social_event(wa, event_record)
            _append_world_social_event(wb, event_record)
            for ws, other_name in ((wa, nb), (wb, na)):
                life_data = ws.get("life") or {}
                if isinstance(life_data.get("autonomy"), dict):
                    from . import autonomy as _autonomy
                    _autonomy.record_memory(
                        life_data, kind="social", at=overlap_start, importance=7,
                        summary=summary, tags=["social", other_name, topic, a["place_id"]],
                        fact_ids=[event_record["event_id"]], valence=0.35,
                        dedupe_key=f"social-{enc_id}",
                    )
            created_encounters.append(encounter)

    # 3. Close finished outings (solo outings record their own solo visit, NEVER a shared encounter).
    for outing in social["outings"]:
        if outing["status"] == "arrived" and now >= outing["end_at"]:
            outing["status"] = "completed"
            world_state = worlds_by_id.get(outing["world_id"])
            if world_state is not None and not outing["encounter_ids"]:
                place_name = PUBLIC_PLACES[outing["place_id"]]["name"]
                solo_event = {
                    "event_id": f"life-solo-{outing['id']}",
                    "activity_id": outing["id"],
                    "action": "visit_public_place",
                    "status": "completed",
                    "origin": "social_outing",
                    "occurred_at": outing["end_at"],
                    "place_id": outing["place_id"],
                    "summary": f"{outing['character_name']}独自去了{place_name}散步，没有碰到其他鱼，按自己的步调逛完回了家。",
                    "reason": outing["reason"],
                    "changes": {"before": None, "after": {"solo_outing": outing["id"]}},
                }
                _append_world_social_event(world_state, solo_event)

    return created_encounters


def _pick_shared_topic(wa, wb):
    ia = (wa.get("life", {}).get("interests") or (wa.get("character") or {}).get("interests") or ["自然"])
    ib = (wb.get("life", {}).get("interests") or (wb.get("character") or {}).get("interests") or ["生活"])
    common = [t for t in ia if t in ib]
    if common:
        return common[0]
    return f"{ia[0]}与{ib[0]}"


def public_place_view(social, place_id, now):
    if place_id not in PUBLIC_PLACES:
        raise ValueError("未知的公共场所。")
    place = PUBLIC_PLACES[place_id]
    present = [
        {
            "outing_id": o["id"],
            "world_id": o["world_id"],
            "name": o["character_name"],
            "personality": o["personality"],
            "arrived_at": o["arrived_at"],
            "end_at": o["end_at"],
            "matched_opportunity_id": o.get("matched_opportunity_id"),
        }
        for o in social["outings"]
        if o["place_id"] == place_id and o["status"] == "arrived" and o["start_at"] <= now < o["end_at"]
    ]
    upcoming = [
        {
            "outing_id": o["id"],
            "world_id": o["world_id"],
            "name": o["character_name"],
            "start_at": o["start_at"],
            "end_at": o["end_at"],
            "status": o["status"],
            "matched_opportunity_id": o.get("matched_opportunity_id"),
        }
        for o in social["outings"]
        if o["place_id"] == place_id and o["status"] in ("planned", "arrived")
    ]
    recent_encounters = [e for e in social["encounters"] if e["place_id"] == place_id][-20:]
    return {
        "place": dict(place),
        "present_fish": present,
        "scheduled_outings": upcoming,
        "encounters": recent_encounters,
    }


# ---------------- Private Courtyard Visits (Issue 09) ----------------

def propose_private_visit(social, host_world_id, guest_world_id, initiator_world_id, scheduled_at,
                          duration, worlds_by_id, reason="", request_id=None):
    """One fish invites/proposes a private courtyard visit; requires explicit consent from the other fish."""
    if host_world_id == guest_world_id:
        raise ValueError("不能向自己发起私人庭院拜访。")
    if initiator_world_id not in (host_world_id, guest_world_id):
        raise ValueError("发起者必须是东道主或来访鱼之一。")
    if host_world_id not in worlds_by_id or guest_world_id not in worlds_by_id:
        raise ValueError("找不到对应的角色世界。")
    if duration <= 0 or duration > 6 * 3600:
        raise ValueError("拜访时长需为正数且不超过 6 小时。")
    if request_id:
        existing = next((v for v in social["private_visits"] if v.get("request_id") == request_id), None)
        if existing is not None:
            if (existing["host_world_id"], existing["guest_world_id"], existing["scheduled_at"]) != (
                host_world_id, guest_world_id, float(scheduled_at)
            ):
                raise RuntimeError("conflict:这次私人拜访的请求编号已用于另一条邀约。")
            return existing

    host_name = (worlds_by_id[host_world_id].get("character") or {}).get("name", host_world_id)
    guest_name = (worlds_by_id[guest_world_id].get("character") or {}).get("name", guest_world_id)
    responder_world_id = guest_world_id if initiator_world_id == host_world_id else host_world_id

    visit = {
        "id": "visit-" + uuid4().hex[:10],
        "request_id": request_id,
        "host_world_id": host_world_id,
        "host_name": host_name,
        "guest_world_id": guest_world_id,
        "guest_name": guest_name,
        "initiator_world_id": initiator_world_id,
        "responder_world_id": responder_world_id,
        "scheduled_at": float(scheduled_at),
        "end_at": float(scheduled_at) + float(duration),
        "duration": float(duration),
        "reason": reason or f"想约在{host_name}的私人庭院坐坐。",
        "status": "proposed",
        "consent_status": "pending",
        "access_scope": None,
        "decision_reason": "",
        "revoked_by": None,
        "revoked_reason": "",
        "missed_reason": "",
        "guest_unavailable": False,
        "completed_at": None,
        "shared_event_id": None,
    }
    social["private_visits"].append(visit)
    return visit


def decide_private_visit(social, visit_id, worlds_by_id, now, *, decision=None, reason=None):
    """The invited/responding fish decides whether to accept or decline the private courtyard visit."""
    visit = next((v for v in social["private_visits"] if v["id"] == visit_id), None)
    if visit is None:
        raise ValueError("找不到对应的私人拜访邀约。")
    if visit["status"] != "proposed":
        return visit

    responder = worlds_by_id.get(visit["responder_world_id"]) or {}
    rel = _relationship(social, visit["host_world_id"], visit["guest_world_id"])
    other_name = visit["guest_name"] if visit["responder_world_id"] == visit["host_world_id"] else visit["host_name"]
    responder_char = responder.get("character") or {"id": visit["responder_world_id"], "name": visit["host_name"]}
    responder_life = responder.get("life") or {}
    verdict = None
    if decision is None:
        # Autonomous consent judgment using persistent identity, social style, relationship, needs & active project.
        verdict = personalities.evaluate_social_invitation(
            responder_char,
            responder_life,
            now,
            kind="invitation",
            relationship=rel["familiarity"],
            warmth=rel["warmth"],
            guest_name=other_name,
            activity=responder_life.get("activity"),
            weather=(responder_life.get("autonomy") or {}).get("weather", "clear"),
            terminal_statuses=("completed", "blocked", "interrupted", "paused", "cancelled", "failed"),
        )
        decision = verdict["decision"]

    if decision not in ("accept", "decline"):
        raise ValueError("拜访决定只能是 accept 或 decline。")

    if decision == "accept":
        visit["status"] = "accepted"
        visit["consent_status"] = "accepted"
        visit["access_scope"] = "private_courtyard_visit"
        visit["decision_reason"] = reason or (verdict["reason"] if verdict else f"{visit['host_name']}和{visit['guest_name']}双方同意了这次私人庭院拜访。")
        if verdict:
            visit["evaluation"] = verdict["factors"]
    else:
        visit["status"] = "declined"
        visit["consent_status"] = "declined"
        visit["access_scope"] = None
        visit["decision_reason"] = reason or (verdict["reason"] if verdict else "这次状态不太方便，婉拒了私人庭院拜访。")
        if verdict:
            visit["evaluation"] = verdict["factors"]
        event = {
            "event_id": f"life-{visit['id']}-declined",
            "activity_id": visit["id"],
            "action": "private_visit",
            "status": "declined",
            "origin": "private_visit",
            "occurred_at": now,
            "visit_id": visit["id"],
            "summary": f"关于{visit['guest_name']}拜访{visit['host_name']}庭院的邀约被婉拒：{visit['decision_reason']}",
            "reason": visit["decision_reason"],
            "changes": {"before": None, "after": {"visit_id": visit["id"], "status": "declined"}},
        }
        _append_world_social_event(worlds_by_id[visit["host_world_id"]], event)
        _append_world_social_event(worlds_by_id[visit["guest_world_id"]], event)
    return visit


def revoke_private_visit(social, visit_id, actor_world_id, worlds_by_id, now, reason="临时有别的安排，撤销了这次拜访同意。"):
    """Revoke consent before execution; removes access scope and records honest outcome on both sides."""
    visit = next((v for v in social["private_visits"] if v["id"] == visit_id), None)
    if visit is None:
        raise ValueError("找不到对应的私人拜访。")
    if actor_world_id not in (visit["host_world_id"], visit["guest_world_id"]):
        raise PermissionError("只有拜访双方可以撤销同意。")
    if visit["status"] in ("completed", "declined", "revoked", "missed"):
        return visit
    visit["status"] = "revoked"
    visit["consent_status"] = "revoked"
    visit["access_scope"] = None
    visit["revoked_by"] = actor_world_id
    visit["revoked_reason"] = reason
    actor_name = (worlds_by_id.get(actor_world_id, {}).get("character") or {}).get("name", actor_world_id)
    event = {
        "event_id": f"life-{visit['id']}-revoked",
        "activity_id": visit["id"],
        "action": "private_visit",
        "status": "revoked",
        "origin": "private_visit",
        "occurred_at": now,
        "visit_id": visit["id"],
        "summary": f"{actor_name}在执行前撤销了私人庭院拜访：{reason}",
        "reason": reason,
        "changes": {"before": None, "after": {"visit_id": visit["id"], "status": "revoked"}},
    }
    _append_world_social_event(worlds_by_id[visit["host_world_id"]], event)
    _append_world_social_event(worlds_by_id[visit["guest_world_id"]], event)
    return visit


def mark_guest_unavailable(social, visit_id, reason="到访前临时受阻，未能成行。"):
    visit = next((v for v in social["private_visits"] if v["id"] == visit_id), None)
    if visit is None:
        raise ValueError("找不到对应的私人拜访。")
    visit["guest_unavailable"] = True
    visit["missed_reason"] = reason
    return visit


def settle_private_visits(social, worlds_by_id, now, owners=None):
    """Re-verify consent & access scope before arrival; settle active, missed, and completed visits.

    When both the host and guest belong to the same owner (single-player flow), an unanswered
    proposal is settled autonomously via decide_private_visit(decision=None) — the guest accepts
    or declines from its relationship/personality/fatigue. Cross-owner proposals keep requiring
    the responding owner's explicit consent (they are never auto-decided here).
    """
    for visit in social["private_visits"]:
        host = worlds_by_id.get(visit["host_world_id"])
        guest = worlds_by_id.get(visit["guest_world_id"])
        if host is None or guest is None:
            continue

        if visit["status"] == "proposed" and now >= visit["end_at"]:
            # Unanswered invitation expired before execution.
            visit["status"] = "missed"
            visit["consent_status"] = "expired"
            visit["access_scope"] = None
            visit["missed_reason"] = "邀约到期前未获双方确认，未能成行。"
            _record_missed_visit(visit, host, guest, now)
            continue

        if visit["status"] == "proposed" and owners is not None:
            if owners.get(visit["host_world_id"]) == owners.get(visit["guest_world_id"]):
                decide_private_visit(social, visit["id"], worlds_by_id, now, decision=None)

        if visit["status"] == "accepted" and now >= visit["scheduled_at"]:
            # Mandatory pre-arrival re-verification of consent & access scope.
            consent_ok = (
                visit["consent_status"] == "accepted"
                and visit["access_scope"] == "private_courtyard_visit"
                and visit["revoked_by"] is None
            )
            guest_blocked = bool(visit.get("guest_unavailable"))
            if not consent_ok or guest_blocked:
                visit["status"] = "missed"
                visit["access_scope"] = None
                if not visit["missed_reason"]:
                    visit["missed_reason"] = "到访前复核未通过或来访方临时受阻，本次拜访未成行。"
                _record_missed_visit(visit, host, guest, now)
                continue
            visit["status"] = "active"
            visit["arrived_at"] = visit["scheduled_at"]

        if visit["status"] == "active" and now >= visit["end_at"]:
            visit["status"] = "completed"
            visit["completed_at"] = visit["end_at"]
            shared_id = f"life-{visit['id']}-completed"
            visit["shared_event_id"] = shared_id

            rel = _relationship(social, visit["host_world_id"], visit["guest_world_id"])
            rel["visit_count"] = rel.get("visit_count", 0) + 1
            rel["shared_count"] += 1
            rel["familiarity"] = min(1.0, round(rel["familiarity"] + 0.25, 3))
            rel["warmth"] = min(1.0, round(rel["warmth"] + 0.16, 3))
            rel["last_met_at"] = visit["end_at"]
            rel["next_intent"] = f"回味这次在{visit['host_name']}院子里的做客，下次也想回请对方。"

            summary = f"{visit['guest_name']}按双方约定来到{visit['host_name']}的私人庭院做客，一起度过了一段安静时光。"
            event = {
                "event_id": shared_id,
                "activity_id": visit["id"],
                "action": "private_visit",
                "status": "completed",
                "origin": "private_visit",
                "occurred_at": visit["end_at"],
                "visit_id": visit["id"],
                "host_world_id": visit["host_world_id"],
                "guest_world_id": visit["guest_world_id"],
                "participants": [visit["host_world_id"], visit["guest_world_id"]],
                "summary": summary,
                "reason": visit["reason"],
                "changes": {"before": None, "after": {"visit_id": visit["id"], "status": "completed"}},
            }
            _append_world_social_event(host, event)
            _append_world_social_event(guest, event)


def _record_missed_visit(visit, host, guest, now):
    event = {
        "event_id": f"life-{visit['id']}-missed",
        "activity_id": visit["id"],
        "action": "private_visit",
        "status": "missed",
        "origin": "private_visit",
        "occurred_at": now,
        "visit_id": visit["id"],
        "summary": f"{visit['guest_name']}前往{visit['host_name']}私人庭院的约定未成行：{visit['missed_reason']}",
        "reason": visit["missed_reason"],
        "changes": {"before": None, "after": {"visit_id": visit["id"], "status": "missed"}},
    }
    _append_world_social_event(host, event)
    _append_world_social_event(guest, event)


def active_visit_for_host(social, host_world_id, worlds_by_id):
    for visit in social.get("private_visits", []):
        if (visit["host_world_id"] == host_world_id
                and visit["status"] == "active"
                and visit["consent_status"] == "accepted"
                and visit["access_scope"] == "private_courtyard_visit"):
            guest_world = worlds_by_id.get(visit["guest_world_id"]) or {}
            guest_char = guest_world.get("character") or {"id": visit["guest_world_id"], "name": visit["guest_name"]}
            return {
                "visit_id": visit["id"],
                "host_world_id": host_world_id,
                "guest_world_id": visit["guest_world_id"],
                "guest": {
                    "id": guest_char.get("id", visit["guest_world_id"]),
                    "name": guest_char.get("name", visit["guest_name"]),
                    "personality": guest_char.get("personality", "default"),
                    "personality_label": guest_char.get("personality_label", "默认"),
                    "anchor": "yard",
                },
                "scheduled_at": visit["scheduled_at"],
                "end_at": visit["end_at"],
                "status": "active",
                "reason": visit.get("reason", ""),
            }
    return None


def has_private_visit_read_access(social, host_world_id, player_id, owners_by_world_id):
    """True iff `player_id` owns the guest fish of an actively consented, currently in-progress visit to `host_world_id`."""
    if not player_id:
        return False
    for visit in social.get("private_visits", []):
        if (visit["host_world_id"] == host_world_id
                and visit["status"] == "active"
                and visit["consent_status"] == "accepted"
                and visit["access_scope"] == "private_courtyard_visit"):
            if owners_by_world_id.get(visit["guest_world_id"]) == player_id:
                return True
    return False
