"""Daily model work is claimed once in the world's SQLite transaction."""
from copy import deepcopy
from uuid import uuid4

from . import autonomy, resident


def claim(routine, at, model, *, world_id='default'):
    data = routine.get('autonomy')
    if not data:
        return None
    if 6.0 <= autonomy.hour(at) < 7.0:
        autonomy.prepare_morning_plan(routine, at)
    plan = data['plans'].get(resident.game_day(at))
    if not plan or any(call['status'] == 'running' for call in plan['calls']):
        return None
    autonomy.review_due(routine, at)
    request = plan.get('request')
    if not request and plan.get('review_at') and not any(c['kind'] == 'review' for c in plan['calls']):
        if any(record.get('status') == 'completed' for record in routine['history']):
            request = {'kind': 'review', 'version': plan['revision'], 'at': at}
    if not request or len(plan['calls']) >= autonomy.CALL_LIMIT:
        return None
    if request['kind'] != 'review' and autonomy.hour(at) >= 23:
        return None
    simulated_failure = data.get('simulate_llm_failure', False)
    if not model and not simulated_failure:
        return None
    data['llm_enabled'] = bool(model)
    plan['request'] = None
    job = {'id': uuid4().hex, 'world_id': world_id, 'day': plan['day'], 'version': request['version'],
           'kind': request['kind'], 'at': at, 'event_id': (request.get('event') or {}).get('id'),
           'model': model, 'simulated_failure': simulated_failure, 'status': 'running'}
    plan['calls'].append(job)
    inputs = autonomy.context(routine, plan, at, request)
    return {**job, 'context': deepcopy(inputs)}


def finish(routine, job, at, raw, error):
    plan = routine['autonomy']['plans'].get(job['day'])
    if not plan:
        return
    call = next((c for c in plan['calls'] if c['id'] == job['id']), None)
    if not call or call['status'] != 'running':
        return
    call['finished_at'] = at
    if plan['revision'] != call['version'] or resident.game_day(at) != job['day']:
        call['status'] = 'superseded'
        return
    if error:
        call.update(status='failed', error=error)
        return
    inputs = dict(job['context'], hour=autonomy.hour(at),
                  previous_plan={**job['context']['previous_plan'], 'completed': plan['completed']})
    try:
        result = autonomy.validate(raw, inputs)
    except ValueError as exc:
        call.update(status='invalid', error=str(exc))
        return
    if job['kind'] == 'review':
        autonomy.reflect_on_day(routine, at, llm_result=result)
    else:
        # Preserve what the fish intended before the change for inspection.
        prior = {key: deepcopy(plan[key]) for key in ('source', 'primary', 'secondary', 'entries', 'reason')}
        plan.setdefault('revisions', []).append({**prior, 'replaced_at': at, 'by_call': call['id']})
        plan.update(result, source='llm')
    call['status'] = 'applied'


def recover(routine, at):
    for plan in routine.get('autonomy', {}).get('plans', {}).values():
        for call in plan['calls']:
            if call['status'] == 'running':
                call.update(status='interrupted', finished_at=at, error='服务在等待模型时重启。')
