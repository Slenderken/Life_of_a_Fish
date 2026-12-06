"""
Automated Unity -> Three.js Asset & Scene Migration Tool for 《鱼生有事》 (Life of a Fish).

Reads directly from the authoritative Unity project (`unity-manor/Assets/Resources/FishManor/`):
  - Estate.fbx, Details.fbx, Whale.fbx, Rocket.fbx, Swing.fbx, Fish.fbx, ChoreProps.fbx
  - Models.json, Layout.json, Chores.json
  - Textures/*

Exports clean glTF 2.0 binary (.glb) assets to `fish-manor-three/public/models/`,
slices `Whale.fbx`'s unified 24fps timeline into all 51 named glTF AnimationClips
matching `Models.json["Whale"]["clips"]`, copies authoritative scene data & textures,
and runs a full structural/coordinate/animation parity audit (`SceneAudit.json`).

Usage:
  /Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup \
    --python-exit-code 1 --python fish-manor-three/tools/export_unity_to_three.py
"""

from __future__ import annotations

import json
import math
import shutil
import struct
import sys
from pathlib import Path
from typing import Any

import bmesh
import bpy

REPO_ROOT = Path(__file__).resolve().parents[2]
UNITY_RES = REPO_ROOT / "unity-manor" / "Assets" / "Resources" / "FishManor"
THREE_ORIG_PUB = REPO_ROOT / "three-manor" / "public"
OUT_ROOT = REPO_ROOT / "fish-manor-three" / "public"
OUT_MODELS = OUT_ROOT / "models"
OUT_DATA = OUT_ROOT / "data"
OUT_TEXTURES = OUT_ROOT / "textures"
OUT_FONTS = OUT_ROOT / "fonts"
OUT_UI = OUT_ROOT / "ui"

ASSETS = [
    ("Estate", False),
    ("Details", False),
    ("Whale", True),
    ("Rocket", False),
    ("Swing", False),
    ("Fish", False),
    ("ChoreProps", False),
]

FPS = 24.0


# ---------------------------------------------------------------------------
# glTF 2.0 binary (.glb) reader / writer / animation slicer
# ---------------------------------------------------------------------------

def read_glb(path: Path) -> tuple[dict[str, Any], bytearray]:
    raw = path.read_bytes()
    magic, version, total_len = struct.unpack_from("<4sII", raw, 0)
    if magic != b"glTF" or version != 2:
        raise RuntimeError(f"Invalid GLB header in {path}")
    json_len, json_type = struct.unpack_from("<I4s", raw, 12)
    if json_type != b"JSON":
        raise RuntimeError(f"Missing JSON chunk in {path}")
    doc = json.loads(raw[20 : 20 + json_len].decode("utf-8"))
    bin_off = 20 + json_len
    bin_len, bin_type = struct.unpack_from("<I4s", raw, bin_off)
    if bin_type != b"BIN\x00":
        raise RuntimeError(f"Missing BIN chunk in {path}")
    binary = bytearray(raw[bin_off + 8 : bin_off + 8 + bin_len])
    return doc, binary


def write_glb(path: Path, doc: dict[str, Any], binary: bytearray) -> None:
    while len(binary) % 4 != 0:
        binary.append(0)
    doc["buffers"][0]["byteLength"] = len(binary)
    encoded = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    while len(encoded) % 4 != 0:
        encoded += b" "
    total_len = 12 + 8 + len(encoded) + 8 + len(binary)
    with path.open("wb") as fh:
        fh.write(struct.pack("<4sII", b"glTF", 2, total_len))
        fh.write(struct.pack("<I4s", len(encoded), b"JSON"))
        fh.write(encoded)
        fh.write(struct.pack("<I4s", len(binary), b"BIN\x00"))
        fh.write(binary)


TYPE_WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def read_accessor_floats(doc: dict[str, Any], binary: bytearray, acc_idx: int) -> list[tuple[float, ...]]:
    acc = doc["accessors"][acc_idx]
    if acc["componentType"] != 5126:
        raise ValueError(f"Expected FLOAT accessor (5126), got {acc['componentType']}")
    width = TYPE_WIDTH[acc["type"]]
    bv = doc["bufferViews"][acc["bufferView"]]
    base = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = bv.get("byteStride") or (width * 4)
    fmt = "<" + "f" * width
    out = []
    for i in range(acc["count"]):
        out.append(struct.unpack_from(fmt, binary, base + i * stride))
    return out


def append_accessor_floats(
    doc: dict[str, Any],
    binary: bytearray,
    rows: list[tuple[float, ...]],
    tag: str,
    with_minmax: bool = False,
) -> int:
    while len(binary) % 4 != 0:
        binary.append(0)
    start = len(binary)
    width = TYPE_WIDTH[tag]
    fmt = "<" + "f" * width
    for row in rows:
        binary.extend(struct.pack(fmt, *row))
    bv_idx = len(doc["bufferViews"])
    doc["bufferViews"].append({
        "buffer": 0,
        "byteOffset": start,
        "byteLength": len(binary) - start,
    })
    acc_obj: dict[str, Any] = {
        "bufferView": bv_idx,
        "componentType": 5126,
        "count": len(rows),
        "type": tag,
    }
    if with_minmax and rows:
        mins = [min(r[k] for r in rows) for k in range(width)]
        maxs = [max(r[k] for r in rows) for k in range(width)]
        acc_obj["min"] = mins
        acc_obj["max"] = maxs
    acc_idx = len(doc["accessors"])
    doc["accessors"].append(acc_obj)
    return acc_idx


def _lerp_vec(a: tuple[float, ...], b: tuple[float, ...], t: float) -> tuple[float, ...]:
    return tuple(a[i] + (b[i] - a[i]) * t for i in range(len(a)))


def _slerp_quat(a: tuple[float, ...], b: tuple[float, ...], t: float) -> tuple[float, ...]:
    dot = sum(a[i] * b[i] for i in range(4))
    if dot < 0.0:
        b = tuple(-v for v in b)
        dot = -dot
    if dot > 0.9995:
        res = _lerp_vec(a, b, t)
        norm = math.sqrt(sum(v * v for v in res)) or 1.0
        return tuple(v / norm for v in res)
    dot = min(1.0, max(-1.0, dot))
    theta_0 = math.acos(dot)
    theta = theta_0 * t
    sin_theta = math.sin(theta)
    sin_theta_0 = math.sin(theta_0)
    s0 = math.cos(theta) - dot * sin_theta / sin_theta_0
    s1 = sin_theta / sin_theta_0
    return tuple(a[i] * s0 + b[i] * s1 for i in range(4))


def _sample_track(
    times: list[float],
    values: list[tuple[float, ...]],
    t: float,
    is_quat: bool,
) -> tuple[float, ...]:
    if t <= times[0]:
        return values[0]
    if t >= times[-1]:
        return values[-1]
    lo, hi = 0, len(times) - 1
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if times[mid] <= t:
            lo = mid
        else:
            hi = mid
    span = times[hi] - times[lo]
    if span <= 1e-8:
        return values[lo]
    alpha = (t - times[lo]) / span
    return _slerp_quat(values[lo], values[hi], alpha) if is_quat else _lerp_vec(values[lo], values[hi], alpha)


def slice_whale_animations(glb_path: Path, clip_defs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """
    Slice Blender's single exported master timeline in Whale.glb into 51 individual
    named glTF AnimationClips matching Models.json['Whale']['clips'] at 24 fps.
    """
    doc, binary = read_glb(glb_path)
    raw_anims = doc.get("animations", [])
    if not raw_anims:
        raise RuntimeError("Whale.glb exported with zero animations!")

    # Merge all channels from all exported master animations (Whale, Bowl, Berries, Quilt)
    # keyed by (target_node, target_path).
    master_tracks: list[tuple[int, str, str, list[float], list[tuple[float, ...]]]] = []
    seen_targets: set[tuple[int, str]] = set()
    for anim in raw_anims:
        samplers = anim["samplers"]
        for ch in anim["channels"]:
            target = ch["target"]
            if "node" not in target:
                continue
            key = (target["node"], target["path"])
            if key in seen_targets:
                continue
            seen_targets.add(key)
            samp = samplers[ch["sampler"]]
            t_rows = read_accessor_floats(doc, binary, samp["input"])
            v_rows = read_accessor_floats(doc, binary, samp["output"])
            times = [r[0] for r in t_rows]
            v_tag = doc["accessors"][samp["output"]]["type"]
            if target["path"] == "weights":
                # glTF 2.0 packs morph-target weights as (len(times) * num_targets) SCALAR floats.
                num_targets = len(v_rows) // max(1, len(times))
                if num_targets <= 0 or len(v_rows) != len(times) * num_targets:
                    raise RuntimeError(
                        f"Invalid weights track on node {target['node']}: "
                        f"times={len(times)}, values={len(v_rows)}"
                    )
                v_rows = [
                    tuple(v_rows[i * num_targets + k][0] for k in range(num_targets))
                    for i in range(len(times))
                ]
            master_tracks.append((target["node"], target["path"], v_tag, times, v_rows))

    # Blender's glTF exporter maps Blender frame F directly to time F / FPS (0-based timeline)
    # when action strips start at frame 0/1. Detect exact frame origin from max_t automatically!
    max_t = max(tr[3][-1] for tr in master_tracks)
    max_end_frame = max(c["end"] for c in clip_defs)
    frame_origin = 0.0 if max_t >= (max_end_frame - 0.25) / FPS else 1.0
    print(f"[Whale slice] master tracks={len(master_tracks)}, max_t={max_t:.4f}s, max_end={max_end_frame}, frame_origin={frame_origin}")

    new_animations: list[dict[str, Any]] = []
    clip_audit: list[dict[str, Any]] = []

    for clip in clip_defs:
        name = clip["name"]
        start_f = float(clip["start"])
        end_f = float(clip["end"])
        t0 = (start_f - frame_origin) / FPS
        t1 = (end_f - frame_origin) / FPS
        duration = max(0.0, t1 - t0)
        n_frames = max(2, int(round(end_f - start_f)) + 1)

        # Shared time accessor for this clip (exact 24fps frame samples from 0..duration)
        rel_times = [((t1 - t0) * i / (n_frames - 1),) for i in range(n_frames)]
        time_acc = append_accessor_floats(doc, binary, rel_times, "SCALAR", with_minmax=True)

        channels = []
        samplers = []
        for node_idx, path, v_tag, src_times, src_vals in master_tracks:
            is_quat = path == "rotation"
            sampled: list[tuple[float, ...]] = []
            for i in range(n_frames):
                abs_t = t0 + (t1 - t0) * i / (n_frames - 1)
                val = _sample_track(src_times, src_vals, abs_t, is_quat)
                if is_quat and sampled:
                    if sum(sampled[-1][k] * val[k] for k in range(4)) < 0.0:
                        val = tuple(-x for x in val)
                sampled.append(val)

            # Skip completely constant zero-change tracks ONLY if they match node's bind/rest?
            # NO! Keep every animated track so switching clips cleanly resets every bone/prop!
            # Compact constant tracks within a clip to 2 keyframes? Even better: keeping 2-frame
            # endpoints when constant inside the clip shrinks Whale.glb drastically with ZERO loss!
            first = sampled[0]
            is_const = all(
                all(abs(row[k] - first[k]) < 1e-5 for k in range(len(first)))
                for row in sampled[1:]
            )
            if is_const:
                const_time_acc = append_accessor_floats(doc, binary, [(0.0,), (duration,)], "SCALAR", with_minmax=True)
                out_rows = [(x,) for row in (first, first) for x in row] if path == "weights" else [first, first]
                val_acc = append_accessor_floats(doc, binary, out_rows, v_tag, with_minmax=False)
                samp_idx = len(samplers)
                samplers.append({"input": const_time_acc, "output": val_acc, "interpolation": "LINEAR"})
            else:
                out_rows = [(x,) for row in sampled for x in row] if path == "weights" else sampled
                val_acc = append_accessor_floats(doc, binary, out_rows, v_tag, with_minmax=False)
                samp_idx = len(samplers)
                samplers.append({"input": time_acc, "output": val_acc, "interpolation": "LINEAR"})

            channels.append({
                "sampler": samp_idx,
                "target": {"node": node_idx, "path": path},
            })

        new_animations.append({
            "name": name,
            "channels": channels,
            "samplers": samplers,
        })
        clip_audit.append({
            "name": name,
            "startFrame": start_f,
            "endFrame": end_f,
            "durationSec": round(duration, 5),
            "channels": len(channels),
        })

    # Rebuild compact binary buffer? Actually let's garbage-collect unused master animation
    # bufferViews/accessors by compacting the binary buffer so Whale.glb stays super lean!
    doc["animations"] = new_animations
    doc, binary = compact_glb(doc, binary)
    write_glb(glb_path, doc, binary)
    return clip_audit


def compact_glb(doc: dict[str, Any], binary: bytearray) -> tuple[dict[str, Any], bytearray]:
    """Drop unreferenced accessors and bufferViews (e.g., old unsliced animation tracks)."""
    used_acc: set[int] = set()
    used_bv: set[int] = set()

    for mesh in doc.get("meshes", []):
        for prim in mesh.get("primitives", []):
            for a in prim.get("attributes", {}).values():
                used_acc.add(a)
            if "indices" in prim:
                used_acc.add(prim["indices"])
            for target in prim.get("targets", []):
                for a in target.values():
                    used_acc.add(a)
    for skin in doc.get("skins", []):
        if "inverseBindMatrices" in skin:
            used_acc.add(skin["inverseBindMatrices"])
    for anim in doc.get("animations", []):
        for samp in anim.get("samplers", []):
            used_acc.add(samp["input"])
            used_acc.add(samp["output"])
    for img in doc.get("images", []):
        if "bufferView" in img:
            used_bv.add(img["bufferView"])

    for a_idx in list(used_acc):
        acc = doc["accessors"][a_idx]
        if "bufferView" in acc:
            used_bv.add(acc["bufferView"])
        if "sparse" in acc:
            used_bv.add(acc["sparse"]["indices"]["bufferView"])
            used_bv.add(acc["sparse"]["values"]["bufferView"])

    old_bvs = doc["bufferViews"]
    new_bvs = []
    new_binary = bytearray()
    bv_remap: dict[int, int] = {}
    for old_idx in sorted(used_bv):
        bv = dict(old_bvs[old_idx])
        while len(new_binary) % 4 != 0:
            new_binary.append(0)
        start = bv.get("byteOffset", 0)
        length = bv["byteLength"]
        bv["byteOffset"] = len(new_binary)
        new_binary.extend(binary[start : start + length])
        bv_remap[old_idx] = len(new_bvs)
        new_bvs.append(bv)

    old_accs = doc["accessors"]
    new_accs = []
    acc_remap: dict[int, int] = {}
    for old_idx in sorted(used_acc):
        acc = dict(old_accs[old_idx])
        if "bufferView" in acc:
            acc["bufferView"] = bv_remap[acc["bufferView"]]
        if "sparse" in acc:
            sp = dict(acc["sparse"])
            sp["indices"] = {**sp["indices"], "bufferView": bv_remap[sp["indices"]["bufferView"]]}
            sp["values"] = {**sp["values"], "bufferView": bv_remap[sp["values"]["bufferView"]]}
            acc["sparse"] = sp
        acc_remap[old_idx] = len(new_accs)
        new_accs.append(acc)

    for mesh in doc.get("meshes", []):
        for prim in mesh.get("primitives", []):
            prim["attributes"] = {k: acc_remap[v] for k, v in prim.get("attributes", {}).items()}
            if "indices" in prim:
                prim["indices"] = acc_remap[prim["indices"]]
            for target in prim.get("targets", []):
                for k in list(target.keys()):
                    target[k] = acc_remap[target[k]]
    for skin in doc.get("skins", []):
        if "inverseBindMatrices" in skin:
            skin["inverseBindMatrices"] = acc_remap[skin["inverseBindMatrices"]]
    for anim in doc.get("animations", []):
        for samp in anim.get("samplers", []):
            samp["input"] = acc_remap[samp["input"]]
            samp["output"] = acc_remap[samp["output"]]
    for img in doc.get("images", []):
        if "bufferView" in img:
            img["bufferView"] = bv_remap[img["bufferView"]]

    doc["bufferViews"] = new_bvs
    doc["accessors"] = new_accs
    return doc, new_binary


# ---------------------------------------------------------------------------
# Blender FBX -> GLB material wiring & conversion
# ---------------------------------------------------------------------------

def find_texture_file(tex_stem: str) -> Path | None:
    if not tex_stem:
        return None
    tex_dir = UNITY_RES / "Textures"
    for ext in (".png", ".jpg", ".jpeg", ".webp"):
        cand = tex_dir / f"{tex_stem}{ext}"
        if cand.is_file():
            return cand
    return None


def bind_unity_materials(asset_name: str, mat_records: list[dict[str, Any]]) -> None:
    by_name = {rec["name"]: rec for rec in mat_records}
    loaded_images: dict[str, bpy.types.Image] = {}

    for mat in bpy.data.materials:
        rec = by_name.get(mat.name)
        if not rec:
            continue
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

        col = rec.get("color", [1.0, 1.0, 1.0, 1.0])
        bsdf.inputs["Base Color"].default_value = (col[0], col[1], col[2], 1.0)
        bsdf.inputs["Alpha"].default_value = col[3] if len(col) > 3 else 1.0
        bsdf.inputs["Roughness"].default_value = max(0.04, min(1.0, 1.0 - float(rec.get("smoothness", 0.14))))
        bsdf.inputs["Metallic"].default_value = max(0.0, min(1.0, float(rec.get("metallic", 0.0))))

        tex_stem = rec.get("texture", "")
        tex_path = find_texture_file(tex_stem)
        if tex_path is not None:
            if tex_stem not in loaded_images:
                img = bpy.data.images.load(str(tex_path), check_existing=True)
                img.colorspace_settings.name = "sRGB"
                loaded_images[tex_stem] = img
            tex_node = nt.nodes.new("ShaderNodeTexImage")
            tex_node.image = loaded_images[tex_stem]
            nt.links.new(tex_node.outputs["Color"], bsdf.inputs["Base Color"])
            if float(rec.get("cutoff", -1)) >= 0:
                nt.links.new(tex_node.outputs["Alpha"], bsdf.inputs["Alpha"])
                mat.blend_method = "CLIP" if hasattr(mat, "blend_method") else "OPAQUE"


def convert_fbx_to_glb(asset_name: str, animated: bool, manifest: dict[str, Any]) -> dict[str, Any]:
    fbx_path = UNITY_RES / f"{asset_name}.fbx"
    glb_path = OUT_MODELS / f"{asset_name}.glb"
    print(f"\n=== Converting {fbx_path.name} -> {glb_path.name} (animated={animated}) ===")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = int(FPS)
    bpy.ops.import_scene.fbx(
        filepath=str(fbx_path),
        use_anim=animated,
        anim_offset=0.0,
    )

    # Remove unused zero-material helper dummy meshes (e.g. Icosphere in Whale.fbx which Unity skips)
    # Keep the quilt shapes for the bed animation. Strip the body's unused keys
    # before decimating, preserving the skin weights, UVs, and material boundaries.
    if asset_name == "Whale":
        ico = bpy.data.objects.get("Icosphere")
        if ico and ico.type == "MESH" and len(ico.material_slots) == 0:
            bpy.data.objects.remove(ico, do_unlink=True)
        for obj in list(bpy.data.objects):
            if obj.type != "MESH":
                continue
            if obj.name != "Quilt" and obj.data.shape_keys is not None:
                obj.shape_key_clear()
            if len(obj.data.polygons) > 60000:
                before_polys = len(obj.data.polygons)
                # Weld un-welded micro-seams in rest pose before decimation so UV islands
                # stay stitched together instead of tearing open thousands of holes.
                bm = bmesh.new()
                bm.from_mesh(obj.data)
                bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.002)
                bmesh.ops.dissolve_degenerate(bm, dist=1e-5, edges=bm.edges)
                bm.to_mesh(obj.data)
                bm.free()
                obj.data.validate(clean_customdata=False)
                obj.data.polygons.foreach_set("use_smooth", [True] * len(obj.data.polygons))
                obj.data.update()
                welded_polys = len(obj.data.polygons)

                bpy.ops.object.select_all(action="DESELECT")
                obj.select_set(True)
                bpy.context.view_layer.objects.active = obj
                # Move Decimate ABOVE Armature so it collapses rest-pose geometry while preserving vertex groups & UVs
                mod = obj.modifiers.new(name="OptimizeWebGL", type="DECIMATE")
                mod.decimate_type = "COLLAPSE"
                mod.ratio = 0.55
                mod.use_collapse_triangulate = True
                mod.delimit = {"UV", "MATERIAL"}
                while obj.modifiers[0] != mod:
                    bpy.ops.object.modifier_move_up(modifier=mod.name)
                bpy.ops.object.modifier_apply(modifier=mod.name)
                obj.data.validate(clean_customdata=False)
                obj.data.polygons.foreach_set("use_smooth", [True] * len(obj.data.polygons))
                obj.data.update()
                print(
                    f"  [Optimize] Welded & decimated {obj.name}: "
                    f"{before_polys} -> {welded_polys} (welded) -> {len(obj.data.polygons)} tris"
                )

    asset_info = manifest.get(asset_name, {})
    bind_unity_materials(asset_name, asset_info.get("materials", []))

    if animated:
        clips = asset_info.get("clips", [])
        max_end = int(round(max(c["end"] for c in clips))) if clips else 250
        bpy.context.scene.frame_start = 0
        bpy.context.scene.frame_end = max_end + 1
        bpy.context.scene.frame_set(1)
        # Ensure all animated actions are linked cleanly so Blender glTF exporter includes
        # Whale, Bowl, Berries, and Quilt on the exact same timeline.
        for obj in bpy.data.objects:
            if obj.animation_data and obj.animation_data.action:
                act = obj.animation_data.action
                track = obj.animation_data.nla_tracks.new()
                track.name = "MasterScene"
                start_frame = int(round(act.frame_range[0]))
                strip = track.strips.new(act.name, start_frame, act)
                if hasattr(obj.animation_data, "action_slot") and obj.animation_data.action_slot:
                    strip.action_slot = obj.animation_data.action_slot
                obj.animation_data.action = None

    export_kwargs: dict[str, Any] = dict(
        filepath=str(glb_path),
        export_format="GLB",
        export_yup=True,
        export_apply=False,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_cameras=False,
        export_lights=False,
        export_animations=animated,
    )
    if animated:
        export_kwargs.update(
            export_animation_mode="SCENE",
            export_frame_range=True,
            export_frame_step=1,
            export_force_sampling=True,
            export_optimize_animation_size=False,
            export_optimize_animation_keep_anim_armature=True,
            export_optimize_animation_keep_anim_object=True,
            export_skins=True,
            export_all_influences=False,
        )

    bpy.ops.export_scene.gltf(**export_kwargs)

    clip_audit = []
    if animated:
        clip_audit = slice_whale_animations(glb_path, asset_info.get("clips", []))

    # Inspect final exported GLB for audit
    doc, _ = read_glb(glb_path)
    nodes = doc.get("nodes", [])
    markers: dict[str, Any] = {}
    for n in nodes:
        nm = n.get("name", "")
        if nm.startswith("FISH_"):
            markers[nm] = {
                "translation": [round(v, 5) for v in n.get("translation", [0, 0, 0])],
                "rotation": [round(v, 5) for v in n.get("rotation", [0, 0, 0, 1])],
                "scale": [round(v, 5) for v in n.get("scale", [1, 1, 1])],
            }

    audit = {
        "file": glb_path.name,
        "bytes": glb_path.stat().st_size,
        "nodes": len(nodes),
        "meshes": len(doc.get("meshes", [])),
        "materials": len(doc.get("materials", [])),
        "images": len(doc.get("images", [])),
        "skins": len(doc.get("skins", [])),
        "animations": len(doc.get("animations", [])),
        "markers": markers,
    }
    if clip_audit:
        audit["clips"] = clip_audit
    print(
        f"  OK: {glb_path.name} ({audit['bytes']/1024:.1f} KB) | "
        f"nodes={audit['nodes']} meshes={audit['meshes']} mats={audit['materials']} "
        f"imgs={audit['images']} anims={audit['animations']}"
    )
    print(f"  markers: {json.dumps(markers)}")
    return audit


def verify_exports(audits: dict[str, Any], manifest: dict[str, Any]) -> None:
    for name, _ in ASSETS:
        a = audits[name]
        m = a["markers"]
        expected = {
            "FISH_Origin": [0, 0, 0],
            "FISH_WorldX": [100, 0, 0],
            "FISH_WorldY": [0, 100, 0],
            "FISH_WorldZ": [0, 0, 100],
        }
        for key, exp in expected.items():
            if key not in m:
                raise RuntimeError(f"{name}.glb missing coordinate marker {key}")
            got = m[key]["translation"]
            if any(abs(got[i] - exp[i]) > 0.01 for i in range(3)):
                raise RuntimeError(f"{name}.glb marker {key} mismatch: expected {exp}, got {got}")

    # Verify Whale has all 51 clips and valid morph-target weights stride
    expected_clips = [c["name"] for c in manifest["Whale"]["clips"]]
    got_clips = [c["name"] for c in audits["Whale"]["clips"]]
    if got_clips != expected_clips:
        raise RuntimeError(f"Whale clip list mismatch: expected {len(expected_clips)}, got {len(got_clips)}")
    whale_doc, _ = read_glb(OUT_MODELS / "Whale.glb")
    for anim in whale_doc.get("animations", []):
        for ch in anim.get("channels", []):
            if ch["target"].get("path") == "weights":
                node_obj = whale_doc["nodes"][ch["target"]["node"]]
                mesh_obj = whale_doc["meshes"][node_obj["mesh"]]
                num_targets = len(mesh_obj["primitives"][0].get("targets", []))
                samp = anim["samplers"][ch["sampler"]]
                in_cnt = whale_doc["accessors"][samp["input"]]["count"]
                out_cnt = whale_doc["accessors"][samp["output"]]["count"]
                if out_cnt != in_cnt * num_targets:
                    raise RuntimeError(
                        f"Whale.glb clip '{anim['name']}' weights stride mismatch on node {ch['target']['node']}: "
                        f"expected {in_cnt}*{num_targets}={in_cnt * num_targets}, got {out_cnt}"
                    )

    # Verify Rocket 5 stage nodes
    rocket_doc, _ = read_glb(OUT_MODELS / "Rocket.glb")
    rocket_names = {n.get("name", "") for n in rocket_doc.get("nodes", [])}
    for stage in ("01_Base", "02_Hull", "03_Fins", "04_Porthole", "05_Nose"):
        if not any(nm.startswith(stage) for nm in rocket_names):
            raise RuntimeError(f"Rocket.glb missing stage node {stage}")

    # Verify ChoreProps 19 scene actors & 10 Prop_* held props
    cp_doc, _ = read_glb(OUT_MODELS / "ChoreProps.glb")
    cp_names = {n.get("name", "") for n in cp_doc.get("nodes", [])}
    required_actors = [
        "Tank", "TankBench", "TankPot", "TankLantern", "TankRipple", "Van", "MailParcel",
        "LaunchSmoke", "LaunchFlame", "FishingRod", "FishingFloat", "BasinMeal", "TableDish",
        "SteamBath", "HotStove", "WashBubbles", "Faucet", "Crops", "Sprouts",
    ]
    for actor in required_actors:
        if actor not in cp_names:
            raise RuntimeError(f"ChoreProps.glb missing actor node {actor}")
    held_props = sorted(nm for nm in cp_names if nm.startswith("Prop_"))
    if len(held_props) < 10:
        raise RuntimeError(f"ChoreProps.glb expected >= 10 Prop_* nodes, got {held_props}")
    print(f"\n[Audit PASS] All 7 GLBs verified: coordinate basis identity, 51 Whale clips, 5 Rocket stages, {len(required_actors)} ChoreProps actors, {len(held_props)} held props ({held_props}).")


def copy_supporting_assets() -> None:
    OUT_MODELS.mkdir(parents=True, exist_ok=True)
    OUT_DATA.mkdir(parents=True, exist_ok=True)
    OUT_TEXTURES.mkdir(parents=True, exist_ok=True)
    OUT_FONTS.mkdir(parents=True, exist_ok=True)
    OUT_UI.mkdir(parents=True, exist_ok=True)

    for name in ("Layout.json", "Models.json", "Chores.json"):
        shutil.copy2(UNITY_RES / name, OUT_DATA / name)

    for tex in (UNITY_RES / "Textures").iterdir():
        if tex.is_file() and tex.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp"):
            shutil.copy2(tex, OUT_TEXTURES / tex.name)

    # Copy font & portrait from three-manor / unity-manor
    font_src = UNITY_RES / "UI" / "LXGWWenKai-Regular.ttf"
    if font_src.is_file():
        shutil.copy2(font_src, OUT_FONTS / "LXGWWenKai-Regular.ttf")
    portrait_src = THREE_ORIG_PUB / "ui" / "portrait.png"
    if portrait_src.is_file():
        shutil.copy2(portrait_src, OUT_UI / "portrait.png")


def main() -> None:
    only_assets: set[str] | None = None
    if "--" in sys.argv:
        extra = sys.argv[sys.argv.index("--") + 1 :]
        if "--only" in extra:
            idx = extra.index("--only")
            only_assets = {a.strip() for a in extra[idx + 1].split(",") if a.strip()}

    manifest = json.loads((UNITY_RES / "Models.json").read_text(encoding="utf-8"))
    audit_path = OUT_DATA / "SceneAudit.json"
    audits: dict[str, Any] = (
        json.loads(audit_path.read_text(encoding="utf-8"))
        if only_assets and audit_path.is_file()
        else {}
    )
    if not only_assets:
        copy_supporting_assets()
    for asset_name, animated in ASSETS:
        if only_assets and asset_name not in only_assets:
            continue
        audits[asset_name] = convert_fbx_to_glb(asset_name, animated, manifest)
    verify_exports(audits, manifest)
    audit_path.write_text(
        json.dumps(audits, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    print(f"Wrote audit manifest to {audit_path}")


if __name__ == "__main__":
    main()
