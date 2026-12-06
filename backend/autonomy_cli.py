"""CLI debug & inspection tool for the autonomous life system (supports live server or local SQLite DB)."""
import argparse
import json
import sys
from pathlib import Path
from urllib.request import Request, urlopen
from uuid import uuid4

from . import autonomy, life
from .world import World


def _format_state(info):
    lines = [
        f"游戏时间: {info['local_time']}  天气: {info.get('weather') or 'clear'}",
    ]
    act = info.get('activity') or {}
    if act:
        lines.append(
            f"当前活动: {act.get('action')} ({act.get('lifecycle') or act.get('status')})  "
            f"剩余: {int(info.get('remaining_seconds', 0))}s  理由: {act.get('reason', '')}"
        )
    else:
        lines.append("当前活动: 无")
    needs = info.get('needs') or {}
    lines.append("需求状态: " + "  ".join(f"{k}={v:.2f}" for k, v in needs.items()))
    profile = info.get('profile') or {}
    if profile:
        lines.append("人格参数: " + "  ".join(f"{k}={v:.2f}" for k, v in profile.items()))
    plan = info.get('plan')
    if plan:
        done = set(plan.get('completed', {}).keys())
        items = [f"{e['action']}({e['window']},p={e['priority']},{'✓' if e['action'] in done else '·'})"
                 for e in plan.get('entries', [])]
        lines.append(f"今日计划 [{plan.get('source')}, rev={plan.get('revision')}]: 主={plan.get('primary')} | 次={plan.get('secondary')}")
        lines.append("  条目: " + (", ".join(items) or "无"))
        lines.append(f"  理由: {plan.get('reason', '')}")
    goals = info.get('goals') or []
    if goals:
        lines.append("长期目标:")
        for g in goals:
            prog = f"{g.get('stage')}/{g.get('total')}" if 'stage' in g else g.get('status', '')
            lines.append(f"  - [{g.get('status')}] {g.get('title')} ({prog})")
    if info.get('paused'):
        p = info['paused']
        lines.append(f"暂停任务: {p.get('action')} 已完成 {int(p.get('worked_seconds', 0))}s / {int(p.get('duration', 0))}s")
    choices = info.get('choices') or []
    if choices:
        latest = choices[-1]
        lines.append(f"最近选择: {latest['selected']} (urgent={latest.get('urgent')}) — {latest.get('reason', '')}")
        for row in (latest.get('candidates') or [])[:5]:
            a_sum = sum(row['attraction'].values())
            p_sum = sum(row['pullback'].values())
            lines.append(f"  * {row['action']:18s} U={row['utility']:+.4f} (A={a_sum:.4f} - P={p_sum:.4f})")
    events = [e for e in (info.get('events') or []) if e.get('status') in {'pending', 'accepted', 'serving'}]
    lines.append(f"活跃事件: {len(events)}  今日 LLM 调用: {len(info.get('llm_calls_today') or [])}")
    if info.get('last_replan'):
        rp = info['last_replan']
        lines.append(f"最近重规划: {rp.get('kind')} — {rp.get('reason')}")
    today_log = info.get('today_log') or []
    lines.append(f"今日实际经历 ({len(today_log)} 条):")
    for rec in today_log[-8:]:
        t = autonomy.local(rec['finished_at']).strftime('%H:%M') if rec.get('finished_at') else '--:--'
        lines.append(f"  {t} {rec['action']:16s} [{rec['status']}] {rec.get('summary', '')}")
    return "\n".join(lines)


def _http_json(url, payload=None):
    data = json.dumps(payload, ensure_ascii=False).encode() if payload is not None else None
    req = Request(url, data=data, headers={"Content-Type": "application/json"} if data else {}, method="POST" if data else "GET")
    with urlopen(req, timeout=10) as resp:
        return json.loads(resp.read())


def main(argv=None):
    parser = argparse.ArgumentParser(description="《鱼生有事》自主生活系统调试工具")
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--server", help="运行中的受控后端地址，例如 http://127.0.0.1:8774")
    target.add_argument("--db", type=Path, help="本地 SQLite 存档路径（离线直接检查或模拟）")
    parser.add_argument("--json", action="store_true", help="输出原始 JSON")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("status", help="查看自主生活完整状态")
    p_adv = sub.add_parser("advance", help="推进游戏时间（秒）")
    p_adv.add_argument("seconds", type=float)
    p_vis = sub.add_parser("visitor", help="模拟朋友来访")
    p_vis.add_argument("--name", default="阿青")
    p_vis.add_argument("--relationship", type=float, default=0.8)
    p_wea = sub.add_parser("weather", help="模拟天气变化")
    p_wea.add_argument("weather", choices=("clear", "rain", "storm"))
    p_need = sub.add_parser("needs", help="修改角色需求，格式 key=val ...")
    p_need.add_argument("pairs", nargs="+")
    p_llm = sub.add_parser("llm-failure", help="开关模拟 LLM 失败")
    p_llm.add_argument("state", choices=("on", "off"))
    p_fac = sub.add_parser("facility", help="开关指定设施锚点")
    p_fac.add_argument("anchor")
    p_fac.add_argument("state", choices=("on", "off"))
    args = parser.parse_args(argv)

    req_id = "cli-" + uuid4().hex[:12]
    payload = None
    if args.cmd == "advance":
        payload = {"kind": "advance", "seconds": args.seconds, "request_id": req_id}
    elif args.cmd == "visitor":
        payload = {"kind": "visitor", "name": args.name, "relationship": args.relationship, "request_id": req_id}
    elif args.cmd == "weather":
        payload = {"kind": "weather", "weather": args.weather, "request_id": req_id}
    elif args.cmd == "needs":
        values = {}
        for item in args.pairs:
            k, _, v = item.partition("=")
            values[k] = float(v)
        payload = {"kind": "needs", "needs": values, "request_id": req_id}
    elif args.cmd == "llm-failure":
        payload = {"kind": "llm_failure", "enabled": args.state == "on", "request_id": req_id}
    elif args.cmd == "facility":
        payload = {"kind": "facility", "anchor": args.anchor, "available": args.state == "on",
                   "request_id": req_id}

    if args.server:
        url = args.server.rstrip("/") + "/api/test/autonomy"
        info = _http_json(url, payload)
    else:
        world = World(args.db, 2, 8, expanded=True)
        world.advance()
        info = world.debug_state() if payload is None else world.debug_command(payload)

    print(json.dumps(info, ensure_ascii=False, indent=2) if args.json else _format_state(info))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
