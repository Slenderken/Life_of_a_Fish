"""Generative Agents-inspired daily planning, memory, reflection, events, and Utility AI."""
from copy import deepcopy
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta
import math
from random import Random
from uuid import uuid4

from . import expression, flowerpots, manor, personalities, pond, resident

HOUR = 3600
CALL_LIMIT = 4
TERMINAL = {'completed', 'blocked', 'interrupted', 'paused', 'cancelled', 'failed'}
RATES = {'hunger': 1 / (9 * HOUR), 'fatigue': 1 / (16 * HOUR),
         'curiosity': 1 / (5 * HOUR), 'social': 1 / (14 * HOUR)}
WEIGHTS = {'plan': .38, 'need': .56, 'personality': .28, 'goal': .22, 'weather': .07,
           'mood': .07, 'novelty': .12, 'social': .17, 'event': .42, 'duration': .08,
           'exertion': .12, 'distance': .10, 'resource': .10, 'repeat': .28,
           'switch': .08, 'opportunity': .16}
PERSONALITY = {'curiosity': .72, 'sociability': .60, 'diligence': .78, 'flexibility': .65}
DAY_WINDOWS = {'morning': (7, 12), 'afternoon': (12, 18), 'evening': (18, 23), 'awake': (7, 23)}
OUTDOORS = flowerpots.ACTIONS | {'fishing', 'feed_fish', 'observe_pond', 'stroll', 'swing', 'build_rocket', 'launch_rocket', 'plant_vegetables',
            'chop_wood', 'build_garden', 'tend_garden', 'renovate_courtyard'}
EVENT_LEVEL = {'gift': 'minor', 'postcard': 'minor', 'player_message': 'moderate',
               'player_suggestion': 'moderate', 'invitation': 'moderate', 'visitor': 'major',
               'weather': 'moderate', 'discovery': 'minor', 'goal_changed': 'major',
               'need': 'moderate', 'activity_failed': 'moderate'}
SOCIAL_EFFECTS = {'greet_visitor': .75, 'visit_public_place': .65, 'use_phone': .30, 'use_computer': .20, 'write_notes': .14}
MOOD_EFFECTS = {
    'greet_visitor': .12, 'visit_public_place': .10, 'renovate_courtyard': .06,
    'launch_rocket': .15, 'collect_rocket': .10, 'build_rocket': .05,
    'swing': .04, 'stroll': .04, 'observe_pond': .05, 'feed_fish': .05, 'read_book': .03, 'eat_stir_fry': .04, 'bathe': .04,
    'fishing': .03, 'write_notes': .02, 'use_computer': .02, 'use_phone': .01, 'rest': .03,
    'tend_garden': .03, 'build_garden': .04, 'plant_vegetables': .02, 'sleep': .06,
}
LABELS = {
    'eat_stir_fry': '吃饭', 'prepare_meal': '做饭', 'wash_dishes': '洗碗', 'sleep': '睡觉',
    'rest': '歇一会儿', 'read_book': '看书', 'use_computer': '用电脑查资料', 'use_phone': '看手机',
    'write_notes': '写随笔', 'stroll': '池边散步', 'feed_fish': '去栈桥喂鱼', 'observe_pond': '观察鱼塘',
    'swing': '荡秋千', 'fishing': '池边钓鱼',
    'build_rocket': '组装火箭', 'launch_rocket': '发射火箭', 'collect_rocket': '取火箭纪念包裹',
    'plant_flowers': '种花', 'water_flowers': '给花浇水',
    'plant_vegetables': '种菜', 'chop_wood': '劈柴', 'bathe': '洗澡', 'toilet': '去洗手间',
    'build_garden': '布置盆栽角', 'tend_garden': '照料盆栽角', 'greet_visitor': '接待来访的朋友',
    'renovate_courtyard': '布置院子', 'visit_public_place': '去湖畔茶亭广场',
}
WINDOW_LABELS = {'morning': '上午', 'afternoon': '午后', 'evening': '傍晚', 'awake': '白天'}
LEARNED_TRAIT_TEMPLATES = {
    'fishing': ('pond_angler', '这阵子养成了常去池塘栈桥静坐钓鱼的习惯'),
    'observe_pond': ('pond_watcher', '喜欢不时到水边观察鱼群动静，把池塘当成自己的静心角落'),
    'read_book': ('book_lover', '习惯在空闲时窝到沙发上看会儿书，慢慢沉淀思绪'),
    'use_computer': ('curious_researcher', '遇到感兴趣的话题就爱去电脑前查公开资料刨根问底'),
    'write_notes': ('daily_chronicler', '养成了把庄园日常与想法记进随笔的习惯'),
    'build_rocket': ('steady_builder', '面对长期工程越做越有耐心，习惯每天稳稳推进一段'),
    'prepare_meal': ('home_cook', '越来越享受亲手下厨、按自己的口味照料三餐'),
    'tend_garden': ('garden_keeper', '养成了定期去照看盆栽和菜畦的细腻习惯'),
    'plant_vegetables': ('garden_keeper', '养成了定期去照看盆栽和菜畦的细腻习惯'),
    'chop_wood': ('steady_homesteader', '习惯提前备好柴火和物资，把屋子打理得踏实稳妥'),
    'swing': ('unhurried_dreamer', '总爱留出一点在院里荡秋千吹风的松弛时刻'),
    'stroll': ('yard_stroller', '喜欢在一天里抽空绕着院子和水边慢慢散步'),
    'visit_public_place': ('plaza_regular', '越来越爱去湖畔茶亭广场串门聊天，惦记着邻居们的近况'),
    'greet_visitor': ('warm_host', '招待过几次朋友后，待客变得越来越从容热络'),
    'renovate_courtyard': ('yard_designer', '喜欢一点点打磨庭院布置，让小院越来越像自己的样子'),
}
MEMORY_STREAM_CAP = 80


@dataclass(frozen=True)
class Activity:
    category: str
    anchor: str
    duration: tuple
    cooldown: int
    need: str = ''
    effect: float = 0
    cost: float = 0
    goal: str = ''
    handler: str = 'manor'
    interruptible: bool = False
    resumable: bool = False
    required_stops: tuple = ()
    precondition: str = '设施和步行路线可用'

    @property
    def minimum_seconds(self):
        # Only leave after a meaningful stretch at the interaction point.
        return min(120, max(15, self.duration[0] // 5))


# Anchor IDs are those in ManorRoutes/Layout.json. Durations exclude walking.
REGISTRY = {
    'eat_stir_fry': Activity('meal', 'table', (4 * 60, 9 * 60), 3 * HOUR, 'hunger', 1, handler='meal', precondition='桌上有备好的饭'),
    'prepare_meal': Activity('meal', 'stove', (4 * 60, 8 * 60), 0, 'hunger', 0, .12, precondition='需要备饭，且有可用食材'),
    'wash_dishes': Activity('chore', 'sink', (2 * 60, 4 * 60), 0, precondition='有用过的碗'),
    'sleep': Activity('rest', 'bed', (20 * 60, 9 * HOUR), 0, 'fatigue', 1, handler='sleep'),
    'rest': Activity('rest', 'room', (12 * 60, 25 * 60), 60 * 60, 'fatigue', .26, handler='rest', interruptible=True),
    'read_book': Activity('leisure', 'sofa', (18 * 60, 45 * 60), 90 * 60, 'curiosity', .45,
                          interruptible=True, required_stops=('shelf',)),
    'use_computer': Activity('leisure', 'desk', (15 * 60, 35 * 60), 2 * HOUR, 'curiosity', .85, interruptible=True),
    'use_phone': Activity('leisure', 'bed', (10 * 60, 22 * 60), 90 * 60, 'curiosity', .40, interruptible=True),
    'write_notes': Activity('leisure', 'table', (12 * 60, 28 * 60), 90 * 60, 'curiosity', .25, interruptible=True),
    'stroll': Activity('leisure', 'dock', (6 * 60, 14 * 60), 75 * 60, 'fatigue', .12, handler='stroll', interruptible=True),
    'feed_fish': Activity('chore', 'dock', (35, 65), 4 * HOUR, cost=.05,
                          interruptible=True, precondition='鱼塘内有鱼且今日尚未喂饱'),
    'observe_pond': Activity('leisure', 'dock', (4 * 60, 10 * 60), 90 * 60, 'fatigue', .14,
                             interruptible=True, precondition='栈桥可用且非暴风雨'),
    'swing': Activity('leisure', 'swing', (8 * 60, 18 * 60), 75 * 60, 'fatigue', .15, interruptible=True),
    'fishing': Activity('leisure', 'dock', (10 * 60, 22 * 60), 3 * HOUR, 'curiosity', .25,
                        required_stops=('tank',), precondition='鱼池还有空位'),
    'build_rocket': Activity('work', 'site', (8 * 60, 16 * 60), 0, cost=.38,
                             goal='rocket', interruptible=True, resumable=True, precondition='今天还可组装一段，零件可取'),
    'launch_rocket': Activity('work', 'ignite', (6, 6), 0, goal='rocket', precondition='火箭已组装并经过一夜'),
    'collect_rocket': Activity('work', 'mailbox', (4, 4), 0, goal='rocket',
                               required_stops=('display',), precondition='纪念包裹已投递'),
    'plant_vegetables': Activity('chore', 'vegetables', (5 * 60, 10 * 60), 0, cost=.12, precondition='菜畦可用'),
    'chop_wood': Activity('chore', 'chopping_block', (4 * 60, 8 * 60), 4 * HOUR, cost=.28,
                          required_stops=('hearth',), precondition='壁炉旁还有空位'),
    'bathe': Activity('care', 'bath_door', (10 * 60, 18 * 60), 14 * HOUR),
    'toilet': Activity('care', 'bath_door', (2 * 60, 4 * 60), 4 * HOUR),
    'build_garden': Activity('work', 'vegetables', (8 * 60, 14 * 60), 2 * HOUR, cost=.22, handler='garden', interruptible=True),
    'tend_garden': Activity('chore', 'vegetables', (5 * 60, 10 * 60), 3 * HOUR, handler='garden', interruptible=True),
    'greet_visitor': Activity('social', 'yard', (10 * 60, 20 * 60), 0, 'social', .75, handler='visitor'),
    'renovate_courtyard': Activity('work', 'vegetables', (6 * 60, 12 * 60), 60 * 60, cost=.18, goal='renovation',
                                   handler='renovation', interruptible=True, precondition='有待执行的庭院改造步骤'),
    'visit_public_place': Activity('social', 'mailbox', (15 * 60, 30 * 60), 3 * HOUR, 'social', .65,
                                   handler='outing', interruptible=True, precondition='公共场所开放且非暴风雨'),
}


# The historic Unity and Godot clients consume only the base registry.
MANOR_ACTIVITIES = REGISTRY | {
    'plant_flowers': Activity('chore', 'flower_daisy', (5, 7), 0, precondition='门廊旁有空花盆'),
    'water_flowers': Activity('chore', 'flower_daisy', (5, 7), 0, precondition='花盆土壤偏干且花仍在生长'),
}


def describe_registry(*, ornamental=False):
    return {action: {**asdict(spec), 'minimum_seconds': spec.minimum_seconds,
                     'completion': '全部执行阶段成功，在效果时间点结算一次',
                     'failure': '设施、路线或实际资源不可用时记录原因'}
            for action, spec in (MANOR_ACTIVITIES if ornamental else REGISTRY).items()}


def initialize(routine, at):
    data = routine.setdefault('autonomy', {'version': 1, 'weather': 'clear', 'events': [],
        'plans': {}, 'profile': dict(PERSONALITY), 'cooldowns': {}, 'last_action': '',
        'choices': [], 'paused': None, 'llm_enabled': False, 'clock_offset': 0})
    if 'seed' not in data:
        data['seed'] = str(at)
    data.setdefault('unavailable_anchors', [])
    data.setdefault('daily_logs', {})
    data.setdefault('long_term_goals', [])
    data.setdefault('memory_stream', [])
    data.setdefault('carryover_intentions', [])
    data.setdefault('habit_tracker', {})
    routine['needs'].setdefault('social', .25)
    routine['needs'].setdefault('mood', .62)
    if not data.get('character'):
        default_char = {'id': 'xiaoshen', 'name': '小深', 'personality': 'default'}
        personalities.ensure_identity(default_char, routine)
    else:
        personalities.ensure_identity(data['character'], routine)
    sync_goals(routine, at)
    return data


def _character_of(routine):
    data = routine.get('autonomy') or {}
    char = data.get('character')
    if not isinstance(char, dict):
        char = {'id': 'xiaoshen', 'name': '小深', 'personality': 'default'}
        personalities.ensure_identity(char, routine)
    elif not isinstance(char.get('identity'), dict):
        personalities.ensure_identity(char, routine)
    return char


def local(at):
    return datetime.fromtimestamp(at, manor.ZONE)


def hour(at):
    clock = local(at)
    return clock.hour + clock.minute / 60 + clock.second / HOUR


def window_for_clock(clock):
    if clock < 12:
        return 'morning'
    if clock < 18:
        return 'afternoon'
    return 'evening'


def wake_at(at):
    clock = local(at)
    wake = clock.replace(hour=7, minute=0, second=0, microsecond=0)
    return (wake if clock < wake else wake + timedelta(days=1)).timestamp()


def _mealtime(clock):
    return 7.0 <= clock <= 9.5 or 11.5 <= clock <= 14.0 or 17.5 <= clock <= 20.5


def _localize_summary(text, char_name):
    if not text or not char_name or char_name == '小深':
        return text
    return str(text).replace('小深', char_name)


# ---------------- Memory Stream & Unified Persona Context (Generative Agents) ----------------

def record_memory(routine, *, kind, summary, at, importance=5, tags=(), fact_ids=(), valence=0.0, dedupe_key=None):
    """Append a grounded episodic or reflective memory into this fish's persistent memory stream."""
    data = routine.get('autonomy')
    if data is None or not summary or not str(summary).strip():
        return None
    char_name = ((data.get('character') or {}).get('name') or '小深')
    summary = _localize_summary(summary, char_name)
    stream = data.setdefault('memory_stream', [])
    if dedupe_key:
        existing = next((m for m in stream if m.get('dedupe_key') == dedupe_key), None)
        if existing is not None:
            return existing
    clean_tags = list(dict.fromkeys(str(t).strip() for t in (tags or ()) if str(t).strip()))[:8]
    clean_facts = list(dict.fromkeys(str(f).strip() for f in (fact_ids or ()) if str(f).strip()))[:6]
    entry = {
        'id': 'mem-' + uuid4().hex[:10],
        'kind': kind,
        'day': resident.game_day(at),
        'at': float(at),
        'summary': str(summary).strip()[:220],
        'importance': max(1, min(10, int(importance))),
        'tags': clean_tags,
        'fact_ids': clean_facts,
        'valence': round(max(-1.0, min(1.0, float(valence))), 3),
        'last_accessed_at': float(at),
    }
    if dedupe_key:
        entry['dedupe_key'] = dedupe_key
    stream.append(entry)
    if len(stream) > MEMORY_STREAM_CAP:
        # Retain highest-importance reflections/milestones alongside the most recent episodes.
        pinned = [m for m in stream[:-50] if m.get('kind') in ('reflection', 'milestone') and m.get('importance', 0) >= 7][-20:]
        recent = stream[-60:]
        seen_ids = set()
        merged = []
        for item in pinned + recent:
            if item['id'] not in seen_ids:
                seen_ids.add(item['id'])
                merged.append(item)
        data['memory_stream'] = merged[-MEMORY_STREAM_CAP:]
    return entry


def retrieve_memories(routine, at, *, query_tags=(), limit=6, kinds=None, touch=False):
    """Retrieve memories scored by recency + importance + relevance (Stanford Generative Agents)."""
    data = routine.get('autonomy') or {}
    stream = data.get('memory_stream') or []
    if not stream:
        return []
    q_tokens = {str(t).strip().lower() for t in (query_tags or ()) if str(t).strip()}
    scored = []
    for mem in stream:
        if kinds and mem.get('kind') not in kinds:
            continue
        age_hours = max(0.0, (float(at) - float(mem.get('at', at))) / HOUR)
        recency = math.exp(-0.025 * age_hours)
        importance = max(0.1, min(1.0, float(mem.get('importance', 5)) / 10.0))
        if q_tokens:
            haystack = ' '.join(mem.get('tags') or []).lower() + ' ' + str(mem.get('summary', '')).lower()
            hits = sum(1 for tok in q_tokens if tok in haystack)
            relevance = min(1.0, hits / max(1, min(3, len(q_tokens))))
        else:
            relevance = 0.45 if mem.get('kind') == 'reflection' else 0.25
        score = 0.35 * recency + 0.35 * importance + 0.30 * relevance
        scored.append((score, float(mem.get('at', 0)), mem))
    scored.sort(key=lambda row: (-row[0], -row[1]))
    chosen = [row[2] for row in scored[:limit]]
    if touch:
        for mem in chosen:
            mem['last_accessed_at'] = float(at)
    return [
        {
            'id': m['id'],
            'kind': m['kind'],
            'day': m['day'],
            'summary': m['summary'],
            'importance': m['importance'],
            'tags': list(m.get('tags') or []),
            'fact_ids': list(m.get('fact_ids') or []),
        }
        for m in chosen
    ]


def persona_context(state, routine, at, *, purpose='planning', query_tags=(), memory_limit=6):
    """Single consistent identity + memory + aspirations context shared across all subsystems."""
    char = dict((state or {}).get('character') or _character_of(routine))
    ident = personalities.ensure_identity(char, routine)
    summary = personalities.identity_summary(char)
    data = routine.get('autonomy') or {}
    tags = list(query_tags)
    tags.extend(routine.get('interests') or [])
    for asp in ident.get('aspirations') or []:
        if asp.get('status') == 'active':
            tags.extend(asp.get('related_actions') or [])
    memories = retrieve_memories(routine, at, query_tags=tags, limit=memory_limit)
    readings = [
        {'id': m.get('id'), 'title': m.get('title', ''), 'interpretation': (m.get('interpretation') or '')[:100]}
        for m in (routine.get('memories') or [])[-4:]
    ]
    return {
        'purpose': purpose,
        'character_id': char.get('id', 'xiaoshen'),
        'name': char.get('name', '小深'),
        'archetype': summary['archetype'],
        'personality_label': summary['label'],
        'rhythm': summary['rhythm'],
        'rhythm_label': summary['rhythm_label'],
        'voice': summary['voice'],
        'social_style': summary['social_style'],
        'social_style_summary': summary['social_style_summary'],
        'profile': dict(data.get('profile') or char.get('profile') or PERSONALITY),
        'innate_tendencies': summary['innate_tendencies'],
        'learned_traits': summary['learned_traits'],
        'habits': summary['habits'],
        'interests': list(routine.get('interests') or char.get('interests') or []),
        'aspirations': summary['aspirations'],
        'relevant_memories': memories,
        'recent_readings': readings,
        'carryover_intentions': list(data.get('carryover_intentions') or [])[:5],
    }


def advance_needs(routine, at, *, asleep=False):
    elapsed = max(0, at - routine['needs_at'])
    if not elapsed:
        return
    needs = routine['needs']
    for key, rate in RATES.items():
        if key == 'fatigue' and asleep:
            continue
        needs[key] = min(1, needs[key] + elapsed * rate * (.38 if asleep else 1))
    weather = routine.get('autonomy', {}).get('weather', 'clear')
    comfort = .66 - .20 * max(0, needs['hunger'] - .65) - .20 * max(0, needs['fatigue'] - .70)
    if weather == 'storm':
        comfort -= .08
    elif weather == 'rain':
        comfort -= .03
    comfort = max(.25, min(.85, comfort))
    blend = min(1, elapsed / (5 * HOUR))
    needs['mood'] = round(max(.15, min(1, needs['mood'] + (comfort - needs['mood']) * blend)), 5)
    routine['needs_at'] = at
    for venue in routine['venues']:
        if venue['state'] == 'watered' and at >= venue['ready_at']:
            venue['state'] = 'growing'


def _cares_about_rocket(routine, char):
    pid = char.get('personality', 'default')
    if pid in ('default', 'craftsman'):
        return True
    ident = char.get('identity') or {}
    for asp in ident.get('aspirations') or []:
        if asp.get('status') == 'active' and 'build_rocket' in (asp.get('related_actions') or []):
            return True
    profile = (routine.get('autonomy') or {}).get('profile') or {}
    return float(profile.get('diligence', 0.5)) >= 0.80


def sync_goals(routine, at=None, *, mutate=True):
    """Keep persistent long-term goals & personal aspirations synchronized with real world state."""
    data = routine.get('autonomy')
    if data is None:
        return []
    entries = data.setdefault('long_term_goals', []) if mutate else deepcopy(data.get('long_term_goals', []))
    by_id = {g['id']: g for g in entries}
    stamp = at if at is not None else routine.get('needs_at', 0)

    rocket = (routine.get('manor') or {}).get('rocket')
    if rocket:
        rocket_status = ('completed' if rocket['status'] == 'displayed' else 'active')
        rocket_stage = rocket['stage'] + (1 if rocket['status'] in ('launched', 'mailbox', 'collected') else
                                          2 if rocket['status'] == 'displayed' else 0)
        rocket_total = len(manor.PARTS) + 2
        entry = by_id.get('rocket')
        if entry is None:
            entry = {'id': 'rocket', 'title': expression.rocket_goal_title(rocket['status']), 'kind': 'project',
                     'action': 'build_rocket', 'created_at': stamp}
            entries.append(entry)
            by_id['rocket'] = entry
        entry.update(title=expression.rocket_goal_title(rocket['status']),
                     stage=rocket['stage'], total=len(manor.PARTS), progress=rocket_stage,
                     target=rocket_total, status=rocket_status, world_status=rocket['status'],
                     updated_at=stamp)

    if routine.get('construction') or routine.get('venues'):
        garden_done = bool(routine.get('venues'))
        stage = 3 if garden_done else (routine['construction'].get('stage', 0) if routine.get('construction') else 0)
        g_entry = by_id.get('garden')
        if g_entry is None:
            g_entry = {'id': 'garden', 'title': expression.garden_goal_title(garden_done), 'kind': 'project',
                       'action': 'build_garden', 'created_at': stamp}
            entries.append(g_entry)
            by_id['garden'] = g_entry
        g_entry.update(title=expression.garden_goal_title(garden_done),
                       stage=stage, total=3, progress=stage, target=3,
                       status='completed' if garden_done else 'active', updated_at=stamp)

    cross = routine.get('goal')
    if cross:
        cid = cross['id']
        c_entry = by_id.get(cid)
        if c_entry is None:
            c_entry = {'id': cid, 'kind': 'personal', 'created_at': stamp}
            entries.append(c_entry)
            by_id[cid] = c_entry
        mapped = {'continuing': 'active', 'paused': 'paused', 'abandoned': 'abandoned'}.get(cross['status'], cross['status'])
        c_entry.update(title=cross['title'], action=cross['action'], status=mapped,
                       reason=cross.get('reason', ''), source_event_id=cross.get('source_event_id'),
                       started_day=cross.get('started_day'), reviewed_day=cross.get('reviewed_day'),
                       updated_at=stamp)

    char = data.get('character') or {}
    ident = char.get('identity') if isinstance(char, dict) else None
    if isinstance(ident, dict):
        for asp in ident.get('aspirations') or []:
            aid = asp['id']
            a_entry = by_id.get(aid)
            if a_entry is None:
                a_entry = {'id': aid, 'kind': 'aspiration', 'created_at': stamp}
                entries.append(a_entry)
                by_id[aid] = a_entry
            a_entry.update(
                title=expression.present_goal_title(asp),
                action=(asp.get('related_actions') or [''])[0],
                related_actions=list(asp.get('related_actions') or []),
                motivation=asp.get('motivation', ''),
                stage=int(asp.get('progress', 0)),
                total=int(asp.get('target', 4)),
                progress=int(asp.get('progress', 0)),
                target=int(asp.get('target', 4)),
                status=asp.get('status', 'active'),
                updated_at=stamp,
            )
    return entries


def goals(routine):
    entries = sync_goals(routine, mutate=False)
    if entries:
        return entries
    rocket = (routine.get('manor') or {}).get('rocket')
    output = []
    if rocket:
        output.append({'id': 'rocket', 'title': expression.rocket_goal_title(rocket['status']), 'stage': rocket['stage'],
                       'total': len(manor.PARTS), 'status': 'completed' if rocket['status'] == 'displayed' else 'active',
                       'world_status': rocket['status']})
    if routine.get('goal'):
        output.append(routine['goal'])
    return output


def _plan_entry(action, window, priority, duration=None):
    spec = MANOR_ACTIVITIES[action]
    low, high = spec.duration
    return {'action': action, 'window': window, 'priority': round(max(0.05, min(1.0, priority)), 3),
            'duration_seconds': min(high, max(low, duration if duration is not None else (low + high) // 2)),
            'conditions': spec.precondition}


def _window_for(clock, preferred):
    if DAY_WINDOWS[preferred][1] > clock + .35:
        return preferred
    for candidate in ('morning', 'afternoon', 'evening', 'awake'):
        if DAY_WINDOWS[candidate][1] > clock + .35:
            return candidate
    return 'awake'


def _preferred_window_for(action, rhythm, learned_habits, default_window):
    for habit in learned_habits or ():
        if habit.get('action') == action and habit.get('window') in DAY_WINDOWS:
            return habit['window']
    if rhythm == 'early_bird':
        if action in ('build_rocket', 'fishing', 'stroll', 'observe_pond', 'chop_wood', 'plant_vegetables', 'renovate_courtyard'):
            return 'morning'
        if action in ('read_book', 'write_notes', 'use_computer'):
            return 'afternoon'
    elif rhythm == 'evening_owl':
        if action in ('read_book', 'use_computer', 'write_notes', 'use_phone', 'bathe'):
            return 'evening'
        if action in ('fishing', 'stroll', 'swing', 'visit_public_place', 'build_rocket'):
            return 'afternoon'
    return default_window


def local_plan(routine, at):
    area = routine['manor']
    rocket = area['rocket']
    project = {'building': 'build_rocket', 'ready': 'launch_rocket', 'mailbox': 'collect_rocket'}.get(rocket['status'])
    data = routine['autonomy']
    char = _character_of(routine)
    ident = char['identity']
    innate = ident['innate']
    learned = ident['learned']
    rhythm = innate.get('rhythm', 'balanced')
    profile = data['profile']
    weather = data['weather']
    clock = hour(at)
    day_key = resident.game_day(at)
    rng = Random(f"plan:{data['seed']}:{char.get('id', 'xiaoshen')}:{day_key}")

    previous_day = (local(at).date() - timedelta(days=1)).isoformat()
    yesterday = data['plans'].get(previous_day) or {}
    carryover_items = [c for c in data.get('carryover_intentions', []) if c.get('days_carried', 0) <= 2]
    carryover_actions = [c['action'] for c in carryover_items if available(c['action'], routine, at)]
    if not carryover_actions:
        carryover_actions = [
            e['action'] for e in yesterday.get('entries', [])
            if e['action'] not in yesterday.get('completed', {}) and available(e['action'], routine, at)
        ]

    ideas = []
    seen = set()

    def add(action, preferred_window, priority):
        if action in seen or not available(action, routine, at):
            return
        if weather == 'storm' and action in OUTDOORS:
            return
        seen.add(action)
        resolved_win = _preferred_window_for(action, rhythm, learned.get('habits'), preferred_window)
        ideas.append(_plan_entry(action, _window_for(clock, resolved_win), priority))

    reasons = []
    if data.get('paused'):
        paused_act = data['paused']['action']
        add(paused_act, 'morning' if clock < 12 else 'afternoon', .95)
        reasons.append('把上次中断的任务接上做完')

    # Commitments (e.g., accepted player suggestions or promises) are respected first.
    for commitment in routine.get('commitments', [])[:2]:
        act = commitment['action']
        if available(act, routine, at):
            add(act, 'morning' if clock < 11.5 else 'afternoon', .86)
            reasons.append(f'惦记着答应过的{LABELS.get(act, act)}')

    # Rocket project only leads the plan when this fish genuinely cares about it.
    if project and available(project, routine, at) and _cares_about_rocket(routine, char):
        r_bias, _ = personalities.activity_bias(char, project, MANOR_ACTIVITIES[project], routine=routine)
        add(project, 'morning', min(.96, .80 + .12 * profile['diligence'] + max(0.0, r_bias * 0.4)))
        reasons.append('推进火箭进度' if project == 'build_rocket' else '完成火箭的下一步')

    # Carryover unfinished intentions from yesterday's reflection / interrupted plans.
    carried_added = 0
    for act in carryover_actions:
        if carried_added >= 2:
            break
        p_bias, _ = personalities.activity_bias(char, act, MANOR_ACTIVITIES[act], routine=routine)
        if p_bias >= -0.10:
            add(act, 'afternoon', .72 + max(0.0, p_bias * 0.35))
            carried_added += 1
    if carried_added:
        reasons.append('把前一天没来得及完成的心思补上')

    if weather in ('rain', 'storm'):
        indoor_candidates = [
            ('read_book', 'afternoon', .62 + .14 * profile['curiosity']),
            ('use_computer', 'evening', .58 + .16 * profile['curiosity']),
            ('write_notes', 'afternoon', .54 + .12 * profile['curiosity']),
            ('use_phone', 'evening', .50 + .18 * profile['sociability']),
            ('rest', 'afternoon', .48 + .16 * (1 - profile['diligence'])),
            ('bathe', 'evening', .46 + .10 * (1 - profile['diligence'])),
        ]
        ranked_indoor = []
        for act, win, base_p in indoor_candidates:
            pb, _ = personalities.activity_bias(char, act, MANOR_ACTIVITIES[act], routine=routine, window=win)
            ranked_indoor.append((base_p + pb * 0.75 + rng.uniform(-0.04, 0.04), act, win, min(.92, max(.35, base_p + pb * 0.6))))
        ranked_indoor.sort(reverse=True)
        for _, act, win, prio in ranked_indoor[:3]:
            add(act, win, prio)
        reasons.append('外面天气不好，今天主要留在屋里按自己的喜好度过')
    else:
        # Courtyard care weighted by personality & real need (not forcing identical chores on every fish).
        pond_state = routine.get('pond') or {}
        if pond.can_harvest(routine) and not pond.is_well_fed_today(pond_state):
            feed_bias, _ = personalities.activity_bias(char, 'feed_fish', MANOR_ACTIVITIES['feed_fish'], routine=routine)
            if profile['diligence'] >= 0.62 or feed_bias >= 0.05 or char.get('personality') in ('default', 'explorer', 'craftsman'):
                add('feed_fish', 'morning' if clock < 12 else 'afternoon', .74 + .08 * profile['diligence'])
                reasons.append('给鱼塘里的鱼投喂饲料')
        if routine['objects']['pantry']['meals'] <= 1 or (not area['crop'] and profile['diligence'] >= 0.68):
            add('plant_vegetables', 'morning', .62 + .10 * profile['diligence'])
        flower_action = 'plant_flowers' if available('plant_flowers', routine, at) else 'water_flowers'
        if available(flower_action, routine, at) and (profile['diligence'] >= 0.55 or char.get('personality') == 'homebody'):
            add(flower_action, 'morning' if clock < 12 else 'afternoon', .72)
        if area['firewood'] < manor.WOOD_CAPACITY and profile['diligence'] >= .75:
            chop_bias, _ = personalities.activity_bias(char, 'chop_wood', MANOR_ACTIVITIES['chop_wood'], routine=routine)
            if chop_bias >= 0 and rng.random() < .75:
                add('chop_wood', 'morning', .60 + .10 * profile['diligence'])
        if not routine['venues'] and routine['fishing_sessions'] and routine['meals_eaten']:
            add('build_garden', 'afternoon', .66)
        if available('renovate_courtyard', routine, at):
            reno_bias, _ = personalities.activity_bias(char, 'renovate_courtyard', MANOR_ACTIVITIES['renovate_courtyard'], routine=routine)
            if reno_bias >= 0 or profile['diligence'] >= 0.7:
                add('renovate_courtyard', 'morning', .78 + max(0.0, reno_bias * 0.3))
                reasons.append('继续推进庭院布置计划')

        # Build personality-differentiated candidate pool across leisure, work, care, and social activities.
        interests_text = ' '.join(routine.get('interests', []))
        pool_specs = [
            ('read_book', 'afternoon', .52 + .16 * profile['curiosity']),
            ('use_computer', 'evening', .50 + .18 * profile['curiosity']),
            ('fishing', 'afternoon', .48 + (.14 if '垂钓' in interests_text or '钓鱼' in interests_text or '自然' in interests_text else .02)),
            ('observe_pond', 'morning', .46 + (.12 if '自然' in interests_text or '探索' in interests_text else .02)),
            ('write_notes', 'evening', .48 + .12 * profile['curiosity']),
            ('stroll', 'afternoon', .46 + .10 * profile['flexibility']),
            ('swing', 'afternoon', .44 + .14 * (1 - profile['diligence'])),
            ('rest', 'afternoon', .40 + .18 * (1 - profile['diligence'])),
            ('bathe', 'evening', .40 + .12 * (1 - profile['diligence'])),
            ('tend_garden', 'morning', .50 + (.12 if '园艺' in interests_text else 0)),
            ('use_phone', 'evening', .42 + .22 * profile['sociability']),
            ('visit_public_place', 'afternoon', .46 + .28 * profile['sociability']),
            ('chop_wood', 'morning', .42 + .18 * profile['diligence']),
            ('plant_vegetables', 'morning', .44 + .16 * profile['diligence']),
        ]
        ranked = []
        for act, win, base_p in pool_specs:
            if act in seen or not available(act, routine, at):
                continue
            spec = MANOR_ACTIVITIES[act]
            pb, _ = personalities.activity_bias(char, act, spec, routine=routine, window=win)
            total = base_p + pb * 0.95 + rng.uniform(-0.04, 0.04)
            ranked.append((total, act, win, min(.92, max(.38, base_p + pb * 0.7))))
        ranked.sort(reverse=True)
        # Keep plans flexible (4-5 blocks) so there is real free time for spontaneous activity & meals.
        target_count = 4 if profile['diligence'] < 0.55 else 5
        for _, act, win, prio in ranked:
            if len(ideas) >= target_count:
                break
            add(act, win, prio)

    if not ideas:
        add('rest', 'awake', .55)

    # Personalize primary/secondary descriptions around this fish's actual top planned entries & aspirations.
    top_action = ideas[0]['action']
    active_asp = next((a for a in ident.get('aspirations') or [] if a.get('status') == 'active'), None)
    primary, secondary, reason_text = expression.plan_expression(
        top_action=top_action,
        secondary_actions=[e['action'] for e in ideas[1:3]],
        char=char,
        weather=weather,
        rocket=rocket,
        paused=bool(data.get('paused')),
        commitments=routine.get('commitments') or (),
        carried=bool(carried_added),
        active_aspiration=active_asp,
        has_yesterday_reflection=bool(yesterday.get('reflection')),
        seed=f"{data['seed']}:{char.get('id', 'xiaoshen')}:{day_key}",
    )
    return {'primary': primary, 'secondary': secondary, 'reason': reason_text,
            'free_time': True, 'needs': ['吃饭', '休息', '睡觉'], 'entries': ideas[:6]}


def plan_for(routine, at):
    data = routine['autonomy']
    day = resident.game_day(at)
    plans = data['plans']
    if day not in plans:
        plans[day] = {**local_plan(routine, at), 'day': day, 'created_at': at, 'source': 'local',
                      'revision': 0, 'completed': {}, 'calls': [], 'last_replan': None,
                      'request': {'kind': 'daily', 'version': 0, 'at': at}}
        if len(plans) > 14:
            del plans[min(plans)]
    return plans[day]


def prepare_morning_plan(routine, at):
    """Generate today's plan proactively before waking up (06:00-07:00) or upon waking."""
    data = routine.get('autonomy')
    if not data:
        return None
    clock = hour(at)
    if 6.0 <= clock < 23.0:
        return plan_for(routine, at)
    return data['plans'].get(resident.game_day(at))


def _planned(plan, action, at):
    if not plan or action in plan['completed']:
        return 0, None
    for entry in plan['entries']:
        if entry['action'] == action:
            start, end = DAY_WINDOWS[entry['window']]
            clock = hour(at)
            if clock >= start:
                factor = .8 if clock >= end else .65 + .35 * (clock - start) / (end - start)
                return entry['priority'] * factor, entry['duration_seconds']
    return 0, None


def _crop_ready(routine, at):
    crop = routine['manor']['crop']
    return bool(crop and at >= crop['sprouts_at'] + 2 * HOUR)


def available(action, routine, at, occupied=()):
    data = routine['autonomy']
    spec = MANOR_ACTIVITIES.get(action)
    if spec is None:
        return False
    anchor = manor.flower_target(routine, action, at) if action in flowerpots.ACTIONS else spec.anchor
    if action == 'renovate_courtyard' and (routine.get('renovation') or {}).get('autonomous'):
        anchor = 'renovation_spot'
    required = {anchor, *spec.required_stops}
    area = routine['manor']
    if action == 'build_rocket' and not area['rocket'].get('box_at_site'):
        required.add('workshop')
    if action == 'prepare_meal' and area['fish'] and routine['objects']['fish']['state'] != 'kept':
        required.add('tank')
    if action == 'wash_dishes' and routine['objects']['dish'].get('at') == 'table':
        required.add('table')
    if not required <= manor.YARD_MILEAGE.keys() or required.intersection(data.get('unavailable_anchors', [])):
        return False
    if action in OUTDOORS and data['weather'] == 'storm':
        return False
    if action == 'prepare_meal':
        return (routine['objects']['meal']['state'] != 'ready'
                and (resident.available(action, routine) or _crop_ready(routine, at)))
    if action == 'collect_rocket':
        return routine['manor']['rocket']['status'] == 'mailbox'
    if action == 'greet_visitor':
        return any(e['status'] == 'accepted' and e['expires_at'] > at
                   and e['kind'] in {'visitor', 'invitation'} for e in data['events'])
    if action == 'renovate_courtyard':
        reno = routine.get('renovation') or {}
        return reno.get('status') in ('planned', 'in_progress') and any(
            s.get('status') == 'pending' for s in reno.get('steps', []))
    if action == 'visit_public_place':
        if data.get('pending_outing'):
            return True
        if not data.get('social_enabled'):
            return False
        char = _character_of(routine)
        soc = float(data.get('profile', {}).get('sociability', 0.5))
        social_threshold = .05 if char.get('personality') == 'social' or soc >= 0.78 else .25 if soc >= 0.55 else .55
        return routine['needs'].get('social', 0) >= social_threshold
    if action == 'feed_fish':
        pond_state = routine.get('pond') or {}
        return pond.can_harvest(routine) and not pond.all_fed_today(pond_state) and not pond_state.get('paused')
    if action == 'observe_pond':
        return True
    if action == 'build_garden' and resident.GARDEN_ANCHOR in occupied:
        return False
    return resident.available(action, routine) and manor.available(action, routine, at)


def request_event(routine, kind, at, event_id, **detail):
    data = initialize(routine, at)
    if any(event['id'] == event_id for event in data['events']):
        return
    level = EVENT_LEVEL.get(kind, 'minor')
    if kind == 'weather' and detail.get('weather') == 'storm' or kind == 'discovery' and detail.get('important'):
        level = 'major'
    data['events'].append({'id': event_id, 'kind': kind, 'level': level, 'at': at,
                           'status': 'pending', **detail})
    data['events'] = [e for e in data['events'] if e['status'] in {'pending', 'accepted', 'serving'}] + [
        e for e in data['events'] if e['status'] not in {'pending', 'accepted', 'serving'}][-100:]
    data['events'].sort(key=lambda e: e['at'])


def evaluate_plan_impact(routine, plan, at, event, activity=None):
    """Decide whether an event needs no change, a local adjustment, or an LLM replan."""
    if not plan or hour(at) >= 22.8:
        return 'none', '今天临近睡点，不再改动计划。'
    kind = event.get('kind')
    remaining_entries = [
        e for e in plan.get('entries', [])
        if e['action'] not in plan.get('completed', {}) and DAY_WINDOWS[e['window']][1] > hour(at)
    ]
    if kind == 'weather':
        weather = event.get('weather')
        if weather == 'storm':
            affected = [e['action'] for e in remaining_entries if e['action'] in OUTDOORS]
            active_outdoor = bool(activity and activity.get('status') not in TERMINAL and activity.get('action') in OUTDOORS)
            active_spec = MANOR_ACTIVITIES.get(activity.get('action')) if activity else None
            active_major = active_outdoor and (
                (active_spec and active_spec.resumable)
                or any(e['action'] == activity.get('action') for e in plan.get('entries', []))
            )
            if affected or active_major:
                return 'llm', '暴风雨影响了剩余室外计划，需要重新安排后续时段。'
            return 'none', '剩余计划都在室内，暴风雨不影响当前安排。'
        return 'none', f'天气变为 {weather}，本地偏好与活动系统可直接适配。'

    if kind in {'visitor', 'invitation'}:
        if event.get('status') != 'accepted':
            return 'none', '已经婉拒邀约，原计划照旧。'
        active_interrupted = bool(activity and activity.get('status') not in TERMINAL and event.get('prompt'))
        if active_interrupted or len(remaining_entries) >= 1:
            return 'llm', '决定接待来访朋友，需要调整今天剩余时段的安排。'
        return 'local', '本地插入接待朋友，其余自由时间照旧。'

    if kind == 'goal_changed':
        return 'llm', event.get('reason', '长期目标进入新阶段，重新规划剩余时段。')

    if kind == 'player_suggestion':
        if event.get('decision') != 'accept':
            return 'none', '已经礼貌婉拒玩家建议，保持原计划。'
        if event.get('should_replan'):
            return 'llm', event.get('reason', '接受了玩家的建议，调整今日剩余安排。')
        return 'local', '接受了玩家建议，本地插入剩余自由时段。'

    if kind == 'activity_failed':
        failed_action = event.get('action')
        if any(e['action'] == failed_action for e in remaining_entries):
            return 'local', f'{LABELS.get(failed_action, failed_action)}暂时受阻，本地跳过并保留其余计划。'
        return 'none', '偶发受阻不影响今日主线计划。'

    if kind == 'discovery' and event.get('important'):
        return 'local', '记下新的阅读意向，由本地 Utility AI 顺势穿插。'

    # Routine gifts, postcards, casual chat, and normal need shifts stay 100% local (0 extra LLM calls).
    return 'none', '轻微事件由本地决策系统消化，无需重规划。'


def _remember_carryover(data, actions, day_key, reason):
    carry = data.setdefault('carryover_intentions', [])
    by_action = {c['action']: c for c in carry}
    for act in actions:
        if act in ('sleep', 'eat_stir_fry', 'prepare_meal', 'wash_dishes', 'greet_visitor', 'toilet', 'rest'):
            continue
        if act in by_action:
            by_action[act]['reason'] = reason
            by_action[act]['from_day'] = day_key
        else:
            item = {'action': act, 'from_day': day_key, 'days_carried': 0, 'reason': reason}
            carry.append(item)
            by_action[act] = item
    data['carryover_intentions'] = carry[-8:]


def _replan(routine, at, event, *, request_llm=True):
    data = routine['autonomy']
    plan = data['plans'].get(resident.game_day(at))
    if not plan:
        return
    before = {key: deepcopy(plan[key]) for key in ('primary', 'secondary', 'entries', 'completed')}
    plan.setdefault('original', deepcopy(before))
    plan['revision'] += 1
    replan_text = expression.replan_notice(
        event.get('kind', ''),
        weather=event.get('weather') or data.get('weather'),
        guest_name=event.get('name', ''),
        action=event.get('action', ''),
        fallback=event.get('reason', ''),
    )
    plan['last_replan'] = {'at': at, 'event_id': event['id'], 'kind': event['kind'],
                           'reason': replan_text,
                           'internal_reason': event.get('reason', event['kind']),
                           'mode': 'llm' if request_llm else 'local'}
    # Keep actual completions separate from intentions, including while inference is offline.
    remaining = []
    deferred = []
    blocked_action = event.get('action') if event.get('kind') == 'activity_failed' else None
    for item in plan['entries']:
        action = item['action']
        if action in plan['completed']:
            continue
        if (DAY_WINDOWS[item['window']][1] <= hour(at)
                or (data['weather'] == 'storm' and action in OUTDOORS)
                or (blocked_action and action == blocked_action)):
            deferred.append(action)
        else:
            remaining.append(item)
    # Preserve paused resumable project and active commitments in remaining plan.
    if data.get('paused'):
        p_act = data['paused']['action']
        if p_act not in plan['completed'] and not any(e['action'] == p_act for e in remaining) and available(p_act, routine, at):
            remaining.insert(0, _plan_entry(p_act, _window_for(hour(at), 'afternoon'), .94))
    for commitment in routine.get('commitments', [])[:2]:
        c_act = commitment['action']
        if c_act not in plan['completed'] and not any(e['action'] == c_act for e in remaining) and available(c_act, routine, at):
            remaining.append(_plan_entry(c_act, _window_for(hour(at), 'afternoon'), .84))
    if event['kind'] in {'visitor', 'invitation'} and event['status'] == 'accepted':
        remaining.insert(0, _plan_entry('greet_visitor', 'awake', .96))
    elif event['kind'] == 'player_suggestion' and event.get('decision') == 'accept':
        s_act = event.get('action')
        if s_act and s_act in MANOR_ACTIVITIES and s_act not in plan['completed'] and available(s_act, routine, at):
            remaining.insert(0, _plan_entry(s_act, _window_for(hour(at), 'afternoon'), .85))
    if not remaining and hour(at) < 22.5:
        char = _character_of(routine)
        fallbacks = sorted(
            ('read_book', 'use_computer', 'write_notes', 'rest'),
            key=lambda a: -personalities.activity_bias(char, a, MANOR_ACTIVITIES[a], routine=routine)[0],
        )
        for fallback in fallbacks:
            if fallback not in plan['completed'] and available(fallback, routine, at):
                remaining.append(_plan_entry(fallback, _window_for(hour(at), 'evening'), .64))
                break
    if deferred:
        _remember_carryover(data, deferred, plan['day'], event.get('reason', '因临时变化暂缓至后续再看'))
    plan['entries'] = list({e['action']: e for e in remaining}.values())
    plan.setdefault('revisions', []).append({**plan['last_replan'], 'revision': plan['revision'],
                                            'deferred': deferred, 'remaining': [e['action'] for e in remaining]})
    if request_llm:
        plan['request'] = {'kind': 'replan', 'version': plan['revision'], 'at': at,
                           'previous_plan': before, 'event': deepcopy(event)}


def handle_events(routine, at, activity=None):
    data = routine['autonomy']
    needs = routine['needs']
    char = _character_of(routine)
    plan = data['plans'].get(resident.game_day(at))
    for event in data['events']:
        if event['at'] > at:
            break
        if event['status'] == 'accepted' and event['expires_at'] <= at:
            event.update(status='expired', reason='来访者已经离开。', resolved_at=at)
        if event['status'] != 'pending':
            continue
        kind = event['kind']
        event.update(status='handled', resolved_at=at)
        if kind in {'visitor', 'invitation'}:
            guest_name = event.get('name', '朋友')
            verdict = personalities.evaluate_social_invitation(
                char, routine, at,
                kind=kind,
                relationship=event.get('relationship', .5),
                warmth=event.get('warmth'),
                guest_name=guest_name,
                activity=activity,
                weather=data.get('weather', 'clear'),
                terminal_statuses=TERMINAL,
            )
            if verdict['decision'] == 'decline':
                event.update(status='declined', reason=verdict['reason'], evaluation=verdict['factors'])
                record_memory(
                    routine, kind='social', at=at, importance=5,
                    summary=f"{guest_name}发来邀约/来访，但我婉拒了：{verdict['reason']}",
                    tags=[kind, guest_name, 'declined'], valence=-0.05,
                    dedupe_key=f"ev-{event['id']}",
                )
                continue
            expires = event['at'] + 35 * 60
            if expires <= at:
                event.update(status='expired', reason='来访时间已经过去。')
                continue
            spec = MANOR_ACTIVITIES.get(activity['action']) if activity else None
            prompt = bool(verdict['prompt'] and (not spec or spec.interruptible))
            reason_text = verdict['reason'] if prompt else f"答应见{guest_name}，请对方等一会儿，手头这件事做完就来。"
            event.update(status='accepted', expires_at=expires, prompt=prompt,
                         reason=reason_text, evaluation=verdict['factors'])
            record_memory(
                routine, kind='social', at=at, importance=7,
                summary=f"接受了{guest_name}的来访/邀约：{reason_text}",
                tags=[kind, guest_name, 'accepted'], valence=0.25,
                dedupe_key=f"ev-{event['id']}",
            )
        elif kind == 'weather':
            data['weather'] = event['weather']
            if event['weather'] == 'storm':
                needs['mood'] = max(.15, needs['mood'] - .04)
                record_memory(
                    routine, kind='episode', at=at, importance=6,
                    summary='庄园外面刮风下起了暴雨，室外活动只能先停下来改到屋里。',
                    tags=['weather', 'storm'], valence=-0.20,
                    dedupe_key=f"ev-{event['id']}",
                )
            event['reason'] = expression.replan_notice('weather', weather=event['weather'])
        elif kind in {'player_message', 'gift', 'postcard'}:
            needs['mood'] = min(1, needs['mood'] + .05)
            needs['social'] = max(0, needs['social'] - .22)
        elif kind == 'goal_changed':
            record_memory(
                routine, kind='milestone', at=at, importance=8,
                summary=event.get('reason', '长期目标有了新进展。'),
                tags=['goal', str(event.get('goal_id', ''))], valence=0.45,
                dedupe_key=f"ev-{event['id']}",
            )

        impact, impact_reason = evaluate_plan_impact(routine, plan, at, event, activity=activity)
        event['plan_impact'] = impact
        event['plan_impact_reason'] = impact_reason
        if impact == 'llm':
            _replan(routine, at, event, request_llm=True)
        elif impact == 'local':
            _replan(routine, at, event, request_llm=False)


def _urgent(routine, at):
    needs = routine['needs']
    clock = hour(at)
    char = _character_of(routine)
    seed = f"{(routine.get('autonomy') or {}).get('seed', '')}:{int(at // 60)}"
    if needs['hunger'] >= .85:
        for action in ('eat_stir_fry', 'prepare_meal', 'fishing'):
            if available(action, routine, at):
                thought, _ = expression.urgent_thought('hunger', action, char=char, seed=seed)
                return action, thought
    if (clock < 7 or clock >= 23 or needs['fatigue'] >= .88) and available('sleep', routine, at):
        kind = 'sleep_night' if (clock < 7 or clock >= 23) else 'sleep_tired'
        thought, _ = expression.urgent_thought(kind, 'sleep', char=char, seed=seed)
        return 'sleep', thought
    if 22.75 <= clock < 23 and needs['fatigue'] >= .45 and available('sleep', routine, at):
        thought, _ = expression.urgent_thought('sleep_pre_bed', 'sleep', char=char, seed=seed)
        return 'sleep', thought
    if needs['fatigue'] >= .88 and available('rest', routine, at):
        thought, _ = expression.urgent_thought('rest_fallback', 'rest', char=char, seed=seed)
        return 'rest', thought
    return None, ''


urgent = _urgent


def _explain_choice(action, selected, routine, visitor, gift, commitments, pending, data, *, at=None):
    char = _character_of(routine)
    weather = data.get('weather', 'clear')
    clock = hour(at) if at is not None else 12.0
    needs = routine.get('needs') or {}
    rocket = (routine.get('manor') or {}).get('rocket')
    seed = f"{data.get('seed', '')}:{int((at or 0) // 60)}:{data.get('last_action', '')}"
    gift_spec = None
    gift_use = False
    if gift == action and routine.get('gifts_pending'):
        entry = routine['gifts_pending'][0]
        gift_spec = resident.GIFT_KINDS[entry['kind']]
        gift_use = (action == gift_spec['use_action'])
    attraction = selected.get('attraction') or {}
    factor = max(attraction, key=attraction.get) if attraction else ''
    need_beats_event = attraction.get('need', 0) >= attraction.get('event', 0)
    return expression.choice_thought(
        action,
        factor=factor,
        char=char,
        weather=weather,
        clock=clock,
        needs=needs,
        rocket=rocket,
        visitor=visitor,
        gift_spec=gift_spec,
        gift_use=gift_use,
        commitment=commitments.get(action),
        paused=bool(data.get('paused')),
        pending=pending,
        need_beats_event=need_beats_event,
        seed=seed,
    )


def choose(routine, at, occupied):
    data = routine['autonomy']
    handle_events(routine, at)
    needs = routine['needs']
    urgent_act, reason = _urgent(routine, at)
    clock = hour(at)
    cur_window = window_for_clock(clock)
    if clock < 7 or clock >= 23:
        plan = prepare_morning_plan(routine, at) if 6.0 <= clock < 7.0 else data['plans'].get(resident.game_day(at))
        remaining_awake = 0
    else:
        plan = plan_for(routine, at)
        remaining_awake = max(0, (23 - clock) * HOUR)
    profile = data['profile']
    char = _character_of(routine)
    ident = char['identity']
    active_aspiration_actions = {
        a for asp in ident.get('aspirations') or [] if asp.get('status') == 'active'
        for a in (asp.get('related_actions') or [])
    }
    rocket_care = _cares_about_rocket(routine, char)
    visitor = next((e for e in data['events'] if e['status'] == 'accepted'), None)
    pending = routine.get('insight_pending') or {}
    commitments = {c['action']: c for c in routine['commitments']}
    gift = None
    if routine['gifts_pending']:
        spec = resident.GIFT_KINDS[routine['gifts_pending'][0]['kind']]
        gift = spec['use_action'] if available(spec['use_action'], routine, at, occupied) and spec['use_ready'](routine) else 'rest'
    meal_min = .44 if _mealtime(clock) else .66
    scores = []
    for action, spec in MANOR_ACTIVITIES.items():
        if not available(action, routine, at, occupied):
            continue
        p_bias, _p_note = personalities.activity_bias(char, action, spec, routine=routine, window=cur_window)
        last = data['cooldowns'].get(action)
        eff_cooldown = spec.cooldown
        if eff_cooldown > 0:
            if p_bias >= 0.16:
                eff_cooldown = int(eff_cooldown * 0.72)
            elif p_bias <= -0.14:
                eff_cooldown = int(eff_cooldown * 1.55)
        if last is not None and at - last < eff_cooldown and action not in {urgent_act, gift}:
            continue
        if action == 'sleep' and urgent_act != 'sleep':
            continue
        if action == 'eat_stir_fry' and needs['hunger'] < meal_min and urgent_act != 'eat_stir_fry':
            continue
        if action == 'prepare_meal' and needs['hunger'] < meal_min - .02 and urgent_act != 'prepare_meal' and pending.get('action') != 'prepare_meal':
            continue
        if urgent_act and action != urgent_act and action == data['last_action']:
            continue
        if action == 'greet_visitor' and visitor is None:
            continue
        # Don't start a long non-urgent activity right before 23:00 bedtime.
        if (remaining_awake > 0 and action != urgent_act and action != 'greet_visitor'
                and spec.duration[0] > remaining_awake + 120):
            continue
        planned, requested_duration = _planned(plan, action, at)
        # Fish avoid strongly disliked non-essential projects/chores unless planned, committed, paused, or truly needed.
        if (p_bias <= -0.15 and planned == 0 and action not in commitments and action != urgent_act
                and action != gift and action != pending.get('action')
                and not (action == 'build_rocket' and data.get('paused'))
                and not (action == 'chop_wood' and routine['manor']['firewood'] == 0)
                and action in {'build_rocket', 'chop_wood', 'swing', 'use_phone', 'visit_public_place', 'plant_vegetables'}):
            continue
        need = needs.get(spec.need, 0)
        if action in {'eat_stir_fry', 'prepare_meal'}:
            meal_bonus = .18 if _mealtime(clock) else 0
            need = max(0, need - .18 + meal_bonus) * (1.25 if action == 'eat_stir_fry' else 1.15)
        if action == 'fishing' and not resident.available('prepare_meal', routine):
            need = max(need, needs['hunger'])
        preference = {'work': profile['diligence'], 'chore': profile['diligence'],
                      'leisure': profile['curiosity'], 'social': profile['sociability'],
                      'rest': 1 - profile['diligence']}.get(spec.category, .5)
        trait = preference * ({'read_book': 1, 'use_computer': .9, 'fishing': .86,
                               'use_phone': .65, 'write_notes': .85, 'stroll': .80}.get(action, .88))
        interest = pending.get('title', '') + ' ' + ' '.join(routine['interests'])
        if ('航天' in interest or '火箭' in interest) and spec.goal == 'rocket':
            trait = min(1, trait + .18)
        if ('自然' in interest or '植物' in interest) and action in {'stroll', 'observe_pond', 'feed_fish', 'fishing', 'tend_garden', 'plant_vegetables', *flowerpots.ACTIONS}:
            trait = min(1, trait + .12)
        trait = max(0, min(1, trait + p_bias))
        age = at - last if last is not None else 8 * HOUR
        pond_needs_feed = (action == 'feed_fish' and pond.can_harvest(routine)
                           and not pond.is_well_fed_today(routine.get('pond') or {}))
        event = (1 if action == 'greet_visitor' else .92 if gift == action else
                 .85 if action in commitments or action == pending.get('action') else
                 .78 if action == 'renovate_courtyard' else
                 (.74 if pond_needs_feed and (profile['diligence'] >= 0.55 or char.get('personality') in ('default', 'explorer')) else
                  .45 if pond_needs_feed else
                  .80 if action in flowerpots.ACTIONS and 7 <= clock < 21 else
                  .72 if action == 'wash_dishes' or action == 'collect_rocket' else
                  .55 if action == 'plant_vegetables' and routine['objects']['pantry']['meals'] <= 1 else
                  .34 if routine['placement_attention'] and action in {'rest', 'use_computer', 'tend_garden'} else 0))
        long_term = routine.get('goal') or {}
        advances_goal = 0.0
        if spec.goal == 'rocket':
            if rocket_care:
                advances_goal = .45 + .55 * profile['diligence']
            else:
                advances_goal = .18 * profile['diligence']
        elif spec.goal:
            advances_goal = .45 + .55 * profile['diligence']
        if long_term.get('status') == 'continuing' and long_term.get('action') == action:
            advances_goal = max(advances_goal, .65 + .35 * profile['diligence'])
        if action in active_aspiration_actions:
            advances_goal = max(advances_goal, .28 + .15 * max(0.0, p_bias))
        if action == 'build_rocket' and data['paused']:
            planned = max(planned, .95)
            advances_goal = 1
            event = max(event, .92)
        social_relief = SOCIAL_EFFECTS.get(action, 0)
        social_pull = needs['social'] * min(1, social_relief / .35) * (0.65 + 0.65 * profile['sociability']) if social_relief else 0
        attraction = {'plan': planned, 'need': min(1, need), 'personality': trait,
                      'goal': min(1, advances_goal), 'weather': int(action in OUTDOORS and data['weather'] == 'clear'),
                      'mood': needs['mood'] if spec.category in {'social', 'leisure'} else 1 - needs['mood'],
                      'novelty': min(1, age / (5 * HOUR)), 'social': min(1, social_pull),
                      'event': event}
        anchor = routine['manor']['at']
        target_anchor = (anchor if action == 'rest' and (data['weather'] != 'storm' or anchor in manor.INDOORS)
                         else manor.flower_target(routine, action, at) if action in flowerpots.ACTIONS
                         else spec.anchor)
        if action == 'renovate_courtyard' and (routine.get('renovation') or {}).get('autonomous'):
            target_anchor = 'renovation_spot'
        distance = 0 if anchor == target_anchor else manor.travel_seconds(anchor, target_anchor) if anchor in manor.YARD_MILEAGE else 60
        crossed = (anchor in manor.INDOORS) != (target_anchor in manor.INDOORS)
        switch_cost = (0 if action == data['last_action'] else (.45 if crossed else .15)) + min(.5, distance / 80)
        pullback = {'duration': min(1, spec.duration[1] / HOUR), 'exertion': min(1, spec.cost * (1 + needs['fatigue'])),
                    'distance': 0 if anchor == target_anchor else min(1, distance / 65),
                    'resource': float(action == 'prepare_meal' and routine['objects']['pantry']['meals'] <= 1
                                      and not routine['manor']['fish'] and not _crop_ready(routine, at)),
                    'repeat': max(0, 1 - age / (3 * HOUR)), 'switch': min(1, switch_cost),
                    'opportunity': min(1, max(needs['hunger'], needs['fatigue']) * (1 - min(1, need))
                                       + (.25 if data['weather'] == 'rain' and action in OUTDOORS else 0))}
        weighted_a = _contributions(attraction)
        weighted_p = _contributions(pullback)
        score = sum(weighted_a.values()) - sum(weighted_p.values())
        scores.append({'action': action, 'utility': round(score, 5), 'attraction': weighted_a, 'pullback': weighted_p,
                       'duration': requested_duration})
    scores.sort(key=lambda row: (-row['utility'], row['action']))
    rng = Random(f"{data['seed']}:{at:.3f}:{data['last_action']}")
    candidates = [row for row in scores[:3] if row['utility'] >= scores[0]['utility'] - .055] if scores else []
    internal_reason = ''
    if urgent_act:
        selected = next(row for row in scores if row['action'] == urgent_act)
        internal_reason = f'紧急生理需求优先（{urgent_act}）。'
    elif visitor and any(row['action'] == 'greet_visitor' for row in scores):
        selected = next(row for row in scores if row['action'] == 'greet_visitor')
        reason, internal_reason = _explain_choice('greet_visitor', selected, routine, visitor, gift, commitments, pending, data, at=at)
    elif candidates:
        selected = rng.choices(candidates, weights=[max(.05, .075 + row['utility'] - scores[0]['utility']) for row in candidates])[0]
        reason, internal_reason = _explain_choice(selected['action'], selected, routine, visitor, gift, commitments, pending, data, at=at)
    else:
        fb_seed = f"{data['seed']}:{int(at // 60)}"
        if available('sleep', routine, at, occupied) and remaining_awake <= 15 * 60:
            fb_text, fb_internal = expression.fallback_thought('pre_sleep', action='sleep', char=char, seed=fb_seed)
            data['last_internal_reason'] = fb_internal
            return 'sleep', fb_text, max(20 * 60, wake_at(at) - at)
        fallback_pool = [
            (personalities.activity_bias(char, act, sp, routine=routine, window=cur_window)[0] <= -0.15,
             data['cooldowns'].get(act, -1), act)
            for act, sp in MANOR_ACTIVITIES.items()
            if act not in {'sleep', 'eat_stir_fry', 'prepare_meal', 'greet_visitor', data['last_action']}
            and available(act, routine, at, occupied)
            and (remaining_awake <= 0 or sp.duration[0] <= remaining_awake + 120)
        ]
        if fallback_pool:
            fallback_pool.sort()
            pick = fallback_pool[0][2]
            sp = MANOR_ACTIVITIES[pick]
            dur = sp.duration[0]
            if remaining_awake > 0:
                dur = min(dur, max(60, int(remaining_awake)))
            fb_text, fb_internal = expression.fallback_thought('gap_action', action=pick, char=char, seed=fb_seed)
            data['last_internal_reason'] = fb_internal
            return pick, fb_text, dur
        if available('rest', routine, at, occupied):
            dur = MANOR_ACTIVITIES['rest'].duration[0]
            if remaining_awake > 0:
                dur = min(dur, max(60, int(remaining_awake)))
            fb_text, fb_internal = expression.fallback_thought('rest', action='rest', char=char, seed=fb_seed)
            data['last_internal_reason'] = fb_internal
            return 'rest', fb_text, dur
        fb_text, fb_internal = expression.fallback_thought('none', char=char, seed=fb_seed)
        data['last_internal_reason'] = fb_internal
        return None, fb_text, 0
    action = selected['action']
    spec = MANOR_ACTIVITIES[action]
    duration = selected['duration'] or rng.randint(*spec.duration)
    if action == 'sleep':
        # Ensure today's evening reflection has run before overnight sleep begins.
        if clock >= 21.5:
            reflect_on_day(routine, at)
        duration = max(20 * 60, wake_at(at) - at) if clock < 7 or clock >= 23 or remaining_awake <= 15 * 60 else 35 * 60
    elif remaining_awake > 0 and action not in {'launch_rocket', 'collect_rocket'}:
        if duration > remaining_awake - 60 and remaining_awake > spec.duration[0] + 60:
            duration = max(spec.duration[0], int(remaining_awake - 60))
    data['last_internal_reason'] = internal_reason
    data['choices'] = (data['choices'] + [{'at': at, 'selected': action, 'reason': reason,
                       'internal_reason': internal_reason,
                       'urgent': bool(urgent_act), 'candidates': scores}])[-6:]
    return action, reason, duration


def _contributions(components):
    total = sum(WEIGHTS[key] for key in components)
    return {key: round(max(0, min(1, value)) * WEIGHTS[key] / total, 5)
            for key, value in components.items()}


def settle(routine, activity):
    data = routine['autonomy']
    action = activity['action']
    spec = MANOR_ACTIVITIES.get(action)
    at = activity['leave_at']
    needs = routine['needs']
    if activity.get('blocked_reason'):
        data['cooldowns'][action] = at
        needs['mood'] = max(.15, round(needs['mood'] - .06, 5))
        request_event(routine, 'activity_failed', at, activity['id'], action=action,
                      reason=activity['blocked_reason'])
        record_memory(
            routine, kind='episode', at=at, importance=5,
            summary=f"想做「{LABELS.get(action, action)}」但受阻了：{activity['blocked_reason']}",
            tags=[action, 'blocked'], fact_ids=['life-' + activity['id']], valence=-0.25,
            dedupe_key='act-' + activity['id'],
        )
        return
    data['last_action'] = action
    data['cooldowns'][action] = at
    if spec and spec.effect and action in {'sleep', 'rest', 'stroll', 'observe_pond', 'swing', 'fishing', 'write_notes', 'greet_visitor'}:
        needs[spec.need] = max(0, needs[spec.need] - spec.effect)
    if action in SOCIAL_EFFECTS and action != 'greet_visitor':
        needs['social'] = max(0, round(needs['social'] - SOCIAL_EFFECTS[action], 5))
    mood_delta = MOOD_EFFECTS.get(action, 0)
    if action == 'fishing' and activity.get('outcome') == 'empty':
        mood_delta = -.02
    plan = data['plans'].get(resident.game_day(activity['start_at']))
    if plan and any(e['action'] == action for e in plan['entries']):
        plan['completed'].setdefault(action, 'life-' + activity['id'])
        mood_delta += .03
    if mood_delta > 0:
        mood_delta *= max(.15, 1 - max(0, needs['mood'] - .55) / .45)
    if mood_delta:
        needs['mood'] = round(max(.15, min(1, needs['mood'] + mood_delta)), 5)
    for e in data['events']:
        if e['id'] == activity.get('related_event') and e['status'] == 'serving':
            e.update(status='completed', resolved_at=at)

    # Clear satisfied carryover intentions once actually completed.
    if data.get('carryover_intentions'):
        data['carryover_intentions'] = [c for c in data['carryover_intentions'] if c.get('action') != action]

    # Record meaningful completed episodes (skip routine sleep/toilet/wash_dishes noise).
    if action in {'build_rocket', 'launch_rocket', 'collect_rocket', 'build_garden', 'renovate_courtyard',
                  'greet_visitor', 'visit_public_place', 'fishing', 'use_computer', 'read_book', 'write_notes'}:
        importance = (8 if action in {'launch_rocket', 'collect_rocket', 'build_garden', 'greet_visitor', 'visit_public_place'}
                      else 7 if action in {'build_rocket', 'renovate_courtyard'}
                      else 5)
        summary_text = (activity.get('summary') or f"完成了{LABELS.get(action, action)}。").strip()
        record_memory(
            routine, kind='milestone' if importance >= 7 else 'episode', at=at,
            importance=importance, summary=summary_text,
            tags=[action, spec.category if spec else 'life'],
            fact_ids=['life-' + activity['id']],
            valence=0.30 if mood_delta >= 0 else -0.10,
            dedupe_key='act-' + activity['id'],
        )

    prev_rocket = next((g.get('world_status') for g in data.get('long_term_goals', []) if g['id'] == 'rocket'), None)
    sync_goals(routine, at)
    curr_rocket = routine['manor']['rocket']['status']
    if prev_rocket and curr_rocket != prev_rocket and curr_rocket in ('ready', 'launched', 'displayed'):
        request_event(routine, 'goal_changed', at, 'goal-rocket-' + curr_rocket, goal_id='rocket',
                      status=curr_rocket, reason=f'火箭目标推进到了 {curr_rocket} 阶段。')
    if action == 'sleep' and activity.get('overnight'):
        plan_for(routine, at)
    source = activity.get('source')
    # Learning follows a real reading and its actually completed follow-up activity.
    interests = {'fishing': '垂钓', 'prepare_meal': '烹饪', 'tend_garden': '园艺', 'rest': '作息'}
    if source and action in interests and interests[action] not in routine['interests']:
        interest = interests[action]
        routine['interests'].append(interest)
        data.setdefault('interest_origins', {})[interest] = {'reading_id': source['id'], 'activity_id': activity['id']}


def settle_partial(routine, activity, worked_seconds):
    """Apply proportional need relief when a non-resumable activity is interrupted mid-way."""
    data = routine['autonomy']
    action = activity['action']
    spec = MANOR_ACTIVITIES.get(action)
    planned = activity.get('autonomous_duration') or 0
    if not spec or planned <= 0 or worked_seconds <= 0:
        return 0
    ratio = round(min(1, worked_seconds / planned), 3)
    needs = routine['needs']
    if spec.need and spec.effect:
        needs[spec.need] = max(0, round(needs[spec.need] - spec.effect * ratio, 5))
    if action in SOCIAL_EFFECTS:
        needs['social'] = max(0, round(needs['social'] - SOCIAL_EFFECTS[action] * ratio, 5))
    needs['mood'] = max(.15, round(needs['mood'] - .03, 5))
    data['cooldowns'][action] = activity.get('interrupted_at', activity['start_at'])
    return ratio


def record_daily_log(routine, event):
    """Keep a compact 30-day factual activity log for multi-day planning and dialogue."""
    data = routine.get('autonomy')
    if data is None:
        return
    logs = data.setdefault('daily_logs', {})
    day = resident.game_day(event['occurred_at'])
    entry = {
        'id': event['event_id'],
        'action': event['action'],
        'start_at': event.get('start_at'),
        'finished_at': event.get('finished_at', event['occurred_at']),
        'status': event['status'],
        'reason': event.get('reason', ''),
        'summary': event.get('summary', ''),
        'interrupted': event['status'] in {'interrupted', 'paused', 'cancelled'},
        'interruption_reason': event.get('interruption_reason'),
        'goal_progress': event.get('goal_progress'),
        'related_event': event.get('related_event'),
        'weather': event.get('weather_at_end', event.get('weather_at_start')),
    }
    bucket = logs.setdefault(day, [])
    if not any(item['id'] == entry['id'] for item in bucket):
        bucket.append(entry)
    while len(logs) > 30:
        del logs[min(logs)]


# ---------------- Evening Reflection & Gradual Identity Evolution ----------------

def reflect_on_day(routine, at, *, llm_result=None):
    """Reflect on today's actual experiences: extract memories, evolve learned identity, carry intentions."""
    data = routine.get('autonomy')
    if not data:
        return None
    day = resident.game_day(at)
    plan = data.get('plans', {}).get(day)
    if not plan:
        return None

    today_records = [
        r for r in (data.get('daily_logs', {}).get(day) or [])
        if r.get('status') in ('completed', 'interrupted', 'paused', 'blocked', 'failed')
    ]
    if not today_records:
        today_records = [
            {
                'id': r.get('event_id', 'life-' + str(r.get('id', ''))),
                'action': r.get('action'),
                'start_at': r.get('start_at', r.get('occurred_at')),
                'finished_at': r.get('occurred_at'),
                'status': r.get('status'),
                'summary': r.get('summary', ''),
                'interrupted': r.get('status') in {'interrupted', 'paused'},
            }
            for r in routine.get('history', [])
            if resident.game_day(r.get('occurred_at', 0)) == day
        ]
    completed = [r for r in today_records if r.get('status') == 'completed']
    if not completed and llm_result is None:
        return None

    char = _character_of(routine)
    ident = char['identity']
    learned = ident['learned']
    prefs = learned['preferences']['action_affinity']
    already_evolved = plan.get('reflection_evolved_day') == day

    # 1. Gradual learned identity evolution — runs at most ONCE per game day, NEVER touches innate!
    goal_updates = []
    if not already_evolved and completed:
        action_counts = {}
        tracker = data.setdefault('habit_tracker', {})
        for rec in completed:
            act = rec.get('action')
            if not act:
                continue
            action_counts[act] = action_counts.get(act, 0) + 1
            if act not in ('sleep', 'toilet', 'eat_stir_fry', 'wash_dishes'):
                win = window_for_clock(hour(rec.get('start_at') or rec.get('finished_at') or at))
                slot_key = f"{act}@{win}"
                bucket = tracker.setdefault(slot_key, {'action': act, 'window': win, 'count': 0, 'days': []})
                bucket['count'] += 1
                if day not in bucket['days']:
                    bucket['days'].append(day)
                    bucket['days'] = bucket['days'][-14:]

        # Gradually nudge learned action affinities (bounded [-0.25, +0.25], max +0.03 per day).
        for act, cnt in action_counts.items():
            if act in ('sleep', 'toilet', 'eat_stir_fry', 'wash_dishes', 'prepare_meal'):
                continue
            cur = float(prefs.get(act, 0.0))
            step = min(0.035, 0.018 * cnt)
            prefs[act] = round(max(-0.25, min(0.25, cur + step)), 3)

        for rec in today_records:
            if rec.get('status') in ('blocked', 'failed'):
                act = rec.get('action')
                if act:
                    cur = float(prefs.get(act, 0.0))
                    prefs[act] = round(max(-0.25, min(0.25, cur - 0.025)), 3)

        # Promote consistent multi-day routines into learned habits.
        habits = learned.setdefault('habits', [])
        for slot in tracker.values():
            if slot['count'] >= 2 and len(slot['days']) >= 2:
                act, win = slot['action'], slot['window']
                existing_h = next((h for h in habits if h['action'] == act and h['window'] == win), None)
                label = f"{WINDOW_LABELS.get(win, '平时')}常会{LABELS.get(act, act)}"
                if existing_h is None:
                    habits.append({'action': act, 'window': win, 'count': slot['count'],
                                   'days': len(slot['days']), 'label': label})
                else:
                    existing_h.update(count=slot['count'], days=len(slot['days']), label=label)
        habits.sort(key=lambda h: (-h['days'], -h['count']))
        learned['habits'] = habits[:6]

        # Form concrete learned traits only after multi-day evidence (>= 2 days and >= 2 total sessions).
        traits = learned.setdefault('traits', [])
        by_action_days = {}
        for d_key, recs in (data.get('daily_logs') or {}).items():
            for r in recs:
                if r.get('status') == 'completed':
                    act = r.get('action')
                    if act in LEARNED_TRAIT_TEMPLATES:
                        info = by_action_days.setdefault(act, {'days': set(), 'ids': [], 'count': 0})
                        info['days'].add(d_key)
                        info['count'] += 1
                        if r.get('id'):
                            info['ids'].append(r['id'])
        for act, info in by_action_days.items():
            if len(info['days']) >= 2 and info['count'] >= 2:
                theme, trait_text = LEARNED_TRAIT_TEMPLATES[act]
                existing_t = next((t for t in traits if t.get('theme') == theme), None)
                if existing_t is None:
                    traits.append({
                        'id': 'tr-' + theme,
                        'theme': theme,
                        'text': trait_text,
                        'evidence_ids': info['ids'][-4:],
                        'formed_day': day,
                        'strength': round(min(1.0, 0.35 + 0.15 * len(info['days'])), 2),
                    })
                    # Gradually add matching interest if not already present.
                    mapped_interest = personalities.ACTION_INTEREST_MAP.get(act)
                    if mapped_interest and mapped_interest not in routine['interests'] and len(routine['interests']) < 8:
                        routine['interests'].append(mapped_interest)
                else:
                    existing_t['strength'] = round(min(1.0, 0.35 + 0.15 * len(info['days'])), 2)
                    existing_t['evidence_ids'] = info['ids'][-4:]
        learned['traits'] = traits[-6:]

        # Evaluate progress toward personal aspirations based on real completed actions today.
        completed_actions = set(action_counts.keys())
        for asp in ident.get('aspirations') or []:
            if asp.get('status') != 'active':
                continue
            matched = [a for a in (asp.get('related_actions') or []) if a in completed_actions]
            if matched and asp.get('last_progress_day') != day:
                asp['progress'] = int(asp.get('progress', 0)) + 1
                asp['last_progress_day'] = day
                note_text = f"{day} 完成了{'、'.join(LABELS.get(a, a) for a in matched[:2])}，离「{asp['title']}」又近了一步。"
                asp.setdefault('notes', []).append(note_text)
                asp['notes'] = asp['notes'][-6:]
                if asp['progress'] >= int(asp.get('target', 4)):
                    asp['status'] = 'completed'
                goal_updates.append({'id': asp['id'], 'title': asp['title'], 'progress': asp['progress'],
                                     'target': asp.get('target', 4), 'status': asp['status']})

        # Carry unfinished intentions into future days (age previous ones and drop stale > 2 days).
        aged = []
        for item in data.get('carryover_intentions') or []:
            if item.get('action') in completed_actions:
                continue
            next_days = int(item.get('days_carried', 0)) + (1 if item.get('from_day') != day else 0)
            if next_days <= 2:
                aged.append({**item, 'days_carried': next_days})
        data['carryover_intentions'] = aged
        unfinished = [
            e['action'] for e in plan.get('entries', [])
            if e['action'] not in plan.get('completed', {}) and e['action'] not in completed_actions
        ]
        if data.get('paused') and data['paused']['action'] not in unfinished:
            unfinished.insert(0, data['paused']['action'])
        if unfinished:
            _remember_carryover(data, unfinished[:3], day, '今天没来得及做完，记到明天继续看看')

        plan['reflection_evolved_day'] = day
        sync_goals(routine, at)

    # 2. Compose or apply reflection summary + extract reflection memory into memory_stream.
    completed_ids = [r['id'] for r in completed if r.get('id')]
    if llm_result is not None:
        fact_ids = llm_result['fact_ids']
        reflection_text = llm_result['reflection']
        source = 'llm'
        # Optional validated LLM enrichments: extra key memories, carryover, emerging interest.
        for extra_mem in llm_result.get('key_memories') or []:
            record_memory(
                routine, kind='reflection', at=at, importance=8, summary=extra_mem,
                tags=['reflection', day], fact_ids=fact_ids, valence=0.2,
                dedupe_key=f"ref-extra-{day}-{extra_mem[:20]}",
            )
        if llm_result.get('carryover'):
            _remember_carryover(data, llm_result['carryover'], day, '睡前复盘决定带到明天继续')
        emerging = llm_result.get('emerging_interest')
        if emerging and emerging not in routine['interests'] and len(routine['interests']) < 8:
            routine['interests'].append(emerging)
        goal_assessment = llm_result.get('goal_assessment')
    else:
        meaningful = [r for r in completed if r.get('action') not in ('sleep', 'toilet', 'wash_dishes')] or completed
        picks = meaningful[-3:]
        fact_ids = [r['id'] for r in picks if r.get('id')][:4]
        done_labels = list(dict.fromkeys(expression.SHORT_PHRASES.get(r['action'], LABELS.get(r['action'], r['action'])) for r in picks))
        parts = [f"今天做了{'、'.join(done_labels)}"]
        if goal_updates:
            g_title = expression.present_goal_title(goal_updates[0])
            parts.append(f"离「{g_title}」又近了一点")
        carry_labels = [expression.SHORT_PHRASES.get(c['action'], LABELS.get(c['action'], c['action'])) for c in (data.get('carryover_intentions') or [])[:2]]
        if carry_labels:
            parts.append(f"没顾上的{'、'.join(carry_labels)}留到明天再看")
        reflection_text = '，'.join(parts) + '。'
        source = 'local'
        goal_assessment = (
            f"「{expression.present_goal_title(goal_updates[0])}」已经走到 {goal_updates[0]['progress']}/{goal_updates[0]['target']} 了"
            if goal_updates else None
        )

    reflection_obj = {
        'reflection': reflection_text,
        'fact_ids': fact_ids or completed_ids[-2:],
        'source': source,
        'at': at,
        'goal_updates': goal_updates or (plan.get('reflection') or {}).get('goal_updates', []),
        'carryover': [c['action'] for c in (data.get('carryover_intentions') or [])[:3]],
    }
    if goal_assessment:
        reflection_obj['goal_assessment'] = goal_assessment
    plan['reflection'] = reflection_obj

    record_memory(
        routine, kind='reflection', at=at, importance=8,
        summary=reflection_text,
        tags=['reflection', day, *[r['action'] for r in completed[-3:] if r.get('action')]],
        fact_ids=reflection_obj['fact_ids'],
        valence=0.25 if routine['needs'].get('mood', 0.6) >= 0.5 else -0.05,
        dedupe_key=f"day-reflection-{day}-{source}",
    )
    return reflection_obj


def public_view(routine, at):
    """Compact autonomy summary for /api/world polling; full diagnostics stay on /api/test/autonomy."""
    data = routine.get('autonomy')
    if not data:
        return None
    day = resident.game_day(at)
    plan = data.get('plans', {}).get(day)
    char = data.get('character')
    today_plan = None
    if plan:
        last_replan = plan.get('last_replan')
        if isinstance(last_replan, dict):
            last_replan = {
                **last_replan,
                'reason': expression.sanitize_player_text(last_replan.get('reason', ''), char=char, seed=day),
            }
        today_plan = {
            'day': plan['day'],
            'primary': plan['primary'],
            'secondary': plan['secondary'],
            'reason': expression.sanitize_player_text(plan.get('reason', ''), char=char, seed=day),
            'source': plan['source'],
            'revision': plan['revision'],
            'last_replan': last_replan,
            'entries': [{'action': e['action'], 'label': expression.SHORT_PHRASES.get(e['action'], LABELS.get(e['action'], e['action'])),
                         'window': e['window'], 'priority': e['priority']}
                        for e in plan.get('entries', [])],
            'completed': list(plan.get('completed', {}).keys()),
            'reflection': plan.get('reflection'),
        }
    active_events = [
        {'id': e['id'], 'kind': e['kind'], 'status': e['status'],
         'reason': expression.sanitize_player_text(e.get('reason', ''), char=char, seed=e['id'])}
        for e in data.get('events', []) if e['status'] in {'pending', 'accepted', 'serving'}
    ]
    paused = data.get('paused')
    if isinstance(paused, dict):
        paused = {**paused, 'label': expression.activity_label(paused.get('action', ''))}
    return {
        'version': data.get('version', 1),
        'weather': data.get('weather', 'clear'),
        'clock_offset': data.get('clock_offset', 0),
        'today_plan': today_plan,
        'goals': goals(routine),
        'paused': paused,
        'active_events': active_events,
        'carryover_intentions': [
            {'action': c['action'], 'label': expression.SHORT_PHRASES.get(c['action'], LABELS.get(c['action'], c['action'])),
             'reason': expression.sanitize_player_text(c.get('reason', ''), action=c.get('action', ''), char=char, seed=day)}
            for c in (data.get('carryover_intentions') or [])[:4]
        ],
        'recent_memories': retrieve_memories(routine, at, limit=4),
        'identity': personalities.identity_summary(char) if isinstance(char, dict) else None,
    }


def review_due(routine, at):
    data = routine.get('autonomy')
    if not data:
        return
    plan = data['plans'].get(resident.game_day(at))
    if plan and hour(at) >= 22:
        if plan.get('reflection_evolved_day') != plan['day']:
            reflect_on_day(routine, at)
        if plan.get('review_at') is None and (plan.get('reflection') or {}).get('source') != 'llm':
            plan['review_at'] = at


def context(routine, plan, at, request):
    data = routine['autonomy']
    char = _character_of(routine)
    char_name = char.get('name', '小深')
    facts = [{'id': record['event_id'], 'action': record['action'], 'status': record['status'],
              'at': record['occurred_at'], 'summary': _localize_summary(record.get('summary', ''), char_name)}
             for record in routine['history'][-30:] if record['occurred_at'] <= at]
    active = routine['activity']
    previous_day = (local(at).date() - timedelta(days=1)).isoformat()
    yesterday = data['plans'].get(previous_day, {})
    yesterday_facts = data.get('daily_logs', {}).get(previous_day, [])[-15:]
    persona = persona_context({'character': char}, routine, at, purpose=request['kind'], memory_limit=6)
    return {
        'mode': request['kind'], 'time': local(at).isoformat(), 'hour': hour(at),
        'remaining_awake_hours': max(0, 23 - hour(at)),
        'character': char.get('name', '小深'),
        'persona': persona,
        'profile': data['profile'], 'interests': routine['interests'],
        'long_term_goals': goals(routine),
        'needs': routine['needs'], 'weather': data['weather'], 'stock': routine['objects'],
        'agreements': routine['commitments'], 'events': data['events'][-12:], 'facts': facts,
        'memories': persona['relevant_memories'],
        'readings': [{'id': m['id'], 'title': m['title']} for m in routine['memories'][-5:]],
        'carryover_intentions': persona['carryover_intentions'],
        'yesterday': {**{k: yesterday[k] for k in ('primary', 'entries', 'completed', 'reflection') if k in yesterday},
                      'facts': yesterday_facts},
        'unfinished': data['paused'], 'active': None if not active or active['status'] in TERMINAL else {
            'action': active['action'], 'status': active['status'],
            'progress': active.get('phase_cursor', 0), 'remaining_seconds': max(0, active['leave_at'] - at)},
        'previous_plan': {**request.get('previous_plan', {k: plan[k] for k in ('primary', 'secondary', 'entries')}),
                          'completed': plan['completed']},
        'original_plan': plan.get('original'), 'remaining_intentions': plan['entries'],
        'event': request.get('event'),
        'actions': {key: {'category': spec.category, 'anchor': spec.anchor, 'duration': spec.duration,
                          'available_now': available(key, routine, at)}
                    for key, spec in (MANOR_ACTIVITIES if routine['manor'].get('flowerpots') else REGISTRY).items()
                    if key != 'greet_visitor' or available(key, routine, at)},
    }


def validate(raw, inputs):
    def wording(value, size):
        if not isinstance(value, str) or not 1 <= len(value.strip()) <= size:
            raise ValueError('规划文本字段缺失或长度无效。')
        return value.strip()

    if not isinstance(raw, dict):
        raise ValueError('规划必须是 JSON 对象。')
    if inputs['mode'] == 'review':
        ids = raw.get('fact_ids')
        known = {fact['id'] for fact in inputs['facts'] if fact['status'] == 'completed'}
        for mem in inputs.get('memories') or []:
            for fid in mem.get('fact_ids') or []:
                if isinstance(fid, str) and fid.startswith('life-'):
                    known.add(fid)
        if not isinstance(ids, list) or not ids or any(not isinstance(i, str) or i not in known for i in ids):
            raise ValueError('生活回顾必须引用已完成的活动。')
        clean_ids = list(dict.fromkeys(ids))[:6]
        out = {'reflection': wording(raw.get('reflection'), 320), 'fact_ids': clean_ids}
        # Optional grounded enrichments from LLM evening reflection.
        key_mems = raw.get('key_memories')
        if isinstance(key_mems, list):
            clean_mems = [m.strip()[:160] for m in key_mems if isinstance(m, str) and m.strip()][:2]
            if clean_mems:
                out['key_memories'] = clean_mems
        goal_assess = raw.get('goal_assessment')
        if isinstance(goal_assess, str) and 1 <= len(goal_assess.strip()) <= 160:
            out['goal_assessment'] = goal_assess.strip()
        carry = raw.get('carryover')
        if isinstance(carry, list):
            known_actions = set((inputs.get('actions') or {}).keys())
            completed_actions = set((inputs.get('previous_plan') or {}).get('completed', {}).keys())
            clean_carry = [a for a in carry if isinstance(a, str) and a in known_actions and a not in completed_actions][:3]
            if clean_carry:
                out['carryover'] = clean_carry
        emerging = raw.get('emerging_interest')
        if isinstance(emerging, str) and 1 <= len(emerging.strip()) <= 12:
            out['emerging_interest'] = emerging.strip()
        return out
    entries = raw.get('entries')
    if not isinstance(entries, list) or not 1 <= len(entries) <= 7:
        raise ValueError('规划需要 1 至 7 个可执行意图。')
    items = []
    seen = set()
    for entry in entries:
        if not isinstance(entry, dict):
            raise ValueError('规划条目无效。')
        action, window, priority, duration = (entry.get(k) for k in ('action', 'window', 'priority', 'duration_seconds'))
        if (not isinstance(action, str) or action not in inputs['actions'] or action in seen
                or not isinstance(window, str) or window not in DAY_WINDOWS
                or type(priority) not in (int, float) or not 0 <= priority <= 1 or type(duration) is not int
                or not MANOR_ACTIVITIES[action].duration[0] <= duration <= MANOR_ACTIVITIES[action].duration[1]):
            raise ValueError('规划含未知活动、时间窗或超范围参数。')
        seen.add(action)
        if action not in inputs['previous_plan']['completed'] and DAY_WINDOWS[window][1] > inputs['hour']:
            items.append(_plan_entry(action, window, priority, duration))
    if not items:
        raise ValueError('规划没有剩余的可执行意图。')
    return {'primary': wording(raw.get('primary'), 100), 'secondary': wording(raw.get('secondary'), 100),
            'reason': wording(raw.get('reason'), 200), 'entries': items}
