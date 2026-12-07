"""I2's needs, persistent object chains and remembered intentions, hosted by the server.

Presentation and routes stay in the main project's catalog. This module never
performs IO or invents a completed event while choosing the next activity.
"""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from urllib.parse import urlsplit

from . import insight, manor, pond

VERSION = 5
RATES = {'hunger': 1 / 360, 'fatigue': 1 / 600, 'curiosity': 1 / 420}
GARDEN_ANCHOR = 'garden_corner'
MANOR_TIMEZONE = timezone(timedelta(hours=8))
GOAL_TITLES = {
    'fishing': '找机会再去池边试试',
    'prepare_meal': '想再试一次上次的做饭法子',
    'tend_garden': '常去看看盆栽角的新变化',
    'rest': '记得给自己留点发呆的时间',
}

# Anchored placement: no free coordinates, only these fixed spots in the manor.
ANCHOR_LABELS = {
    'window_sill': '窗台', 'porch': '门廊', 'dining_table': '餐桌',
    'desk_side': '书桌一角', 'garden_corner': '盆栽角', 'dock_side': '池边',
}
ROOM_ANCHORS = {'window_sill', 'dining_table', 'desk_side'}

# Each placeable kind exists at most once; re-placing it moves the same object.
PLACEMENT_KINDS = {
    'wind_chime': {'label': '一串贝壳风铃', 'anchors': ['porch', 'window_sill'], 'preferred': 'porch'},
    'table_lamp': {'label': '一盏黄光小台灯',
                   'anchors': ['desk_side', 'dining_table', 'window_sill'], 'preferred': 'desk_side'},
    'flower_pot': {'label': '一小盆雏菊', 'anchors': ['window_sill', 'garden_corner', 'porch', 'dock_side'],
                   'preferred': 'window_sill'},
    'picture_frame': {'label': '一个木质相框', 'anchors': ['desk_side', 'window_sill'],
                      'preferred': 'desk_side'},
}

# Which anchors she naturally surveys while doing each ordinary activity.
NOTICE_ZONES = {
    'rest': ('porch', 'garden_corner', 'dock_side'),
    'use_computer': ('window_sill', 'dining_table', 'desk_side'),
    'eat_stir_fry': ('dining_table', 'window_sill'),
    'eat_stew': ('dining_table', 'window_sill'),
    'eat_rice': ('dining_table', 'window_sill'),
    'prepare_meal': ('dining_table', 'window_sill'),
    'wash_dishes': ('dining_table', 'window_sill'),
    'fishing': ('dock_side',),
    'feed_fish': ('dock_side',),
    'observe_pond': ('dock_side',),
    'tend_garden': ('garden_corner', 'porch', 'dock_side'),
    'build_garden': ('garden_corner', 'porch'),
}


def _plant_seeds(life, now):
    if not life['venues']:
        return False
    venue = life['venues'][0]
    venue['seeds'] = venue.get('seeds', 0) + 1
    venue['seeded_at'] = now
    return True


# Gifts enter her life stream: she later uses, collects or shelves each one.
GIFT_KINDS = {
    'tea_set': {
        'label': '一套粗陶茶具', 'use_action': 'rest',
        'use_ready': lambda life: life['needs']['fatigue'] >= .3,
        'keep_ready': lambda life: life['needs']['fatigue'] >= .15,
        'use_reason': '收到这套粗陶茶具，正好泡壶茶慢慢喝。',
        'unbox_reason': '收到一套茶具，拿到院子里拆开看看。',
        'use_summary': '小深用朋友送的茶具泡了一壶茶，坐在院子里慢慢喝完。',
        'use_at': '院子里的茶歇处', 'use_effect': None,
        'collect_summary': '小深把茶具好好收进了碗柜，想用时再取出来。', 'collect_at': '碗柜',
        'shelve_summary': '小深看了看这套茶具，眼下用不上，先搁在了置物架上。', 'shelve_at': '置物架',
    },
    'story_book': {
        'label': '一本短篇故事集', 'use_action': 'use_computer',
        'use_ready': lambda life: life['needs']['curiosity'] >= .5,
        'keep_ready': lambda life: life['needs']['curiosity'] >= .25,
        'use_reason': '收到这本故事集，想去桌前翻一翻。',
        'unbox_reason': '收到一本故事集，先拿到院子里拆开瞧瞧。',
        'use_summary': '小深坐在桌前把朋友送的故事集翻完，抄下了一段喜欢的话。',
        'use_at': '书桌上', 'use_effect': None,
        'collect_summary': '小深把故事集和自己的本子放在一起收好了。', 'collect_at': '书架',
        'shelve_summary': '小深翻了翻故事集，暂时静不下心读，先搁在了置物架上。', 'shelve_at': '置物架',
    },
    'flower_seeds': {
        'label': '一包花种', 'use_action': 'tend_garden',
        'use_ready': lambda life: True,
        'keep_ready': lambda life: bool(life['venues']),
        'use_reason': '收到这包花种，这就去盆栽角撒进土里。',
        'unbox_reason': '收到一包花种，先拿到院子里看看。',
        'use_summary': '小深把朋友送的花种撒进了盆栽角的土里。',
        'use_at': '盆栽角', 'use_effect': _plant_seeds,
        'collect_summary': '小深把花种收在抽屉里，等盆栽角弄好就种上。', 'collect_at': '抽屉',
        'shelve_summary': '小深看了看这包花种，院子还没有栽它们的地方，先搁在置物架上。', 'shelve_at': '置物架',
    },
}


def gift_catalog():
    return {kind: spec['label'] for kind, spec in GIFT_KINDS.items()}


def placement_catalog():
    return {
        'anchors': dict(ANCHOR_LABELS),
        'kinds': {kind: {'label': spec['label'], 'anchors': list(spec['anchors']),
                         'preferred': spec['preferred']}
                  for kind, spec in PLACEMENT_KINDS.items()},
    }


def initialize(life, now):
    defaults = {
        'schema_version': VERSION, 'needs': {'hunger': .45, 'fatigue': .12, 'curiosity': .9},
        'needs_at': now, 'objects': {
            'fish': {'state': 'none'}, 'meal': {'state': 'ready', 'kind': 'home_meal'},
            'dish': {'state': 'clean', 'at': 'cupboard'}, 'pantry': {'meals': 3}},
        'wash_defer': 0, 'interests': ['自然', '生活'], 'memories': [], 'insights_used': [], 'insight_pending': None,
        'construction': None, 'venues': [], 'reading': {}, 'next_read_at': now,
        'last_build_at': 0, 'last_visit_at': 0, 'commitments': [],
        'gifts_pending': [], 'inventory': {}, 'placement_attention': [], 'goal': None,
    }
    for key, value in defaults.items():
        life.setdefault(key, deepcopy(value))
    for key, value in defaults['needs'].items():
        life['needs'].setdefault(key, value)
    for key, value in defaults['objects'].items():
        life['objects'].setdefault(key, deepcopy(value))
    manor.initialize(life, now)
    pond.initialize(life, now)
    life['schema_version'] = VERSION
    return life


def advance_needs(life, now):
    elapsed = max(0, now - life['needs_at'])
    if not elapsed:
        return
    for key, rate in RATES.items():
        life['needs'][key] = min(1, life['needs'][key] + elapsed * rate)
    life['needs_at'] = now
    for venue in life['venues']:
        if venue['state'] == 'watered' and now >= venue['ready_at']:
            venue['state'] = 'growing'


def available(action, life):
    objects = life['objects']
    if action.startswith('eat_'):
        return objects['meal']['state'] == 'ready'
    if action == 'prepare_meal':
        return (objects['fish']['state'] == 'kept' or objects['pantry']['meals'] > 0
                or bool(life.get('manor', {}).get('fish')))
    if action == 'wash_dishes':
        return objects['dish']['state'] in {'dirty', 'soaking'}
    if action == 'build_garden':
        return not life['venues']
    if action == 'tend_garden':
        return bool(life['venues'])
    return True


def choose(life, now):
    """Return an intention and its reason; effects are applied only after execution."""
    needs, objects = life['needs'], life['objects']
    if needs['fatigue'] >= .8:
        return 'rest', '有点累了，去院子里歇一会儿。'
    if not life['computer_sessions'] and needs['curiosity'] >= .8:
        return 'use_computer', '先去电脑前看看外面有什么新鲜事。'
    if objects['dish']['state'] in {'dirty', 'soaking'}:
        if life['wash_defer'] >= 2 or now - objects['dish'].get('dirty_at', now) >= 240:
            return 'wash_dishes', '用过的碗还放着，顺手洗干净吧。'
        life['wash_defer'] += 1
    if needs['hunger'] >= .45:
        if objects['meal']['state'] == 'ready':
            return 'eat_stir_fry', '饭还热着，先坐下来吃饭。'
        if available('prepare_meal', life):
            return 'prepare_meal', '有点饿了，去厨房做点热饭吃。'
        return 'fishing', '家里没菜了，去池塘边碰碰运气。'
    if life.get('gifts_pending'):
        entry = life['gifts_pending'][0]
        spec = GIFT_KINDS[entry['kind']]
        if available(spec['use_action'], life) and spec['use_ready'](life):
            return spec['use_action'], spec['use_reason']
        return 'rest', spec['unbox_reason']
    if life.get('placement_attention'):
        anchor = life['placement_attention'][0].get('anchor')
        if anchor in ROOM_ANCHORS:
            return 'use_computer', '屋里添了新东西，去桌边瞧瞧摆得顺不顺眼。'
        if available('tend_garden', life):
            return 'tend_garden', '去盆栽角转转，顺便看看院里新添的物件。'
        return 'rest', '院子里新添了东西，出去转一圈瞧瞧。'
    pending = life['insight_pending']
    if pending and available(pending['action'], life):
        return pending['action'], _insight_reason(pending)
    if life['commitments']:
        return life['commitments'][0]['action'], life['commitments'][0]['reason']
    if life['construction'] and life['construction']['status'] == 'building':
        return 'build_garden', '把上次没弄完的盆栽角接着收拾好。'
    if (not life['venues'] and not life['construction'] and life['fishing_sessions']
            and life['meals_eaten'] and now - life['last_build_at'] >= 120):
        return 'build_garden', '院子空着的那一角，想收拾出来养点花草。'
    if life['venues'] and now - life['last_visit_at'] >= 180:
        return 'tend_garden', '去看看自己搭的盆栽角怎么样了。'
    if needs['curiosity'] >= .65:
        return 'use_computer', '又有点好奇外面的事了，去电脑前翻翻。'
    if not life['fishing_sessions'] or now - life.get('last_fishing_sessions_at', 0) >= 180:
        return 'fishing', '手头正好空下来，去池边坐一会儿。'
    if needs['fatigue'] >= .3:
        return 'rest', '先停下来歇一会儿吧。'
    return None, ''



def _insight_reason(pending):
    return '想起读过的「' + pending['title'] + '」，想找机会亲手试试看。'


def game_day(at):
    return datetime.fromtimestamp(at, MANOR_TIMEZONE).date().isoformat()


def plan_goal(life, now, baseline):
    """Compare against the same selection without the remembered goal."""
    goal = life['goal']
    if not goal or goal['status'] == 'abandoned':
        return None
    day = game_day(now)
    if day <= goal['reviewed_day']:
        return None
    if (life['gifts_pending'] or life['placement_attention'] or life['insight_pending']
            or life['commitments']):
        return None
    action = goal['action']
    needs = life['needs']
    urgent = (needs['hunger'] >= .45 or needs['fatigue'] >= .8 or baseline == 'wash_dishes'
              or (not life['computer_sessions'] and needs['curiosity'] >= .8))
    ready = available(action, life) and (action != 'prepare_meal' or life['objects']['meal']['state'] != 'ready')
    if not ready or (urgent and baseline != action):
        pauses = goal['pauses'] + 1
        status = 'abandoned' if pauses >= 2 else 'paused'
        reason = '这两次重新考虑时都有更急的生活需要，或缺少合适的条件，小深决定放下这个目标。'
        if status == 'paused':
            reason = '先处理眼前的生活需要，改天再试。' if urgent else '现在还没有合适的条件，改天再试。'
        selected = baseline or 'rest'
    else:
        pauses = 0
        status = 'continuing'
        reason = '想起上一次亲手试过的经历，小深想再试一次。'
        selected = action
    return {'goal_id': goal['id'], 'source_event_id': goal['source_event_id'], 'day': day,
            'status': status, 'reason': reason, 'baseline_action': baseline, 'selected_action': selected,
            'changed_selection': selected != baseline, 'pauses': pauses}


def settle_goal(life, activity):
    """Apply a goal decision at the same boundary as its actual activity."""
    if activity.get('blocked_reason') or activity['origin'] != 'routine':
        return
    review = activity.get('goal_decision')
    goal = life['goal']
    event_id = 'life-' + activity['id']
    if review and goal and review['goal_id'] == goal['id'] and review['day'] > goal['reviewed_day']:
        goal.update(status=review['status'], reason=review['reason'], pauses=review['pauses'],
                    reviewed_day=review['day'], last_decision={**review, 'event_id': event_id})
        activity['summary'] += review['reason']
        return
    source = activity.get('source')
    if (not source or source['id'] != activity.get('planned_insight_id')
            or (goal and goal['status'] != 'abandoned')):
        return
    action = activity['action']
    if action not in GOAL_TITLES:
        return
    day = game_day(activity['leave_at'])
    title = GOAL_TITLES[action]
    reason = '做过这件事后，小深决定改天再试，看看下次会怎么样。'
    life['goal'] = {'id': 'goal-' + activity['id'], 'title': title, 'action': action, 'status': 'continuing',
                    'source_event_id': event_id, 'started_day': day, 'reviewed_day': day,
                    'reason': reason, 'pauses': 0, 'last_decision': None}
    activity['goal_started'] = life['goal']['id']
    activity['summary'] += reason


def prepare(life, activity, occupied):
    """Freeze resource choice and random outcome with the activity, before execution."""
    action = activity['action']
    pending = life['insight_pending']
    # A reading may only become the motive when this very selection was made for its sake:
    # the chosen reason has to be the intention's own reason, not merely the same action name.
    if pending and pending.get('action') == action and (
        activity.get('reason') == _insight_reason(pending)
        or str(activity.get('internal_reason') or '').startswith('由阅读见闻「')
    ):
        activity['planned_insight_id'] = pending['id']
        activity['planned_topic_id'] = pending.get('topic_id')
        activity['note_id'] = pending.get('note_id')
        activity['intention_id'] = pending.get('intention_id')
        insight.bind_intention(life, activity, activity.get('start_at', 0))
    if action == 'fishing':
        activity['outcome'] = 'caught' if int(activity['id'][-2:], 16) % 4 else 'empty'
    elif action == 'prepare_meal':
        activity['ingredient'] = 'fish' if life['objects']['fish']['state'] == 'kept' else 'pantry'
        crop = life['manor']['crop']
        if (activity.get('autonomous_duration') and crop and activity['ingredient'] == 'pantry'
                and not life['manor']['fish'] and life['objects']['pantry']['meals'] == 0
                and activity['start_at'] >= crop['sprouts_at'] + 7200):
            activity['ingredient'] = 'vegetables'
    elif action == 'build_garden':
        if life['construction'] is None:
            life['construction'] = {'id': 'garden-plan-' + activity['id'], 'kind': 'garden',
                'anchor': GARDEN_ANCHOR, 'stage': 0, 'status': 'building', 'reason': activity['reason']}
        activity['plan_id'] = life['construction']['id']
        if GARDEN_ANCHOR in occupied:
            activity['blocked_reason'] = '盆栽角的位置已有物件，先保留现状。'
    if life.get('gifts_pending'):
        entry = life['gifts_pending'][0]
        spec = GIFT_KINDS[entry['kind']]
        usable = available(spec['use_action'], life) and spec['use_ready'](life)
        if action == spec['use_action'] and usable:
            activity['gift_id'] = entry['id']
            activity['gift_intent'] = 'use'
        elif action == 'rest' and not usable:
            # An unwrapping moment in the yard settles gifts she cannot use yet.
            activity['gift_id'] = entry['id']
            activity['gift_intent'] = 'unbox'


def effect(life, activity):
    """Commit a domain effect once; the executor owns the effect_applied guard."""
    action, objects = activity['action'], life['objects']
    now = activity['leave_at']
    if activity.get('blocked_reason'):
        if action == 'build_garden':
            life['construction']['status'] = 'blocked'
        return activity['blocked_reason']
    if (activity.get('origin') != 'controlled' and activity.get('ingredient') != 'vegetables'
            and not available(action, life)):
        activity['blocked_reason'] = '活动的前置条件已经改变，保留当前状态。'
        return activity['blocked_reason']
    summary = manor.effect(life, activity)
    if summary is not None:
        pass
    elif action == 'use_computer':
        life['needs']['curiosity'] = 0
        summary = '小深在电脑前看了一会儿。'
    elif action.startswith('eat_'):
        objects['meal']['state'] = 'none'
        if objects['fish']['state'] == 'cooked':
            objects['fish']['state'] = 'eaten'
        objects['dish'] = {'state': 'dirty', 'at': 'table', 'dirty_at': now}
        life['wash_defer'] = 0
        life['needs']['hunger'] = 0
        summary = '小深吃完了饭，桌上留下一个待洗的碗。'
    elif action == 'fishing':
        if activity.get('outcome', 'caught') == 'caught':
            harvested = pond.harvest_fish(life, now, seed=activity['id']) if pond.can_harvest(life) else None
            if harvested is not None:
                objects['fish'] = {'state': 'kept', 'caught_at': now, 'species': harvested['key'], 'label': harvested['label'], 'pond_fish_id': harvested['id']}
                summary = f"小深从鱼塘钓到一条{harvested['label']}，留在家里准备下次做饭。"
            else:
                objects['fish'] = {'state': 'kept', 'caught_at': now}
                summary = '小深钓到一条鱼，留在家里准备下次做饭。'
        else:
            summary = '小深在池边坐了一会儿，这次空手回来。'
    elif action == 'prepare_meal':
        if activity['ingredient'] == 'fish':
            if objects['fish']['state'] != 'kept':
                activity['blocked_reason'] = '准备的鱼已经不在，暂时没有做饭。'
                return activity['blocked_reason']
            objects['fish']['state'] = 'cooked'
            kind = 'fish'
        elif activity['ingredient'] == 'vegetables':
            crop = life['manor']['crop']
            if not crop or now < crop['sprouts_at'] + 7200:
                activity['blocked_reason'] = '菜畦里没有可以采收的蔬菜。'
                return activity['blocked_reason']
            life['manor']['crop'] = {}
            kind = 'vegetables'
        else:
            if objects['pantry']['meals'] <= 0:
                activity['blocked_reason'] = '柜子里已经没有食材，暂时没有做饭。'
                return activity['blocked_reason']
            objects['pantry']['meals'] -= 1
            kind = 'home_meal'
        objects['meal'] = {'state': 'ready', 'kind': kind, 'prepared_at': now}
        summary = '小深用家里的食材备好了一份饭。'
    elif action == 'wash_dishes':
        objects['dish'] = {'state': 'clean', 'at': 'cupboard'}
        life['wash_defer'] = 0
        summary = '小深把碗洗好，收回了碗柜。'
    elif action == 'rest':
        if 'autonomous_duration' not in activity:
            life['needs']['fatigue'] = 0
        summary = '小深歇了一会儿，精神好些了。'
    elif action == 'build_garden':
        plan = life['construction']
        plan['stage'] = min(3, plan['stage'] + 1)
        life['last_build_at'] = now
        activity['construction_stage'] = plan['stage']
        summary = ['小深选好了盆栽角的位置。', '小深整理了盆栽角，准备好摆放位置。',
                   '小深布置好了盆栽角，可以常来照料植物了。'][plan['stage'] - 1]
        if plan['stage'] == 3:
            plan['status'] = 'completed'
            life['venues'].append({'id': 'manor-garden-corner', 'kind': 'garden',
                'anchor': GARDEN_ANCHOR, 'state': 'dry', 'built_at': now})
    elif action == 'tend_garden':
        venue = life['venues'][0]
        life['last_visit_at'] = now
        if venue['state'] == 'dry':
            venue.update(state='watered', ready_at=now + 240)
            summary = '小深给盆栽角浇了水，等着看看植物的变化。'
        elif venue['state'] == 'growing':
            venue['state'] = 'dry'
            summary = '小深看看养了一阵的植物，记下了这次照料的结果。'
        else:
            summary = '小深看看盆栽角，土还是湿的，先不重复浇水。'
    else:
        summary = '小深做完了一件日常小事。'
    # Credit the reading only when this activity was bound to that intention at selection time
    # (planned_insight_id) and has now really settled. A same-action activity chosen for hunger,
    # a gift or plain habit is something she "also did" and is never written up as its follow-up.
    pending = life['insight_pending']
    if pending and activity.get('planned_insight_id') == pending['id'] and not activity.get('blocked_reason'):
        activity['source'] = deepcopy(pending)
        experience = insight.complete_intention(life, activity, summary)
        summary = '想起读过的「' + pending['title'] + '」，' + summary
        if experience is not None:
            activity['insight_experience_id'] = experience['id']
        used = list(life['insights_used']) + [pending['id']]
        if pending.get('topic_id') and pending['topic_id'] != pending['id']:
            used.append(pending['topic_id'])
        life['insights_used'] = used[-60:]
        life['insight_pending'] = None
    fulfilled = next((c for c in life['commitments'] if c['action'] == action), None)
    if fulfilled:
        activity['postcard_id'] = fulfilled['postcard_id']
        life['commitments'].remove(fulfilled)
    return summary


def settle_attention(state, routine, activity):
    """Settle one frozen gift and any placements in view, once at the execution boundary."""
    if activity.get('blocked_reason'):
        return
    now = activity['leave_at']
    event_id = 'life-' + activity['id']
    lines = []
    if activity.get('gift_id'):
        line = _settle_gift(state, routine, activity, now, event_id)
        if line:
            lines.append(line)
    lines.extend(_notice_placements(state, routine, activity, now, event_id))
    if lines:
        activity['summary'] += ''.join(lines)


def _apply_use(spec, routine, now):
    use_effect = spec['use_effect']
    return True if use_effect is None else bool(use_effect(routine, now))


def _settle_gift(state, routine, activity, now, event_id):
    gift_id = activity['gift_id']
    pending = routine['gifts_pending']
    index = next((i for i, entry in enumerate(pending) if entry['id'] == gift_id), None)
    if index is None:
        return ''
    entry = pending.pop(index)
    gift = next((g for g in state.get('gifts', []) if g.get('id') == gift_id), None)
    if gift is None or gift.get('status') != 'delivered':
        return ''
    spec = GIFT_KINDS[entry['kind']]
    if activity.get('gift_intent') == 'use' and _apply_use(spec, routine, now):
        status, at, line = 'in_use', spec['use_at'], spec['use_summary']
    elif spec['keep_ready'](routine):
        status, at, line = 'collected', spec['collect_at'], spec['collect_summary']
    else:
        status, at, line = 'shelved', spec['shelve_at'], spec['shelve_summary']
    gift.update(status=status, destination=at, settled_at=now, disposition_event_id=event_id)
    routine['inventory'][gift_id] = {
        'kind': gift['kind'], 'label': gift['label'], 'origin': 'gift',
        'state': status, 'at': at, 'since': now, 'event_id': event_id,
    }
    return line


def _notice_placements(state, routine, activity, now, event_id):
    zone = NOTICE_ZONES.get(activity['action'], ())
    if not zone:
        return []
    objects = state.get('objects', [])
    lines = []
    for obj in objects:
        if obj.get('origin') != 'player' or obj.get('stored') or obj.get('noticed') or obj['anchor'] not in zone:
            continue
        spec = PLACEMENT_KINDS.get(obj['type'])
        if not spec:
            continue
        label = obj.get('label', spec['label'])
        anchor_label = ANCHOR_LABELS[obj['anchor']]
        occupied = {other['anchor'] for other in objects if other is not obj and not other.get('stored')}
        previous, accepted = obj.get('previous_anchor'), obj.get('accepted_anchor')
        if obj.get('player_arranged'):
            disposition, target = 'kept', obj['anchor']
            line = '小深在' + anchor_label + '看见了你摆的' + label + '，停下来端详了一会儿。'
        elif previous and previous == accepted and previous != obj['anchor'] and previous not in occupied:
            disposition, target = 'returned', previous
            line = '小深把' + anchor_label + '新挪的' + label + '搬回了原来的' + ANCHOR_LABELS[previous] + '。'
        elif obj['anchor'] == spec['preferred']:
            disposition, target = 'kept', obj['anchor']
            line = '小深留意到' + anchor_label + '新添的' + label + '，觉得放在这里正合适。'
        else:
            alternatives = [a for a in spec['anchors'] if a != obj['anchor'] and a not in occupied]
            if alternatives:
                target = spec['preferred'] if spec['preferred'] in alternatives else alternatives[0]
                disposition = 'moved'
                line = '小深把' + anchor_label + '的' + label + '挪到了' + ANCHOR_LABELS[target] + '。'
            else:
                disposition, target = 'kept', obj['anchor']
                line = '小深留意到' + anchor_label + '新添的' + label + '，暂时没有更合适的位置，先放在原处。'
        obj['anchor'] = target
        obj.update(noticed=True, noticed_at=now, disposition=disposition,
                   disposition_event_id=event_id, accepted_anchor=target)
        routine['inventory'][obj['id']] = {
            'kind': obj['type'], 'label': label, 'origin': 'placement',
            'state': disposition, 'anchor': target, 'since': now, 'event_id': event_id,
        }
        routine['placement_attention'] = [e for e in routine['placement_attention']
                                          if e.get('object_id') != obj['id']]
        lines.append(line)
    return lines


def remember(life, materials, now, interpretation='', *, allow_pending=True):
    """Store actual returned text; cache reuse keeps its original read time."""
    by_id = {m['id']: m for m in life['memories']}
    for material in materials:
        if not isinstance(material, dict):
            continue
        text = material.get('content', material.get('summary', ''))
        title, url = material.get('title', ''), material.get('url', '')
        if not all(isinstance(value, str) for value in (text, title, url)):
            continue
        text, title = text.strip()[:2000], title.strip()[:220]
        parsed = urlsplit(url)
        if not text or not title or parsed.scheme != 'https' or not parsed.hostname:
            continue
        key = sha256((url + '\n' + text).encode()).hexdigest()[:24]
        if key in by_id:
            continue
        record = {'id': key, 'title': title, 'url': url, 'content': text,
            'retrieved_at': material.get('retrieved_at', material.get('fetched_at', '')),
            'read_at': now, 'interpretation': interpretation[:600]}
        by_id[key] = record
        if allow_pending and life['insight_pending'] is None and key not in life['insights_used']:
            cues = [('fishing', ('钓鱼', '垂钓')), ('prepare_meal', ('做饭', '食材', '菜谱')),
                    ('tend_garden', ('植物', '浇水', '园艺')), ('rest', ('休息', '睡眠'))]
            for action, words in cues:
                if any(word in title + text for word in words):
                    life['insight_pending'] = {**record, 'action': action}
                    break
    life['memories'] = list(by_id.values())[-60:]


def choose_topics(raw, interests):
    keywords = {'自然': ['植物', '钓鱼', '鸟', '自然', '花'], '生活': ['生活', '做饭', '食物', '休息'],
                '科技': ['科技', 'AI', '芯片', '人工智能'], '文化': ['文化', '书', '艺术']}
    selected, seen = [], set()
    for item in raw:
        url = str(item.get('Url', item.get('url', ''))).split('?')[0].split('#')[0]
        title = str(item.get('Title', item.get('title', ''))).strip()[:220]
        if not url.startswith('https://www.zhihu.com/question/') or url in seen or not title:
            continue
        seen.add(url)
        content = str(item.get('Summary', item.get('summary', ''))).strip()[:2000]
        score = sum(any(word in title + content for word in keywords.get(i, [i])) for i in interests)
        selected.append({'title': title, 'url': url, 'content': content, 'score': score})
    return sorted(selected, key=lambda m: -m['score'])[:3]
