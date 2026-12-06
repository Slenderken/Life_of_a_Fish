"""Courtyard free grid layout, server occupancy arbitration, and multi-step autonomous renovation (Issue 10)."""
from copy import deepcopy
from uuid import uuid4

from . import outdoor_nav, resident

GRID_WIDTH = 8
GRID_HEIGHT = 6

# Canonical grid cell mapping for legacy named anchors so existing saves & assets align cleanly.
ANCHOR_CELLS = {
    "window_sill": (1, 0),
    "desk_side": (2, 0),
    "desk_chair": (2, 1),
    "dining_table": (3, 1),
    "porch": (3, 2),
    "garden_corner": (5, 3),
    "dock_side": (7, 4),
}
CELL_TO_ANCHOR = {cell: anchor for anchor, cell in ANCHOR_CELLS.items()}

# Ground coordinates use the original cell size and origin, so enlarging the parcel does
# not move any existing furniture. Outlines are traced at ground level in the estate.
PARCEL = [(-9.2, 8.6), (-3.2, 8.5), (-3.2, -5.7), (-1.6, -4.6), (0.1, -4.8), (2.5, -6.5),
          (4.4, -8.9), (5.8, -10.9), (7.7, -12.9), (10.1, -13.9), (11.7, -13.8), (13.7, -11.8),
          (14.9, -9.8), (16.2, -6.3), (15.9, -2.1), (13.4, 3.1), (10.4, 8.0), (6.8, 12.0),
          (3.2, 15.0), (0.4, 15.7), (-2.2, 15.1), (-4.5, 13.6), (-6.8, 11.4)]
OBSTACLES = [
    # Willowmere shore contour sampled at the grass-side bank, including the pier.
    ("鱼塘和栈桥", [(2.46, 5.38), (3.32, 5.56), (3.9, 6.63), (4.2, 7.88), (4.48, 8.97),
                    (4.69, 10.1), (4.64, 11.32), (4.4, 12.49), (4.14, 13.7), (3.77, 15.03),
                    (3.07, 15.96), (2.21, 15.96), (1.48, 15.39), (0.85, 15.04), (0.1, 14.92),
                    (-0.65, 14.41), (-1.11, 13.31), (-1.25, 11.94), (-1.25, 10.54), (-1.04, 9.14),
                    (-0.47, 8.02), (0.29, 7.4), (0.97, 6.89), (1.63, 6.08)]),
    ("菜地", [(-2.2, 3.8), (-2.4, 0.6), (-2.1, -2.9), (-1.3, -3.1), (-0.2, -2.6),
                (0.5, -1.9), (0.3, -0.6), (-0.5, 1.7), (-0.6, 3.3)]),
    ("工棚和工具", [(7.8, -8.1), (7.1, -10.4), (9.0, -11.8), (10.7, -11.4), (11.3, -10.1), (10.2, -7.7)]),
    ("秋千和树", [(1.2, -4.0), (2.1, -5.2), (3.4, -5.7), (3.9, -4.7), (4.0, -3.7), (3.3, -2.6)]),
    ("已有的花盆", [(-2.9, 5.4), (-2.9, 4.0), (-2.3, 3.5), (-1.4, 4.2), (-1.6, 5.7)]),
    ("雨桶和水壶", [(0.44, -2.54), (0.89, -2.54), (0.93, -1.49), (0.46, -1.49)]),
]
# Measured from the named meshes of Estate.glb and Details.glb, including furniture clearance.
FIXTURES = [
    ("劈柴木墩", 11.20, -7.13, .48),
    ("信箱", 13.14, 7.23, .58),
    *(("路灯", x, y, .47) for x, y in [(8.91, 6.29), (5.07, 4.63), (.79, 5.31), (9.09, -3.85)]),
]
PATHS = [
    [(-3.3, 8.1), (-1.0, 6.2), (1.7, 4.6), (3.7, 3.1), (5.4, 3.2), (9.8, 6.5)],
    [(3.7, 3.1), (5.4, -0.1), (7.4, -3.5), (9.7, -6.3), (10.0, -8.7)],
    [(1.7, 4.6), (1.8, 0.6), (2.2, -2.5), (3.1, -3.6)],
]
# Centers of the three stepping-stone meshes in Estate.glb, in layout X/Z.
# Join the stones into a continuous road so gaps between the stones stay clear.
STONE_RADIUS = 22
STONE_PATHS = [
    [(438, 188), (475, 189), (516, 195), (535, 162), (566, 140), (589, 110), (626, 100),
     (657, 79), (689, 63), (727, 55), (762, 46), (797, 42), (834, 39), (871, 45), (907, 37),
     (946, 39), (981, 41), (1018, 38), (1054, 48), (1091, 53), (1125, 66), (1154, 89),
     (1185, 108), (1217, 130), (1242, 154), (1276, 170), (1304, 197), (1326, 224), (1358, 246),
     (1382, 274), (1415, 289), (1442, 315), (1470, 336), (1502, 358), (1530, 384), (1547, 416), (1580, 437)],
    [(1054, 48), (1059, -4), (1044, -43), (1035, -87), (1018, -127), (1002, -166), (986, -204),
     (978, -247), (994, -287), (1023, -318), (1060, -340), (1092, -369), (1116, -405), (1150, -431),
     (1173, -470), (1198, -504), (1212, -545), (1212, -587)],
    [(844, 99), (872, 87), (892, 64), (902, 41)],
]
STONE_REASON = "石板路要留给小深通行"
PARCEL_BOUNDS = (-10, -14, 17, 16)


def _inside(x, y, polygon):
    inside = False
    for (ax, ay), (bx, by) in zip(polygon, polygon[1:] + polygon[:1]):
        if (ay > y) != (by > y) and x < (bx - ax) * (y - ay) / (by - ay) + ax:
            inside = not inside
    return inside


def _on_path(x, y, path, radius=.48):
    for (ax, ay), (bx, by) in zip(path, path[1:]):
        dx, dy = bx - ax, by - ay
        t = max(0, min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)))
        if (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2 <= radius ** 2:
            return True
    return False


def _ground_rules(*, dynamic_navigation=False):
    ground = {}
    x0, y0, x1, y1 = PARCEL_BOUNDS
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            if not _inside(x, y, PARCEL):
                continue
            corners = [(x + dx, y + dy) for dx in (-.27, .27) for dy in (-.27, .27)]
            if not all(_inside(cx, cy, PARCEL) for cx, cy in corners):
                ground[x, y] = "这里太靠近庭院边缘"
                continue
            obstacle = next((label for label, polygon in OBSTACLES
                             if any(_inside(cx, cy, polygon) for cx, cy in [(x, y), *corners])), None)
            obstacle = obstacle or next((label for label, fx, fy, radius in FIXTURES
                                         if (x - fx) ** 2 + (y - fy) ** 2 <= radius ** 2), None)
            if obstacle:
                ground[x, y] = f"这里有{obstacle}"
            elif dynamic_navigation and any(_on_path(640 + x * 56, -195 + y * 48, path, STONE_RADIUS)
                                            for path in STONE_PATHS):
                ground[x, y] = STONE_REASON
            else:
                ground[x, y] = ("这里要留给小深走路" if not dynamic_navigation
                                and any(_on_path(x, y, path) for path in PATHS) else "")
    return ground


GROUND = _ground_rules()
DYNAMIC_GROUND = _ground_rules(dynamic_navigation=True)


def reserved_cell(x, y, *, dynamic_navigation=False):
    ground = DYNAMIC_GROUND if dynamic_navigation else GROUND
    return ground.get((x, y), "这里在庭院边界外")


# Multi-category courtyard catalog (plant / lighting / seating / decor).
ITEM_CATALOG = {
    "herb_planter": {
        "label": "香草木箱", "category": "plant", "asset_key": "prop_herb_planter",
        "z_order": 20, "default_cell": (5, 2), "zone": "yard", "free_grid": True,
    },
    "bamboo_pot": {
        "label": "青竹陶盆", "category": "plant", "asset_key": "prop_bamboo_pot",
        "z_order": 22, "default_cell": (6, 2), "zone": "yard", "free_grid": True,
    },
    "garden_lantern": {
        "label": "庭院石灯", "category": "lighting", "asset_key": "prop_garden_lantern",
        "z_order": 30, "default_cell": (4, 3), "zone": "yard", "free_grid": True,
    },
    "string_lights": {
        "label": "暖黄灯串架", "category": "lighting", "asset_key": "prop_string_lights",
        "z_order": 35, "default_cell": (4, 2), "zone": "yard", "free_grid": True,
    },
    "wooden_bench": {
        "label": "松木长椅", "category": "seating", "asset_key": "prop_wooden_bench",
        "z_order": 25, "default_cell": (5, 4), "zone": "yard", "free_grid": True,
    },
    "tea_stool": {
        "label": "树桩茶凳", "category": "seating", "asset_key": "prop_tea_stool",
        "z_order": 24, "default_cell": (6, 4), "zone": "yard", "free_grid": True,
    },
    "stone_ornament": {
        "label": "苔石摆件", "category": "decor", "asset_key": "prop_stone_ornament",
        "z_order": 18, "default_cell": (6, 3), "zone": "yard", "free_grid": True,
    },
    # --- Outdoor Furniture (expanded handcrafted collection) ---
    "bench_curved": {
        "label": "弧形木长椅", "category": "seating", "asset_key": "prop_bench_curved",
        "z_order": 25, "default_cell": (4, 4), "zone": "yard", "free_grid": True,
    },
    "chair_garden": {
        "label": "木质花园椅", "category": "seating", "asset_key": "prop_chair_garden",
        "z_order": 24, "default_cell": (5, 4), "zone": "yard", "free_grid": True,
    },
    "table_tea": {
        "label": "庭院圆茶桌", "category": "seating", "asset_key": "prop_table_tea",
        "z_order": 24, "default_cell": (5, 3), "zone": "yard", "free_grid": True,
    },
    "table_picnic": {
        "label": "木质野餐桌", "category": "seating", "asset_key": "prop_table_picnic",
        "z_order": 26, "default_cell": (6, 4), "zone": "yard", "free_grid": True,
    },
    "swing_garden": {
        "label": "庭院木秋千", "category": "seating", "asset_key": "prop_swing_garden",
        "z_order": 28, "default_cell": (6, 2), "zone": "yard", "free_grid": True,
    },
    "chair_lounge": {
        "label": "花园木躺椅", "category": "seating", "asset_key": "prop_chair_lounge",
        "z_order": 24, "default_cell": (4, 4), "zone": "yard", "free_grid": True,
    },
    "pergola_wooden": {
        "label": "藤蔓木花架", "category": "seating", "asset_key": "prop_pergola_wooden",
        "z_order": 30, "default_cell": (6, 3), "zone": "yard", "free_grid": True,
    },
    # --- Plants & Gardening ---
    "planter_wooden": {
        "label": "木质花槽", "category": "plant", "asset_key": "prop_planter_wooden",
        "z_order": 20, "default_cell": (5, 2), "zone": "yard", "free_grid": True,
    },
    "plant_wildflowers": {
        "label": "石圈野花丛", "category": "plant", "asset_key": "prop_plant_wildflowers",
        "z_order": 19, "default_cell": (5, 3), "zone": "yard", "free_grid": True,
    },
    "pot_terracotta": {
        "label": "红陶天竺葵", "category": "plant", "asset_key": "prop_pot_terracotta",
        "z_order": 21, "default_cell": (4, 2), "zone": "yard", "free_grid": True,
    },
    "pot_ceramic": {
        "label": "青釉蕨类陶罐", "category": "plant", "asset_key": "prop_pot_ceramic",
        "z_order": 21, "default_cell": (4, 3), "zone": "yard", "free_grid": True,
    },
    "basket_hanging_stand": {
        "label": "垂花吊篮架", "category": "plant", "asset_key": "prop_basket_hanging_stand",
        "z_order": 26, "default_cell": (5, 2), "zone": "yard", "free_grid": True,
    },
    "bush_hydrangea": {
        "label": "蓝紫绣球丛", "category": "plant", "asset_key": "prop_bush_hydrangea",
        "z_order": 22, "default_cell": (6, 3), "zone": "yard", "free_grid": True,
    },
    "bush_lavender": {
        "label": "薰衣草丛", "category": "plant", "asset_key": "prop_bush_lavender",
        "z_order": 21, "default_cell": (5, 3), "zone": "yard", "free_grid": True,
    },
    "shrub_ornamental": {
        "label": "山茶花灌木", "category": "plant", "asset_key": "prop_shrub_ornamental",
        "z_order": 22, "default_cell": (6, 2), "zone": "yard", "free_grid": True,
    },
    "tree_decorative": {
        "label": "庭院观赏小树", "category": "plant", "asset_key": "prop_tree_decorative",
        "z_order": 29, "default_cell": (6, 3), "zone": "yard", "free_grid": True,
    },
    "trellis_roses": {
        "label": "蔷薇爬藤花格", "category": "plant", "asset_key": "prop_trellis_roses",
        "z_order": 26, "default_cell": (5, 2), "zone": "yard", "free_grid": True,
    },
    "bed_vegetable": {
        "label": "木框高床菜畦", "category": "plant", "asset_key": "prop_bed_vegetable",
        "z_order": 20, "default_cell": (5, 3), "zone": "yard", "free_grid": True,
    },
    # --- Outdoor Lighting ---
    "lantern_post_wood": {
        "label": "木柱庭院路灯", "category": "lighting", "asset_key": "prop_lantern_post_wood",
        "z_order": 34, "default_cell": (4, 3), "zone": "yard", "free_grid": True,
    },
    "lantern_hanging": {
        "label": "铁艺弯钩吊灯", "category": "lighting", "asset_key": "prop_lantern_hanging",
        "z_order": 33, "default_cell": (4, 2), "zone": "yard", "free_grid": True,
    },
    "lantern_pathway": {
        "label": "小径矮木灯", "category": "lighting", "asset_key": "prop_lantern_pathway",
        "z_order": 30, "default_cell": (5, 3), "zone": "yard", "free_grid": True,
    },
    "lantern_candle": {
        "label": "苔石烛光提灯", "category": "lighting", "asset_key": "prop_lantern_candle",
        "z_order": 30, "default_cell": (5, 4), "zone": "yard", "free_grid": True,
    },
    # --- Landscape Decorations ---
    "decor_birdbath": {
        "label": "石雕小鸟水盆", "category": "decor", "asset_key": "prop_decor_birdbath",
        "z_order": 23, "default_cell": (5, 3), "zone": "yard", "free_grid": True,
    },
    "decor_fountain": {
        "label": "双层石雕喷泉", "category": "decor", "asset_key": "prop_decor_fountain",
        "z_order": 27, "default_cell": (6, 3), "zone": "yard", "free_grid": True,
    },
    "decor_wishing_well": {
        "label": "木顶许愿井", "category": "decor", "asset_key": "prop_decor_wishing_well",
        "z_order": 28, "default_cell": (6, 4), "zone": "yard", "free_grid": True,
    },
    "decor_birdhouse": {
        "label": "木柱小鸟屋", "category": "decor", "asset_key": "prop_decor_birdhouse",
        "z_order": 26, "default_cell": (5, 2), "zone": "yard", "free_grid": True,
    },
    "decor_windchimes": {
        "label": "小鱼风铃木架", "category": "decor", "asset_key": "prop_decor_windchimes",
        "z_order": 27, "default_cell": (4, 3), "zone": "yard", "free_grid": True,
    },
    "decor_garden_sign": {
        "label": "木质花园路牌", "category": "decor", "asset_key": "prop_decor_garden_sign",
        "z_order": 24, "default_cell": (4, 4), "zone": "yard", "free_grid": True,
    },
    "decor_stepping_stones": {
        "label": "青苔汀步石", "category": "decor", "asset_key": "prop_decor_stepping_stones",
        "z_order": 16, "default_cell": (5, 4), "zone": "yard", "free_grid": True,
    },
    "decor_wooden_fence": {
        "label": "木质矮篱笆", "category": "decor", "asset_key": "prop_decor_wooden_fence",
        "z_order": 22, "default_cell": (5, 2), "zone": "yard", "free_grid": True,
    },
    "decor_garden_arch": {
        "label": "鲜花木拱门", "category": "decor", "asset_key": "prop_decor_garden_arch",
        "z_order": 29, "default_cell": (6, 3), "zone": "yard", "free_grid": True,
    },
    "decor_rock_cluster": {
        "label": "庭院景石组", "category": "decor", "asset_key": "prop_decor_rock_cluster",
        "z_order": 18, "default_cell": (6, 4), "zone": "yard", "free_grid": True,
    },
    # --- Outdoor Everyday Props ---
    "prop_watering_can": {
        "label": "复古洒水壶", "category": "props", "asset_key": "prop_watering_can",
        "z_order": 20, "default_cell": (4, 2), "zone": "yard", "free_grid": True,
    },
    "prop_tool_rack": {
        "label": "园艺工具架", "category": "props", "asset_key": "prop_tool_rack",
        "z_order": 23, "default_cell": (5, 2), "zone": "yard", "free_grid": True,
    },
    "prop_storage_crate": {
        "label": "丰收木板箱", "category": "props", "asset_key": "prop_storage_crate",
        "z_order": 20, "default_cell": (5, 3), "zone": "yard", "free_grid": True,
    },
    "prop_harvest_basket": {
        "label": "藤编采摘篮", "category": "props", "asset_key": "prop_harvest_basket",
        "z_order": 20, "default_cell": (4, 3), "zone": "yard", "free_grid": True,
    },
    "prop_firewood_stack": {
        "label": "遮雨木柴棚", "category": "props", "asset_key": "prop_firewood_stack",
        "z_order": 24, "default_cell": (6, 2), "zone": "yard", "free_grid": True,
    },
    "prop_tea_set_table": {
        "label": "户外茶具小桌", "category": "props", "asset_key": "prop_tea_set_table",
        "z_order": 24, "default_cell": (5, 4), "zone": "yard", "free_grid": True,
    },
    "prop_wheelbarrow": {
        "label": "木质独轮车", "category": "props", "asset_key": "prop_wheelbarrow",
        "z_order": 23, "default_cell": (5, 3), "zone": "yard", "free_grid": True,
    },
    "prop_water_barrel": {
        "label": "蓄水橡木桶", "category": "props", "asset_key": "prop_water_barrel",
        "z_order": 23, "default_cell": (4, 2), "zone": "yard", "free_grid": True,
    },
    "prop_scarecrow": {
        "label": "草帽稻草人", "category": "props", "asset_key": "prop_scarecrow",
        "z_order": 25, "default_cell": (6, 3), "zone": "yard", "free_grid": True,
    },
    # Legacy player-placeable & decision objects mapped cleanly into categories.
    "wind_chime": {
        "label": "一串贝壳风铃", "category": "decor", "asset_key": "prop_wind_chime",
        "z_order": 40, "default_cell": ANCHOR_CELLS["porch"], "zone": "any",
    },
    "table_lamp": {
        "label": "一盏黄光小台灯", "category": "lighting", "asset_key": "prop_table_lamp",
        "z_order": 32, "default_cell": ANCHOR_CELLS["desk_side"], "zone": "any",
    },
    "flower_pot": {
        "label": "一小盆雏菊", "category": "plant", "asset_key": "prop_flower_pot",
        "z_order": 21, "default_cell": ANCHOR_CELLS["window_sill"], "zone": "any",
    },
    "picture_frame": {
        "label": "一个木质相框", "category": "decor", "asset_key": "prop_picture_frame",
        "z_order": 34, "default_cell": ANCHOR_CELLS["desk_side"], "zone": "any",
    },
    "potted_pitcher_plant": {
        "label": "一盆猪笼草", "category": "plant", "asset_key": "prop_pitcher_plant",
        "z_order": 23, "default_cell": ANCHOR_CELLS["window_sill"], "zone": "any",
    },
    "desk_chair_pulled_out": {
        "label": "拉出的书桌椅", "category": "seating", "asset_key": "prop_desk_chair",
        "z_order": 15, "default_cell": ANCHOR_CELLS["desk_chair"], "zone": "indoor",
    },
    "potted_garden": {
        "label": "盆栽角", "category": "plant", "asset_key": "prop_potted_garden",
        "z_order": 20, "default_cell": ANCHOR_CELLS["garden_corner"], "zone": "yard",
    },
}


# Exact showroom-derived grid footprints [cols, rows] at uniform 52u/m (1 cell ≈ 1.0m × 1.0m).
# Items not listed default to [1, 1].
ITEM_FOOTPRINTS = {
    "bench_curved": (2, 1),
    "table_picnic": (2, 2),
    "swing_garden": (2, 2),
    "chair_lounge": (1, 2),
    "pergola_wooden": (2, 2),
    "bed_vegetable": (2, 1),
    "string_lights": (2, 1),
    "decor_fountain": (2, 2),
    "decor_wishing_well": (2, 2),
    "decor_wooden_fence": (2, 1),
    "decor_garden_arch": (2, 1),
    "tree_decorative": (2, 2),
    "prop_firewood_stack": (2, 1),
    "prop_wheelbarrow": (1, 2),
}


def item_footprint(kind, turns=0):
    w, d = ITEM_FOOTPRINTS.get(kind, (1, 1))
    return (d, w) if turns % 2 else (w, d)


def footprint_cells(kind, grid, turns=0):
    gx, gy = int(grid[0]), int(grid[1])
    w, d = item_footprint(kind, turns)
    return [(gx + dx, gy + dy) for dx in range(w) for dy in range(d)]


def catalog(dynamic_navigation=False):
    return {
        "grid_size": [GRID_WIDTH, GRID_HEIGHT],
        "anchor_cells": {k: list(v) for k, v in ANCHOR_CELLS.items()},
        "ground": {
            "outline": PARCEL,
            "bounds": PARCEL_BOUNDS,
            "cells": [{"grid": cell, "reason": reason}
                      for cell, reason in (DYNAMIC_GROUND if dynamic_navigation else GROUND).items()],
            "dynamic_navigation": dynamic_navigation,
        },
        "items": {
            kind: {
                "label": spec["label"],
                "category": spec["category"],
                "asset_key": spec["asset_key"],
                "z_order": spec["z_order"],
                "default_cell": list(spec["default_cell"]),
                "zone": spec["zone"],
                "free_grid": bool(spec.get("free_grid", False)),
                "footprint": list(ITEM_FOOTPRINTS.get(kind, (1, 1))),
            }
            for kind, spec in ITEM_CATALOG.items()
        },
    }


def _grid_of(obj):
    if isinstance(obj.get("grid"), list) and len(obj["grid"]) == 2:
        return (int(obj["grid"][0]), int(obj["grid"][1]))
    anchor = obj.get("anchor")
    if anchor in ANCHOR_CELLS:
        return ANCHOR_CELLS[anchor]
    if isinstance(anchor, str) and anchor.startswith("grid_"):
        parts = anchor.split("_")
        if len(parts) == 3 and parts[1].isdigit() and parts[2].isdigit():
            return (int(parts[1]), int(parts[2]))
    kind = obj.get("type")
    if kind in ITEM_CATALOG:
        return ITEM_CATALOG[kind]["default_cell"]
    return (0, 0)


def grid_anchor(x, y):
    return CELL_TO_ANCHOR.get((x, y), f"grid_{x}_{y}")


def valid_cell(x, y):
    return type(x) is int and type(y) is int and 0 <= x < GRID_WIDTH and 0 <= y < GRID_HEIGHT


def occupied_cells(state, *, exclude_id=None):
    cells = {}
    for obj in state.get("objects", []):
        if obj.get("stored"):
            continue
        if exclude_id is not None and obj.get("id") == exclude_id:
            continue
        origin = _grid_of(obj)
        for cell in footprint_cells(obj.get("type"), origin, obj.get("turns", 0)):
            cells[cell] = obj
    return cells


def _furnished_ground(state, *, exclude_id=None):
    cells = {}
    for obj in state.get("objects", []):
        if obj.get("grid") and not obj.get("stored") and obj["id"] != exclude_id:
            for cell in footprint_cells(obj.get("type"), obj["grid"], obj.get("turns", 0)):
                cells[cell] = obj
    return cells


def normalize_layout(state):
    """Asset-swappable layout descriptor with deterministic occlusion, anchors, and independent object IDs."""
    items = []
    stored = []
    for obj in state.get("objects", []):
        kind = obj.get("type", "unknown")
        spec = ITEM_CATALOG.get(kind, {})
        cell = _grid_of(obj)
        entry = {
            "id": obj["id"],
            "type": kind,
            "label": obj.get("label") or spec.get("label") or kind,
            "category": obj.get("category") or spec.get("category") or "decor",
            "asset_key": obj.get("asset_key") or spec.get("asset_key") or f"prop_{kind}",
            "anchor": obj.get("anchor") or grid_anchor(cell[0], cell[1]),
            "grid": [cell[0], cell[1]],
            "z_order": cell[1] * 100 + spec.get("z_order", 20),
            "origin": obj.get("origin", "resident"),
            "turns": obj.get("turns", 0),
            "event_id": obj.get("event_id") or obj.get("disposition_event_id"),
            "stored": bool(obj.get("stored")),
        }
        if entry["stored"]:
            stored.append(entry)
        else:
            items.append(entry)
    items.sort(key=lambda item: (item["z_order"], item["grid"][0], item["id"]))
    return {
        "grid_size": [GRID_WIDTH, GRID_HEIGHT],
        "items": items,
        "stored_items": stored,
        "occupied_cells": [item["grid"] for item in items],
        "anchors": {k: list(v) for k, v in ANCHOR_CELLS.items()},
    }


def place_on_grid(state, kind, x, y, request_id, now, *, origin="player", dynamic_navigation=False):
    """Place or move an object onto a courtyard grid cell with strict server arbitration."""
    if not isinstance(kind, str) or kind not in ITEM_CATALOG:
        raise ValueError("请提供已知的庭院物件类型。")
    if not valid_cell(x, y):
        raise ValueError(f"坐标超出庭院网格范围 (0..{GRID_WIDTH - 1}, 0..{GRID_HEIGHT - 1})。")
    if not isinstance(request_id, str) or not 1 <= len(request_id.strip()) <= 100:
        raise ValueError("请提供有效的请求编号。")

    records = state.setdefault("grid_placements", [])
    for rec in records:
        if rec["request_id"] == request_id:
            if (rec["kind"], rec["grid"]) != (kind, [x, y]):
                raise RuntimeError("conflict:这次网格摆放的请求编号已经用于另一处摆放。")
            return next(o for o in state["objects"] if o["id"] == rec["object_id"])

    spec = ITEM_CATALOG[kind]
    objects = state.setdefault("objects", [])
    existing = next((o for o in objects if o.get("type") == kind and o.get("origin") == origin and not o.get("stored")), None)
    cells = occupied_cells(state, exclude_id=existing["id"] if existing else None)
    if (x, y) in cells:
        blocker = cells[(x, y)]
        raise RuntimeError(f"conflict:格位 ({x}, {y}) 已经被「{blocker.get('label', blocker.get('type'))}」占用。")

    if dynamic_navigation:
        if not spec.get("free_grid"):
            raise ValueError("这件摆设需要放在它对应的场景位置。")
        reason = preview_furnishing(state, {"kind": kind, "grid": [x, y], "turns": 0,
                                            "object_id": existing["id"] if existing else None}, now,
                                    dynamic_navigation=True)
        if reason:
            raise RuntimeError("conflict:" + reason + "。")

    anchor = grid_anchor(x, y)
    if existing is not None:
        if _grid_of(existing) == (x, y):
            raise RuntimeError(f"conflict:这件物件本来就在 ({x}, {y})。")
        existing.update(
            previous_anchor=existing.get("anchor"),
            previous_grid=list(_grid_of(existing)),
            anchor=anchor,
            grid=[x, y],
            moved_at=now,
            request_id=request_id,
            noticed=False if origin == "player" else True,
        )
        obj = existing
    else:
        obj = {
            "id": uuid4().hex,
            "type": kind,
            "label": spec["label"],
            "category": spec["category"],
            "asset_key": spec["asset_key"],
            "anchor": anchor,
            "grid": [x, y],
            "origin": origin,
            "request_id": request_id,
            "placed_at": now,
            "moved_at": now,
            "stored": False,
        }
        objects.append(obj)
    records.append({
        "request_id": request_id, "kind": kind, "grid": [x, y],
        "anchor": anchor, "object_id": obj["id"], "placed_at": now,
    })
    if dynamic_navigation:
        outdoor_nav.update_routes(state, now, (kind, [x, y], obj.get("turns", 0)))
    return obj


def preview_furnishing(state, edit, now, *, dynamic_navigation=False):
    kind, grid, turns, exclude = (edit.get(key) for key in ("kind", "grid", "turns", "object_id"))
    turns = 0 if turns is None else turns
    if (not isinstance(kind, str) or not ITEM_CATALOG.get(kind, {}).get("free_grid")
            or not isinstance(grid, list) or len(grid) != 2 or any(type(v) is not int for v in grid)
            or type(turns) is not int or not 0 <= turns < 4):
        raise ValueError("请选院子里的空地。")
    covered = footprint_cells(kind, grid, turns)
    original = next((o for o in state.get("objects", []) if o["id"] == exclude and not o.get("stored")), None)
    original_cells = set(footprint_cells(original.get("type"), original["grid"], original.get("turns", 0))) if (original and original.get("grid")) else set()
    for cell in covered:
        reason = reserved_cell(*cell, dynamic_navigation=dynamic_navigation)
        if reason and cell not in original_cells:
            return reason
    if dynamic_navigation and outdoor_nav.stone_overlap(kind, grid, turns):
        return STONE_REASON
    ground_occ = _furnished_ground(state, exclude_id=exclude)
    for cell in covered:
        blocker = ground_occ.get(cell)
        if blocker:
            return "这里已经摆着「" + blocker.get("label", "一件家具") + "」"
    if dynamic_navigation:
        return outdoor_nav.placement_reason(state, kind, grid, turns, exclude, now)
    return ""


def edit_furnishing(state, routine, edit, now, *, dynamic_navigation=False):
    """Apply one world-space edit inside the world's SQLite write transaction."""
    kind, request_id = edit.get("kind"), edit.get("request_id")
    if (not isinstance(kind, str) or
            kind not in resident.PLACEMENT_KINDS and not ITEM_CATALOG.get(kind, {}).get("free_grid")):
        raise ValueError("这件家具不能在这里布置。")
    if not isinstance(request_id, str) or not 1 <= len(request_id.strip()) <= 100:
        raise ValueError("请提供有效的请求编号。")
    operation, object_id, target = edit.get("action"), edit.get("object_id"), edit.get("target")
    turns = edit.get("turns", 0)
    if operation not in ("place", "store") or type(turns) is not int or not 0 <= turns < 4:
        raise ValueError("无法使用这个摆放方式。")

    records = state.setdefault("furnishing_edits", {})
    if request_id in records:
        if records[request_id] != edit:
            raise RuntimeError("conflict:这次摆放已经提交。")
        return

    objects = state.setdefault("objects", [])
    if object_id is not None:
        obj = next((o for o in objects if o["id"] == object_id), None)
        if (obj is None or obj["type"] != kind or obj.get("origin") not in ("player", "resident_renovation")
                or edit.get("revision") != (obj.get("request_id") or obj.get("event_id") or obj["id"])):
            raise RuntimeError("conflict:这件家具刚有变动，请重新选中它。")
    else:
        if operation == "store":
            raise ValueError("请先选中一件家具。")
        obj = next((o for o in objects if o["type"] == kind and o.get("origin") == "player"), None)
        if obj and not obj.get("stored"):
            raise RuntimeError("conflict:这件家具已经摆在庄园里了。")
    ground_change = None
    if operation == "store":
        if obj.get("stored"):
            raise RuntimeError("conflict:这件家具已经收起来了。")
        obj.update(stored=True, stored_at=now)
    else:
        if not isinstance(target, dict):
            raise ValueError("请在庄园里选一个位置。")
        if kind in resident.PLACEMENT_KINDS:
            spec = resident.PLACEMENT_KINDS[kind]
            anchor = target.get("anchor")
            if anchor not in spec["anchors"]:
                raise ValueError("这件家具放不到这里。")
            grid = None
            blocker = next((o for o in objects if o is not obj and o.get("anchor") == anchor
                            and not o.get("stored") and not o.get("grid")), None)
        else:
            spec = ITEM_CATALOG[kind]
            grid = target.get("grid")
            if not isinstance(grid, list) or len(grid) != 2 or any(type(v) is not int for v in grid):
                raise ValueError("请选院子里的空地。")
            reason = preview_furnishing(state, {"kind": kind, "grid": grid, "turns": turns,
                                                "object_id": obj["id"] if obj else None}, now,
                                        dynamic_navigation=dynamic_navigation)
            if reason:
                raise RuntimeError("conflict:" + reason + "。")
            anchor = grid_anchor(*grid)
            blocker = None
            ground_change = (kind, grid, turns)
        if blocker:
            raise RuntimeError("conflict:这里已经摆着「" + blocker.get("label", "一件家具") + "」。")
        if obj is None:
            obj = {"id": uuid4().hex, "type": kind, "origin": "player", "label": spec["label"],
                   "placed_at": now}
            objects.append(obj)
        obj.update(previous_anchor=obj.get("anchor"), anchor=anchor, turns=turns, stored=False,
                   noticed=False, player_arranged=True)
        if grid is None:
            obj.pop("grid", None)
            attention = routine.setdefault("placement_attention", [])
            attention[:] = [entry for entry in attention if entry.get("object_id") != obj["id"]]
            attention.append({"object_id": obj["id"], "kind": kind, "anchor": anchor})
        else:
            obj["grid"] = grid

    if operation == "store":
        routine["placement_attention"] = [
            entry for entry in routine.get("placement_attention", []) if entry.get("object_id") != obj["id"]
        ]
        routine["inventory"].pop(obj["id"], None)
    obj.update(request_id=request_id, moved_at=now)
    records[request_id] = deepcopy(edit)
    if dynamic_navigation and obj.get("grid"):
        outdoor_nav.update_routes(state, now, ground_change)


def _project_cells(dynamic_navigation=False):
    return (cell for cell, reason in (DYNAMIC_GROUND if dynamic_navigation else GROUND).items() if not reason)


def maybe_plan_renovation(state, routine, at):
    """A first garden project becomes a daylight opportunity in the ordinary activity scheduler."""
    from . import autonomy
    if (routine.get("renovation") or not 8 <= autonomy.hour(at) < 17
            or routine["autonomy"]["weather"] == "storm"):
        return
    cells = _furnished_ground(state)
    if sum(cell not in cells for cell in _project_cells(True)) >= 3:
        start_renovation_plan(state, routine, at, autonomous=True, dynamic_navigation=True)


def start_renovation_plan(state, routine, now, *, trigger_reason=None, force=False,
                          autonomous=False, dynamic_navigation=False):
    """Choose a planting spot, a light and somewhere to sit for a small garden corner."""
    existing = routine.get("renovation")
    if existing and existing.get("status") in ("planned", "in_progress") and not force:
        return existing

    character = state.get("character") or {}
    name = character.get("name", "小深")
    interests = routine.get("interests") or character.get("interests") or ["自然", "生活"]
    memories = routine.get("memories") or []
    latest_memory = next((m for m in reversed(memories) if any(
        word in m.get("title", "") for word in ("种植", "园艺", "植物", "花园", "香草", "庭院"))), None)
    if trigger_reason:
        origin_reason = trigger_reason
    elif latest_memory:
        origin_reason = f"读过「{latest_memory['title']}」之后，{name}也想在院子里留一小块地方种香草。"
    else:
        origin_reason = f"{name}想在院子里添一点香草，留个傍晚也能坐坐的地方。"

    cells = _furnished_ground(state) if autonomous else occupied_cells(state)
    available = [cell for cell in _project_cells(dynamic_navigation) if cell not in cells]
    if len(available) >= 3:
        # Prefer the original composition, then the nearest open spots beside it.
        def choose(preferred):
            cell = min(available, key=lambda c: abs(c[0] - preferred[0]) + abs(c[1] - preferred[1]))
            available.remove(cell)
            return cell
        plant_cell, light_cell, bench_cell = (choose(cell) for cell in ((5, 2), (4, 3), (5, 4)))
    else:
        plant_cell, light_cell, bench_cell = (5, 2), (4, 3), (5, 4)

    steps = [
        {
            "step_id": "step-1",
            "op": "add",
            "kind": "herb_planter",
            "category": "plant",
            "label": ITEM_CATALOG["herb_planter"]["label"],
            "target_grid": list(plant_cell),
            "status": "pending",
            "reason": "先在院子东侧添一箱香草盆栽，让绿意更集中。",
            "event_id": None,
            "blocked_reason": None,
        },
        {
            "step_id": "step-2",
            "op": "add",
            "kind": "garden_lantern",
            "category": "lighting",
            "label": ITEM_CATALOG["garden_lantern"]["label"],
            "target_grid": list(light_cell),
            "status": "pending",
            "reason": "再在步道旁添一盏庭院石灯，晚上散步也能看清。",
            "event_id": None,
            "blocked_reason": None,
        },
    ]
    steps.append({
        "step_id": "step-3",
        "op": "add",
        "kind": "wooden_bench",
        "category": "seating",
        "label": ITEM_CATALOG["wooden_bench"]["label"],
        "target_grid": list(bench_cell),
        "status": "pending",
        "reason": "最后添张长椅，累了就坐下来看看香草。",
        "event_id": None,
        "blocked_reason": None,
    })

    categories = sorted({s["category"] for s in steps})
    plan = {
        "id": "reno-" + uuid4().hex[:10],
        "status": "planned",
        "autonomous": autonomous,
        "created_at": now,
        "updated_at": now,
        "origin_reason": origin_reason,
        "trigger_interest": interests[0],
        "trigger_memory_id": latest_memory["id"] if latest_memory else None,
        "categories": categories,
        "steps": steps,
    }
    routine["renovation"] = plan
    return plan


def execute_renovation_step(state, routine, now, *, record_activity=True, dynamic_navigation=False):
    """Execute the next pending step in the renovation plan with strict server conflict arbitration."""
    plan = routine.get("renovation")
    if not plan or plan.get("status") not in ("planned", "in_progress"):
        plan = start_renovation_plan(state, routine, now, dynamic_navigation=dynamic_navigation)

    step = next((s for s in plan["steps"] if s["status"] == "pending"), None)
    if step is None:
        return None

    name = (state.get("character") or {}).get("name", "小深")
    op = step["op"]
    tx, ty = step["target_grid"]
    event_id = f"life-reno-{plan['id']}-{step['step_id']}"

    if op == "add":
        cells = _furnished_ground(state) if plan.get("autonomous") or dynamic_navigation else occupied_cells(state)
        kind = step["kind"]

        def obstruction(cell):
            if reserved_cell(*cell, dynamic_navigation=dynamic_navigation):
                return "这处要留给作物和小深的日常通行。"
            if dynamic_navigation and outdoor_nav.stone_overlap(kind, cell, 0):
                return STONE_REASON + "。"
            if cell in cells:
                blocker = cells[cell]
                return f"这里已被「{blocker.get('label', blocker.get('type'))}」占用。"
            if dynamic_navigation:
                return outdoor_nav.placement_reason(state, kind, cell, 0, None, now)
            return ""

        blocked = obstruction((tx, ty))
        if plan.get("autonomous") and blocked:
            other_targets = {tuple(s["target_grid"]) for s in plan["steps"] if s is not step and s["status"] == "pending"}
            candidates = [c for c in _project_cells(dynamic_navigation) if c not in cells and c not in other_targets]
            candidates.sort(key=lambda c: abs(c[0] - tx) + abs(c[1] - ty))
            spare = next((cell for cell in candidates if not obstruction(cell)), None)
            if spare:
                tx, ty = spare
                step["target_grid"] = [tx, ty]
                blocked = ""
        if blocked:
            step["status"] = "blocked"
            step["blocked_reason"] = blocked
        else:
            spec = ITEM_CATALOG[step["kind"]]
            obj = {
                "id": uuid4().hex,
                "type": step["kind"],
                "label": spec["label"],
                "category": spec["category"],
                "asset_key": spec["asset_key"],
                "anchor": grid_anchor(tx, ty),
                "grid": [tx, ty],
                "origin": "resident_renovation",
                "placed_at": now,
                "moved_at": now,
                "event_id": event_id,
                "renovation_id": plan["id"],
                "stored": False,
            }
            state.setdefault("objects", []).append(obj)
            if dynamic_navigation:
                outdoor_nav.update_routes(state, now, (kind, [tx, ty], 0))
            step["object_id"] = obj["id"]
            step["status"] = "completed"
    elif op == "move":
        target_obj = next((o for o in state.get("objects", []) if o["id"] == step.get("object_id") and not o.get("stored")), None)
        cells = occupied_cells(state, exclude_id=target_obj["id"] if target_obj else None)
        if target_obj is None:
            step["status"] = "blocked"
            step["blocked_reason"] = "原本计划挪动的物件已经不在庭院里了。"
        elif target_obj.get("origin") != "resident_renovation" or target_obj.get("player_arranged"):
            step["status"] = "blocked"
            step["blocked_reason"] = "这件摆设已经有人照料，就留在原处。"
        elif (tx, ty) in cells or reserved_cell(tx, ty, dynamic_navigation=dynamic_navigation) or (
            dynamic_navigation and (outdoor_nav.stone_overlap(target_obj["type"], (tx, ty), target_obj.get("turns", 0))
                                    or outdoor_nav.placement_reason(
                state, target_obj["type"], [tx, ty], target_obj.get("turns", 0), target_obj["id"], now))
        ):
            step["status"] = "blocked"
            step["blocked_reason"] = "想挪去的位置腾不出来，就先留在原处。"
        else:
            step["from_grid"] = list(_grid_of(target_obj))
            target_obj.update(
                previous_anchor=target_obj.get("anchor"),
                previous_grid=list(_grid_of(target_obj)),
                anchor=grid_anchor(tx, ty),
                grid=[tx, ty],
                moved_at=now,
                event_id=event_id,
            )
            if dynamic_navigation:
                outdoor_nav.update_routes(state, now, (target_obj["type"], [tx, ty], target_obj.get("turns", 0)))
            step["status"] = "completed"
    elif op == "store":
        target_obj = next((o for o in state.get("objects", []) if o["id"] == step.get("object_id") and not o.get("stored")), None)
        if target_obj is None:
            step["status"] = "blocked"
            step["blocked_reason"] = "要收起的物件已经不在庭院里了。"
        elif target_obj.get("origin") != "resident_renovation" or target_obj.get("player_arranged"):
            step["status"] = "blocked"
            step["blocked_reason"] = "这件摆设已经有人照料，就留在原处。"
        else:
            target_obj["stored"] = True
            target_obj["stored_at"] = now
            target_obj["event_id"] = event_id
            if dynamic_navigation:
                outdoor_nav.update_routes(state, now)
            step["status"] = "completed"

    step["event_id"] = event_id
    step["settled_at"] = now

    done_count = sum(1 for s in plan["steps"] if s["status"] == "completed")
    blocked_count = sum(1 for s in plan["steps"] if s["status"] == "blocked")
    pending_count = sum(1 for s in plan["steps"] if s["status"] == "pending")
    if pending_count > 0:
        plan["status"] = "in_progress"
    elif blocked_count == 0:
        plan["status"] = "completed"
    else:
        plan["status"] = "completed_with_conflicts"
    plan["updated_at"] = now

    if step["status"] == "completed":
        verb = {"add": "添了", "move": "挪了挪", "store": "收起了"}[op]
        summary = f"{name}在院子里{verb}{step['label']}。"
    else:
        summary = f"{name}把{step['label']}的事先放一放。{step['blocked_reason']}"

    record = {
        "id": event_id,
        "event_id": event_id,
        "activity_id": f"reno-{plan['id']}-{step['step_id']}",
        "leave_at": now,
        "action": "renovate_courtyard",
        "status": "completed" if step["status"] == "completed" else "blocked",
        "origin": "renovation",
        "occurred_at": now,
        "summary": summary,
        "reason": plan["origin_reason"],
        "renovation_id": plan["id"],
        "step_id": step["step_id"],
        "step_op": op,
        "category": step["category"],
        "target_grid": [tx, ty],
        "blocked_reason": step["blocked_reason"],
        "trigger_interest": plan["trigger_interest"],
        "trigger_memory_id": plan["trigger_memory_id"],
        "changes": {"before": None, "after": {"renovation_status": plan["status"], "step": deepcopy(step)}},
    }
    if record_activity:
        routine.setdefault("history", []).append(record)
        routine.setdefault("retained_events", []).append(record)
    return record
