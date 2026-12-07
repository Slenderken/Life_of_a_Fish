"""Persistent ordinary activities. Routes and art anchors share one manor catalog."""
import heapq
import json
import math
from pathlib import Path
from uuid import uuid4

from . import autonomy, courtyard, manor, personalities, pond, resident, outdoor_nav

CATALOG = json.loads((Path(__file__).resolve().parent / 'life_catalog.json').read_text(encoding='utf-8'))
NODES = CATALOG['nodes']
DEMO = ['use_computer', 'eat_stir_fry', 'fishing']


def point_clear(point):
    clearance = CATALOG['foot_clearance']
    x, y = point
    for polygon in CATALOG['ground_obstacles'].values():
        inside = False
        for a, b in zip(polygon, polygon[1:] + polygon[:1]):
            if (a[1] > y) != (b[1] > y) and x < (b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0]:
                inside = not inside
            vx, vy = b[0]-a[0], b[1]-a[1]
            t = max(0, min(1, ((x-a[0])*vx+(y-a[1])*vy)/(vx*vx+vy*vy)))
            if math.dist(point, [a[0]+t*vx, a[1]+t*vy]) < clearance:
                return False
        if inside:
            return False
    return True


def segment_clear(a, b):
    count = max(1, math.ceil(math.dist(a, b)/3))
    return all(point_clear([a[0]+(b[0]-a[0])*i/count, a[1]+(b[1]-a[1])*i/count]) for i in range(count+1))


def route(start, finish):
    queue = [(0, start, [start])]
    visited = set()
    while queue:
        distance, node, path = heapq.heappop(queue)
        if node == finish:
            return [NODES[name] for name in path]
        if node in visited:
            continue
        visited.add(node)
        for a, b in CATALOG['edges']:
            other = b if a == node else a if b == node else None
            if other and other not in visited and segment_clear(NODES[node], NODES[other]):
                heapq.heappush(queue, (distance + math.dist(NODES[node], NODES[other]), other, path + [other]))
    raise ValueError(f'No walking route: {start} -> {finish}')


def travel_time(points):
    return sum(math.dist(a, b) for a, b in zip(points, points[1:])) / CATALOG['speed']


def position(activity, now):
    points, elapsed = (activity['approach'], now - activity['start_at']) if now < activity['leave_at'] else (activity['depart'], now - activity['leave_at'])
    remaining = max(0, elapsed) * CATALOG['speed']
    for a, b in zip(points, points[1:]):
        length = math.dist(a, b)
        if remaining <= length:
            t = remaining / length if length else 1
            return [a[0] + (b[0]-a[0])*t, a[1] + (b[1]-a[1])*t]
        remaining -= length
    return points[-1]


def initialize(state, now):
    routine = state.setdefault('life', {'activity': None, 'node': 'yard', 'next_at': now + 12,
        'meals_eaten': 0, 'computer_sessions': 0, 'fishing_sessions': 0, 'history': [], 'demo': None})
    resident.initialize(routine, now)
    return routine


def start_demo(state, now, request_id):
    routine = initialize(state, now)
    if routine.get('demo') and routine['demo']['request_id'] == request_id:
        return
    if routine['activity'] and routine['activity']['status'] not in {'completed', 'interrupted', 'blocked'}:
        raise ValueError('小深正在活动，请等这一段结束后再开始生活验收。')
    routine['demo'] = {'request_id': request_id, 'index': 0, 'status': 'running'}
    routine['next_at'] = now + 8


def interrupt(state, now, reason='先处理庭院里的事情。', event_id=None, status='interrupted'):
    routine = initialize(state, now)
    activity = routine['activity']
    if activity and activity['status'] not in autonomy.TERMINAL and activity.get('effect_applied'):
        return
    # A follow-up that never completed is never credited; keep why it was cut short.
    if activity and activity['status'] not in autonomy.TERMINAL:
        resident.insight.interrupt_intention(routine, activity, reason, now)
    if activity and activity['status'] not in autonomy.TERMINAL:
        if 'autonomous_duration' in activity:
            if activity.get('effect_applied'):
                return
            spec = autonomy.MANOR_ACTIVITIES.get(activity['action'])
            if spec and spec.resumable:
                work = next((s for s in activity['phases'] if s['kind'] == 'construct'), None)
                worked = activity.get('worked_before', 0)
                if work:
                    worked += max(0, min(now, work['end_at']) - work['start_at'])
                if worked > 0 or routine['manor']['rocket'].get('box_at_site'):
                    routine['autonomy']['paused'] = {
                        'action': activity['action'], 'activity_id': activity['id'], 'part': activity['part'],
                        'worked_seconds': worked, 'event_id': event_id, 'duration': activity['autonomous_duration']}
                    activity['worked_seconds'] = worked
                    status = 'paused'
            else:
                settled = next((s for s in activity.get('phases', []) if s['kind'] in _SETTLED_PHASES), None)
                worked = max(0, min(now, settled['end_at']) - settled['start_at']) if settled else 0
                if worked > 0:
                    activity['interrupted_at'] = now
                    activity['partial_ratio'] = autonomy.settle_partial(routine, activity, worked)
            activity.update(lifecycle=status, summary=reason, related_event=event_id,
                            interruption_reason=reason, interrupted=True, finished_at=now,
                            weather_at_end=routine['autonomy']['weather'])
            _record(routine, activity, now, status)
        activity.update(status=status, interrupted_at=now, stopped_position=position(activity, now))
        if activity.get('phases'):
            cursor = activity.get('phase_cursor', 0)
            steps = activity['phases']
            if cursor < len(steps):
                cur = steps[cursor]
                if cur['kind'] in {'walk', 'carry'} and cur['end_at'] > cur['start_at']:
                    prog = (now - cur['start_at']) / (cur['end_at'] - cur['start_at'])
                    if prog >= .5:
                        routine['manor']['at'] = cur['to']
            routine['node'] = 'room' if routine['manor']['at'] in manor.INDOORS else 'yard'
        else:
            routine['node'] = min(NODES, key=lambda name: math.dist(NODES[name], activity['stopped_position']))
        routine['next_at'] = now + 20
        if routine.get('demo'):
            routine['demo']['status'] = 'interrupted'


def apply_effect(routine, activity):
    if activity.get('effect_applied'):
        return
    if 'autonomous_duration' in activity:
        autonomy.advance_needs(routine, activity['leave_at'], asleep=activity['action'] == 'sleep')
    else:
        resident.advance_needs(routine, activity['leave_at'])
    before = json.loads(json.dumps(routine['objects']))
    activity['summary'] = resident.effect(routine, activity)
    if activity.get('blocked_reason') and activity.get('intention_id'):
        resident.insight.intention_blocked(routine, activity)
    action = activity['action']
    key = ('meals_eaten' if action.startswith('eat_') else
           'computer_sessions' if action == 'use_computer' else
           'fishing_sessions' if action == 'fishing' or activity.get('resumes') == 'fishing' else None)
    if key and not activity.get('blocked_reason'):
        routine[key] += 1
        routine['last_' + key + '_at'] = activity['leave_at']
    if activity.get('food') and not activity.get('blocked_reason'):
        routine['last_meal'] = activity['food']
    activity['changes'] = {'before': before, 'after': json.loads(json.dumps(routine['objects']))}
    resident.settle_goal(routine, activity)
    if 'autonomous_duration' in activity:
        activity['weather_at_end'] = routine['autonomy']['weather']
        autonomy.settle(routine, activity)
        if not activity.get('blocked_reason'):
            if activity['action'] == 'build_rocket':
                routine['autonomy']['paused'] = None
                activity['goal_progress'] = {'id': 'rocket', 'before': activity['part'],
                                             'after': routine['manor']['rocket']['stage']}
            elif activity['action'] in ('launch_rocket', 'collect_rocket'):
                activity['goal_progress'] = {'id': 'rocket', 'status': routine['manor']['rocket']['status']}
            elif activity['action'] == 'build_garden' and activity.get('construction_stage'):
                activity['goal_progress'] = {'id': 'garden', 'after': activity['construction_stage']}
    activity['effect_applied'] = True


def _record(routine, activity, at=None, status=None):
    if activity.get('recorded'):
        return
    outcome = status or ('blocked' if activity.get('blocked_reason') else 'completed')
    event = {**activity, 'event_id': activity.get('renovation_event_id', 'life-' + activity['id']), 'kind': 'life',
             'occurred_at': activity['leave_at'] if at is None else at, 'status': outcome}
    if 'autonomous_duration' in activity:
        event.update(lifecycle='failed' if outcome == 'blocked' else outcome,
                     interrupted=outcome in {'interrupted', 'paused', 'cancelled'},
                     finished_at=event['occurred_at'])
        # Execution timelines are kept on the current activity. Past experiences
        # retain outcomes, stable links and boundaries without duplicating paths.
        for key in ('phases', 'approach', 'depart', 'review_at'):
            event.pop(key, None)
        autonomy.record_daily_log(routine, event)
    routine['history'].append(event)
    routine['history'] = routine['history'][-120:]
    activity['recorded'] = True


def _publish_venue(state, routine, activity):
    if activity['action'] != 'build_garden' or activity.get('construction_stage') != 3:
        return
    venue = routine['venues'][0]
    event_id = 'life-' + activity['id']
    state.setdefault('objects', []).append({'id': venue['id'], 'type': 'potted_garden',
        'anchor': venue['anchor'], 'event_id': event_id})
    # A persistent object keeps its originating event even after routine history rolls over.
    state.setdefault('life_records', {})[event_id] = routine['history'][-1]


_SETTLED_PHASES = {'construct', 'read', 'phone', 'device', 'write', 'rest', 'swing', 'look_pond', 'garden'}
_PREPARATION = {'lift', 'sit', 'lie', 'sleep_enter', 'workbench', 'book_pick', 'cast', 'enter_bath', 'feed_pond'}


def _execution_status(activity, at):
    cursor = activity.get('phase_cursor', 0)
    steps = activity.get('phases') or []
    if at <= activity['start_at']:
        return 'pending'
    if cursor < len(steps):
        kind = steps[cursor]['kind']
        if kind in {'walk', 'carry'}:
            return 'moving'
        if kind in _PREPARATION:
            return 'preparing'
    return 'executing'


def _interruption(routine, activity, at, step):
    action = activity['action']
    spec = autonomy.MANOR_ACTIVITIES.get(action)
    if not spec or not spec.interruptible or step['kind'] not in _SETTLED_PHASES:
        return None
    if at - step['start_at'] < spec.minimum_seconds:
        return None
    events = routine['autonomy']['events']
    if routine['autonomy']['weather'] == 'storm' and action in autonomy.OUTDOORS:
        event = next((e for e in reversed(events) if e['kind'] == 'weather' and e['at'] <= at), None)
        return '外面刮起大风雨了，先回屋避一避。', event['id'] if event else None
    urgent_action, urgent_reason = autonomy.urgent(routine, at)
    if urgent_action and urgent_action != action:
        event_id = 'need-' + activity['id']
        autonomy.request_event(routine, 'need', at, event_id, reason=urgent_reason)
        return urgent_reason, event_id
    event = next((e for e in events if e['status'] == 'accepted' and e.get('prompt')), None)
    if event:
        return '有朋友来串门了，先放下手头去招呼。', event['id']
    return None


def _advance_execution(state, routine, activity, now):
    """Process decisions at simulation time even if one tick spans a whole activity."""
    horizon = min(now, activity['leave_at'])
    events = routine['autonomy']['events']
    while not activity.get('interruption'):
        next_event = min((e['at'] for e in events if e['status'] == 'pending'), default=float('inf'))
        at = max(activity['start_at'], min(activity['review_at'], next_event))
        if at > horizon or at >= activity['leave_at']:
            break
        manor.advance_phases(routine, activity, at)
        autonomy.advance_needs(routine, at, asleep=activity['action'] == 'sleep')
        autonomy.handle_events(routine, at, activity)
        autonomy.review_due(routine, at)
        if 6.0 <= autonomy.hour(at) < 7.0:
            autonomy.prepare_morning_plan(routine, at)
        if activity.get('blocked_reason'):
            break
        steps = activity['phases']
        cursor = activity['phase_cursor']
        if cursor >= len(steps):
            break
        step = steps[cursor]
        interruption = _interruption(routine, activity, at, step)
        if interruption:
            reason, event_id = interruption
            # Preserve authored rising, returning the book and putting props away.
            # No interrupted action can reach its normal completion hook.
            skipped = step['end_at'] - at
            step['end_at'] = at
            for tail in steps[cursor + 1:]:
                tail['start_at'] -= skipped
                tail['end_at'] -= skipped
            activity['interruption'] = {'reason': reason, 'event_id': event_id, 'at': at}
            activity['end_at'] -= skipped
            activity['leave_at'] -= skipped
            break
        spec = autonomy.MANOR_ACTIVITIES.get(activity['action'])
        # Minute boundaries update needs during leisure; a shorter transition
        # (arrival or the minimum sitting time) is always processed first.
        review = min(at + 60, step['end_at'])
        if spec and at < step['start_at'] + spec.minimum_seconds:
            review = min(review, step['start_at'] + spec.minimum_seconds)
        activity['review_at'] = review
    manor.advance_phases(routine, activity, min(now, activity['end_at']))
    if activity.get('interruption'):
        autonomy.handle_events(routine, min(now, activity['leave_at']), activity)
    activity['lifecycle'] = _execution_status(activity, now)
    interruption = activity.get('interruption')
    if interruption and now >= activity['leave_at']:
        stopped = activity['leave_at']
        interrupt(state, stopped, interruption['reason'], interruption['event_id'])
        routine['next_at'] = stopped + 1
        return True
    return False


def advance(state, now, busy, expanded=False, courtyard_autonomy=False):
    routine = initialize(state, now)
    autonomous = expanded and not routine.get('manor_demo') and not routine.get('demo')
    if autonomous:
        autonomy.initialize(routine, routine['needs_at'])
        if isinstance(state.get('character'), dict):
            personalities.ensure_identity(state['character'], routine)
    if expanded:
        routine['manor']['enabled'] = True
    # Replay bounded chronological boundaries, never tie progress to a GET or render.
    # Further ticks continue catch-up after long downtime without blocking the server.
    for _ in range(64):
        activity = routine['activity']
        active = activity and activity['status'] not in autonomy.TERMINAL
        boundary = min(now, activity['end_at'] if active else routine['next_at'])
        if expanded:
            manor.advance_delivery(state, routine, boundary)
        pond.settle_to_time(routine, boundary)
        if active and 'autonomous_duration' in activity and 'phases' in activity and 'review_at' in activity and not activity.get('blocked_reason'):
            if _advance_execution(state, routine, activity, now):
                continue
        elif active and activity.get('phases') and not activity.get('blocked_reason'):
            manor.advance_phases(routine, activity, now if not busy else min(now, activity['end_at']))
        if active and now >= activity['leave_at'] and not activity.get('interruption'):
            if not activity.get('effect_applied'):
                if activity['action'] == 'build_garden' and any(
                        obj['anchor'] == resident.GARDEN_ANCHOR and not obj.get('stored') for obj in state.get('objects', [])):
                    activity['blocked_reason'] = '盆栽角的位置已有物件，先保留现状。'
                old_goal = dict(routine['goal'] or {})
                apply_effect(routine, activity)
                if activity['action'] == 'renovate_courtyard' and not activity.get('blocked_reason'):
                    reno_event = courtyard.execute_renovation_step(
                        state, routine, activity['leave_at'], record_activity=False, dynamic_navigation=courtyard_autonomy,
                    )
                    if reno_event:
                        activity['summary'] = reno_event['summary']
                        activity['renovation_step'] = reno_event['step_id']
                        activity['renovation_event_id'] = reno_event['event_id']
                        if reno_event['status'] == 'blocked':
                            activity['blocked_reason'] = reno_event['blocked_reason']
                resident.settle_attention(state, routine, activity)
                _record(routine, activity)
                _publish_venue(state, routine, activity)
                current_goal = routine['goal'] or {}
                event = routine['history'][-1]
                if activity.get('renovation_event_id'):
                    state.setdefault('life_records', {})[event['event_id']] = event
                if ((activity.get('gift_id') or activity['action'] in ('launch_rocket', 'collect_rocket')
                        or activity.get('resumes') == 'collect_rocket') and not activity.get('blocked_reason')):
                    state.setdefault('life_records', {})[event['event_id']] = event
                _retain_goal_events(state, old_goal, current_goal, event)
        if busy:
            interrupt(state, now)
            if not expanded:
                routine['node'] = 'yard'
            routine['next_at'] = now + 12
            return
        if active:
            if now < activity['end_at']:
                if autonomous and 'review_at' not in activity:
                    autonomy.handle_events(routine, now, activity)
                activity['status'] = ('approaching' if now < activity['act_at'] else
                    'acting' if now < activity['leave_at'] else 'departing')
                return
            activity['status'] = 'blocked' if activity.get('blocked_reason') else 'completed'
            if 'autonomous_duration' in activity:
                activity['lifecycle'] = 'failed' if activity.get('blocked_reason') else 'completed'
            activity['finished_at'] = activity['end_at']
            routine['node'] = activity['exit']
            if not activity.get('phases'):
                routine['manor']['at'] = 'room' if routine['node'] == 'room' else 'yard'
            if expanded:
                manor.demo_completed(routine, activity)
            routine['next_at'] = activity['end_at'] + 2
            if routine.get('demo') and routine['demo']['status'] == 'running' and activity['action'] in DEMO:
                routine['demo']['index'] = DEMO.index(activity['action']) + 1
                if routine['demo']['index'] == len(DEMO):
                    routine['demo']['status'] = 'completed'
                    routine['next_at'] = now + 20
        if now < routine['next_at']:
            if autonomous:
                autonomy.handle_events(routine, now)
            pond.settle_to_time(routine, now)
            return
        starts = routine['next_at']
        if autonomous:
            autonomy.advance_needs(routine, starts)
            autonomy.handle_events(routine, starts)
            autonomy.review_due(routine, starts)
            if 6.0 <= autonomy.hour(starts) < 7.0:
                autonomy.prepare_morning_plan(routine, starts)
        else:
            resident.advance_needs(routine, starts)
        demo = routine.get('demo')
        goal_decision = None
        duration = None
        occupied = {obj['anchor'] for obj in state.get('objects', []) if not obj.get('stored')}
        if demo and demo['status'] == 'running':
            action, origin, reason = DEMO[min(demo['index'], len(DEMO) - 1)], 'controlled', '照着平时的节奏走一圈。'
        elif expanded and routine['manor']['carry']:
            action, origin, reason = 'resume_carry', 'routine', '先把刚才没搬完的东西放到原处。'
        elif expanded and routine.get('manor_demo'):
            action, origin, reason = manor.demo_choice(routine), 'manor_demo', '照着平时的样子忙一会儿。'
        elif autonomous:
            if courtyard_autonomy:
                courtyard.maybe_plan_renovation(state, routine, starts)
            action, reason, duration = autonomy.choose(routine, starts, occupied)
            origin = 'routine'
        else:
            action, reason = resident.choose(routine, starts)
            if expanded:
                action, explanation = manor.choose_optional(routine, starts, action)
                reason = explanation or reason
            goal_decision = resident.plan_goal(routine, starts, action)
            if goal_decision and (not expanded or manor.available(goal_decision['selected_action'], routine, starts)):
                action = goal_decision['selected_action']
                if goal_decision['status'] == 'continuing' or goal_decision['baseline_action'] is None:
                    reason = goal_decision['reason']
            else:
                goal_decision = None
            origin = 'routine'
        if action is None:
            routine['next_at'] = now + (1 if routine.get('manor_demo') else 12)
            return
        if action in manor.ACTIONS:
            target, exit_node, label = manor.ACTIONS[action]
            spec = {'target': target, 'exit': exit_node, 'label': label, 'duration': 6}
        else:
            spec = CATALOG['actions'][action]
        try:
            if duration is not None:
                if not autonomy.available(action, routine, starts, occupied):
                    raise ValueError('活动条件已变化，重新选择下一项。')
                # Unity follows named 3D anchors. Legacy pixel coordinates are
                # retained only for old readers of the common snapshot shape.
                approach = [NODES[routine['node']]]
                depart = [NODES[spec['exit']]]
            else:
                approach = route(routine['node'], spec['target'])
                depart = route(spec['target'], spec['exit'])
        except ValueError as error:
            routine['blocked_reason'] = str(error)
            if autonomous:
                rejected = {'id': uuid4().hex, 'action': action, 'origin': origin, 'reason': reason,
                            'start_at': starts, 'leave_at': starts, 'end_at': starts,
                            'autonomous_duration': duration, 'blocked_reason': str(error), 'summary': str(error)}
                autonomy.settle(routine, rejected)
                _record(routine, rejected, starts, 'failed')
            routine['next_at'] = now + 30
            return
        routine.pop('blocked_reason', None)
        resident.insight.expire_intentions(routine, starts)
        resident.insight.defer_intention(routine, action, reason, starts)
        act_at = starts + travel_time(approach) + 1.2
        leave_at = act_at + spec['duration']
        activity = {'id': uuid4().hex, 'action': action, 'origin': origin, 'label': spec['label'],
            'reason': reason, 'food': spec.get('food'), 'status': 'approaching',
            'approach': approach, 'depart': depart, 'exit': spec['exit'],
            'start_at': starts, 'act_at': act_at, 'leave_at': leave_at,
            'end_at': leave_at + travel_time(depart) + 1.2}
        if goal_decision:
            activity['goal_decision'] = goal_decision
        if duration is not None:
            data = routine['autonomy']
            activity.update(autonomous_duration=duration, affordance=autonomy.MANOR_ACTIVITIES[action].anchor,
                            review_at=starts, lifecycle='pending', weather_at_start=data['weather'],
                            internal_reason=data.get('last_internal_reason', ''))
            if action == 'sleep':
                activity['overnight'] = autonomy.hour(starts) >= 23 or autonomy.hour(starts) < 7
            elif action == 'build_rocket' and data['paused']:
                paused = data['paused']
                if paused['part'] == routine['manor']['rocket']['stage']:
                    activity.update(resumed_from=paused['activity_id'], worked_before=paused['worked_seconds'],
                                    autonomous_duration=paused['duration'])
            elif action == 'greet_visitor':
                visitor = next(e for e in data['events'] if e['status'] == 'accepted')
                activity.update(related_event=visitor['id'], visitor=visitor.get('name', '朋友'))
                visitor.update(status='serving', activity_id=activity['id'])
        resident.prepare(routine, activity, occupied)
        if expanded and origin != 'controlled':
            try:
                navigate = (lambda source, target, at, carrying: outdoor_nav.motion(state, source, target, at, carrying)
                            ) if courtyard_autonomy and autonomous else None
                manor.configure(routine, activity, navigate=navigate)
            except outdoor_nav.Unreachable as error:
                activity.update(blocked_reason=str(error), act_at=starts, leave_at=starts, end_at=starts)
            act_at = activity['act_at']
        routine['activity'] = activity
        if duration is not None:
            continue
        # Expose the newly scheduled activity before another boundary is crossed.
        if now < activity['leave_at']:
            activity['status'] = 'acting' if now >= act_at else 'approaching'
            return


def _retain_goal_events(state, previous, current, event):
    old_review = (previous.get('last_decision') or {}).get('event_id')
    new_review = (current.get('last_decision') or {}).get('event_id')
    old_source = previous.get('source_event_id')
    new_source = current.get('source_event_id')
    event_id = event['event_id']
    if event_id not in {new_source, new_review}:
        return
    records = state.setdefault('goal_records', {})
    for prior, latest in ((old_source, new_source), (old_review, new_review)):
        if prior != latest:
            records.pop(prior, None)
    records[event_id] = event


def events(state):
    records = {(item.get('event_id') or ('life-' + item['id'])): item
               for item in state.get('life', {}).get('history', [])}
    for item in state.get('life', {}).get('retained_events', []):
        records[item.get('event_id') or ('life-' + item['id'])] = item
    records.update(state.get('life_records', {}))
    records.update(state.get('goal_records', {}))
    return sorted(({**item, 'id': event_id} for event_id, item in records.items()),
                  key=lambda item: item.get('occurred_at', item.get('leave_at', 0)))
