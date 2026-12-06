"""
Build and export the redesigned storybook Arts-and-Crafts woodland cottage exterior
for 《鱼生有事》 (Life of a Fish).

Strictly preserves:
  - Exact building footprint & wrap-around terrace envelope from `cabin-material-trial.blend`
  - All interior rooms, furniture, stairs, loft, fireplace, and rear chimney (`Estate.glb`)
  - Exact front doorway passage (`X[0.22, 1.72]` at `Y = -7.65`) and porch steps
  - Seamless compatibility with `CabinRoofController` (Auto / Show / Hide / Main Menu override)

Architectural highlights:
  - Two-tier woodland material harmony: dressed fieldstone plinth + honey-cedar lower story
    supporting a subtly jettied warm-cream lime-plaster & dark-walnut half-timbered upper story,
    accented with muted woodland-sage shutters, cream window sashes, and verdigris-copper ridge trim.
  - Sculpted roof silhouette: intersecting front cross-gable wing with exposed king-post timber
    truss & finial, cantilevered Juliet balcony with balusters & flower boxes, pitched loft dormer
    with sage shutters, cantilevered upper oriel bay window, and pitched porch entry pediment
    with hanging warm lantern over the front steps.

Output:
  fish-manor-three/public/models/CabinRoof.glb

Usage:
  /Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup \
    --python-exit-code 1 --python fish-manor-three/tools/export_cabin_roof.py
"""

from __future__ import annotations

import math
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

REPO_ROOT = Path(__file__).resolve().parents[2]
SRC_BLEND = REPO_ROOT / "outputs" / "house-material-trial-v3" / "cabin-material-trial.blend"
TEX_DIR = REPO_ROOT / "fish-manor-three" / "public" / "textures"
OUT_GLB = REPO_ROOT / "fish-manor-three" / "public" / "models" / "CabinRoof.glb"

UV_TIMBER = 0.186
UV_SHINGLE_U = 0.230
UV_SHINGLE_V = 0.122

# Material slot indices (shared across all exported meshes)
M_SHINGLES = 0       # Fish_Estate_118 (Estate_albedo_41.png)
M_SHINGLE_EDGE = 1   # Fish_Estate_127 (dark shingle edges)
M_LONG_WOOD = 2      # Fish_Estate_122 (honey-cedar long wall)
M_RET_WOOD = 3       # Fish_Estate_123 (honey-cedar return wall)
M_WALNUT_X = 4       # Fish_Estate_124 (walnut beams X)
M_WALNUT_Y = 5       # Fish_Estate_125 (walnut beams Y)
M_WALNUT_Z = 6       # Fish_Estate_126 (walnut posts Z)
M_CREAM_TRIM = 7     # Fish_Estate_106 (warm cream window sashes)
M_STONE = 8          # Fish_Estate_129 (cut stone post feet)
M_ATTIC_GLASS = 9    # CabinRoof_AtticGlass (warm night glow)
M_WALL_GLASS = 10    # CabinRoof_WindowGlass (warm night glow)
M_PLASTER = 11       # CabinRoof_WarmPlaster (warm ivory-cream lime plaster)
M_SAGE = 12          # CabinRoof_SageTrim (woodland sage shutters & door trim)
M_COPPER = 13        # CabinRoof_CopperPatina (aged verdigris copper ridge & finial)
M_FIELDSTONE = 14    # CabinRoof_Fieldstone (warm dressed stone plinth)
M_DARK_TIMBER = 15   # CabinRoof_DarkTimber (deep walnut half-timbering & trusses)
M_FOLIAGE = 16       # CabinRoof_FlowerFoliage (window box greenery)
M_FLOWER_WARM = 17   # CabinRoof_FlowerWarm (marigold/ivory blooms)
M_FLOWER_LAV = 18    # CabinRoof_FlowerLavender (lavender blooms)
M_LANTERN = 19       # CabinRoof_PorchLanternGlow (warm porch entry lantern)


def unexclude_layer_tree(lc: bpy.types.LayerCollection) -> None:
    lc.exclude = False
    lc.hide_viewport = False
    for ch in lc.children:
        unexclude_layer_tree(ch)


def collect_meshes(col: bpy.types.Collection) -> list[bpy.types.Object]:
    out = [o for o in col.objects if o.type == "MESH"]
    for ch in col.children:
        out.extend(collect_meshes(ch))
    return out


def make_pbr_material(
    name: str,
    color: tuple[float, float, float, float] = (1.0, 1.0, 1.0, 1.0),
    tex_file: str | None = None,
    roughness: float = 0.86,
    metallic: float = 0.0,
) -> bpy.types.Material:
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    bsdf.inputs["Base Color"].default_value = color
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic

    if tex_file:
        tex_path = TEX_DIR / tex_file
        if not tex_path.is_file():
            raise FileNotFoundError(f"Missing texture: {tex_path}")
        img = bpy.data.images.load(str(tex_path), check_existing=True)
        img.colorspace_settings.name = "sRGB"
        tex_node = nt.nodes.new("ShaderNodeTexImage")
        tex_node.image = img
        nt.links.new(tex_node.outputs["Color"], bsdf.inputs["Base Color"])
    return mat


def apply_box_uvs(bm: bmesh.types.BMesh, uv_scale: float = UV_TIMBER) -> None:
    uv_layer = bm.loops.layers.uv.verify()
    for face in bm.faces:
        face.normal_update()
        n = face.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        is_shingle = face.material_index == M_SHINGLES
        su = UV_SHINGLE_U if is_shingle else uv_scale
        sv = UV_SHINGLE_V if is_shingle else uv_scale
        for loop in face.loops:
            co = loop.vert.co
            if is_shingle:
                # Project along roof slope so shingle courses run horizontally along eaves
                if ax > ay:
                    u, v = co.y * su, (co.z * 1.35 + co.x * 0.45) * sv
                else:
                    u, v = co.x * su, (co.z * 1.35 + co.y * 0.45) * sv
            elif ax >= ay and ax >= az:
                u, v = co.y * su, co.z * sv
            elif ay >= ax and ay >= az:
                u, v = co.x * su, co.z * sv
            else:
                u, v = co.x * su, co.y * sv
            loop[uv_layer].uv = (u, v)


def add_box(
    bm: bmesh.types.BMesh,
    x0: float,
    x1: float,
    y0: float,
    y1: float,
    z0: float,
    z1: float,
    mat_idx: int,
) -> None:
    dx, dy, dz = x1 - x0, y1 - y0, z1 - z0
    if dx <= 1e-5 or dy <= 1e-5 or dz <= 1e-5:
        return
    cx, cy, cz = (x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5
    ret = bmesh.ops.create_cube(bm, size=1.0)
    verts = ret["verts"]
    xf = Matrix.Translation((cx, cy, cz)) @ Matrix.Diagonal((dx, dy, dz, 1.0))
    bmesh.ops.transform(bm, matrix=xf, verts=verts)
    vset = set(verts)
    for f in bm.faces:
        if all(v in vset for v in f.verts):
            f.material_index = mat_idx


def add_beam(
    bm: bmesh.types.BMesh,
    p0: Vector,
    p1: Vector,
    width: float,
    height: float,
    mat_idx: int,
) -> None:
    """Create an oriented rectangular timber beam from p0 to p1."""
    delta = p1 - p0
    length = delta.length
    if length < 1e-5:
        return
    fwd = delta.normalized()
    up_ref = Vector((0, 0, 1)) if abs(fwd.z) < 0.96 else Vector((1, 0, 0))
    right = fwd.cross(up_ref).normalized()
    up = right.cross(fwd).normalized()

    mid = (p0 + p1) * 0.5
    rot = Matrix((
        (right.x, fwd.x, up.x, 0.0),
        (right.y, fwd.y, up.y, 0.0),
        (right.z, fwd.z, up.z, 0.0),
        (0.0, 0.0, 0.0, 1.0),
    ))
    xf = Matrix.Translation(mid) @ rot @ Matrix.Diagonal((width, length, height, 1.0))
    ret = bmesh.ops.create_cube(bm, size=1.0)
    verts = ret["verts"]
    bmesh.ops.transform(bm, matrix=xf, verts=verts)
    vset = set(verts)
    for f in bm.faces:
        if all(v in vset for v in f.verts):
            f.material_index = mat_idx


def add_prism_extrude_y(
    bm: bmesh.types.BMesh,
    xz_poly: list[tuple[float, float]],
    y0: float,
    y1: float,
    mat_idx: int,
    edge_mat: int | None = None,
) -> None:
    """Extrude a 2D polygon in (X, Z) from y0 to y1."""
    if len(xz_poly) < 3 or abs(y1 - y0) < 1e-5:
        return
    front = [bm.verts.new((x, y0, z)) for (x, z) in xz_poly]
    back = [bm.verts.new((x, y1, z)) for (x, z) in xz_poly]
    f_front = bm.faces.new(front)
    f_front.material_index = mat_idx
    f_back = bm.faces.new(list(reversed(back)))
    f_back.material_index = mat_idx
    n = len(xz_poly)
    for i in range(n):
        j = (i + 1) % n
        sf = bm.faces.new([front[i], back[i], back[j], front[j]])
        sf.material_index = edge_mat if edge_mat is not None else mat_idx


def add_sloped_slab(
    bm: bmesh.types.BMesh,
    p00: Vector,
    p10: Vector,
    p11: Vector,
    p01: Vector,
    thickness: float,
    top_mat: int,
    side_mat: int,
    bot_mat: int | None = None,
) -> None:
    """Create a thick roof slab given 4 top-surface corners in CCW order (looking from outside/above)."""
    n = (p10 - p00).cross(p01 - p00)
    if n.length < 1e-6:
        return
    n.normalize()
    if n.z < 0:
        n = -n
    off = -n * thickness
    t = [bm.verts.new(p) for p in (p00, p10, p11, p01)]
    b = [bm.verts.new(p + off) for p in (p00, p10, p11, p01)]
    ft = bm.faces.new(t)
    ft.material_index = top_mat
    fb = bm.faces.new(list(reversed(b)))
    fb.material_index = bot_mat if bot_mat is not None else side_mat
    for i in range(4):
        j = (i + 1) % 4
        fs = bm.faces.new([t[i], b[i], b[j], t[j]])
        fs.material_index = side_mat


def add_wall_with_openings(
    bm: bmesh.types.BMesh,
    axis: str,
    fixed_min: float,
    fixed_max: float,
    u_min: float,
    u_max: float,
    z_min: float,
    z_max: float,
    openings: list[tuple[float, float, float, float]],
    wall_mat: int,
) -> None:
    us = sorted({u_min, u_max} | {u for o in openings for u in (o[0], o[1]) if u_min <= u <= u_max})
    zs = sorted({z_min, z_max} | {z for o in openings for z in (o[2], o[3]) if z_min <= z <= z_max})
    for i in range(len(us) - 1):
        ua, ub = us[i], us[i + 1]
        if ub - ua <= 1e-4:
            continue
        um = (ua + ub) * 0.5
        for j in range(len(zs) - 1):
            za, zb = zs[j], zs[j + 1]
            if zb - za <= 1e-4:
                continue
            zm = (za + zb) * 0.5
            if any(o[0] < um < o[1] and o[2] < zm < o[3] for o in openings):
                continue
            if axis == "Y":
                add_box(bm, ua, ub, fixed_min, fixed_max, za, zb, wall_mat)
            else:
                add_box(bm, fixed_min, fixed_max, ua, ub, za, zb, wall_mat)


def add_flower_box(
    bm: bmesh.types.BMesh,
    axis: str,
    wall_outer: float,
    u0: float,
    u1: float,
    z_top: float,
    seed: int = 1,
) -> None:
    """Add a charming timber window planter box with lush low-poly greenery and blossoms."""
    sign = -1.0 if wall_outer < 0 else 1.0
    depth = 0.28
    h = 0.24
    f_near = wall_outer
    f_far = wall_outer + sign * depth
    f0, f1 = min(f_near, f_far), max(f_near, f_far)
    pad = 0.06

    def box_uv(fa: float, fb: float, ua: float, ub: float, za: float, zb: float, m: int) -> None:
        a, b = min(fa, fb), max(fa, fb)
        if axis == "Y":
            add_box(bm, ua, ub, a, b, za, zb, m)
        else:
            add_box(bm, a, b, ua, ub, za, zb, m)

    # Planter trough + top rim + two small corbel brackets underneath
    box_uv(f0, f1, u0 + pad, u1 - pad, z_top - h, z_top, M_DARK_TIMBER)
    box_uv(f0 - 0.02, f1 + 0.02, u0 + pad - 0.03, u1 - pad + 0.03, z_top - 0.04, z_top + 0.02, M_WALNUT_X)
    for ub in (u0 + 0.22, u1 - 0.22):
        box_uv(f_near, f_near + sign * 0.20, ub - 0.04, ub + 0.04, z_top - h - 0.14, z_top - h, M_DARK_TIMBER)

    # Lush greenery mounds + blossoms along the planter
    span = (u1 - u0) - 2 * pad
    n_tufts = max(3, int(span / 0.26))
    for i in range(n_tufts):
        t = (i + 0.5) / n_tufts
        uc = u0 + pad + span * t
        wobble = math.sin(seed * 7.3 + i * 2.1) * 0.04
        fh = 0.14 + 0.05 * ((i + seed) % 2)
        fw = 0.14
        fc = (f0 + f1) * 0.5 + sign * wobble
        box_uv(fc - 0.09, fc + 0.09, uc - fw, uc + fw, z_top - 0.02, z_top + fh, M_FOLIAGE)
        # Tiny colorful blossoms nestled on top
        if (i + seed) % 2 == 0:
            bm_col = M_FLOWER_WARM if (i + seed) % 4 == 0 else M_FLOWER_LAV
            box_uv(fc - 0.045, fc + 0.045, uc - 0.05, uc + 0.05, z_top + fh - 0.01, z_top + fh + 0.075, bm_col)


def add_storybook_window(
    bm: bmesh.types.BMesh,
    axis: str,
    wall_outer: float,
    wall_inner: float,
    u0: float,
    u1: float,
    z0: float,
    z1: float,
    cols: int,
    rows: int,
    glass_mat: int = M_WALL_GLASS,
    shutters: bool = False,
    flower_box: bool = False,
    seed: int = 1,
) -> None:
    """Crafted multi-pane cottage window with deep casing, projecting sill, optional sage shutters & flower box."""
    t_frame = 0.09
    mullion = 0.042
    mid_f = (wall_outer + wall_inner) * 0.5
    sign = -1.0 if wall_outer < wall_inner else 1.0

    def box_uv(fa: float, fb: float, ua: float, ub: float, za: float, zb: float, m: int) -> None:
        f0, f1 = min(fa, fb), max(fa, fb)
        if axis == "Y":
            add_box(bm, ua, ub, f0, f1, za, zb, m)
        else:
            add_box(bm, f0, f1, ua, ub, za, zb, m)

    # Recessed outer timber surround + warm cream inner sash
    c_out = wall_outer + sign * 0.055
    c_in = wall_inner - sign * 0.015
    box_uv(c_out, c_in, u0, u0 + t_frame, z0, z1, M_DARK_TIMBER)
    box_uv(c_out, c_in, u1 - t_frame, u1, z0, z1, M_DARK_TIMBER)
    box_uv(c_out, c_in, u0, u1, z1 - t_frame, z1, M_DARK_TIMBER)
    box_uv(c_out, c_in, u0, u1, z0, z0 + t_frame, M_DARK_TIMBER)

    # Cream inner sash border
    iu0, iu1 = u0 + t_frame, u1 - t_frame
    iz0, iz1 = z0 + t_frame, z1 - t_frame
    sash = 0.045
    box_uv(mid_f - 0.05, mid_f + 0.05, iu0, iu0 + sash, iz0, iz1, M_CREAM_TRIM)
    box_uv(mid_f - 0.05, mid_f + 0.05, iu1 - sash, iu1, iz0, iz1, M_CREAM_TRIM)
    box_uv(mid_f - 0.05, mid_f + 0.05, iu0, iu1, iz0, iz0 + sash, M_CREAM_TRIM)
    box_uv(mid_f - 0.05, mid_f + 0.05, iu0, iu1, iz1 - sash, iz1, M_CREAM_TRIM)

    # Projecting timber sill & header drip cornice
    box_uv(wall_outer + sign * 0.14, wall_inner, u0 - 0.09, u1 + 0.09, z0 - 0.07, z0 + 0.04, M_DARK_TIMBER)
    box_uv(wall_outer + sign * 0.12, wall_outer - sign * 0.02, u0 - 0.10, u1 + 0.10, z1 - 0.01, z1 + 0.11, M_DARK_TIMBER)

    # Cream mullions
    for c in range(1, cols):
        uc = iu0 + (iu1 - iu0) * (c / cols)
        box_uv(mid_f - 0.032, mid_f + 0.032, uc - mullion * 0.5, uc + mullion * 0.5, iz0, iz1, M_CREAM_TRIM)
    for r in range(1, rows):
        zc = iz0 + (iz1 - iz0) * (r / rows)
        box_uv(mid_f - 0.032, mid_f + 0.032, iu0, iu1, zc - mullion * 0.5, zc + mullion * 0.5, M_CREAM_TRIM)

    # Glass pane
    box_uv(mid_f - 0.012, mid_f + 0.012, iu0, iu1, iz0, iz1, glass_mat)

    # Optional open woodland-sage shutters with recessed board slats
    if shutters:
        sh_w = min(0.42, (u1 - u0) * 0.34)
        sh_out = wall_outer + sign * 0.075
        sh_in = wall_outer + sign * 0.015
        for su0, su1 in ((u0 - sh_w - 0.02, u0 - 0.02), (u1 + 0.02, u1 + sh_w + 0.02)):
            box_uv(sh_out, sh_in, su0, su1, z0 + 0.03, z1 - 0.01, M_SAGE)
            # Horizontal shutter battens
            for zb in (z0 + 0.22, z1 - 0.24):
                box_uv(sh_out + sign * 0.025, sh_out, su0 + 0.02, su1 - 0.02, zb - 0.04, zb + 0.04, M_DARK_TIMBER)

    if flower_box:
        add_flower_box(bm, axis, wall_outer, u0, u1, z0 - 0.06, seed=seed)


def add_corbel(bm: bmesh.types.BMesh, x: float, y_wall: float, z_top: float, depth: float, h: float, w: float = 0.14) -> None:
    """Stepped Arts-and-Crafts timber corbel bracket projecting toward -Y."""
    add_box(bm, x - w * 0.5, x + w * 0.5, y_wall - depth, y_wall + 0.02, z_top - h * 0.42, z_top, M_DARK_TIMBER)
    add_box(bm, x - w * 0.46, x + w * 0.46, y_wall - depth * 0.62, y_wall + 0.02, z_top - h * 0.76, z_top - h * 0.40, M_DARK_TIMBER)
    add_box(bm, x - w * 0.42, x + w * 0.42, y_wall - depth * 0.32, y_wall + 0.02, z_top - h, z_top - h * 0.74, M_DARK_TIMBER)


def build_front_cross_gable_and_balcony(bm: bmesh.types.BMesh) -> None:
    """
    Hero Architectural Focal Point 1:
    Projecting front cross-gable (`X = 5.4 .. 10.6`, `Y = -8.24 .. -3.825`, ridge `Z = 10.45`)
    with exposed Arts-and-Crafts king-post truss, copper ridge & finial, tall cathedral triple
    window, and a cantilevered timber Juliet balcony with carved corbels & flower boxes.
    """
    gx0, gx1 = 5.40, 10.60
    gcx = (gx0 + gx1) * 0.5  # 8.00
    gy_front = -8.24
    gy_back = -3.825
    gz_eave = 6.82
    gz_ridge = 10.45

    # 1. Projecting upper-story bay walls (from jetty floor Z=3.45 up to eave Z=6.88)
    # Front face at Y = -8.24 .. -7.98 with tall hero triple window opening
    win_x0, win_x1, win_z0, win_z1 = 6.35, 9.65, 4.35, 6.62
    add_wall_with_openings(
        bm, "Y", gy_front, gy_front + 0.24, gx0, gx1, 3.45, gz_eave + 0.06,
        [(win_x0, win_x1, win_z0, win_z1)], M_PLASTER,
    )
    # Left & right return cheeks connecting projecting bay back to main upper wall (Y = -7.98)
    add_box(bm, gx0, gx0 + 0.24, gy_front, -7.80, 3.45, gz_eave + 0.06, M_PLASTER)
    add_box(bm, gx1 - 0.24, gx1, gy_front, -7.80, 3.45, gz_eave + 0.06, M_PLASTER)
    # Soffit underside of projecting bay
    add_box(bm, gx0, gx1, gy_front, -7.80, 3.36, 3.48, M_DARK_TIMBER)

    # Half-timber framing on projecting front bay
    for px in (gx0 + 0.08, win_x0 - 0.08, win_x1 + 0.08, gx1 - 0.08):
        add_box(bm, px - 0.09, px + 0.09, gy_front - 0.05, gy_front + 0.04, 3.42, gz_eave + 0.08, M_DARK_TIMBER)
    add_box(bm, gx0 - 0.04, gx1 + 0.04, gy_front - 0.06, gy_front + 0.04, 3.40, 3.60, M_DARK_TIMBER)
    add_box(bm, gx0 - 0.04, gx1 + 0.04, gy_front - 0.06, gy_front + 0.04, gz_eave - 0.14, gz_eave + 0.06, M_DARK_TIMBER)
    # Diagonal half-timber knee braces flanking the hero window
    add_beam(bm, Vector((gx0 + 0.12, gy_front - 0.02, 5.85)), Vector((win_x0 - 0.08, gy_front - 0.02, 6.72)), 0.08, 0.12, M_DARK_TIMBER)
    add_beam(bm, Vector((gx1 - 0.12, gy_front - 0.02, 5.85)), Vector((win_x1 + 0.08, gy_front - 0.02, 6.72)), 0.08, 0.12, M_DARK_TIMBER)

    # Hero triple window (3 wide bays, 2 rows) with sage shutters
    add_storybook_window(bm, "Y", gy_front, gy_front + 0.24, win_x0, win_x1, win_z0, win_z1, cols=4, rows=2, shutters=True, flower_box=False)

    # 2. Triangular gable tympanum (recessed cleanly BELOW the roof slab so zero plaster pokes through shingles)
    tri_poly = [(gx0 + 0.08, gz_eave - 0.02), (gx1 - 0.08, gz_eave - 0.02), (gcx, gz_ridge - 0.16)]
    add_prism_extrude_y(bm, tri_poly, gy_front + 0.06, gy_front + 0.28, M_PLASTER)

    # Exposed Arts-and-Crafts king-post timber truss proud of the gable face
    add_beam(bm, Vector((gx0 - 0.10, gy_front - 0.06, gz_eave + 0.02)), Vector((gx1 + 0.10, gy_front - 0.06, gz_eave + 0.02)), 0.16, 0.18, M_DARK_TIMBER)
    add_beam(bm, Vector((gcx, gy_front - 0.06, gz_eave + 0.08)), Vector((gcx, gy_front - 0.06, gz_ridge - 0.12)), 0.16, 0.18, M_DARK_TIMBER)
    add_beam(bm, Vector((gcx - 1.35, gy_front - 0.06, gz_eave + 1.48)), Vector((gcx + 1.35, gy_front - 0.06, gz_eave + 1.48)), 0.14, 0.16, M_DARK_TIMBER)
    add_beam(bm, Vector((gcx, gy_front - 0.06, gz_eave + 0.45)), Vector((gcx - 1.15, gy_front - 0.06, gz_eave + 1.50)), 0.12, 0.14, M_DARK_TIMBER)
    add_beam(bm, Vector((gcx, gy_front - 0.06, gz_eave + 0.45)), Vector((gcx + 1.15, gy_front - 0.06, gz_eave + 1.50)), 0.12, 0.14, M_DARK_TIMBER)

    # Small warm glowing attic gable window nestled in the truss
    add_storybook_window(bm, "Y", gy_front + 0.02, gy_front + 0.28, gcx - 0.62, gcx + 0.62, gz_eave + 0.48, gz_eave + 1.38, cols=2, rows=1, glass_mat=M_ATTIC_GLASS)

    # 3. Intersecting pitched cross-gable roof slabs (left & right slopes, overhanging to Y = -8.82!)
    over_y = gy_front - 0.56
    eave_out_x = 0.52
    # Slope angle matches triangle: dz = 3.63 over dx = 2.60 -> drop at eave overhang:
    slope_ratio = (gz_ridge - gz_eave) / ((gx1 - gx0) * 0.5)
    eave_z_drop = gz_eave - slope_ratio * eave_out_x
    # Main roof surface equation: z_main(y) = 10.944 - (10.944 - 6.68) * (-3.825 - y) / (8.088 - 3.825)
    # At ridge z = 10.45, cross-gable meets main roof cleanly around y = -4.32
    y_back_ridge = -4.05
    y_back_eave = -6.75

    # Left slope (facing -X, +Z)
    add_sloped_slab(
        bm,
        Vector((gx0 - eave_out_x, over_y, eave_z_drop)),
        Vector((gx0 - eave_out_x, y_back_eave, eave_z_drop)),
        Vector((gcx, y_back_ridge, gz_ridge)),
        Vector((gcx, over_y, gz_ridge)),
        thickness=0.20,
        top_mat=M_SHINGLES,
        side_mat=M_SHINGLE_EDGE,
        bot_mat=M_LONG_WOOD,
    )
    # Right slope (facing +X, +Z)
    add_sloped_slab(
        bm,
        Vector((gcx, over_y, gz_ridge)),
        Vector((gcx, y_back_ridge, gz_ridge)),
        Vector((gx1 + eave_out_x, y_back_eave, eave_z_drop)),
        Vector((gx1 + eave_out_x, over_y, eave_z_drop)),
        thickness=0.20,
        top_mat=M_SHINGLES,
        side_mat=M_SHINGLE_EDGE,
        bot_mat=M_LONG_WOOD,
    )

    # Heavy sculpted bargeboards + decorative overhanging purlin tails
    add_beam(bm, Vector((gx0 - eave_out_x, over_y + 0.04, eave_z_drop - 0.05)), Vector((gcx + 0.04, over_y + 0.04, gz_ridge + 0.04)), 0.14, 0.24, M_DARK_TIMBER)
    add_beam(bm, Vector((gx1 + eave_out_x, over_y + 0.04, eave_z_drop - 0.05)), Vector((gcx - 0.04, over_y + 0.04, gz_ridge + 0.04)), 0.14, 0.24, M_DARK_TIMBER)
    for frac in (0.35, 0.68):
        px_l = (gx0 - eave_out_x) + (gcx - (gx0 - eave_out_x)) * frac
        px_r = (gx1 + eave_out_x) + (gcx - (gx1 + eave_out_x)) * frac
        pz = eave_z_drop + (gz_ridge - eave_z_drop) * frac - 0.16
        add_box(bm, px_l - 0.07, px_l + 0.07, over_y - 0.08, gy_front + 0.05, pz - 0.08, pz + 0.08, M_DARK_TIMBER)
        add_box(bm, px_r - 0.07, px_r + 0.07, over_y - 0.08, gy_front + 0.05, pz - 0.08, pz + 0.08, M_DARK_TIMBER)

    # Aged verdigris-copper cross-gable ridge cap + sculpted gable spire finial
    add_box(bm, gcx - 0.10, gcx + 0.10, over_y - 0.04, y_back_ridge + 0.15, gz_ridge - 0.02, gz_ridge + 0.14, M_COPPER)
    # Finial post + copper orb + spire
    add_box(bm, gcx - 0.055, gcx + 0.055, over_y + 0.02, over_y + 0.13, gz_ridge + 0.06, gz_ridge + 0.72, M_COPPER)
    add_box(bm, gcx - 0.11, gcx + 0.11, over_y - 0.02, over_y + 0.17, gz_ridge + 0.36, gz_ridge + 0.54, M_COPPER)
    add_box(bm, gcx - 0.03, gcx + 0.03, over_y + 0.04, over_y + 0.11, gz_ridge + 0.72, gz_ridge + 1.02, M_COPPER)

    # 4. Cantilevered Timber Juliet Balcony below hero window (X = 5.95 .. 10.05, Y = -8.98 .. -8.18, Z = 3.50 .. 4.46)
    bx0, bx1 = 5.95, 10.05
    by_out = -8.96
    bz_deck = 3.52
    bz_rail = 4.44
    # Deck planks + front fascia
    add_box(bm, bx0, bx1, by_out, gy_front + 0.06, bz_deck - 0.14, bz_deck, M_DARK_TIMBER)
    add_box(bm, bx0 - 0.04, bx1 + 0.04, by_out - 0.04, by_out + 0.04, bz_deck - 0.18, bz_deck + 0.02, M_WALNUT_X)
    # Carved corbel brackets supporting balcony deck
    for cx in (6.20, 7.40, 8.60, 9.80):
        add_corbel(bm, cx, gy_front + 0.04, bz_deck - 0.14, depth=0.68, h=0.46, w=0.14)
    # Corner & mid newel posts with cap finials
    for px in (bx0 + 0.07, 7.35, 8.65, bx1 - 0.07):
        add_box(bm, px - 0.07, px + 0.07, by_out, by_out + 0.14, bz_deck, bz_rail + 0.08, M_DARK_TIMBER)
        add_box(bm, px - 0.09, px + 0.09, by_out - 0.02, by_out + 0.16, bz_rail + 0.08, bz_rail + 0.15, M_WALNUT_X)
    # Top & bottom handrails (front + left/right returns)
    add_box(bm, bx0, bx1, by_out - 0.02, by_out + 0.15, bz_rail - 0.07, bz_rail + 0.02, M_WALNUT_X)
    add_box(bm, bx0, bx1, by_out + 0.02, by_out + 0.12, bz_deck + 0.10, bz_deck + 0.18, M_DARK_TIMBER)
    for sx in (bx0, bx1 - 0.12):
        add_box(bm, sx, sx + 0.12, by_out, gy_front + 0.04, bz_rail - 0.07, bz_rail + 0.02, M_WALNUT_Y)
        add_box(bm, sx + 0.02, sx + 0.10, by_out, gy_front + 0.04, bz_deck + 0.10, bz_deck + 0.18, M_DARK_TIMBER)
    # Rhythmic vertical balusters
    x = bx0 + 0.26
    while x < bx1 - 0.20:
        if all(abs(x - p) > 0.14 for p in (7.35, 8.65)):
            add_box(bm, x - 0.028, x + 0.028, by_out + 0.04, by_out + 0.10, bz_deck + 0.16, bz_rail - 0.06, M_CREAM_TRIM)
        x += 0.21
    for ry in (-8.72, -8.48):
        add_box(bm, bx0 + 0.03, bx0 + 0.09, ry - 0.028, ry + 0.028, bz_deck + 0.16, bz_rail - 0.06, M_CREAM_TRIM)
        add_box(bm, bx1 - 0.09, bx1 - 0.03, ry - 0.028, ry + 0.028, bz_deck + 0.16, bz_rail - 0.06, M_CREAM_TRIM)

    # Twin lush flower boxes mounted on the balcony railing!
    add_flower_box(bm, "Y", by_out - 0.01, bx0 + 0.18, 7.22, bz_rail - 0.02, seed=11)
    add_flower_box(bm, "Y", by_out - 0.01, 8.78, bx1 - 0.18, bz_rail - 0.02, seed=23)


def build_loft_dormer_and_oriel_bay(bm: bmesh.types.BMesh) -> None:
    """
    Hero Architectural Focal Point 2 (Right wing / Loft):
    - Pitched roof gable dormer (`X = 12.6 .. 15.0`, `Z = 7.35 .. 9.85`) breaking up the right roof slope.
    - Cantilevered upper-story oriel bay window (`X = 12.0 .. 15.4`, `Z = 3.95 .. 6.25`) with
      carved corbels, shingled mini-hip roof, wrap-around glass panes, and flower box.
    """
    # --- A. Pitched Loft Roof Dormer ---
    dx0, dx1 = 12.60, 15.00
    dcx = (dx0 + dx1) * 0.5  # 13.80
    dy_front = -7.25
    dy_back = -4.65
    dz_bot = 7.10
    dz_eave = 8.72
    dz_ridge = 9.95

    # Front dormer wall with twin window opening (kept cleanly below roof slab)
    add_wall_with_openings(
        bm, "Y", dy_front, dy_front + 0.22, dx0 + 0.04, dx1 - 0.04, dz_bot, dz_eave - 0.04,
        [(dx0 + 0.36, dx1 - 0.36, dz_bot + 0.42, dz_eave - 0.18)], M_PLASTER,
    )
    # Dormer side cheeks (kept strictly below dz_eave - 0.08 and trimmed back to meet main roof cleanly)
    add_box(bm, dx0 + 0.04, dx0 + 0.20, dy_front + 0.04, dy_back + 0.40, dz_bot, dz_eave - 0.08, M_PLASTER)
    add_box(bm, dx1 - 0.20, dx1 - 0.04, dy_front + 0.04, dy_back + 0.40, dz_bot, dz_eave - 0.08, M_PLASTER)
    # Dormer corner trim
    add_box(bm, dx0 - 0.02, dx0 + 0.10, dy_front - 0.04, dy_front + 0.12, dz_bot, dz_eave - 0.04, M_DARK_TIMBER)
    add_box(bm, dx1 - 0.10, dx1 + 0.02, dy_front - 0.04, dy_front + 0.12, dz_bot, dz_eave - 0.04, M_DARK_TIMBER)
    # Dormer triangular tympanum (inset below roof slab to prevent any white sliver)
    add_prism_extrude_y(bm, [(dx0 + 0.08, dz_eave - 0.06), (dx1 - 0.08, dz_eave - 0.06), (dcx, dz_ridge - 0.14)], dy_front + 0.04, dy_front + 0.22, M_PLASTER)
    # Dormer window + sage shutters
    add_storybook_window(
        bm, "Y", dy_front, dy_front + 0.22, dx0 + 0.36, dx1 - 0.36, dz_bot + 0.42, dz_eave - 0.18,
        cols=2, rows=2, glass_mat=M_ATTIC_GLASS, shutters=True, flower_box=False,
    )
    # Dormer pitched roof slabs
    ov_y = dy_front - 0.36
    ov_x = 0.30
    slope_r = (dz_ridge - dz_eave) / ((dx1 - dx0) * 0.5)
    z_eave_out = dz_eave - slope_r * ov_x
    add_sloped_slab(
        bm,
        Vector((dx0 - ov_x, ov_y, z_eave_out)),
        Vector((dx0 - ov_x, dy_back, z_eave_out)),
        Vector((dcx, dy_back + 0.35, dz_ridge)),
        Vector((dcx, ov_y, dz_ridge)),
        thickness=0.15, top_mat=M_SHINGLES, side_mat=M_SHINGLE_EDGE, bot_mat=M_LONG_WOOD,
    )
    add_sloped_slab(
        bm,
        Vector((dcx, ov_y, dz_ridge)),
        Vector((dcx, dy_back + 0.35, dz_ridge)),
        Vector((dx1 + ov_x, dy_back, z_eave_out)),
        Vector((dx1 + ov_x, ov_y, z_eave_out)),
        thickness=0.15, top_mat=M_SHINGLES, side_mat=M_SHINGLE_EDGE, bot_mat=M_LONG_WOOD,
    )
    # Dormer bargeboards & copper ridge
    add_beam(bm, Vector((dx0 - ov_x, ov_y + 0.03, z_eave_out - 0.03)), Vector((dcx + 0.03, ov_y + 0.03, dz_ridge + 0.03)), 0.10, 0.18, M_DARK_TIMBER)
    add_beam(bm, Vector((dx1 + ov_x, ov_y + 0.03, z_eave_out - 0.03)), Vector((dcx - 0.03, ov_y + 0.03, dz_ridge + 0.03)), 0.10, 0.18, M_DARK_TIMBER)
    add_box(bm, dcx - 0.07, dcx + 0.07, ov_y - 0.03, dy_back + 0.40, dz_ridge - 0.02, dz_ridge + 0.10, M_COPPER)

    # --- B. Cantilevered Upper-Story Oriel Bay Window (X = 12.1 .. 15.3) ---
    ox0, ox1 = 12.10, 15.30
    oy_wall = -7.98
    oy_out = -8.56
    oz0, oz1 = 4.08, 6.08
    # Bay floor slab + carved corbels
    add_box(bm, ox0 - 0.06, ox1 + 0.06, oy_out - 0.04, oy_wall + 0.06, oz0 - 0.14, oz0, M_DARK_TIMBER)
    for cx in (12.40, 13.30, 14.10, 15.00):
        add_corbel(bm, cx, oy_wall + 0.02, oz0 - 0.14, depth=0.52, h=0.38, w=0.12)
    # Lower bay apron panels (plaster + timber framing)
    add_box(bm, ox0, ox1, oy_out, oy_out + 0.14, oz0, oz0 + 0.48, M_PLASTER)
    add_box(bm, ox0, ox0 + 0.14, oy_out, oy_wall + 0.04, oz0, oz0 + 0.48, M_PLASTER)
    add_box(bm, ox1 - 0.14, ox1, oy_out, oy_wall + 0.04, oz0, oz0 + 0.48, M_PLASTER)
    # Bay corner posts & top header beam
    for px in (ox0 + 0.06, ox1 - 0.06):
        add_box(bm, px - 0.07, px + 0.07, oy_out - 0.03, oy_out + 0.12, oz0, oz1, M_DARK_TIMBER)
    add_box(bm, ox0 - 0.04, ox1 + 0.04, oy_out - 0.04, oy_wall + 0.04, oz1 - 0.12, oz1 + 0.04, M_DARK_TIMBER)
    # Front triple bay window + left/right side return panes
    add_storybook_window(bm, "Y", oy_out, oy_out + 0.16, ox0 + 0.12, ox1 - 0.12, oz0 + 0.46, oz1 - 0.10, cols=3, rows=2, flower_box=True, seed=31)
    add_storybook_window(bm, "X", ox0, ox0 + 0.14, oy_out + 0.12, oy_wall - 0.06, oz0 + 0.46, oz1 - 0.10, cols=1, rows=2)
    add_storybook_window(bm, "X", ox1, ox1 - 0.14, oy_out + 0.12, oy_wall - 0.06, oz0 + 0.46, oz1 - 0.10, cols=1, rows=2)
    # Sloped shingled mini-roof hood over the oriel bay
    add_sloped_slab(
        bm,
        Vector((ox0 - 0.20, oy_out - 0.22, oz1 - 0.04)),
        Vector((ox1 + 0.20, oy_out - 0.22, oz1 - 0.04)),
        Vector((ox1 + 0.20, oy_wall + 0.04, oz1 + 0.56)),
        Vector((ox0 - 0.20, oy_wall + 0.04, oz1 + 0.56)),
        thickness=0.14, top_mat=M_SHINGLES, side_mat=M_SHINGLE_EDGE, bot_mat=M_LONG_WOOD,
    )
    # Copper flashing strip where bay roof meets wall
    add_box(bm, ox0 - 0.20, ox1 + 0.20, oy_wall - 0.06, oy_wall + 0.05, oz1 + 0.52, oz1 + 0.62, M_COPPER)


def build_entry_pediment_and_lantern(bm: bmesh.types.BMesh) -> None:
    """
    Hero Architectural Focal Point 3:
    45-degree diagonal entry porch pediment gable & hanging warm lantern aligned directly
    with the chamfered front steps (`X ≈ -0.58, Y ≈ -9.09`) and the 45-degree chamfered
    ground-floor cottage doorway connecting `(0.0, -5.88)` to `(1.74, -7.65)`.
    """
    # Local diagonal frame centered on the chamfered entry porch edge:
    # Outward normal = (-s, -s, 0) pointing directly toward the steps & pond!
    # Tangent along chamfer = (+s, -s, 0)
    s = math.sqrt(0.5)
    out_dir = Vector((-s, -s, 0.0))
    tan_dir = Vector((s, -s, 0.0))
    up_dir = Vector((0.0, 0.0, 1.0))

    # Exact measured center of `Chamfered entrance canopy · drip fascia` is (-1.315, -9.215, 2.814),
    # and the upper-left corner post sits at (-0.17, -7.86). Placing origin at (-1.15, -8.98) aligns
    # the 45° pediment ridge dead-center with the chamfered doorway, porch posts, and upper corner!
    origin = Vector((-1.15, -8.98, 0.0))

    def pt(t: float, d: float, z: float) -> Vector:
        """Convert (tangent, outward-distance, z) into world coords."""
        return origin + tan_dir * t + out_dir * d + up_dir * z

    def add_diag_box(t0: float, t1: float, d0: float, d1: float, z0: float, z1: float, mat_idx: int) -> None:
        dt, dd, dz = t1 - t0, d1 - d0, z1 - z0
        if dt <= 1e-5 or dd <= 1e-5 or dz <= 1e-5:
            return
        mid = pt((t0 + t1) * 0.5, (d0 + d1) * 0.5, (z0 + z1) * 0.5)
        rot = Matrix((
            (tan_dir.x, out_dir.x, 0.0, 0.0),
            (tan_dir.y, out_dir.y, 0.0, 0.0),
            (0.0, 0.0, 1.0, 0.0),
            (0.0, 0.0, 0.0, 1.0),
        ))
        xf = Matrix.Translation(mid) @ rot @ Matrix.Diagonal((dt, dd, dz, 1.0))
        ret = bmesh.ops.create_cube(bm, size=1.0)
        verts = ret["verts"]
        bmesh.ops.transform(bm, matrix=xf, verts=verts)
        vset = set(verts)
        for f in bm.faces:
            if all(v in vset for v in f.verts):
                f.material_index = mat_idx

    half_w = 1.62
    d_front = 0.24
    d_back = -1.65
    z_eave = 2.94
    z_ridge = 4.92

    # Triangular plaster tympanum inset cleanly behind & below the diagonal gable roof
    f_pts = [pt(-half_w + 0.10, d_front - 0.14, z_eave), pt(half_w - 0.10, d_front - 0.14, z_eave), pt(0.0, d_front - 0.14, z_ridge - 0.16)]
    b_pts = [pt(-half_w + 0.10, d_front - 0.30, z_eave), pt(half_w - 0.10, d_front - 0.30, z_eave), pt(0.0, d_front - 0.30, z_ridge - 0.16)]
    fv = [bm.verts.new(p) for p in f_pts]
    bv = [bm.verts.new(p) for p in b_pts]
    f1 = bm.faces.new(fv); f1.material_index = M_PLASTER
    f2 = bm.faces.new(list(reversed(bv))); f2.material_index = M_PLASTER
    for i in range(3):
        j = (i + 1) % 3
        fs = bm.faces.new([fv[i], bv[i], bv[j], fv[j]])
        fs.material_index = M_PLASTER

    # Exposed Arts-and-Crafts king-post truss on the 45° entry pediment
    add_beam(bm, pt(-half_w - 0.04, d_front - 0.10, z_eave + 0.04), pt(half_w + 0.04, d_front - 0.10, z_eave + 0.04), 0.15, 0.18, M_DARK_TIMBER)
    add_beam(bm, pt(0.0, d_front - 0.10, z_eave + 0.08), pt(0.0, d_front - 0.10, z_ridge - 0.12), 0.13, 0.15, M_DARK_TIMBER)
    add_beam(bm, pt(0.0, d_front - 0.10, z_eave + 0.36), pt(-0.76, d_front - 0.10, z_eave + 1.04), 0.09, 0.11, M_DARK_TIMBER)
    add_beam(bm, pt(0.0, d_front - 0.10, z_eave + 0.36), pt(0.76, d_front - 0.10, z_eave + 1.04), 0.09, 0.11, M_DARK_TIMBER)

    # Diagonal pitched entry roof slabs (meeting the chamfered porch roof & upper corner cleanly)
    ov_d = d_front + 0.24
    ov_t = 0.26
    sr = (z_ridge - z_eave) / half_w
    z_eave_o = z_eave - sr * ov_t
    add_sloped_slab(
        bm,
        pt(-half_w - ov_t, ov_d, z_eave_o),
        pt(-half_w - ov_t, d_back, z_eave_o),
        pt(0.0, d_back - 0.20, z_ridge),
        pt(0.0, ov_d, z_ridge),
        thickness=0.14, top_mat=M_SHINGLES, side_mat=M_SHINGLE_EDGE, bot_mat=M_LONG_WOOD,
    )
    add_sloped_slab(
        bm,
        pt(0.0, ov_d, z_ridge),
        pt(0.0, d_back - 0.20, z_ridge),
        pt(half_w + ov_t, d_back, z_eave_o),
        pt(half_w + ov_t, ov_d, z_eave_o),
        thickness=0.14, top_mat=M_SHINGLES, side_mat=M_SHINGLE_EDGE, bot_mat=M_LONG_WOOD,
    )
    # Sculpted bargeboards & copper ridge on the 45° pediment
    add_beam(bm, pt(-half_w - ov_t, ov_d - 0.04, z_eave_o - 0.03), pt(0.03, ov_d - 0.04, z_ridge + 0.03), 0.11, 0.18, M_DARK_TIMBER)
    add_beam(bm, pt(half_w + ov_t, ov_d - 0.04, z_eave_o - 0.03), pt(-0.03, ov_d - 0.04, z_ridge + 0.03), 0.11, 0.18, M_DARK_TIMBER)
    add_diag_box(-0.07, 0.07, d_back - 0.22, ov_d + 0.03, z_ridge - 0.02, z_ridge + 0.10, M_COPPER)

    # Hanging warm cottage entry lantern centered directly above the front steps & doorway!
    add_diag_box(-0.025, 0.025, d_front - 0.56, d_front - 0.51, z_eave - 0.34, z_eave + 0.02, M_DARK_TIMBER)
    add_diag_box(-0.14, 0.14, d_front - 0.68, d_front - 0.40, z_eave - 0.40, z_eave - 0.30, M_COPPER)
    add_diag_box(-0.10, 0.10, d_front - 0.64, d_front - 0.44, z_eave - 0.68, z_eave - 0.40, M_LANTERN)
    add_diag_box(-0.12, 0.12, d_front - 0.66, d_front - 0.42, z_eave - 0.74, z_eave - 0.68, M_DARK_TIMBER)


def build_chamfered_ground_entry(bm: bmesh.types.BMesh) -> None:
    """
    Build the authentic 45-degree chamfered ground-floor cottage doorway wall connecting
    the left kitchen wall `(0.00, -5.88)` cleanly to the front stair wall `(1.74, -7.65)`.
    Matches the exact 45-degree chamfered entry opening of the existing interior & porch!
    """
    p_left = Vector((-0.08, -5.88, 0.0))
    p_front = Vector((1.74, -7.72, 0.0))
    chord = p_front - p_left
    span = chord.length  # ~2.58u diagonal doorway wall width
    tan = chord.normalized()
    out = Vector((tan.y, -tan.x, 0.0)).normalized()
    if out.x > 0 or out.y > 0:
        out = -out
    mid_base = (p_left + p_front) * 0.5

    def add_chamfer_box(t0: float, t1: float, d0: float, d1: float, z0: float, z1: float, mat_idx: int) -> None:
        dt, dd, dz = t1 - t0, d1 - d0, z1 - z0
        if dt <= 1e-5 or dd <= 1e-5 or dz <= 1e-5:
            return
        center = mid_base + tan * ((t0 + t1) * 0.5) + out * ((d0 + d1) * 0.5) + Vector((0, 0, (z0 + z1) * 0.5))
        rot = Matrix((
            (tan.x, out.x, 0.0, 0.0),
            (tan.y, out.y, 0.0, 0.0),
            (0.0, 0.0, 1.0, 0.0),
            (0.0, 0.0, 0.0, 1.0),
        ))
        xf = Matrix.Translation(center) @ rot @ Matrix.Diagonal((dt, dd, dz, 1.0))
        ret = bmesh.ops.create_cube(bm, size=1.0)
        verts = ret["verts"]
        bmesh.ops.transform(bm, matrix=xf, verts=verts)
        vset = set(verts)
        for f in bm.faces:
            if all(v in vset for v in f.verts):
                f.material_index = mat_idx

    hw = span * 0.5
    door_hw = 0.78  # 1.56u clear doorway width — plenty of clearance for Xiaoshen!
    z_door_top = 2.52
    z_transom_bot = 2.64
    z_transom_top = 3.12
    d_in, d_out = -0.11, 0.13

    # Flanking chamfered wall piers (fieldstone plinth + honey-cedar timber)
    for t0, t1 in ((-hw - 0.06, -door_hw), (door_hw, hw + 0.06)):
        add_chamfer_box(t0, t1, d_in, d_out + 0.04, -0.05, 0.86, M_FIELDSTONE)
        add_chamfer_box(t0, t1, d_out, d_out + 0.07, 0.82, 0.92, M_STONE)
        add_chamfer_box(t0, t1, d_in, d_out, 0.86, 3.45, M_LONG_WOOD)

    # Header timber wall above transom + narrow lintel band between door & transom
    add_chamfer_box(-door_hw, door_hw, d_in, d_out, z_door_top, z_transom_bot, M_LONG_WOOD)
    add_chamfer_box(-door_hw, door_hw, d_in, d_out, z_transom_top, 3.45, M_LONG_WOOD)

    # Recessed woodland-sage angled doorway jambs, heavy walnut lintel & stone threshold
    add_chamfer_box(-door_hw, -door_hw + 0.11, d_in - 0.02, d_out + 0.06, 0.0, z_door_top, M_SAGE)
    add_chamfer_box(door_hw - 0.11, door_hw, d_in - 0.02, d_out + 0.06, 0.0, z_door_top, M_SAGE)
    add_chamfer_box(-door_hw - 0.08, door_hw + 0.08, d_in - 0.02, d_out + 0.09, z_door_top - 0.11, z_door_top + 0.07, M_DARK_TIMBER)
    add_chamfer_box(-door_hw, door_hw, d_in - 0.04, d_out + 0.04, -0.02, 0.03, M_STONE)

    # Warm glowing 3-pane diagonal fanlight transom above the angled doorway
    add_chamfer_box(-door_hw + 0.04, door_hw - 0.04, -0.02, 0.02, z_transom_bot + 0.04, z_transom_top - 0.04, M_WALL_GLASS)
    add_chamfer_box(-door_hw + 0.02, door_hw - 0.02, d_in, d_out + 0.04, z_transom_bot, z_transom_bot + 0.06, M_CREAM_TRIM)
    add_chamfer_box(-door_hw + 0.02, door_hw - 0.02, d_in, d_out + 0.04, z_transom_top - 0.06, z_transom_top, M_CREAM_TRIM)
    for mt in (-0.26, 0.26):
        add_chamfer_box(mt - 0.025, mt + 0.025, -0.04, 0.04, z_transom_bot + 0.04, z_transom_top - 0.04, M_CREAM_TRIM)

    # Diagonal corner beam & soffit ceiling closing the underside of the cantilevered upper corner cleanly
    add_chamfer_box(-hw - 0.14, hw + 0.14, d_in - 0.04, d_out + 0.10, 3.32, 3.52, M_DARK_TIMBER)
    # Triangular soffit ceiling under the jettied upper-left corner (Z = 3.36 .. 3.48)
    s_tri = [Vector((-0.36, -5.88, 3.36)), Vector((1.74, -8.00, 3.36)), Vector((-0.36, -8.00, 3.36))]
    s_top = [v + Vector((0, 0, 0.14)) for v in s_tri]
    sv_b = [bm.verts.new(p) for p in s_tri]
    sv_t = [bm.verts.new(p) for p in s_top]
    fb = bm.faces.new(list(reversed(sv_b))); fb.material_index = M_DARK_TIMBER
    ft = bm.faces.new(sv_t); ft.material_index = M_DARK_TIMBER
    for i in range(3):
        j = (i + 1) % 3
        fs = bm.faces.new([sv_b[i], sv_b[j], sv_t[j], sv_t[i]])
        fs.material_index = M_DARK_TIMBER

    # Vertical walnut corner posts at the two chamfer bends (Z = -0.05 .. 3.45)
    add_box(bm, -0.26, 0.04, -5.98, -5.76, -0.05, 3.45, M_DARK_TIMBER)
    add_box(bm, 1.64, 1.88, -7.90, -7.62, -0.05, 3.45, M_DARK_TIMBER)


def build_porch_knee_braces(bm: bmesh.types.BMesh) -> None:
    """Add charming diagonal timber knee braces to the wrap-around porch posts for true Arts & Crafts craft."""
    z_bot = 2.42
    z_top = 3.04
    # Front porch beam line at Y ≈ -10.16, X posts roughly every ~2.2u from 2.4 to 14.8
    for px in (2.52, 4.72, 6.95, 9.18, 11.40, 13.62):
        add_beam(bm, Vector((px, -10.15, z_bot)), Vector((px - 0.46, -10.15, z_top)), 0.08, 0.10, M_DARK_TIMBER)
        add_beam(bm, Vector((px, -10.15, z_bot)), Vector((px + 0.46, -10.15, z_top)), 0.08, 0.10, M_DARK_TIMBER)
    # Left porch beam line at X ≈ -2.38, Y posts roughly every ~2.2u
    for py in (-2.20, -4.40, -6.60):
        add_beam(bm, Vector((-2.36, py, z_bot)), Vector((-2.36, py - 0.45, z_top)), 0.08, 0.10, M_DARK_TIMBER)
        add_beam(bm, Vector((-2.36, py, z_bot)), Vector((-2.36, py + 0.45, z_top)), 0.08, 0.10, M_DARK_TIMBER)


def build_redesigned_walls(bm: bmesh.types.BMesh) -> None:
    """
    Build the complete cohesive two-tier exterior facade:
      - Lower Story (Z = -0.05 .. 3.45): dressed fieldstone plinth (Z <= 0.85) + honey-cedar timber,
        framed sage doorway (open passage at X[0.22, 1.72]), hearth-aligned porch bay window,
        and left kitchen garden bay window.
      - Upper Story (Z = 3.45 .. 6.90): subtly jettied warm-cream lime plaster with dark-walnut
        half-timber bays, carved corbels, casement windows with woodland-sage shutters & flower boxes.
    """
    fy0, fy1 = -7.86, -7.64          # Lower front wall Y
    uy0, uy1 = -8.00, -7.64          # Upper front wall Y (0.14u storybook jetty overhang!)
    lx0, lx1 = -0.24, 0.00           # Lower left return wall X
    ulx0, ulx1 = -0.36, 0.00         # Upper left return wall X (0.12u jetty overhang!)

    # =========================================================================
    # 1. LOWER FRONT LONG WALL (Z = -0.05 .. 3.45, starts at X = 1.74 after the 45° chamfer!)
    # =========================================================================
    lower_front_wins = [
        (2.85, 4.35, 1.18, 2.72, 2, 2, True, True, 1),   # Kitchen porch window
        (6.65, 9.35, 1.12, 2.82, 4, 2, False, True, 2),  # Wide hearth-view living window!
        (11.65, 13.45, 1.20, 2.74, 3, 2, True, True, 3), # Study/bedroom porch window
    ]
    lf_openings = [(w[0], w[1], w[2], w[3]) for w in lower_front_wins]

    # Fieldstone plinth (Z = -0.05 .. 0.86) + honey-cedar timber (Z = 0.86 .. 3.45) from X = 1.74 .. 17.10
    add_wall_with_openings(bm, "Y", fy0 - 0.04, fy1, 1.74, 17.10, -0.05, 0.86, lf_openings, M_FIELDSTONE)
    add_box(bm, 1.74, 17.14, fy0 - 0.07, fy0 + 0.02, 0.82, 0.92, M_STONE)  # Dressed stone water-table ledge
    add_wall_with_openings(bm, "Y", fy0, fy1, 1.74, 17.10, 0.86, 3.45, lf_openings, M_LONG_WOOD)

    # Lower front windows
    for (u0, u1, z0, z1, cols, rows, sh, fb, seed) in lower_front_wins:
        add_storybook_window(bm, "Y", fy0, fy1, u0, u1, z0, z1, cols, rows, shutters=sh, flower_box=fb, seed=seed)

    # Jetty sill beam & rhythmic carved corbels supporting the upper story overhang
    add_box(bm, -0.38, 17.20, uy0 - 0.04, fy1 + 0.02, 3.34, 3.54, M_DARK_TIMBER)
    for cx in (2.40, 4.65, 11.35, 13.55, 15.60, 16.90):
        add_corbel(bm, cx, fy0, 3.36, depth=0.22, h=0.26, w=0.14)

    # =========================================================================
    # 2. UPPER FRONT LONG WALL (Z = 3.45 .. 6.90, Cream Plaster + Half-Timber)
    # Note: X[5.40, 10.60] is owned by the projecting Front Cross-Gable!
    # Note: X[12.10, 15.30] has the cantilevered Oriel Bay opening!
    # =========================================================================
    upper_front_wins = [
        (2.45, 4.25, 4.38, 5.92, 2, 2, True, True, 4),  # Upper left cottage window with shutters & flowers
    ]
    uf_openings = (
        [(5.40, 10.60, 3.45, 6.90)]  # Open behind projecting cross-gable wing
        + [(12.22, 15.18, 4.45, 5.98)]  # Open behind cantilevered oriel bay
        + [(w[0], w[1], w[2], w[3]) for w in upper_front_wins]
    )
    add_wall_with_openings(bm, "Y", uy0, uy1, 0.0, 17.10, 3.45, 6.90, uf_openings, M_PLASTER)

    for (u0, u1, z0, z1, cols, rows, sh, fb, seed) in upper_front_wins:
        add_storybook_window(bm, "Y", uy0, uy1, u0, u1, z0, z1, cols, rows, shutters=sh, flower_box=fb, seed=seed)

    # Half-timber framing posts, eave beam, and diagonal braces on upper front wings
    add_box(bm, -0.38, 17.22, uy0 - 0.05, uy0 + 0.04, 6.72, 6.92, M_DARK_TIMBER)
    for px in (0.06, 1.55, 4.80, 11.35, 15.85, 17.04):
        add_box(bm, px - 0.09, px + 0.09, uy0 - 0.05, uy0 + 0.04, 3.45, 6.90, M_DARK_TIMBER)
    # Charming diagonal half-timber braces on the left & right upper bays
    add_beam(bm, Vector((0.10, uy0 - 0.02, 5.85)), Vector((1.50, uy0 - 0.02, 6.76)), 0.08, 0.12, M_DARK_TIMBER)
    add_beam(bm, Vector((1.50, uy0 - 0.02, 3.55)), Vector((0.10, uy0 - 0.02, 4.55)), 0.08, 0.12, M_DARK_TIMBER)
    add_beam(bm, Vector((15.88, uy0 - 0.02, 5.85)), Vector((17.00, uy0 - 0.02, 6.76)), 0.08, 0.12, M_DARK_TIMBER)
    add_beam(bm, Vector((15.88, uy0 - 0.02, 4.55)), Vector((17.00, uy0 - 0.02, 3.55)), 0.08, 0.12, M_DARK_TIMBER)

    # Corner vertical timber posts (front-left only on upper floor above 45° chamfer; front-right full height)
    add_box(bm, -0.38, 0.04, uy0 - 0.05, fy1 + 0.02, 3.45, 6.92, M_DARK_TIMBER)
    add_box(bm, 16.96, 17.26, uy0 - 0.05, fy1 + 0.02, -0.05, 6.92, M_DARK_TIMBER)

    # =========================================================================
    # 3. LEFT RETURN WALL (Facing Pond & Main Menu Camera! Lower floor stops at Y = -5.88 for 45° chamfer!)
    # =========================================================================
    left_lower_win = (-4.70, -2.30, 1.22, 2.74)
    left_upper_win = (-4.85, -2.45, 4.38, 5.95)

    # Lower story: stone plinth + honey-cedar timber (Y = -5.88 .. 0.04, open chamfer from -5.88 to -7.86!)
    add_wall_with_openings(bm, "X", lx0 - 0.04, lx1, -5.88, 0.04, -0.05, 0.86, [left_lower_win], M_FIELDSTONE)
    add_box(bm, lx0 - 0.07, lx0 + 0.02, -5.88, 0.06, 0.82, 0.92, M_STONE)
    add_wall_with_openings(bm, "X", lx0, lx1, -5.88, 0.04, 0.86, 3.45, [left_lower_win], M_RET_WOOD)
    add_storybook_window(bm, "X", lx0, lx1, -4.70, -2.30, 1.22, 2.74, cols=3, rows=2, shutters=True, flower_box=True, seed=7)

    # Upper story: jettied warm cream plaster + dark-walnut half-timbering + shuttered casement window
    add_box(bm, ulx0 - 0.04, lx1 + 0.02, -8.02, 0.06, 3.34, 3.54, M_DARK_TIMBER)
    add_wall_with_openings(bm, "X", ulx0, ulx1, -8.00, 0.04, 3.45, 6.94, [left_upper_win], M_PLASTER)
    add_storybook_window(bm, "X", ulx0, ulx1, -4.85, -2.45, 4.38, 5.95, cols=3, rows=2, shutters=True, flower_box=True, seed=9)

    # Left gable upper half-timbering (vertical bays + eave beam + diagonal braces)
    add_box(bm, ulx0 - 0.05, ulx0 + 0.04, -8.04, 0.08, 6.74, 6.96, M_DARK_TIMBER)
    for py in (-7.88, -5.65, -1.65, -0.06):
        add_box(bm, ulx0 - 0.05, ulx0 + 0.04, py - 0.09, py + 0.09, 3.45, 6.94, M_DARK_TIMBER)
    add_beam(bm, Vector((ulx0 - 0.02, -7.82, 5.85)), Vector((ulx0 - 0.02, -5.70, 6.78)), 0.08, 0.12, M_DARK_TIMBER)
    add_beam(bm, Vector((ulx0 - 0.02, -0.12, 5.85)), Vector((ulx0 - 0.02, -1.60, 6.78)), 0.08, 0.12, M_DARK_TIMBER)

    # Copper ridge cresting along the main roof ridge (Y = -3.825, Z = 10.95)
    add_box(bm, -0.46, 17.56, -3.93, -3.72, 10.94, 11.12, M_COPPER)
    # Left gable peak copper finial matching front cross-gable
    add_box(bm, -0.44, -0.34, -3.88, -3.77, 10.98, 11.68, M_COPPER)
    add_box(bm, -0.48, -0.30, -3.92, -3.73, 11.28, 11.44, M_COPPER)
    add_box(bm, -0.42, -0.36, -3.86, -3.79, 11.68, 11.96, M_COPPER)


def main() -> None:
    if not SRC_BLEND.is_file():
        raise FileNotFoundError(f"Source blend not found: {SRC_BLEND}")

    bpy.ops.wm.open_mainfile(filepath=str(SRC_BLEND))
    sc = bpy.data.scenes["House • Covered Terrace"]
    bpy.context.window.scene = sc
    unexclude_layer_tree(bpy.context.view_layer.layer_collection)
    bpy.context.view_layer.update()

    col14 = sc.collection.children["14 · Complete roof · near side cover.001"]
    src_objs = collect_meshes(col14)
    print(f"[CabinRoof] Loaded {len(src_objs)} original roof/terrace meshes from '{col14.name}'")

    export_mats = [
        make_pbr_material("Fish_Estate_118", (1, 1, 1, 1), "Estate_albedo_41.png", roughness=0.88),
        make_pbr_material("Fish_Estate_127", (0.067, 0.047, 0.034, 1.0), None, roughness=0.88),
        make_pbr_material("Fish_Estate_122", (1, 1, 1, 1), "Estate_albedo_03.png", roughness=0.86),
        make_pbr_material("Fish_Estate_123", (1, 1, 1, 1), "Estate_albedo_04.png", roughness=0.86),
        make_pbr_material("Fish_Estate_124", (1, 1, 1, 1), "Estate_albedo_05.png", roughness=0.86),
        make_pbr_material("Fish_Estate_125", (1, 1, 1, 1), "Estate_albedo_06.png", roughness=0.86),
        make_pbr_material("Fish_Estate_126", (1, 1, 1, 1), "Estate_albedo_07.png", roughness=0.86),
        make_pbr_material("Fish_Estate_106", (0.76, 0.68, 0.54, 1.0), None, roughness=0.82),
        make_pbr_material("Fish_Estate_129", (0.62, 0.59, 0.55, 1.0), None, roughness=0.88),
        make_pbr_material("CabinRoof_AtticGlass", (0.76, 0.88, 0.96, 1.0), None, roughness=0.10),
        make_pbr_material("CabinRoof_WindowGlass", (0.76, 0.88, 0.96, 1.0), None, roughness=0.08),
        make_pbr_material("CabinRoof_WarmPlaster", (0.79, 0.72, 0.59, 1.0), None, roughness=0.92),
        make_pbr_material("CabinRoof_SageTrim", (0.14, 0.22, 0.16, 1.0), None, roughness=0.78),
        make_pbr_material("CabinRoof_CopperPatina", (0.13, 0.24, 0.20, 1.0), None, roughness=0.44, metallic=0.35),
        make_pbr_material("CabinRoof_Fieldstone", (0.28, 0.25, 0.21, 1.0), None, roughness=0.92),
        make_pbr_material("CabinRoof_DarkTimber", (0.09, 0.052, 0.032, 1.0), None, roughness=0.82),
        make_pbr_material("CabinRoof_FlowerFoliage", (0.11, 0.21, 0.075, 1.0), None, roughness=0.88),
        make_pbr_material("CabinRoof_FlowerWarm", (0.78, 0.52, 0.14, 1.0), None, roughness=0.82),
        make_pbr_material("CabinRoof_FlowerLavender", (0.36, 0.25, 0.50, 1.0), None, roughness=0.84),
        make_pbr_material("CabinRoof_PorchLanternGlow", (0.98, 0.76, 0.36, 1.0), None, roughness=0.22),
    ]

    def map_original_material(obj: bpy.types.Object, orig_mat_name: str) -> int:
        n = orig_mat_name.lower()
        on = obj.name.lower()
        if "pale roof finish" in n:
            return M_SHINGLES
        if "shingle edges" in n:
            return M_SHINGLE_EDGE
        if "gable glazing" in n or "glass" in n or "pane" in on:
            return M_ATTIC_GLASS
        if "cut stone" in n or "stone post foot" in on:
            return M_STONE
        if "cut timber ends" in n:
            if "high window" in on or "mullion" in on or "sill" in on or "frame" in on:
                return M_CREAM_TRIM
            return M_DARK_TIMBER
        if "white plank" in n:
            # Make left gable vertical boards warm cream plaster to harmonize with the jettied half-timber upper floor!
            if "gable" in on:
                return M_PLASTER
            return M_LONG_WOOD
        dims = obj.dimensions
        if dims.z >= dims.x and dims.z >= dims.y:
            return M_WALNUT_Z
        if dims.y >= dims.x:
            return M_WALNUT_Y
        return M_WALNUT_X

    # 1. Import original roof & wrap-around terrace canopy (skipping old cut-wall posts that are now integrated)
    bm_roof = bmesh.new()
    uv_layer_roof = bm_roof.loops.layers.uv.verify()

    for obj in src_objs:
        # Skip old bare cut-wall posts since the new half-timbered upper wall & cross-gable replace them cleanly
        if "near eave post" in obj.name.lower() or "left gable post" in obj.name.lower():
            continue
        src_mesh = obj.data
        src_mats = [m.name if m else "" for m in src_mesh.materials]
        has_uv = len(src_mesh.uv_layers) > 0
        src_uv = src_mesh.uv_layers.active.data if has_uv else None
        mw = obj.matrix_world

        v_map = [bm_roof.verts.new(mw @ v.co) for v in src_mesh.vertices]
        for poly in src_mesh.polygons:
            orig_m = src_mats[poly.material_index] if poly.material_index < len(src_mats) else ""
            target_idx = map_original_material(obj, orig_m)
            verts = [v_map[vi] for vi in poly.vertices]
            try:
                f = bm_roof.faces.new(verts)
            except ValueError:
                continue
            f.material_index = target_idx
            f.smooth = poly.use_smooth
            if has_uv and src_uv is not None:
                for loop, li in zip(f.loops, poly.loop_indices):
                    loop[uv_layer_roof].uv = src_uv[li].uv
            else:
                f.normal_update()
                n = f.normal
                ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
                for loop in f.loops:
                    co = loop.vert.co
                    if ax >= ay and ax >= az:
                        u, v = co.y * UV_TIMBER, co.z * UV_TIMBER
                    elif ay >= ax and ay >= az:
                        u, v = co.x * UV_TIMBER, co.z * UV_TIMBER
                    else:
                        u, v = co.x * UV_TIMBER, co.y * UV_TIMBER
                    loop[uv_layer_roof].uv = (u, v)

    bmesh.ops.recalc_face_normals(bm_roof, faces=bm_roof.faces)

    # 2. Build the redesigned architectural shell, 45° chamfered entry, cross-gable, balcony, dormer, oriel bay & braces
    bm_arch = bmesh.new()
    build_redesigned_walls(bm_arch)
    build_chamfered_ground_entry(bm_arch)
    build_front_cross_gable_and_balcony(bm_arch)
    build_loft_dormer_and_oriel_bay(bm_arch)
    build_entry_pediment_and_lantern(bm_arch)
    build_porch_knee_braces(bm_arch)
    bmesh.ops.recalc_face_normals(bm_arch, faces=bm_arch.faces)
    apply_box_uvs(bm_arch, UV_TIMBER)

    # Export clean GLB scene
    exp_scene = bpy.data.scenes.new("CabinRoofExport")
    bpy.context.window.scene = exp_scene

    def create_mesh_obj(name: str, bm: bmesh.types.BMesh) -> bpy.types.Object:
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        for m in export_mats:
            me.materials.append(m)
        me.update()
        obj = bpy.data.objects.new(name, me)
        exp_scene.collection.objects.link(obj)
        return obj

    roof_obj = create_mesh_obj("OriginalRoof", bm_roof)
    arch_obj = create_mesh_obj("StorybookExterior", bm_arch)

    for ob in (roof_obj, arch_obj):
        bb = [ob.matrix_world @ Vector(c) for c in ob.bound_box]
        xs = [v.x for v in bb]
        ys = [v.y for v in bb]
        zs = [v.z for v in bb]
        print(
            f"  [{ob.name}] verts={len(ob.data.vertices)}, polys={len(ob.data.polygons)} | "
            f"X[{min(xs):.2f},{max(xs):.2f}] Y[{min(ys):.2f},{max(ys):.2f}] Z[{min(zs):.2f},{max(zs):.2f}]"
        )

    OUT_GLB.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(OUT_GLB),
        export_format="GLB",
        use_active_scene=True,
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_cameras=False,
        export_lights=False,
        export_animations=False,
    )
    print(f"[CabinRoof] Exported {OUT_GLB} ({OUT_GLB.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
