"""Authoritative Willowmere Pond aquaculture simulation synced to unified manor world time.

Preserves Willowmere Pond's exact species, per-fish lifecycle, 75% valid-feeding-day rule,
growth rates, 3-day-streak spawning trigger, 2-day incubation, fry hatching, capacity cap,
and feeding history, while replacing the standalone 100s clock and localStorage with
the manor's unified HK game-day clock and SQLite persistence.
"""
from copy import deepcopy
from datetime import date, datetime, timedelta, timezone
from math import ceil
from random import Random
from uuid import uuid4

ZONE = timezone(timedelta(hours=8))

POND_VERSION = 1

POND_CONFIG = {
    'capacity': 30,
    'valid_feed_ratio': 0.75,
    'maturity_min_age': 4,
    'maturity_min_growth': 0.64,
    'growth_rate_juvenile': 0.102,
    'growth_rate_mature': 0.061,
    'spawn_required_streak': 3,
    'spawn_required_mature_pair': 2,
    'spawn_incubation_days': 2,
    'spawn_batch_size': 3,
    'history_limit': 7,
    'build_min': 0.92,
    'build_max': 1.095,
    'initial_stock_count': 9,
    'max_catchup_days': 365,
}

SPECIES = (
    {
        'kind': 0,
        'key': 'grass_carp',
        'name': 'Grass carp',
        'label': '草鱼',
        'tag': '#7f9256',
        'length': 1.27,
    },
    {
        'kind': 1,
        'key': 'crucian_carp',
        'name': 'Crucian carp',
        'label': '鲫鱼',
        'tag': '#b99156',
        'length': 0.96,
    },
    {
        'kind': 2,
        'key': 'nile_tilapia',
        'name': 'Nile tilapia',
        'label': '罗非鱼',
        'tag': '#749992',
        'length': 1.08,
    },
)


def game_day_key(at):
    return datetime.fromtimestamp(at, ZONE).date().isoformat()


def is_mature(fish, config=POND_CONFIG):
    return (
        fish.get('age', 0) >= config['maturity_min_age']
        and fish.get('growth', 0.0) >= config['maturity_min_growth']
    )


def body_scale(fish):
    spec = SPECIES[fish['kind']]
    growth = max(0.0, min(1.0, float(fish.get('growth', 0.0))))
    build = float(fish.get('build', 1.0))
    return round(spec['length'] * build * (0.32 + (1.04 - 0.32) * growth), 4)


def valid_feed_target(total, config=POND_CONFIG):
    if total <= 0:
        return 0
    return ceil(total * config['valid_feed_ratio'])


def fed_count(pond):
    return sum(1 for fish in pond.get('fish', []) if fish.get('ate', 0))


def is_well_fed_today(pond, config=POND_CONFIG):
    total = len(pond.get('fish', []))
    if total <= 0:
        return True
    return fed_count(pond) >= valid_feed_target(total, config)


def all_fed_today(pond):
    fish = pond.get('fish', [])
    return len(fish) > 0 and all(f.get('ate', 0) for f in fish)


def _new_fish(fish_id, kind, age, growth, born_day, rng, config=POND_CONFIG):
    build = rng.uniform(config['build_min'], config['build_max'])
    return {
        'id': int(fish_id),
        'kind': int(kind),
        'age': int(age),
        'growth': round(max(0.0, min(1.0, float(growth))), 5),
        'born': int(born_day),
        'ate': 0,
        'streak': 0,
        'build': round(build, 4),
    }


def initial_state(day_key, *, seed='willowmere-pond', config=POND_CONFIG):
    rng = Random(f'pond-init:{seed}')
    fish = []
    for i in range(config['initial_stock_count']):
        round_idx = i // 3
        age = 2 if round_idx == 2 else 7 + round_idx
        growth = (0.28 + rng.random() * 0.15) if round_idx == 2 else (0.66 + rng.random() * 0.16)
        fish.append(_new_fish(i + 1, i % len(SPECIES), age, growth, 1, rng, config))
    return {
        'version': POND_VERSION,
        'capacity': config['capacity'],
        'day': 1,
        'day_key': day_key,
        'last_settled_day_key': day_key,
        'paused': False,
        'fish': fish,
        'next_id': len(fish) + 1,
        'history': [],
        'streak': 0,
        'spawn': None,
        'last_hatch': 0,
        'total_fed_events': 0,
        'total_harvested': 0,
        'last_feed': None,
        'last_note': '池塘里的鱼正悠闲游动，从栈桥或水面投喂即可照料它们。',
        'feed_requests': {},
        'seed': str(seed),
    }


def initialize(life, now):
    """Ensure life['pond'] exists and is valid, migrating legacy saves safely."""
    day_key = game_day_key(now)
    existing = life.get('pond')
    if not isinstance(existing, dict) or not isinstance(existing.get('fish'), list):
        seed = (life.get('autonomy') or {}).get('seed') or f'{int(now)}'
        life['pond'] = initial_state(day_key, seed=seed)
        return life['pond']

    pond = existing
    pond.setdefault('version', POND_VERSION)
    pond.setdefault('capacity', POND_CONFIG['capacity'])
    pond.setdefault('day', 1)
    pond.setdefault('day_key', day_key)
    pond.setdefault('last_settled_day_key', pond['day_key'])
    pond.setdefault('paused', False)
    pond.setdefault('next_id', max((f.get('id', 0) for f in pond['fish']), default=0) + 1)
    pond.setdefault('history', [])
    pond.setdefault('streak', 0)
    pond.setdefault('spawn', None)
    pond.setdefault('last_hatch', 0)
    pond.setdefault('total_fed_events', 0)
    pond.setdefault('total_harvested', 0)
    pond.setdefault('last_feed', None)
    pond.setdefault('last_note', '池塘状态已恢复。')
    pond.setdefault('feed_requests', {})
    pond.setdefault('seed', (life.get('autonomy') or {}).get('seed') or 'willowmere-pond')

    # Validate each fish entry defensively on save restore
    valid_fish = []
    for f in pond['fish']:
        if not isinstance(f, dict):
            continue
        kind = f.get('kind')
        if not isinstance(kind, int) or not 0 <= kind < len(SPECIES):
            continue
        valid_fish.append({
            'id': int(f.get('id', pond['next_id'])),
            'kind': kind,
            'age': max(0, int(f.get('age', 0))),
            'growth': round(max(0.0, min(1.0, float(f.get('growth', 0.0)))), 5),
            'born': max(1, int(f.get('born', 1))),
            'ate': 1 if f.get('ate') else 0,
            'streak': max(0, int(f.get('streak', 0))),
            'build': round(max(0.75, min(1.25, float(f.get('build', 1.0)))), 4),
        })
    pond['fish'] = valid_fish[:pond['capacity']]
    return pond


def advance_one_day(pond, next_day_key, *, config=POND_CONFIG):
    """Settle a single aquaculture day using Willowmere Pond's exact growth & breeding rules."""
    fish_list = pond['fish']
    total = len(fish_list)
    fed = sum(1 for f in fish_list if f.get('ate', 0))
    good = total > 0 and fed >= valid_feed_target(total, config)

    pond['history'].append({
        'day': pond['day'],
        'day_key': pond['day_key'],
        'fed': fed,
        'total': total,
        'good': good,
    })
    if len(pond['history']) > config['history_limit']:
        pond['history'] = pond['history'][-config['history_limit']:]

    pond['streak'] = (pond['streak'] + 1) if good else 0
    grew = 0
    for f in fish_list:
        f['age'] += 1
        f['streak'] = (f.get('streak', 0) + 1) if f.get('ate', 0) else 0
        if f.get('ate', 0) and f['growth'] < 1.0:
            rate = (
                config['growth_rate_mature']
                if f['growth'] >= config['maturity_min_growth']
                else config['growth_rate_juvenile']
            )
            f['growth'] = round(max(0.0, min(1.0, f['growth'] + rate * f['build'])), 5)
            grew += 1
        f['ate'] = 0

    pond['day'] += 1
    pond['day_key'] = next_day_key
    pond['last_settled_day_key'] = next_day_key

    note = (
        f'昨夜有 {grew} 条鱼长大了些，今天继续投喂可保持成长。'
        if grew
        else '鱼塘迎来了新的一天，持续投喂有助于鱼群成长。'
    )
    hatched_batch = 0
    hatched_kind = None
    spawn_started_kind = None
    spawn_cancelled = False

    if not good and pond.get('spawn'):
        pond['spawn'] = None
        spawn_cancelled = True
        note = '投喂不足，繁殖周期已暂停；连续有效投喂可重新开启。'

    spawn = pond.get('spawn')
    if spawn and pond['day'] >= spawn['day']:
        kind = spawn['kind']
        batch = min(config['spawn_batch_size'], pond['capacity'] - len(fish_list))
        rng = Random(f"pond-hatch:{pond.get('seed', 'w')}:{pond['day']}:{kind}")
        for _ in range(max(0, batch)):
            baby = _new_fish(pond['next_id'], kind, 0, 0.0, pond['day'], rng, config)
            pond['next_id'] += 1
            fish_list.append(baby)
        pond['spawn'] = None
        pond['last_hatch'] = pond['day']
        pond['streak'] = 0
        hatched_batch = max(0, batch)
        hatched_kind = kind
        if hatched_batch > 0:
            note = f'{hatched_batch} 条{SPECIES[kind]["label"]}鱼苗在水草间孵化出来了！'

    if (
        not pond.get('spawn')
        and pond['streak'] >= config['spawn_required_streak']
        and len(fish_list) < pond['capacity']
        and pond['day'] > pond.get('last_hatch', 0)
    ):
        eligible = []
        for spec in SPECIES:
            k = spec['kind']
            mature_streak_count = sum(
                1
                for f in fish_list
                if f['kind'] == k
                and is_mature(f, config)
                and f.get('streak', 0) >= config['spawn_required_streak']
            )
            if mature_streak_count >= config['spawn_required_mature_pair']:
                pop = sum(1 for f in fish_list if f['kind'] == k)
                eligible.append((pop, k, mature_streak_count))
        eligible.sort(key=lambda item: (item[0], item[1]))
        if eligible:
            chosen_kind = eligible[0][1]
            pond['spawn'] = {
                'kind': chosen_kind,
                'day': pond['day'] + config['spawn_incubation_days'],
            }
            spawn_started_kind = chosen_kind
            note = f'{SPECIES[chosen_kind]["label"]}进入繁殖期，保持连续投喂 2 天后将孵化鱼苗。'

    pond['last_note'] = note
    return {
        'day': pond['day'],
        'day_key': next_day_key,
        'fed': fed,
        'total': total,
        'good': good,
        'grew': grew,
        'hatched_batch': hatched_batch,
        'hatched_kind': hatched_kind,
        'spawn_started_kind': spawn_started_kind,
        'spawn_cancelled': spawn_cancelled,
        'note': note,
    }


def settle_to_time(life, now, *, paused=False, config=POND_CONFIG):
    """Idempotently settle any crossed HK game days up to `now`.

    - Same game day never settles twice.
    - Paused state freezes aquaculture time.
    - Missed days without actual feeding settle with fed=0 (never fabricating auto-feeds).
    """
    pond = initialize(life, now)
    if paused or pond.get('paused'):
        return []

    current_key = game_day_key(now)
    last_key = pond.get('day_key') or current_key
    try:
        last_d = date.fromisoformat(last_key)
        curr_d = date.fromisoformat(current_key)
    except ValueError:
        pond['day_key'] = current_key
        pond['last_settled_day_key'] = current_key
        return []

    delta = (curr_d - last_d).days
    if delta <= 0:
        return []

    steps = min(delta, config['max_catchup_days'])
    # If delta somehow exceeds cap, fast-anchor start date so final day_key matches current_key
    start_d = curr_d - timedelta(days=steps)
    results = []
    for step_idx in range(1, steps + 1):
        step_key = (start_d + timedelta(days=step_idx)).isoformat()
        results.append(advance_one_day(pond, step_key, config=config))
    return results


def set_paused(life, paused, now):
    pond = initialize(life, now)
    pond['paused'] = bool(paused)
    if not pond['paused']:
        # Anchor day_key without retro-settling paused days
        pond['day_key'] = game_day_key(now)
    return pond


def record_feeding(
    life,
    now,
    *,
    source='player',
    fed_fish_ids=None,
    ration_count=None,
    target=None,
    request_id=None,
    event_id=None,
    scatter_only=False,
    config=POND_CONFIG,
):
    """Unified feeding handler shared by player clicks/buttons and AI feed_fish activity.

    - Settles any crossed game days before applying today's feeding.
    - If `fed_fish_ids` is provided (from 3D pellet bite detection), marks those exact fish fed.
    - If `scatter_only` is True, records a throw event for 3D visual playback without force-marking
      fish yet (fish will be marked as they bite pellets, or on AI activity commit).
    - Otherwise distributes `ration_count` (defaults to full stock ration from pier) across unfed
      fish first, matching Willowmere Pond's `assignPellets` unfed-first priority.
    """
    settle_to_time(life, now, config=config)
    pond = life['pond']
    if pond.get('paused'):
        return {'fed_now': [], 'fed_today': fed_count(pond), 'total': len(pond['fish']), 'paused': True}

    requests = pond.setdefault('feed_requests', {})
    if request_id and request_id in requests:
        return deepcopy(requests[request_id])

    fish_list = pond['fish']
    by_id = {f['id']: f for f in fish_list}
    newly_fed = []

    if fed_fish_ids is not None:
        for fid in fed_fish_ids:
            f = by_id.get(int(fid))
            if f is not None and not f.get('ate', 0):
                f['ate'] = 1
                newly_fed.append(f['id'])
    elif not scatter_only:
        unfed = [f for f in fish_list if not f.get('ate', 0)]
        count = len(fish_list) if ration_count is None else max(0, int(ration_count))
        for f in unfed[:count]:
            f['ate'] = 1
            newly_fed.append(f['id'])

    if newly_fed or scatter_only or target is not None:
        pond['total_fed_events'] = pond.get('total_fed_events', 0) + (1 if not fed_fish_ids else 0)
        if not fed_fish_ids or scatter_only:
            pond['last_feed'] = {
                'id': event_id or (request_id or uuid4().hex),
                'source': source,
                'at': now,
                'target': list(target) if target is not None else None,
                'ration_count': len(fish_list) if ration_count is None else int(ration_count),
                'newly_fed_count': len(newly_fed),
            }

    today_fed = fed_count(pond)
    total = len(fish_list)
    if total == 0:
        pond['last_note'] = '池塘里暂时没有鱼。'
    elif today_fed >= total:
        pond['last_note'] = f'今天全部 {total} 条鱼都吃饱了，今日计为有效投喂日。'
    elif today_fed >= valid_feed_target(total, config):
        pond['last_note'] = f'今日已有 {today_fed}/{total} 条鱼进食（已达 75% 有效投喂标准）。'
    elif today_fed > 0:
        pond['last_note'] = f'今日已有 {today_fed}/{total} 条鱼进食，继续投喂可达成有效投喂日。'

    result = {
        'fed_now': newly_fed,
        'fed_today': today_fed,
        'total': total,
        'well_fed': is_well_fed_today(pond, config),
        'day': pond['day'],
        'day_key': pond['day_key'],
        'note': pond['last_note'],
    }
    if request_id:
        requests[request_id] = deepcopy(result)
        if len(requests) > 64:
            for old_key in list(requests.keys())[:-64]:
                requests.pop(old_key, None)
    return result


def can_harvest(life, *, min_keep=0):
    pond = life.get('pond')
    if not isinstance(pond, dict):
        return True
    return len(pond.get('fish', [])) > min_keep


def harvest_fish(life, now, *, seed='catch', species_kind=None, min_keep=0):
    """Harvest one real fish from the pond (preferring mature fish) so pond stock & tank inventory stay consistent."""
    settle_to_time(life, now)
    pond = life['pond']
    fish_list = pond['fish']
    if len(fish_list) <= min_keep:
        return None

    candidates = [f for f in fish_list if species_kind is None or f['kind'] == species_kind]
    if not candidates:
        candidates = list(fish_list)

    mature_candidates = [f for f in candidates if is_mature(f)]
    pool = mature_candidates if mature_candidates else candidates
    rng = Random(f'pond-harvest:{seed}')
    # Prefer largest / most grown fish with slight randomness
    pool.sort(key=lambda f: (-f['growth'], -f['age'], f['id']))
    top_slice = pool[:min(3, len(pool))]
    chosen = rng.choice(top_slice)
    fish_list.remove(chosen)
    pond['total_harvested'] = pond.get('total_harvested', 0) + 1
    spec = SPECIES[chosen['kind']]
    pond['last_note'] = f'从鱼塘捕捞了一条{spec["label"]}，当前池内剩余 {len(fish_list)} 条鱼。'

    # If remaining stock drops below breeding pair requirement for active spawn species, pause spawn
    spawn = pond.get('spawn')
    if spawn and sum(1 for f in fish_list if f['kind'] == spawn['kind'] and is_mature(f)) < POND_CONFIG['spawn_required_mature_pair']:
        pond['spawn'] = None

    return {
        'id': chosen['id'],
        'kind': chosen['kind'],
        'key': spec['key'],
        'name': spec['name'],
        'label': spec['label'],
        'age': chosen['age'],
        'growth': chosen['growth'],
        'mature': is_mature(chosen),
        'caught_at': now,
    }


def public_view(life, now=None, *, config=POND_CONFIG):
    """Return a clean read-only snapshot of pond state for /api/world and UI."""
    pond = life.get('pond')
    if not isinstance(pond, dict):
        if now is None:
            return None
        pond = initialize(life, now)

    fish_list = pond.get('fish', [])
    total = len(fish_list)
    today_fed = fed_count(pond)
    threshold = valid_feed_target(total, config)
    mature_count = sum(1 for f in fish_list if is_mature(f, config))
    juvenile_count = total - mature_count

    species_counts = []
    for spec in SPECIES:
        k = spec['kind']
        count = sum(1 for f in fish_list if f['kind'] == k)
        mat = sum(1 for f in fish_list if f['kind'] == k and is_mature(f, config))
        species_counts.append({
            'kind': k,
            'key': spec['key'],
            'name': spec['name'],
            'label': spec['label'],
            'tag': spec['tag'],
            'count': count,
            'mature': mat,
            'juvenile': count - mat,
        })

    spawn = pond.get('spawn')
    spawn_view = None
    if isinstance(spawn, dict) and 0 <= spawn.get('kind', -1) < len(SPECIES):
        sp_spec = SPECIES[spawn['kind']]
        spawn_view = {
            'kind': spawn['kind'],
            'label': sp_spec['label'],
            'name': sp_spec['name'],
            'hatch_day': spawn['day'],
            'days_left': max(0, spawn['day'] - pond.get('day', 1)),
        }

    return {
        'version': pond.get('version', POND_VERSION),
        'day': pond.get('day', 1),
        'day_key': pond.get('day_key', ''),
        'paused': bool(pond.get('paused', False)),
        'capacity': pond.get('capacity', config['capacity']),
        'total': total,
        'mature_count': mature_count,
        'juvenile_count': juvenile_count,
        'fed_today': today_fed,
        'valid_feed_target': threshold,
        'well_fed_today': total > 0 and today_fed >= threshold,
        'streak': pond.get('streak', 0),
        'spawn': spawn_view,
        'last_hatch': pond.get('last_hatch', 0),
        'species': species_counts,
        'history': deepcopy(pond.get('history', [])[-config['history_limit']:]),
        'fish': [
            {
                'id': f['id'],
                'kind': f['kind'],
                'age': f['age'],
                'growth': f['growth'],
                'born': f['born'],
                'ate': f['ate'],
                'streak': f['streak'],
                'build': f['build'],
                'mature': is_mature(f, config),
                'scale': body_scale(f),
            }
            for f in fish_list
        ],
        'last_feed': deepcopy(pond.get('last_feed')),
        'last_note': pond.get('last_note', ''),
        'total_harvested': pond.get('total_harvested', 0),
        'rules': {
            'valid_feed_ratio': config['valid_feed_ratio'],
            'spawn_required_streak': config['spawn_required_streak'],
            'spawn_incubation_days': config['spawn_incubation_days'],
            'spawn_batch_size': config['spawn_batch_size'],
            'maturity_min_age': config['maturity_min_age'],
            'maturity_min_growth': config['maturity_min_growth'],
        },
    }
