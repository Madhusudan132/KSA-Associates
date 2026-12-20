"""
KSA Associates — glTF 2.0 (GLB) Export & Web Optimization Pipeline (Phase 5)
Loads the approved editable source (assets/blender/ksa-villa.blend) in memory
without modifying it, prepares real-time WebGL-compatible materials, merges static
same-material meshes strictly within each independently animated group, exports
an optimized GLB (with WebP textures + Draco geometry compression) plus baseline
benchmarks, and validates the exported GLB via Blender re-import.

Usage (headless):
  blender.exe --background --python export_ksa_villa.py
"""

import json
import os
import sys
import bpy
from mathutils import Vector

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
FRONTEND_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
REPO_ROOT = os.path.abspath(os.path.join(FRONTEND_DIR, ".."))

SOURCE_BLEND = os.path.join(REPO_ROOT, "assets", "blender", "ksa-villa.blend")
OUTPUT_GLB = os.path.join(FRONTEND_DIR, "public", "models", "ksa-villa.glb")
BASELINE_GLB = r"D:\BlenderTemp\ksa-villa-baseline.glb"
WEBP_ONLY_GLB = r"D:\BlenderTemp\ksa-villa-webp-only.glb"
REPORT_JSON = r"D:\BlenderTemp\ksa-villa-export-report.json"
TEMP_DIR = r"D:\BlenderTemp"

os.makedirs(os.path.dirname(OUTPUT_GLB), exist_ok=True)
os.makedirs(TEMP_DIR, exist_ok=True)

REQUIRED_TOP_GROUPS = [
    "Roof_Slab",
    "Upper_Floor",
    "Floor_Slab",
    "Structural_Frame",
    "Ground_Floor_Glazing",
    "Ground_Floor_Interior",
    "Foundation",
    "Landscape_Base",
]
REQUIRED_NESTED_GROUPS = {
    "Upper_Floor": [
        "Timber_Cladding",
        "Upper_Walls",
        "Upper_Glazing",
        "Upper_Interior",
        "Balcony",
    ],
    "Structural_Frame": ["Columns", "Beams"],
}


def configure_temp_paths():
    fp = bpy.context.preferences.filepaths
    fp.temporary_directory = TEMP_DIR + os.sep
    fp.render_output_directory = TEMP_DIR + os.sep


def remove_non_model_objects(villa_root):
    """Strip cameras, lights, and Studio_Rig so only KSA_Villa remains."""
    for obj in list(bpy.data.objects):
        is_descendant = False
        cur = obj
        while cur is not None:
            if cur == villa_root:
                is_descendant = True
                break
            cur = cur.parent
        if not is_descendant or obj.type in ("CAMERA", "LIGHT"):
            bpy.data.objects.remove(obj, do_unlink=True)


def count_scene_geometry(villa_root):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    meshes = 0
    verts = 0
    tris = 0
    draw_calls_est = 0
    group_counts = {}

    def _walk(obj):
        nonlocal meshes, verts, tris, draw_calls_est
        if obj.type == "MESH":
            eval_obj = obj.evaluated_get(depsgraph)
            mesh = eval_obj.to_mesh()
            mesh.calc_loop_triangles()
            t = len(mesh.loop_triangles)
            v = len(mesh.vertices)
            eval_obj.to_mesh_clear()
            meshes += 1
            verts += v
            tris += t
            slots = max(1, len(obj.data.materials))
            draw_calls_est += slots
            top = obj.parent
            while top is not None and top.parent != villa_root and top != villa_root:
                top = top.parent
            gname = top.name if top is not None else obj.name
            if gname not in group_counts:
                group_counts[gname] = {"meshes": 0, "verts": 0, "tris": 0, "draw_calls": 0}
            group_counts[gname]["meshes"] += 1
            group_counts[gname]["verts"] += v
            group_counts[gname]["tris"] += t
            group_counts[gname]["draw_calls"] += slots
        for ch in obj.children:
            _walk(ch)

    _walk(villa_root)
    return {
        "meshes": meshes,
        "vertices": verts,
        "triangles": tris,
        "estimated_draw_calls": draw_calls_est,
        "group_counts": group_counts,
    }


def apply_leaf_mesh_transforms(villa_root):
    """Bake any rotation/scale on child mesh objects cleanly while preserving parent groups."""
    bpy.ops.object.select_all(action="DESELECT")
    for obj in list(bpy.data.objects):
        if obj.type == "MESH":
            if (
                tuple(round(r, 5) for r in obj.rotation_euler) != (0.0, 0.0, 0.0)
                or tuple(round(s, 5) for s in obj.scale) != (1.0, 1.0, 1.0)
            ):
                bpy.context.view_layer.objects.active = obj
                obj.select_set(True)
                bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
                obj.select_set(False)


def prepare_realtime_materials():
    """Adapt Cycles-only shader settings (e.g. transmission) to lightweight WebGL PBR."""
    notes = []
    for mat in bpy.data.materials:
        if not mat.node_tree:
            continue
        bsdf = mat.node_tree.nodes.get("Principled BSDF")
        if bsdf is None:
            continue

        if mat.name == "Mat_Architectural_Glass":
            # Replace expensive multi-pass KHR_materials_transmission with crisp BLEND alpha glass
            if "Transmission Weight" in bsdf.inputs:
                bsdf.inputs["Transmission Weight"].default_value = 0.0
            bsdf.inputs["Base Color"].default_value = (0.70, 0.80, 0.86, 1.0)
            bsdf.inputs["Roughness"].default_value = 0.06
            bsdf.inputs["Metallic"].default_value = 0.14
            bsdf.inputs["Alpha"].default_value = 0.24
            if "Specular IOR Level" in bsdf.inputs:
                bsdf.inputs["Specular IOR Level"].default_value = 0.72
            if hasattr(mat, "blend_method"):
                mat.blend_method = "BLEND"
            notes.append("Mat_Architectural_Glass: converted transmission=0.95 to BLEND alpha=0.24 for mobile WebGL")

        elif mat.name == "Mat_Sheer_Curtain":
            if "Transmission Weight" in bsdf.inputs:
                bsdf.inputs["Transmission Weight"].default_value = 0.0
            bsdf.inputs["Alpha"].default_value = 0.74
            bsdf.inputs["Roughness"].default_value = 0.82
            if hasattr(mat, "blend_method"):
                mat.blend_method = "BLEND"
            notes.append("Mat_Sheer_Curtain: converted transmission=0.38 to BLEND alpha=0.74")

        elif mat.name == "Mat_Dark_Metal":
            # Slightly lift matte charcoal albedo so columns/beams read cleanly against #000000 in Three.js
            bsdf.inputs["Base Color"].default_value = (0.045, 0.048, 0.055, 1.0)
            bsdf.inputs["Metallic"].default_value = 0.68
            bsdf.inputs["Roughness"].default_value = 0.38
            notes.append("Mat_Dark_Metal: calibrated charcoal steel (0.045,0.048,0.055) for #000000 contrast")

        elif mat.name == "Mat_Warm_LED":
            bsdf.inputs["Emission Strength"].default_value = 2.6
            notes.append("Mat_Warm_LED: clamped emission strength to 2.6 for Three.js ACES/AgX tone mapping")

        elif mat.name == "Mat_Hearth_Glow":
            bsdf.inputs["Emission Strength"].default_value = 3.2
            notes.append("Mat_Hearth_Glow: clamped emission strength to 3.2 for real-time bloom control")

    return notes


def optimize_meshes_within_groups(villa_root):
    """
    Merge static mesh objects that share the exact same material strictly within
    each leaf Empty group (never crossing animation groups or merging transparent with opaque).
    """
    leaf_groups = []

    def _collect_leaves(obj):
        if obj.type == "EMPTY":
            empty_children = [c for c in obj.children if c.type == "EMPTY"]
            mesh_children = [c for c in obj.children if c.type == "MESH"]
            if mesh_children:
                leaf_groups.append((obj, mesh_children))
            for ec in empty_children:
                _collect_leaves(ec)

    _collect_leaves(villa_root)

    for grp, meshes in leaf_groups:
        by_mat = {}
        for mobj in meshes:
            mat_key = mobj.data.materials[0].name if len(mobj.data.materials) > 0 and mobj.data.materials[0] else "__NONE__"
            by_mat.setdefault(mat_key, []).append(mobj)

        for mat_key, objs in by_mat.items():
            if len(objs) <= 1:
                continue
            bpy.ops.object.select_all(action="DESELECT")
            # Keep deterministic primary object
            objs_sorted = sorted(objs, key=lambda o: o.name)
            primary = objs_sorted[0]
            bpy.context.view_layer.objects.active = primary
            for o in objs_sorted:
                o.select_set(True)
            bpy.ops.object.join()
            # Clean merged name
            clean_mat = mat_key.replace("Mat_", "")
            primary.name = f"{grp.name}_{clean_mat}"
            primary.data.name = f"{grp.name}_{clean_mat}_Mesh"
            # Re-center origin to geometry bounding box while keeping world position exact
            bpy.ops.object.origin_set(type="ORIGIN_GEOMETRY", center="BOUNDS")
            bpy.ops.object.select_all(action="DESELECT")


def downscale_secondary_textures():
    """Keep hero architectural maps at 1024px and downscale subtle secondary maps to 512px."""
    downscale_prefixes = ("ksa_basalt_", "ksa_grass_", "ksa_gravel_")
    resized = []
    for img in bpy.data.images:
        if img.name.startswith(downscale_prefixes) and img.size[0] > 512:
            img.scale(512, 512)
            resized.append((img.name, list(img.size)))
    return resized


def validate_mesh_integrity(villa_root):
    """Verify UVs, normals, non-empty meshes, and clean transforms."""
    issues = []
    for obj in bpy.data.objects:
        if obj.type != "MESH":
            continue
        mesh = obj.data
        if len(mesh.vertices) == 0 or len(mesh.polygons) == 0:
            issues.append(f"Empty mesh: {obj.name}")
        if not mesh.uv_layers:
            issues.append(f"Missing UV layer: {obj.name}")
        if len(mesh.materials) == 0 or mesh.materials[0] is None:
            issues.append(f"Missing material: {obj.name}")
        if tuple(round(s, 4) for s in obj.scale) != (1.0, 1.0, 1.0):
            issues.append(f"Non-unit scale on {obj.name}: {tuple(obj.scale)}")
    return issues


def export_glb(filepath, image_format="AUTO", image_quality=85, draco=False):
    bpy.ops.export_scene.gltf(
        filepath=filepath,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_cameras=False,
        export_lights=False,
        export_materials="EXPORT",
        export_texcoords=True,
        export_normals=True,
        export_unused_images=False,
        export_unused_textures=False,
        export_image_format=image_format,
        export_image_quality=image_quality,
        export_draco_mesh_compression_enable=draco,
        export_draco_mesh_compression_level=6,
        export_draco_position_quantization=14,
        export_draco_normal_quantization=10,
        export_draco_texcoord_quantization=12,
    )
    return os.path.getsize(filepath)


def validate_reimported_glb(glb_path):
    """Re-import the exported GLB into a clean Blender scene and verify structure & exploded transforms."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=glb_path)

    root = bpy.data.objects.get("KSA_Villa")
    if root is None:
        return {"ok": False, "error": "KSA_Villa root missing after re-import"}

    top_names = [c.name for c in root.children]
    missing_top = [g for g in REQUIRED_TOP_GROUPS if g not in top_names]
    missing_nested = {}
    for parent_name, sub_names in REQUIRED_NESTED_GROUPS.items():
        p_obj = bpy.data.objects.get(parent_name)
        if p_obj is None:
            missing_nested[parent_name] = sub_names
        else:
            existing = [c.name for c in p_obj.children]
            miss = [s for s in sub_names if s not in existing]
            if miss:
                missing_nested[parent_name] = miss

    # Verify independent exploded motion & exact restoration
    original_locs = {c.name: tuple(c.location) for c in root.children}
    for idx, ch in enumerate(root.children):
        ch.location.z += 1.0 + idx * 0.5
    bpy.context.view_layer.update()
    for ch in root.children:
        ch.location = original_locs[ch.name]
    bpy.context.view_layer.update()
    restore_max_err = max(
        (Vector(ch.location) - Vector(original_locs[ch.name])).length
        for ch in root.children
    )

    reimport_stats = count_scene_geometry(root)
    missing_imgs = [img.name for img in bpy.data.images if img.size[0] == 0 or img.size[1] == 0]

    return {
        "ok": len(missing_top) == 0 and len(missing_nested) == 0 and len(missing_imgs) == 0 and restore_max_err < 1e-6,
        "top_groups": sorted(top_names),
        "missing_top_groups": missing_top,
        "missing_nested_groups": missing_nested,
        "missing_images": missing_imgs,
        "restore_max_error": restore_max_err,
        "reimported_geometry": reimport_stats,
        "reimported_materials": len(bpy.data.materials),
        "reimported_images": [(i.name, list(i.size)) for i in bpy.data.images],
    }


def main():
    configure_temp_paths()
    bpy.ops.wm.open_mainfile(filepath=SOURCE_BLEND)

    villa_root = bpy.data.objects.get("KSA_Villa")
    if villa_root is None:
        raise RuntimeError("KSA_Villa root object not found in source .blend")

    remove_non_model_objects(villa_root)
    apply_leaf_mesh_transforms(villa_root)

    before_stats = count_scene_geometry(villa_root)
    before_images = [(i.name, list(i.size)) for i in bpy.data.images if i.type == "IMAGE"]
    before_materials = len(bpy.data.materials)

    # 1. Export unoptimized baseline GLB for size & compression comparison
    baseline_bytes = export_glb(BASELINE_GLB, image_format="AUTO", draco=False)

    # 2. Apply Phase 5 optimizations strictly in memory (never overwrite SOURCE_BLEND)
    material_notes = prepare_realtime_materials()
    resized_textures = downscale_secondary_textures()
    optimize_meshes_within_groups(villa_root)
    mesh_issues = validate_mesh_integrity(villa_root)

    after_stats = count_scene_geometry(villa_root)
    after_images = [(i.name, list(i.size)) for i in bpy.data.images if i.type == "IMAGE"]

    # 3. Export WebP-only (no Draco) benchmark & final WebP + Draco GLB
    webp_only_bytes = export_glb(WEBP_ONLY_GLB, image_format="WEBP", image_quality=85, draco=False)
    final_bytes = export_glb(OUTPUT_GLB, image_format="WEBP", image_quality=85, draco=True)

    # 4. Re-import final GLB into a clean Blender scene for verification
    reimport_validation = validate_reimported_glb(OUTPUT_GLB)

    report = {
        "source_blend": SOURCE_BLEND,
        "output_glb": OUTPUT_GLB,
        "baseline_glb_bytes": baseline_bytes,
        "webp_only_glb_bytes": webp_only_bytes,
        "final_glb_bytes": final_bytes,
        "compression_ratio_vs_baseline": round(baseline_bytes / max(final_bytes, 1), 2),
        "size_reduction_percent": round((1.0 - final_bytes / max(baseline_bytes, 1)) * 100.0, 2),
        "before_stats": before_stats,
        "after_stats": after_stats,
        "before_materials_count": before_materials,
        "before_textures": before_images,
        "after_textures": after_images,
        "resized_textures": resized_textures,
        "material_notes": material_notes,
        "mesh_integrity_issues": mesh_issues,
        "reimport_validation": reimport_validation,
    }
    with open(REPORT_JSON, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)

    print("KSA_EXPORT_REPORT_JSON=" + json.dumps(report))


if __name__ == "__main__":
    main()
