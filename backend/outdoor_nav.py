"""Authoritative lawn routing and furnishing clearance for the Three.js estate."""
from bisect import bisect_right
from collections import deque
from functools import cached_property, lru_cache
from heapq import heappop, heappush
from itertools import pairwise
from math import ceil, dist, floor, hypot, sqrt
from pathlib import Path
from time import perf_counter
import json

STEP = 20  # Layout units. The resident's walking envelope has a 13-unit radius.
RADIUS = 13
STONE_WEIGHT = .67
WALK, CARRY = 37., 30.
INDOOR = {"room", "tank", "hearth", "stove", "sink", "desk", "shelf", "sofa", "bed", "table", "bath_door", "display"}

# Surveyed from the split-rail posts of Estate.glb. The mailbox's short gate approach
# is the only route across this fence. The porch and stair foot share the "yard" portal.
FENCE = [(1233, 275), (1110, 417), (966, 538), (857, 600), (798, 621), (736, 628), (673, 623),
         (552, 589), (442, 530), (240, 381), (143, 301), (63, 205), (0, 96), (-50, -19),
         (-89, -138), (-99, -200), (-96, -263), (-58, -382), (10, -487), (112, -559),
         (171, -579), (234, -580), (296, -570), (413, -527), (510, -448), (563, -416),
         (623, -427), (732, -489), (827, -571), (950, -712), (1050, -789), (1156, -855),
         (1216, -874), (1278, -872), (1333, -842), (1474, -718), (1552, -620), (1604, -506),
         (1617, -381), (1602, -257), (1562, -138), (1502, -28), (1384, 118)]
# Short approaches to interaction endpoints inside a fixture, on a ramp or beyond the fence.
# Layout.json supplies their exact last point and (for the pier) the authored ramp steps.
APPROACH = {
    "dock": [(760, 1., 55.)],
    "workshop": [(1138, 1., -530.)],
    "swing": [(862, 1., -321.)],
    "mailbox": [(1288, 1., 158.), (1314, 1., 193.), (1341, 1., 218.)],
    "chopping_block": [(1248, 1., -467.)],
}

# Simplified upright footprints from the props' authored geometry, in layout units (at uniform 52u/m).
FOOTPRINTS = {
    "wooden_bench": (44, 22), "tea_stool": (34, 34), "herb_planter": (46, 32),
    "bamboo_pot": (44, 24), "garden_lantern": (34, 34), "string_lights": (96, 18),
    "stone_ornament": (30, 30),
    "bench_curved": (86, 44), "chair_garden": (40, 42), "table_tea": (50, 50),
    "table_picnic": (92, 76), "swing_garden": (98, 60), "chair_lounge": (42, 94),
    "pergola_wooden": (102, 94),
    "planter_wooden": (52, 26), "plant_wildflowers": (42, 42), "pot_terracotta": (24, 24),
    "pot_ceramic": (32, 32), "basket_hanging_stand": (34, 42), "bush_hydrangea": (48, 48),
    "bush_lavender": (40, 40), "shrub_ornamental": (44, 44), "tree_decorative": (76, 76),
    "trellis_roses": (54, 24), "bed_vegetable": (86, 52),
    "lantern_post_wood": (28, 36), "lantern_hanging": (28, 36), "lantern_pathway": (20, 20),
    "lantern_candle": (24, 24),
    "decor_birdbath": (42, 42), "decor_fountain": (86, 86), "decor_wishing_well": (74, 68),
    "decor_birdhouse": (24, 24), "decor_windchimes": (52, 22), "decor_garden_sign": (40, 22),
    "decor_stepping_stones": (62, 50), "decor_wooden_fence": (84, 18), "decor_garden_arch": (98, 42),
    "decor_rock_cluster": (52, 44),
    "prop_watering_can": (20, 32), "prop_tool_rack": (52, 26), "prop_storage_crate": (38, 28),
    "prop_harvest_basket": (30, 30), "prop_firewood_stack": (70, 40), "prop_tea_set_table": (48, 48),
    "prop_wheelbarrow": (38, 84), "prop_water_barrel": (38, 42), "prop_scarecrow": (54, 28),
}
GRID_FOOTPRINTS = {
    "bench_curved": (2, 1), "table_picnic": (2, 2),
    "swing_garden": (2, 2), "chair_lounge": (1, 2), "pergola_wooden": (2, 2),
    "bed_vegetable": (2, 1), "string_lights": (2, 1), "decor_fountain": (2, 2),
    "decor_wishing_well": (2, 2), "decor_wooden_fence": (2, 1), "decor_garden_arch": (2, 1),
    "tree_decorative": (2, 2), "prop_firewood_stack": (2, 1), "prop_wheelbarrow": (1, 2),
}
METRICS = {key: deque(maxlen=1024) for key in ("search_ms", "update_ms", "validation_ms")}
COUNTS = {"searches": 0, "updates": 0, "validations": 0, "replans": 0}


class Unreachable(ValueError):
    pass


def metrics():
    return {**COUNTS, **{key: list(samples) for key, samples in METRICS.items()}}


def _sample(key, start):
    METRICS[key].append((perf_counter() - start) * 1000)


def _xz(point):
    return (point[0], point[2])


def _ground(point):
    return (point[0], 1., point[1])


def _grid_world(x, y):
    return (640 + x * 56, -195 + y * 48)


def _lerp(a, b, t):
    return tuple(x + (y - x) * t for x, y in zip(a, b))


def _closed(poly):
    return tuple(zip(poly, (*poly[1:], poly[0])))


def _distance_sq(p, edge):
    (ax, az), (bx, bz) = edge
    dx, dz = bx - ax, bz - az
    t = max(0., min(1., ((p[0] - ax) * dx + (p[1] - az) * dz) / (dx * dx + dz * dz)))
    return (p[0] - ax - dx * t) ** 2 + (p[1] - az - dz * t) ** 2


def _inside(p, edges):
    x, z = p
    inside = False
    for (ax, az), (bx, bz) in edges:
        if (az > z) != (bz > z) and x < (bx - ax) * (z - az) / (bz - az) + ax:
            inside = not inside
    return inside


def _bbox(points, pad=0):
    return (min(p[0] for p in points) - pad, min(p[1] for p in points) - pad,
            max(p[0] for p in points) + pad, max(p[1] for p in points) + pad)


def _in_box(p, box):
    return box[0] <= p[0] <= box[2] and box[1] <= p[1] <= box[3]


def _crosses(a, b, box):
    # Clip a segment against the inflated footprint in two dimensions.
    low, high = 0., 1.
    for first, last, lo, hi in zip(a, b, box[:2], box[2:]):
        delta = last - first
        if abs(delta) < 1e-6:
            if first < lo or first > hi:
                return False
        else:
            u, v = sorted(((lo - first) / delta, (hi - first) / delta))
            low, high = max(low, u), min(high, v)
            if low > high:
                return False
    return True


def _rectangle(kind, grid, turns, clearance=RADIUS):
    cw, cd = GRID_FOOTPRINTS.get(kind, (1, 1))
    if turns % 2:
        cw, cd = cd, cw
    x, z = _grid_world(grid[0] + (cw - 1) * 0.5, grid[1] + (cd - 1) * 0.5)
    width, depth = FOOTPRINTS.get(kind, (20, 20))
    if turns % 2:
        width, depth = depth, width
    dx, dz = width / 2 + clearance, depth / 2 + clearance
    return (x - dx, z - dz, x + dx, z + dz)


def _shapes(state, exclude=None):
    return tuple(sorted({_rectangle(obj.get("type"), obj["grid"], obj.get("turns", 0))
                         for obj in state.get("objects", []) if obj.get("grid") and not obj.get("stored")
                         and obj.get("id") != exclude}))


class Terrain:
    def __init__(self):
        from . import courtyard
        estate = Path(__file__).resolve().parent.parent / "fish-manor-three"
        layout = next(p for p in (estate / "public/data/Layout.json", estate / "dist/data/Layout.json") if p.is_file())
        self.anchors = json.loads(layout.read_text(encoding='utf-8'))["anchors"]
        self.fence = _closed(FENCE)
        polygons = [tuple(_grid_world(*p) for p in poly) for _, poly in courtyard.OBSTACLES]
        polygons.append(((-20., -465.), (451., -465.), (451., 192.), (-20., 192.)))
        self.obstacles = tuple((_bbox(poly, RADIUS), _closed(poly)) for poly in polygons)
        self.fixtures = tuple((_grid_world(x, z), max(5., radius * 48 - RADIUS) + RADIUS)
                              for _, x, z, radius in courtyard.FIXTURES)
        self.stones = tuple(edge for path in courtyard.STONE_PATHS for edge in pairwise(path))
        self.stone_radius = courtyard.STONE_RADIUS
        self.nodes = frozenset((x, z) for x in range(-100, 1621, STEP) for z in range(-880, 641, STEP)
                               if self.walkable((x, z)))
        weights = {p: self.weight(p) for p in self.nodes}
        self.edges = {a: self._edges(a, weights) for a in self.nodes}
        self.spurs = {anchor: self._spur(anchor) for anchor in self.anchors if anchor not in INDOOR}
        self.entrances = {anchor: self.connections(_xz(spur[0]), ()) for anchor, spur in self.spurs.items()}
        if any(not nodes for nodes in self.entrances.values()):
            raise ValueError(f"Outdoor approach missing: {[k for k, v in self.entrances.items() if not v]}")
        self.protected = tuple((_xz(a), _xz(b), key) for key, spur in self.spurs.items()
                               for a, b in (tuple(pairwise(spur)) or ((spur[0], spur[0]),)))

    @lru_cache(maxsize=16000)
    def walkable(self, p):
        for center, radius in self.fixtures:
            if (p[0] - center[0]) ** 2 + (p[1] - center[1]) ** 2 < radius ** 2:
                return False
        clearance = RADIUS ** 2
        for bbox, edges in self.obstacles:
            if _in_box(p, bbox) and (_inside(p, edges) or any(_distance_sq(p, e) < clearance for e in edges)):
                return False
        return _inside(p, self.fence) and all(
            (_bbox_separated(p, edge, RADIUS) or _distance_sq(p, edge) >= clearance) for edge in self.fence)

    @lru_cache(maxsize=8000)
    def weight(self, p):
        return STONE_WEIGHT if any(not _bbox_separated(p, edge, self.stone_radius)
                                   and _distance_sq(p, edge) <= self.stone_radius ** 2
                                   for edge in self.stones) else 1.

    def _edges(self, a, weights):
        x, z = a
        edges = []
        for dx, dz in ((-STEP, 0), (STEP, 0), (0, -STEP), (0, STEP),
                       (-STEP, -STEP), (-STEP, STEP), (STEP, -STEP), (STEP, STEP)):
            b = (x + dx, z + dz)
            if b in weights and (not dx or not dz or ((x + dx, z) in weights and (x, z + dz) in weights)):
                if self.walkable((x + dx / 2, z + dz / 2)):
                    edges.append((b, hypot(dx, dz) * (weights[a] + weights[b]) / 2))
        return tuple(edges)

    def clear(self, a, b, shapes):
        if any(_crosses(a, b, shape) for shape in shapes):
            return False
        n = max(1, ceil(dist(a, b) / 7))
        return all(self.walkable(_lerp(a, b, i / n)) for i in range(1, n))

    def connections(self, p, shapes):
        snap = tuple(round(v / STEP) * STEP for v in p)
        nearby = ((snap[0] + dx, snap[1] + dz) for dx in (-STEP, 0, STEP) for dz in (-STEP, 0, STEP))
        return tuple(n for n in sorted(nearby, key=lambda n: dist(n, p)) if n in self.nodes and self.clear(p, n, shapes)
                     and not any(_in_box(n, shape) for shape in shapes))

    def _spur(self, key):
        anchor = self.anchors[key]
        endpoint = tuple(anchor["position"])
        if key in APPROACH:
            start = APPROACH[key]
            tail = tuple(map(tuple, anchor["leg"][2:])) if key == "dock" else (endpoint,)
            if self.walkable(_xz(start[0])) and self.connections(_xz(start[0]), ()):
                return (*start, *tail)
        if self.walkable(_xz(endpoint)) and self.connections(_xz(endpoint), ()):
            return (endpoint,)
        # Some activity poses intentionally touch the thing they interact with.
        # Enter only over the last few units from its closest clear lawn cell.
        nearest = min(self.nodes, key=lambda node: dist(node, _xz(endpoint)))
        return (_ground(nearest), endpoint)


def _bbox_separated(p, edge, pad):
    (ax, az), (bx, bz) = edge
    return (p[0] < min(ax, bx) - pad or p[0] > max(ax, bx) + pad
            or p[1] < min(az, bz) - pad or p[1] > max(az, bz) + pad)


@lru_cache(maxsize=1)
def terrain():
    return Terrain()


@lru_cache(maxsize=128)
def _mask(shape):
    x0, z0, x1, z1 = shape
    xs = range(ceil((x0 - STEP * 1.42) / STEP) * STEP, floor((x1 + STEP * 1.42) / STEP) * STEP + 1, STEP)
    zs = range(ceil((z0 - STEP * 1.42) / STEP) * STEP, floor((z1 + STEP * 1.42) / STEP) * STEP + 1, STEP)
    return frozenset((a, b) for x in xs for z in zs for a in ((x, z),)
                     for b, _ in terrain().edges.get(a, ()) if _crosses(a, b, shape))


class Field:
    def __init__(self, shapes):
        self.shapes = shapes
        self.disabled = frozenset().union(*(_mask(shape) for shape in shapes))
        self.map = terrain()

    @cached_property
    def reached(self):
        start = self.connect("yard")
        seen = set(start)
        pending = deque(start)
        while pending:
            a = pending.popleft()
            for b, _ in self.map.edges[a]:
                if b not in seen and (a, b) not in self.disabled:
                    seen.add(b)
                    pending.append(b)
        return seen

    def connect(self, key):
        p = _xz(self.map.spurs[key][0])
        return tuple(n for n in self.map.entrances[key] if not any(_crosses(p, n, box) for box in self.shapes))

    def search(self, start, end):
        began = perf_counter()
        COUNTS["searches"] += 1
        try:
            if dist(start, end) < .01:
                return (start,)
            starts = self.map.connections(start, self.shapes)
            ends = set(self.map.connections(end, self.shapes))
            if not starts or not ends:
                return None
            # The exact endpoints are connected to the same graph as the grid. A clear
            # direct segment wins when its ground weighting is at least as good.
            scores = {n: dist(start, n) for n in starts}
            frontier = [(g + dist(n, end) * STONE_WEIGHT, g, n) for n, g in scores.items()]
            frontier.sort()
            parent = {}
            best = None
            best_cost = float("inf")
            while frontier:
                f, cost, a = heappop(frontier)
                if f >= best_cost:
                    break
                if cost != scores[a]:
                    continue
                if a in ends and cost + dist(a, end) < best_cost:
                    best, best_cost = a, cost + dist(a, end)
                for b, edge_cost in self.map.edges[a]:
                    next_cost = cost + edge_cost
                    if (a, b) in self.disabled or next_cost >= scores.get(b, float("inf")):
                        continue
                    parent[b] = a
                    scores[b] = next_cost
                    heappush(frontier, (next_cost + dist(b, end) * STONE_WEIGHT, next_cost, b))
            if best is None:
                return None
            points = [end, best]
            while best in parent:
                best = parent[best]
                points.append(best)
            points.append(start)
            points.reverse()
            return self.smooth(points)
        finally:
            _sample("search_ms", began)

    def smooth(self, points):
        def cost(a, b):
            length = dist(a, b)
            n = max(1, ceil(length / 20))
            return length * sum(self.map.weight(_lerp(a, b, (i + .5) / n)) for i in range(n)) / n

        costs = [0.]
        for a, b in pairwise(points):
            costs.append(costs[-1] + cost(a, b))
        pull = [points[0]]
        i = 0
        while i < len(points) - 1:
            j = min(len(points) - 1, i + 12)
            while j > i + 1 and (
                cost(points[i], points[j]) > (costs[j] - costs[i]) * 1.035
                or not self.map.clear(points[i], points[j], self.shapes)
            ):
                j -= 1
            if points[j] != pull[-1]:
                pull.append(points[j])
            i = j
        smooth = [pull[0]]
        for a, b, c in zip(pull, pull[1:], pull[2:]):
            trim = min(15., dist(a, b) * .24, dist(b, c) * .24)
            w, v = _lerp(b, a, trim / dist(a, b)), _lerp(b, c, trim / dist(b, c))
            curve = [_lerp(_lerp(w, b, t), _lerp(b, v, t), t) for t in (0., .25, .5, .75, 1.)]
            if all(self.map.walkable(p) and not any(_in_box(p, box) for box in self.shapes) for p in curve) and all(
                    self.map.clear(start, end, self.shapes) for start, end in pairwise([smooth[-1], *curve, c])):
                smooth.extend(curve)
            else:
                smooth.append(b)
        if pull[-1] != smooth[-1]:
            smooth.append(pull[-1])
        return tuple(smooth)


@lru_cache(maxsize=12)
def field(shapes):
    return Field(shapes)


def _indoor_curve(points):
    # Same trimming as ManorRoute, including the unchanged stair elevations.
    out = [points[0]]
    for a, b, c in zip(points, points[1:], points[2:]):
        trim = min(12., dist(a, b) * .25, dist(b, c) * .25)
        if trim < .1 or abs(a[1] - b[1]) > 2 or abs(c[1] - b[1]) > 2:
            out.append(b)
            continue
        u, v = _lerp(b, a, trim / dist(a, b)), _lerp(b, c, trim / dist(b, c))
        out.extend(_lerp(_lerp(u, b, i / 8), _lerp(b, v, i / 8), i / 8) for i in range(9))
    return (*out, points[-1])


@lru_cache(maxsize=196)
def route(source, target, shapes):
    if source in INDOOR and target in INDOOR:
        return None
    nav = field(shapes)
    left = _approach(nav.map, source)
    right = _approach(nav.map, target)
    lane = nav.search(_xz(left[0]), _xz(right[0]))
    if lane is None:
        raise Unreachable("小深现在到不了这处活动地点。")
    return _join(left[::-1], lane, right)


def _approach(map_, anchor):
    if anchor in INDOOR:
        return _indoor_curve(tuple(map(tuple, map_.anchors[anchor]["leg"])))
    return map_.spurs[anchor]


def _join(prefix, lawn, suffix):
    points = (*prefix, *map(_ground, lawn[1:-1]), *suffix)
    if dist(points[0], points[-1]) < .001 and len(points) == 2:
        points = points[:1]
    return _path(points, len(prefix) - 1, len(points) - len(suffix))


def _path(points, first, last):
    d = [0.]
    for a, b in pairwise(points):
        d.append(d[-1] + dist(a, b))
    return {"points": points, "lengths": d, "lawn": (max(0, first), max(0, last))}


def motion(state, source, target, at, carrying=False):
    path = route(source, target, _shapes(state))
    if path is None:
        return None
    return {**path, "at": at, "speed": CARRY if carrying else WALK, "offset": 0.}


def _position(motion_, at):
    points, lengths = motion_["points"], motion_["lengths"]
    distance = min(lengths[-1], max(0., at - motion_["at"]) * motion_["speed"])
    i = min(len(points) - 2, bisect_right(lengths, distance) - 1)
    if i < 0 or lengths[i + 1] <= lengths[i]:
        return points[0], distance, 0
    return _lerp(points[i], points[i + 1], (distance - lengths[i]) / (lengths[i + 1] - lengths[i])), distance, i


def _current(state, at):
    routine = state.get("life", {})
    activity = routine.get("activity") or {}
    anchor = routine.get("manor", {}).get("at", "yard")
    if activity.get("status") not in {"completed", "blocked", "interrupted", "cancelled", "paused", "failed"}:
        for step in activity.get("phases", ()):
            if step["start_at"] > at:
                break
            if step["start_at"] <= at < step["end_at"] and "motion" in step:
                move = step["motion"]
                point, length, _ = _position(move, at)
                return point, move["lengths"][move["lawn"][0]] <= length <= move["lengths"][move["lawn"][1]]
            anchor = step["to"] if step["end_at"] <= at or step["kind"] not in ("walk", "carry") else step["from"]
    map_ = terrain()
    if anchor in map_.spurs:
        spur = map_.spurs[anchor]
        return spur[-1], len(spur) == 1
    return None, False


@lru_cache(maxsize=48)
def _legacy_walk(source, target):
    """Use the old viewer's authored legs only for movement already saved before this update."""
    anchor = terrain().anchors
    east = {"workshop", "site", "chopping_block", "ignite", "swing", "mailbox"}
    direct = {"workshop", "site", "chopping_block", "ignite"}
    outer = east | {"dock", "vegetables"}
    if source not in anchor or target not in anchor:
        return ()
    if {source, target} <= direct:
        return (anchor[source]["position"], anchor[target]["position"])
    a, b = anchor[source]["leg"], anchor[target]["leg"]
    if {source, target} <= outer and not {source, target} <= east:
        points = a[2 if source == "vegetables" else 1:][::-1] + b[2 if target == "vegetables" else 1:]
    else:
        common = 0
        for p, q in zip(a, b):
            if p != q:
                break
            common += 1
        points = a[max(0, common - 1):][::-1] + b[common:]
    return _indoor_curve(points) if points else ()


def _old_route_crossed(state, at, shape):
    activity = state.get("life", {}).get("activity") or {}
    if activity.get("status") in {"completed", "blocked", "interrupted", "cancelled", "paused", "failed"}:
        return False
    for step in activity.get("phases", ()):
        if step["end_at"] <= at or "motion" in step or step["kind"] not in ("walk", "carry"):
            continue
        source, target = step["from"], step["to"]
        if source in INDOOR and target in INDOOR:
            continue
        if any(_crosses(_xz(a), _xz(b), shape) for a, b in pairwise(_legacy_walk(source, target))):
            return True
    return False


@lru_cache(maxsize=256)
def _reachable(shapes):
    nav = field(shapes)
    return all(any(n in nav.reached for n in nav.connect(key)) for key in nav.map.spurs)


def stone_overlap(kind, grid, turns):
    map_ = terrain()
    box = _rectangle(kind, grid, turns, clearance=map_.stone_radius)
    return any(_crosses(a, b, box) for a, b in map_.stones)


def placement_reason(state, kind, grid, turns, exclude, at):
    """Validate a proposed footprint without changing the committed world or route."""
    began = perf_counter()
    COUNTS["validations"] += 1
    try:
        shape = _rectangle(kind, grid, turns)
        map_ = terrain()
        point, on_lawn = _current(state, at)
        if point and _in_box(_xz(point), shape):
            return "小深正站在这里"
        if any(_crosses(a, b, shape) for a, b, _ in map_.protected):
            return "这里会堵住小深的入口或活动点"
        if _old_route_crossed(state, at, shape):
            return "小深正要经过这里，等它走过再摆"
        shapes = tuple(sorted({*_shapes(state, exclude), shape}))
        if not _reachable(shapes):
            return "这样摆会挡住小深去院子的一处活动地点"
        if point and on_lawn and not any(n in field(shapes).reached for n in map_.connections(_xz(point), shapes)):
            return "这样摆会把小深困住"
        return ""
    finally:
        _sample("validation_ms", began)


def update_routes(state, at, added=None):
    """Only rebuild a remaining movement when the newly added footprint intersects it."""
    began = perf_counter()
    COUNTS["updates"] += 1
    try:
        shapes = _shapes(state)
        if added is None:
            return
        activity = (state.get("life") or {}).get("activity") or {}
        if activity.get("status") in {"completed", "blocked", "interrupted", "cancelled", "paused", "failed"}:
            return
        box = _rectangle(*added)
        delta = 0.
        for step in activity.get("phases", ()):
            if step["end_at"] <= at:
                continue
            start = step["start_at"] + delta
            end = step["end_at"] + delta
            move = step.get("motion")
            if move:
                move["at"] += delta
                active = start <= at
                point, length, i = _position(move, at) if active else (move["points"][0], 0., 0)
                if any(_crosses(_xz(a), _xz(b), box) for a, b in pairwise([point, *move["points"][i + 1:]])):
                    if active:
                        nav = field(shapes)
                        first, last = move["lawn"]
                        if length < move["lengths"][first]:
                            prefix = (point, *move["points"][i + 1:first + 1])
                        else:
                            prefix = (point,)
                        suffix = move["points"][last:]
                        lane = nav.search(_xz(prefix[-1]), _xz(suffix[0]))
                        if lane is None:
                            raise RuntimeError("conflict:这样摆会挡住小深现在要走的路。")
                        fresh = _join(prefix, lane, suffix)
                        fresh.update(at=at, speed=move["speed"], offset=move["offset"] + length,
                                     heading=_heading(move, length))
                    else:
                        fresh = motion(state, step["from"], step["to"], start, step["kind"] == "carry")
                    move = step["motion"] = fresh
                    revised_end = move["at"] + move["lengths"][-1] / move["speed"]
                    change = revised_end - end
                    for key in ("act_at", "leave_at", "end_at", "review_at"):
                        if key in activity and activity[key] >= end - 1e-6:
                            activity[key] += change
                    delta += change
                    end = revised_end
                    COUNTS["replans"] += 1
            step.update(start_at=start, end_at=end)
    finally:
        _sample("update_ms", began)


def _heading(move, distance):
    lengths = move["lengths"]
    sample = lambda d: _position(move, move["at"] + max(0., d) / move["speed"])[0]
    a, b = sample(distance - 10), sample(min(lengths[-1], distance + 10))
    return tuple(y - x for x, y in zip(a, b))
