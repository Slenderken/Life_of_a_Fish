"""Long-running household activities. The server owns timing, stock and progress."""
from datetime import datetime, timedelta, timezone
from random import Random

from . import expression, flowerpots, pond

FISH_CHANCE = .40
FISH_INTERVAL = 6
FISH_ATTEMPTS = 4
FISH_CAPACITY = 4
WOOD_CAPACITY = 3
PARTS = ('底座', '筒身', '翼片', '锥顶')
ZONE = timezone(timedelta(hours=8))
DEMO_ACTIONS = {
    'fish': ('fishing', 'eat_stir_fry', 'prepare_meal', 'eat_stew', 'wash_dishes'),
    'rocket': ('build_rocket',) * 4 + ('launch_rocket', 'collect_rocket'),
    'house': ('plant_vegetables', 'chop_wood', 'use_computer', 'read_book',
              'use_phone', 'write_notes', 'bathe', 'toilet', 'swing'),
}
ACTIONS = {
    'plant_vegetables': ('garden_corner', 'yard', expression.ACTIVITY_LABELS['plant_vegetables']),
    'plant_flowers': ('yard', 'yard', expression.ACTIVITY_LABELS['plant_flowers']),
    'water_flowers': ('yard', 'yard', expression.ACTIVITY_LABELS['water_flowers']),
    'chop_wood': ('yard', 'room', expression.ACTIVITY_LABELS['chop_wood']),
    'read_book': ('room', 'room', expression.ACTIVITY_LABELS['read_book']),
    'use_phone': ('room', 'room', expression.ACTIVITY_LABELS['use_phone']),
    'write_notes': ('dining_seat', 'room', expression.ACTIVITY_LABELS['write_notes']),
    'bathe': ('desk_seat', 'room', expression.ACTIVITY_LABELS['bathe']),
    'toilet': ('desk_seat', 'room', expression.ACTIVITY_LABELS['toilet']),
    'swing': ('yard', 'yard', expression.ACTIVITY_LABELS['swing']),
    'build_rocket': ('yard', 'yard', expression.ACTIVITY_LABELS['build_rocket']),
    'launch_rocket': ('yard', 'yard', expression.ACTIVITY_LABELS['launch_rocket']),
    'collect_rocket': ('yard', 'room', expression.ACTIVITY_LABELS['collect_rocket']),
    'resume_carry': ('yard', 'yard', expression.ACTIVITY_LABELS['resume_carry']),
    'sleep': ('room', 'room', expression.ACTIVITY_LABELS['sleep']),
    'stroll': ('dock', 'yard', expression.ACTIVITY_LABELS['stroll']),
    'feed_fish': ('dock', 'yard', expression.ACTIVITY_LABELS['feed_fish']),
    'observe_pond': ('dock', 'yard', expression.ACTIVITY_LABELS['observe_pond']),
    'greet_visitor': ('yard', 'yard', expression.ACTIVITY_LABELS['greet_visitor']),
    'renovate_courtyard': ('garden_corner', 'yard', expression.ACTIVITY_LABELS['renovate_courtyard']),
    'visit_public_place': ('yard', 'yard', expression.ACTIVITY_LABELS['visit_public_place']),
}

# Distances measured along the scene's routes keep the activity clock and the
# character's walking cadence in agreement. The renderer owns the coordinates.
INDOORS = {'room', 'hearth', 'stove', 'sink', 'desk', 'shelf', 'sofa', 'bed', 'table', 'bath_door', 'display'}
WALK_SPEED = 37.0
CARRY_SPEED = 30.0
YARD_MILEAGE = {
    'yard': 0, 'renovation_spot': 533, 'room': 222, 'tank': 221, 'dock': 510, 'vegetables': 348, 'workshop': 1187,
    'chopping_block': 1110, 'hearth': 585, 'stove': 395, 'sink': 446, 'table': 328, 'desk': 618,
    'bath_door': 659, 'bed': 581, 'sofa': 543, 'shelf': 743, 'display': 743,
    'swing': 759, 'site': 973, 'ignite': 915, 'mailbox': 960,
    'flower_daisy': 180, 'flower_calendula': 204, 'flower_lavender': 247,
}
SHARED_MILEAGE = (
    (170, {'flower_calendula', 'flower_lavender'}),
    (129, set(flowerpots.VARIETIES)),
    (703, {'shelf', 'display'}),
    (559, {'desk', 'bath_door'}),
    (498, {'hearth', 'desk', 'bath_door', 'bed', 'sofa'}),
    (410, {'hearth', 'desk', 'bath_door', 'bed', 'sofa', 'shelf', 'display'}),
    (343, {'stove', 'sink'}),
    (222, INDOORS),
    (65, INDOORS | {'tank'}),
    (299, {'workshop', 'chopping_block', 'site', 'ignite', 'swing', 'mailbox', 'renovation_spot'}),
)
DIRECT_MILEAGE = {
    frozenset(pair): distance for pair, distance in (
        (('workshop', 'site'), 316), (('workshop', 'chopping_block'), 164),
        (('workshop', 'ignite'), 357), (('chopping_block', 'site'), 176),
        (('chopping_block', 'ignite'), 230), (('site', 'ignite'), 58),
    )
}


EAST_YARD = {'workshop', 'chopping_block', 'site', 'ignite', 'swing', 'mailbox'}
OUTER_JUNCTION = {'dock': (218, 82), 'vegetables': (234, 123)}  # (mileage trimmed from yard, cross-lawn link to east junction)
DOCK_VEGETABLES_LINK = 101  # [652,1,117] <-> [605,1,28]


def travel_seconds(source, destination, carrying=False):
    if source == destination:
        return 0
    ends = {source, destination}
    distance = DIRECT_MILEAGE.get(frozenset(ends))
    if distance is None:
        if ends == {'dock', 'vegetables'}:
            distance = (YARD_MILEAGE['dock'] - 218) + (YARD_MILEAGE['vegetables'] - 234) + DOCK_VEGETABLES_LINK
        elif len(ends & EAST_YARD) == 1 and (ends - EAST_YARD) <= OUTER_JUNCTION.keys():
            outer = next(iter(ends - EAST_YARD))
            east = next(iter(ends & EAST_YARD))
            trim, link = OUTER_JUNCTION[outer]
            distance = (YARD_MILEAGE[outer] - trim) + (YARD_MILEAGE[east] - 299) + link
        else:
            shared = max((mileage for mileage, group in SHARED_MILEAGE if ends <= group), default=0)
            distance = YARD_MILEAGE[source] + YARD_MILEAGE[destination] - 2 * shared
    return 1.05 + distance / (CARRY_SPEED if carrying else WALK_SPEED)


def initialize(life, now):
    area = life.setdefault('manor', {})
    area.setdefault('fish', [])
    area.setdefault('empty_basket_at_pool', False)
    area.setdefault('firewood', 0)
    area.setdefault('crop', {})
    area.setdefault('carry', None)
    area.setdefault('rocket', {'stage': 0, 'status': 'building'})
    area.setdefault('recent', {})
    area.setdefault('since', now)
    area.setdefault('at', 'room' if life.get('node') == 'room' else 'yard')
    return area


def day(life, at):
    demo = life.get('manor_demo') or {}
    shift = demo.get('day_offset', 0) if demo.get('mode') == 'rocket' else 0
    return datetime.fromtimestamp(at, ZONE).date().toordinal() + shift


def flower_target(life, action, at):
    unavailable = life.get('autonomy', {}).get('unavailable_anchors', ())
    return flowerpots.target(life['manor'].get('flowerpots', {}), action, day(life, at), unavailable)


def start_demo(life, mode, now):
    if mode not in DEMO_ACTIONS:
        raise ValueError('未知的庄园演示。')
    if life.get('manor_demo'):
        if life['manor_demo']['mode'] != mode:
            raise ValueError('请用独立存档开始另一段演示。')
        return
    activity = life.get('activity')
    if activity and activity.get('status') not in ('completed', 'interrupted', 'blocked'):
        raise ValueError('请用新的演示存档，或等当前活动结束。')
    life['manor_demo'] = {'mode': mode, 'index': 0, 'day_offset': 0}
    life['next_at'] = now + 5


def demo_choice(life):
    demo = life['manor_demo']
    actions = DEMO_ACTIONS[demo['mode']]
    if demo['index'] >= len(actions):
        return None
    action = actions[demo['index']]
    if action == 'collect_rocket' and life['manor']['rocket']['status'] != 'mailbox':
        return None
    return action


def demo_completed(life, activity):
    demo = life.get('manor_demo')
    if not demo or activity.get('blocked_reason') or demo['index'] >= len(DEMO_ACTIONS[demo['mode']]):
        return
    action = activity['action']
    if action == 'resume_carry' and activity.get('resumes') in ('fishing', 'chop_wood', 'collect_rocket'):
        action = activity['resumes']
    if action != DEMO_ACTIONS[demo['mode']][demo['index']]:
        return
    demo['index'] += 1
    if demo['mode'] == 'rocket' and action == 'build_rocket':
        demo['day_offset'] += 1


def available(action, life, at):
    area = life['manor']
    rocket = area['rocket']
    if action == 'fishing':
        return len(area['fish']) < FISH_CAPACITY and pond.can_harvest(life)
    if action == 'feed_fish':
        return pond.can_harvest(life)
    if action == 'observe_pond':
        return True
    if action in flowerpots.ACTIONS:
        return flower_target(life, action, at) is not None
    if action == 'plant_vegetables':
        return not area['crop']
    if action == 'chop_wood':
        return area['firewood'] < WOOD_CAPACITY
    if action == 'build_rocket':
        return rocket['status'] == 'building' and rocket.get('last_day') != day(life, at)
    if action == 'launch_rocket':
        return rocket['status'] == 'ready' and day(life, at) > rocket['last_day']
    if action == 'collect_rocket':
        return rocket['status'] in ('mailbox', 'collected')
    return True


def choose_optional(life, at, default):
    area = life['manor']
    if area['carry']:
        return 'resume_carry', '先把手里这件东西送到原来的地方。'
    if default == 'fishing' and not available(default, life, at):
        default = None
    needs, recent = life['needs'], area['recent']
    if (needs['hunger'] >= .45 or needs['fatigue'] >= .8
            or default == 'wash_dishes' or life['gifts_pending'] or life['placement_attention']
            or life['insight_pending'] or life['commitments']
            or default == 'use_computer' and not life['computer_sessions']):
        return default, ''
    for action, reason in (
        ('collect_rocket', '门口邮箱有包裹到了，去取回屋里看看。'),
        ('launch_rocket', '小火箭装好了，去院子里看它升空吧。'),
        ('build_rocket', '趁现在有空，再装一段小火箭吧。'),
    ):
        if available(action, life, at):
            return action, reason
    if default in ('build_garden', 'tend_garden'):
        return default, ''
    choices = (
        ('plant_vegetables', 120, '菜畦空着呢，去种一小畦菜吧。'),
        ('chop_wood', 200, '壁炉边还能添些柴，去院里劈一点。'),
        ('toilet', 520, '先去一趟洗手间。'),
        ('bathe', 650, '去洗个热水澡松快一下。'),
        ('read_book', 330, '挑本书，窝在沙发里翻一会儿。'),
        ('use_phone', 410, '趴到床上刷一会儿手机。'),
        ('write_notes', 360, '坐到餐桌边写几行东西。'),
        ('swing', 280, '去院子里荡会儿秋千吹吹风。'),
    )
    for action, interval, reason in choices:
        if at - recent.get(action, area['since']) >= interval and available(action, life, at):
            return action, reason
    return default, ''


def fishing_attempt(identifier):
    rng = Random(identifier)
    return next((i for i in range(1, FISH_ATTEMPTS + 1) if rng.random() < FISH_CHANCE), None)


def configure(life, activity, navigate=None):
    """Freeze the timed activity and its payload before presenting the first frame."""
    area = life['manor']
    action = activity['action']
    at = activity['start_at']
    duration = activity.get('autonomous_duration')
    if duration is None and action not in ACTIONS and action not in ('fishing', 'prepare_meal', 'wash_dishes', 'use_computer'):
        return
    if not available(action, life, at):
        activity['blocked_reason'] = '现在的条件不适合这项活动。'
        return
    steps = []
    location = area['at']
    clock = at

    def step(kind, duration, to=None, prop='', commit='', label=''):
        nonlocal clock, location
        steps.append({'kind': kind, 'from': location, 'to': to or location,
                      'start_at': clock, 'end_at': clock + duration, 'prop': prop,
                      'commit': commit, 'label': label})
        clock += duration
        location = to or location

    def move(to, prop=''):
        if location == to:
            return
        path = navigate(location, to, clock, bool(prop)) if navigate else None
        duration = path["lengths"][-1] / path["speed"] if path else travel_seconds(location, to, bool(prop))
        step('carry' if prop else 'walk', duration, to, prop)
        if path:
            steps[-1]['motion'] = path

    def transfer(kind, source, destination, existing=False):
        if not existing:
            move(source)
            step('lift', 1.55 if kind in GROUND_CARGO else 1.0, prop=kind, commit='lift')
        move(destination, kind)
        if kind == 'parcel':
            step('unwrap', 1.8, prop=kind)
        step('drop', 1.55 if kind in GROUND_CARGO else 1.0, prop=kind, commit='drop')

    if duration is not None and action.startswith('eat_'):
        move('table')
        step('meal', duration)
    elif duration is not None and action == 'sleep':
        move('bed')
        step('sleep_enter', 3.2)
        step('sleep', max(1, at + duration - clock - 2.8))
        step('wake', 2.8)
    elif duration is not None and action == 'rest':
        if life.get('autonomy', {}).get('weather') == 'storm' and location not in INDOORS:
            move('room')
        activity['affordance'] = location
        activity['label'] = expression.activity_label('rest', indoors=location in INDOORS)
        step('rest', duration)
    elif duration is not None and action in ('stroll', 'greet_visitor', 'visit_public_place'):
        move(activity['affordance'])
        step({'stroll': 'look_pond', 'greet_visitor': 'visit', 'visit_public_place': 'visit'}[action], duration)
    elif action == 'feed_fish':
        move('dock')
        scatter_dur = 6.0
        watch_dur = max(10.0, (duration if duration is not None else 24.0) - scatter_dur)
        step('look_pond', scatter_dur, prop='feed', commit='scatter_feed')
        step('look_pond', watch_dur)
    elif action == 'observe_pond':
        move('dock')
        step('look_pond', duration if duration is not None else 180.0)
    elif duration is not None and action == 'renovate_courtyard':
        renovation = life.get('renovation') or {}
        move('renovation_spot' if renovation.get('autonomous') else 'vegetables')
        task = next((s for s in renovation.get('steps', []) if s['status'] == 'pending'), None)
        step('garden', duration, label=f"在院里摆{task['label']}" if task else '收拾院子')
    elif duration is not None and action in ('build_garden', 'tend_garden'):
        move('vegetables')
        step('garden', duration)
    elif action == 'fishing':
        demo = life.get('manor_demo') or {}
        attempt = 2 if demo.get('mode') == 'fish' else fishing_attempt(activity['id'])
        activity['fishing'] = {'attempts': attempt or FISH_ATTEMPTS, 'bite_attempt': attempt}
        activity['outcome'] = 'caught' if attempt else 'empty'
        move('dock')
        step('cast', 1.2)
        step('fish_wait', duration if duration is not None else (attempt or FISH_ATTEMPTS) * FISH_INTERVAL)
        step('reel' if attempt else 'reel_empty', 1.5 if attempt else .9)
        if attempt:
            transfer('fish_basket', 'dock', 'tank')
    elif action == 'prepare_meal':
        if activity['ingredient'] == 'vegetables':
            move('vegetables')
            step('garden', 3.0)
            move('stove', 'ingredient')
        elif activity['ingredient'] == 'pantry' and area['fish']:
            activity['ingredient'] = 'fish'
            transfer('ingredient', 'tank', 'stove')
        move('stove')
        step('cook', duration if duration is not None else 12.0)
    elif action == 'wash_dishes':
        source = 'table' if life['objects']['dish']['at'] == 'table' else 'sink'
        move(source)
        if source != 'sink':
            step('lift', .7, prop='dish')
            move('sink', 'dish')
        step('wash', duration if duration is not None else 9.0, prop='dish')
        step('store_dish', 1.0, prop='dish')
    elif action == 'use_computer':
        move('desk')
        step('sit', .65)
        step('device', duration or 6.4)
        step('work_rise', 2.8)
    elif action in flowerpots.ACTIONS:
        target = flower_target(life, action, at)
        activity['affordance'] = target
        move(target)
        step(action, duration)
    elif action == 'plant_vegetables':
        move('vegetables')
        step('dig', duration * .5 if duration is not None else 3.0)
        step('sow', duration * .5 if duration is not None else 3.0)
    elif action == 'chop_wood':
        move('chopping_block')
        step('chop', duration if duration is not None else 5.0)
        transfer('firewood', 'chopping_block', 'hearth')
    elif action == 'read_book':
        move('shelf')
        step('book_pick', .8, prop='book')
        move('sofa', 'book')
        step('sit', .65, prop='book')
        step('read', duration or 10.0, prop='book')
        step('rise', .65, prop='book')
        move('shelf', 'book')
        step('book_return', .65, prop='book')
    elif action == 'use_phone':
        move('bed')
        step('lie', .8)
        step('phone', duration or 10.0)
        step('rise', .7)
    elif action == 'write_notes':
        move('table')
        step('sit', .65)
        step('write', duration or 10.0)
        step('rise', .65)
    elif action in ('bathe', 'toilet'):
        move('bath_door')
        step('enter_bath', .85)
        step('privacy', duration if duration is not None else (9.0 if action == 'bathe' else 5.0))
        step('leave_bath', 2.0 if action == 'bathe' else .85,
             prop='steam' if action == 'bathe' else '')
    elif action == 'swing':
        move('swing')
        step('sit', .65)
        step('swing', duration or 12.0)
        step('rise', .65)
    elif action == 'build_rocket':
        rocket = area['rocket']
        activity['part'] = rocket['stage']
        if not rocket.get('box_at_site'):
            move('workshop')
            step('workbench', 3.5)
            transfer('parts', 'workshop', 'site')
        move('site')
        already_worked = activity.get('worked_before', 0)
        step('construct', max(.01, (duration or 6.0) - already_worked))
    elif action == 'launch_rocket':
        move('ignite')
        step('ignite', 1.4)
        step('launch', 4.6)
    elif action == 'collect_rocket':
        move('mailbox')
        transfer('parcel', 'mailbox', 'display')
    elif action == 'resume_carry':
        item = area['carry']
        activity['resumes'] = item['task']
        transfer(item['kind'], location, item['to'], existing=True)
    effect_at = clock
    # A free resident stays at her last interaction point. The next activity
    # selects its route from that point rather than making a round trip.
    if duration is None and (life.get('manor_demo') or 'autonomy' not in life):
        move(activity['exit'])
    if clock == effect_at:
        step('idle', .45)
    act_at = next((p['start_at'] for p in steps if p['kind'] not in ('walk', 'carry')), at)
    activity.update(phases=steps, phase_cursor=0, act_at=act_at if duration is not None else
                    (steps[0]['end_at'] if len(steps) > 1 else at),
                    leave_at=effect_at, end_at=clock)


_DESTINATIONS = {'fish_basket': 'tank', 'ingredient': 'stove', 'firewood': 'hearth',
                 'parts': 'site', 'parcel': 'display'}
GROUND_CARGO = {'fish_basket', 'firewood', 'parts'}


def advance_phases(life, activity, now):
    area = life['manor']
    steps = activity['phases']
    while activity['phase_cursor'] < len(steps):
        step = steps[activity['phase_cursor']]
        if now < step['end_at']:
            break
        area['at'] = step['to']
        kind = step['prop']
        rocket = area['rocket']
        if step['commit'] == 'scatter_feed':
            pond.record_feeding(
                life,
                step['end_at'],
                source='ai',
                scatter_only=True,
                event_id=f"ai-feed-{activity['id']}",
            )
        elif step['commit'] == 'lift':
            if area['carry'] is not None:
                activity['blocked_reason'] = '手上的物件还没放下。'
                break
            harvested = None
            if kind == 'ingredient':
                if not area['fish']:
                    activity['blocked_reason'] = '厨房外墙边的鱼池里已经没有鱼。'
                    break
                item_id = area['fish'].pop(0)
            elif kind == 'fish_basket':
                harvested = pond.harvest_fish(life, step['end_at'], seed=activity['id'])
                if harvested is None:
                    activity['blocked_reason'] = '鱼塘里暂时没有可捕捞的鱼。'
                    break
                activity['harvested_fish'] = harvested
                item_id = activity['id']
            else:
                item_id = activity['id']
            area['carry'] = {'kind': kind, 'id': item_id, 'to': _DESTINATIONS[kind], 'task': activity['action']}
            if harvested is not None:
                area['carry']['fish_meta'] = harvested
            if kind == 'fish_basket':
                area['empty_basket_at_pool'] = False
            elif kind == 'parcel':
                rocket['status'] = 'collected'
        elif step['commit'] == 'drop':
            item = area['carry']
            if item is None or item['kind'] != kind:
                activity['blocked_reason'] = '要放下的物件已经不在手上。'
                break
            if kind == 'fish_basket':
                area['fish'].append(item['id'])
                if item.get('fish_meta'):
                    area.setdefault('fish_details', {})[item['id']] = item['fish_meta']
                area['empty_basket_at_pool'] = True
            elif kind == 'ingredient':
                life['objects']['fish'] = {'state': 'kept', 'from_aquarium': item['id']}
            elif kind == 'firewood':
                area['firewood'] += 1
            elif kind == 'parts':
                rocket['box_at_site'] = True
            elif kind == 'parcel':
                rocket.update(status='displayed', displayed_at=step['end_at'])
            area['carry'] = None
        activity['phase_cursor'] += 1


def effect(life, activity):
    """Return the added activity's summary, or None for an existing routine."""
    area = life['manor']
    action = activity['action']
    if not activity.get('phases'):
        return None
    at = activity['leave_at']
    area['recent'][action] = at
    if action == 'fishing':
        if activity['outcome'] == 'caught':
            caught = activity.get('harvested_fish')
            if caught:
                return f"小深从鱼塘钓到一尾{caught['label']}，抱回厨房外墙边，放进了鱼池。"
            return '小深钓到一尾鱼，抱回厨房外墙边，放进了鱼池。'
        return '小深在池边试了四次，这趟空手回家。'
    if action == 'feed_fish':
        res = pond.record_feeding(
            life,
            at,
            source='ai',
            event_id=f"ai-feed-{activity['id']}",
        )
        activity['pond_feed'] = res
        return f"小深在木栈桥向鱼塘撒下饲料，今天已有 {res['fed_today']}/{res['total']} 条鱼进食。"
    if action == 'observe_pond':
        return '小深站在木栈桥上静静观察了一会儿池塘里的鱼群。'
    if action in flowerpots.ACTIONS:
        return flowerpots.complete(area['flowerpots'], activity['affordance'], action, day(life, at), at)
    if action == 'plant_vegetables':
        area['crop'] = {'sown_at': at, 'sprouts_at': at + 240}
        return '小深在菜畦翻土播了种。'
    if action == 'chop_wood':
        return '小深把劈好的柴抱回去，放在了壁炉旁。'
    if action == 'build_rocket':
        rocket = area['rocket']
        part = PARTS[rocket['stage']]
        rocket['stage'] += 1
        rocket['last_day'] = day(life, at)
        rocket['box_at_site'] = False
        if rocket['stage'] == len(PARTS):
            rocket['status'] = 'ready'
        return '小深装好了火箭的' + part + '。'
    if action == 'launch_rocket':
        area['rocket'].update(status='launched', launched_at=at, delivery_at=at + 30)
        return '小深站在院子里，看着火箭顺利升空。'
    if action == 'collect_rocket' or action == 'resume_carry' and activity.get('resumes') == 'collect_rocket':
        return '小深从邮箱取回纪念手办，把它摆进了书架。'
    if action == 'resume_carry':
        resumed = activity.get('resumes')
        if resumed in ('fishing', 'chop_wood'):
            area['recent'][resumed] = at
        return '小深把刚才没搬完的东西送到了原来的位置。'
    if action in ('read_book', 'use_phone'):
        life['needs']['curiosity'] *= .55
    return {'read_book': '小深在沙发读了一会儿书，把书放回了书架。',
            'use_phone': '小深趴在床上看了一会儿手机。',
            'write_notes': '小深在餐桌写了几行东西。',
            'bathe': '小深洗完澡，浴室门口还有一点蒸汽。',
            'toilet': '小深去了一趟洗手间。',
            'swing': '小深坐在树下荡了一会儿秋千。',
            'sleep': '小深睡了一觉，醒来时恢复了一些精神。',
            'stroll': '小深沿庭院小路走到池边，看看水面又回去了。',
            'greet_visitor': '小深在院子里和来访的「' + activity.get('visitor', '朋友') + '」聊了一会儿。',
            'renovate_courtyard': '小深按自己的改造计划整理了一处庭院摆设。',
            'visit_public_place': '小深出门去湖畔茶亭广场逛了一圈。',
            }.get(action)


def advance_delivery(state, life, now):
    rocket = life['manor']['rocket']
    if rocket['status'] != 'launched' or now < rocket['delivery_at']:
        return
    rocket['status'] = 'mailbox'
    event_id = 'manor-rocket-delivery'
    state.setdefault('life_records', {})[event_id] = {
        'id': event_id, 'event_id': event_id, 'kind': 'life', 'action': 'rocket_delivery',
        'status': 'completed', 'summary': '快递车把火箭纪念手办投进了门口的木邮箱。',
        'occurred_at': rocket['delivery_at'],
    }
