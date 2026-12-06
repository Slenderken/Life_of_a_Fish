"""Ornamental pots. Persist a checkpoint at each plant or water activity."""
# Original per-species rates, including the final seeded RNG draw after building the stems.
VARIETIES = {
    'flower_daisy': ('雏菊', 0.1122823296023626),
    'flower_calendula': ('金盏花', 0.11484547177203001),
    'flower_lavender': ('薰衣草', 0.09689534091394163),
}
ACTIONS = {'plant_flowers', 'water_flowers'}


def initialize():
    return {key: {'development': 0., 'moisture': 0.} for key in VARIETIES}


def growth_at(key, state, today):
    """Replay Cottage in Bloom's daily growth and drying from the last interaction."""
    growth, moisture = state['development'], state['moisture']
    rate = VARIETIES[key][1]
    remaining = max(0, today - state.get('growth_day', today))
    # Moisture is exhausted within three days. The rest can be applied at once.
    while remaining and moisture > 0:
        growth = min(1., growth + rate * (.70 + .64 * moisture))
        moisture = max(0., moisture - .42)
        remaining -= 1
    if 'planted_at' in state:
        growth = min(1., growth + remaining * rate * .70)
    return growth, moisture


def snapshot(pots, today):
    result = {}
    for key, state in pots.items():
        growth, moisture = growth_at(key, state, today)
        result[key] = {
            'planted_at': state.get('planted_at'), 'watered_at': state.get('watered_at'),
            'development': growth, 'moisture': moisture,
        }
    return result


def target(pots, action, today, unavailable=()):
    for key, state in pots.items():
        if key in unavailable:
            continue
        if action == 'plant_flowers':
            if 'planted_at' not in state:
                return key
        elif 'planted_at' in state:
            development, moisture = growth_at(key, state, today)
            if development < 1. and moisture <= .42:
                return key
    return None


def complete(pots, key, action, today, at):
    pot = pots[key]
    growth, moisture = growth_at(key, pot, today)
    if action == 'plant_flowers':
        pot.update(planted_at=at, development=.043, moisture=moisture, growth_day=today)
        return f'小深在门廊旁播下了{VARIETIES[key][0]}种子。'
    pot.update(watered_at=at, development=growth, moisture=1., growth_day=today)
    return f'小深给门廊旁的{VARIETIES[key][0]}浇了水。'
