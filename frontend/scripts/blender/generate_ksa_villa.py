"""
KSA Associates — Contemporary Architectural Villa Generator (Blender 5.3.1 / bpy)
Phase 4: Builds the parametric/procedural architectural villa, configures glTF-ready
PBR materials & textures, saves the editable .blend outside frontend/public,
and renders the 5 architectural design-approval previews.

Usage (headless):
  blender.exe --background --python generate_ksa_villa.py -- [--lowres] [--skip-renders]
"""

import math
import os
import sys
import json
import random
import bpy
import bmesh
import numpy as np
from mathutils import Vector, Euler

# ---------------------------------------------------------------------------
# Paths & Environment Configuration (D-drive safe)
# ---------------------------------------------------------------------------
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
FRONTEND_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
REPO_ROOT = os.path.abspath(os.path.join(FRONTEND_DIR, ".."))

BLEND_OUT_DIR = os.path.join(REPO_ROOT, "assets", "blender")
TEXTURE_OUT_DIR = os.path.join(BLEND_OUT_DIR, "textures")
BLEND_PATH = os.path.join(BLEND_OUT_DIR, "ksa-villa.blend")
PREVIEW_DIR = os.path.join(FRONTEND_DIR, "public", "architecture", "previews")
TEMP_DIR = r"D:\BlenderTemp"

os.makedirs(BLEND_OUT_DIR, exist_ok=True)
os.makedirs(TEXTURE_OUT_DIR, exist_ok=True)
os.makedirs(PREVIEW_DIR, exist_ok=True)
os.makedirs(TEMP_DIR, exist_ok=True)


def configure_blender_environment():
    """Ensure temporary directories and Cycles OptiX/GPU settings target D: safely."""
    prefs = bpy.context.preferences
    fp = prefs.filepaths
    fp.temporary_directory = TEMP_DIR + os.sep
    fp.render_output_directory = TEMP_DIR + os.sep
    if hasattr(fp, "render_cache_directory"):
        fp.render_cache_directory = r"D:\DevCache\blender_cache" + os.sep
    if hasattr(fp, "texture_cache_directory"):
        fp.texture_cache_directory = r"D:\DevCache\blender_cache" + os.sep


def clear_scene():
    """Reset the Blender scene completely."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    if scene.world is None:
        world = bpy.data.worlds.new("KSA_World")
        scene.world = world


# ---------------------------------------------------------------------------
# Procedural PBR Texture Generation (1024x1024, glTF-compatible)
# ---------------------------------------------------------------------------
def _tileable_fbm(size, octaves=4, base_freq=8, seed=42):
    """Generate a seamless tileable 2D FBM array in [0, 1] using periodic harmonics."""
    rng = np.random.default_rng(seed)
    y, x = np.mgrid[0:size, 0:size]
    u = 2.0 * math.pi * x / size
    v = 2.0 * math.pi * y / size
    acc = np.zeros((size, size), dtype=np.float32)
    amp = 1.0
    norm = 0.0
    for oct_idx in range(octaves):
        freq = base_freq * (2 ** oct_idx)
        layer = np.zeros((size, size), dtype=np.float32)
        for _ in range(4):
            kx = int(rng.integers(1, max(2, freq)))
            ky = int(rng.integers(1, max(2, freq)))
            ph = float(rng.uniform(0, 2 * math.pi))
            layer += np.sin(kx * u + ky * v + ph)
        acc += amp * (layer / 4.0)
        norm += amp
        amp *= 0.5
    acc = (acc / max(norm, 1e-6)) * 0.5 + 0.5
    return np.clip(acc, 0.0, 1.0)


def _height_to_normal(height, strength=2.0):
    """Convert a 2D [0,1] heightmap into an RGB tangent-space normal map."""
    gx = np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)
    gy = np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)
    nx = -gx * strength
    ny = -gy * strength
    nz = np.ones_like(height)
    length = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-6
    r = (nx / length) * 0.5 + 0.5
    g = (ny / length) * 0.5 + 0.5
    b = (nz / length) * 0.5 + 0.5
    return np.stack([r, g, b], axis=-1)


def _save_np_image(name, rgb_or_gray, colorspace="sRGB"):
    """Write a float32 HxWx3 or HxW numpy array to a packed Blender image + PNG on disk."""
    h, w = rgb_or_gray.shape[:2]
    rgba = np.ones((h, w, 4), dtype=np.float32)
    if rgb_or_gray.ndim == 2:
        val = rgb_or_gray.astype(np.float32)
        rgba[..., 0] = val
        rgba[..., 1] = val
        rgba[..., 2] = val
    else:
        rgba[..., :3] = rgb_or_gray.astype(np.float32)
    rgba = np.ascontiguousarray(rgba, dtype=np.float32)

    img = bpy.data.images.new(name=name, width=w, height=h, alpha=False, float_buffer=False)
    img.colorspace_settings.name = colorspace
    img.pixels.foreach_set(rgba.ravel())
    img.update()
    filepath = os.path.join(TEXTURE_OUT_DIR, f"{name}.png")
    img.filepath_raw = filepath
    img.file_format = "PNG"
    img.save()
    # Reload from saved PNG so Cycles & packing both reference the crisp file cleanly
    bpy.data.images.remove(img)
    loaded = bpy.data.images.load(filepath)
    loaded.name = name
    loaded.colorspace_settings.name = colorspace
    loaded.pack()
    return loaded


def generate_pbr_textures():
    """Generate tileable 1024x1024 PBR texture sets for concrete, walnut timber, stone, basalt, grass & fabric."""
    sz = 1024
    textures = {}

    # 1. Exposed Architectural Concrete (board-formed pores, tie-holes & tonal depth)
    n1 = _tileable_fbm(sz, octaves=5, base_freq=4, seed=101)
    n2 = _tileable_fbm(sz, octaves=4, base_freq=22, seed=102)
    rng_c = np.random.default_rng(103)
    pores = (rng_c.random((sz, sz)) > 0.993).astype(np.float32) * 0.18
    y_idx = np.arange(sz)[:, None]
    x_idx = np.arange(sz)[None, :]
    seam_h = np.exp(-((y_idx % 256) - 2.0) ** 2 / 2.5) * 0.11
    seam_v = np.exp(-((x_idx % 512) - 2.0) ** 2 / 2.5) * 0.06
    # Subtle architectural tie-bolt dimples
    ty = (y_idx % 256) - 128.0
    tx = (x_idx % 512) - 256.0
    tie_holes = np.exp(-(tx * tx + ty * ty) / 14.0) * 0.16
    conc_val = np.clip(
        0.24 + (n1 - 0.5) * 0.10 + (n2 - 0.5) * 0.045 - seam_h - seam_v - pores * 0.35 - tie_holes * 0.5,
        0.10, 0.38,
    )
    conc_rgb = np.stack([conc_val * 0.98, conc_val * 0.97, conc_val * 0.96], axis=-1)
    conc_rough = np.clip(0.68 + (n1 - 0.5) * 0.20 + seam_h * 0.25 + pores * 0.4, 0.54, 0.92)
    conc_norm = _height_to_normal(n2 * 0.4 + n1 * 0.6 - seam_h * 1.4 - seam_v * 0.9 - pores - tie_holes * 1.2, strength=2.2)
    textures["concrete"] = (
        _save_np_image("ksa_concrete_albedo", conc_rgb, "sRGB"),
        _save_np_image("ksa_concrete_rough", conc_rough, "Non-Color"),
        _save_np_image("ksa_concrete_normal", conc_norm, "Non-Color"),
    )

    # 2. Warm Natural Walnut / Teak Atlas (12 distinct slat strips across U, desaturated luxury wood)
    rng = np.random.default_rng(202)
    num_planks = 12
    pw = sz // num_planks
    wood_rgb = np.zeros((sz, sz, 3), dtype=np.float32)
    wood_rough = np.zeros((sz, sz), dtype=np.float32)
    wood_h = np.zeros((sz, sz), dtype=np.float32)
    y_norm = np.linspace(0, 2 * math.pi, sz, endpoint=False)[:, None]
    for p in range(num_planks):
        x0 = p * pw
        x1 = (p + 1) * pw if p < num_planks - 1 else sz
        w_p = x1 - x0
        x_norm = np.linspace(0, 1, w_p, endpoint=False)[None, :]
        phase = rng.uniform(0, 10)
        tone = rng.uniform(0.76, 1.18)
        hue_shift = rng.uniform(-0.015, 0.015)
        grain = np.sin((x_norm * 20.0 + np.sin(y_norm * 2.0 + phase) * 0.75) * math.pi) * 0.5 + 0.5
        fine = np.sin((x_norm * 84.0 + np.sin(y_norm * 5.0 + phase * 1.4) * 0.4) * math.pi) * 0.5 + 0.5
        streaks = np.sin((x_norm * 5.0 + np.sin(y_norm * 1.0 + phase * 0.7) * 0.3) * math.pi) * 0.5 + 0.5
        g = grain * 0.50 + fine * 0.25 + streaks * 0.25
        base_r = np.clip((0.18 + g * 0.11 + hue_shift) * tone, 0.08, 0.38)
        base_g = np.clip((0.105 + g * 0.065 + hue_shift * 0.5) * tone, 0.045, 0.24)
        base_b = np.clip((0.055 + g * 0.032) * tone, 0.025, 0.13)
        wood_rgb[:, x0:x1, 0] = base_r
        wood_rgb[:, x0:x1, 1] = base_g
        wood_rgb[:, x0:x1, 2] = base_b
        wood_rough[:, x0:x1] = np.clip(0.44 + (1.0 - g) * 0.24, 0.34, 0.74)
        wood_h[:, x0:x1] = g * 0.65
    wood_norm = _height_to_normal(wood_h, strength=1.7)
    textures["timber"] = (
        _save_np_image("ksa_timber_albedo", wood_rgb, "sRGB"),
        _save_np_image("ksa_timber_rough", wood_rough, "Non-Color"),
        _save_np_image("ksa_timber_normal", wood_norm, "Non-Color"),
    )

    # 3. Dark Honed Basalt Plinth (rich slate mineral texture)
    b1 = _tileable_fbm(sz, octaves=5, base_freq=6, seed=303)
    b2 = _tileable_fbm(sz, octaves=3, base_freq=28, seed=304)
    bas_v = np.clip(0.095 + (b1 - 0.5) * 0.040 + (b2 - 0.5) * 0.022, 0.045, 0.17)
    bas_rgb = np.stack([bas_v * 0.96, bas_v * 0.98, bas_v * 1.04], axis=-1)
    bas_rough = np.clip(0.54 + (b2 - 0.5) * 0.24, 0.38, 0.80)
    bas_norm = _height_to_normal(b1 * 0.4 + b2 * 0.6, strength=1.6)
    textures["basalt"] = (
        _save_np_image("ksa_basalt_albedo", bas_rgb, "sRGB"),
        _save_np_image("ksa_basalt_rough", bas_rough, "Non-Color"),
        _save_np_image("ksa_basalt_normal", bas_norm, "Non-Color"),
    )

    # 4. Split-Face Organic Stacked Travertine / Limestone (irregular heights & lengths)
    s1 = _tileable_fbm(sz, octaves=5, base_freq=8, seed=404)
    s2 = _tileable_fbm(sz, octaves=3, base_freq=32, seed=406)
    stone_rgb = np.zeros((sz, sz, 3), dtype=np.float32)
    stone_h = np.zeros((sz, sz), dtype=np.float32)
    rng_s = np.random.default_rng(405)
    y_cur = 0
    row_idx = 0
    while y_cur < sz:
        rh = int(rng_s.integers(38, 86))
        y1 = min(sz, y_cur + rh)
        if sz - y1 < 36:
            y1 = sz
        x_cur = 0
        # Stagger starting offset via wrap-around
        while x_cur < sz:
            cw = int(rng_s.integers(110, 290))
            x1 = min(sz, x_cur + cw)
            if sz - x1 < 80:
                x1 = sz
            tone = rng_s.uniform(0.74, 1.18)
            warm = rng_s.uniform(-0.025, 0.025)
            depth = rng_s.uniform(0.25, 0.92)
            patch = s1[y_cur:y1, x_cur:x1] * 0.65 + s2[y_cur:y1, x_cur:x1] * 0.35
            v = np.clip((0.33 + (patch - 0.5) * 0.16) * tone, 0.16, 0.54)
            stone_rgb[y_cur:y1, x_cur:x1, 0] = np.clip(v * 1.05 + warm, 0.12, 0.60)
            stone_rgb[y_cur:y1, x_cur:x1, 1] = np.clip(v * 0.96 + warm * 0.4, 0.10, 0.55)
            stone_rgb[y_cur:y1, x_cur:x1, 2] = np.clip(v * 0.84, 0.08, 0.48)
            stone_h[y_cur:y1, x_cur:x1] = depth + patch * 0.35
            # Vertical dry-stack shadow seam
            stone_h[y_cur:y1, x_cur:min(sz, x_cur + 3)] *= 0.15
            stone_rgb[y_cur:y1, x_cur:min(sz, x_cur + 3), :] *= 0.48
            x_cur = x1
        # Horizontal dry-stack shadow seam
        stone_h[y_cur:min(sz, y_cur + 3), :] *= 0.15
        stone_rgb[y_cur:min(sz, y_cur + 3), :, :] *= 0.48
        y_cur = y1
        row_idx += 1
    stone_norm = _height_to_normal(stone_h, strength=3.0)
    stone_rough = np.clip(0.76 + (1.0 - s2) * 0.18, 0.58, 0.95)
    textures["hearth_stone"] = (
        _save_np_image("ksa_stone_albedo", stone_rgb, "sRGB"),
        _save_np_image("ksa_stone_rough", stone_rough, "Non-Color"),
        _save_np_image("ksa_stone_normal", stone_norm, "Non-Color"),
    )

    # 5. Architectural Grass & Crushed Gravel
    g1 = _tileable_fbm(sz, octaves=5, base_freq=14, seed=505)
    g2 = _tileable_fbm(sz, octaves=4, base_freq=52, seed=506)
    grass_rgb = np.stack([
        np.clip(0.042 + g1 * 0.040 + g2 * 0.025, 0.018, 0.12),
        np.clip(0.085 + g1 * 0.068 + g2 * 0.038, 0.042, 0.20),
        np.clip(0.026 + g1 * 0.022, 0.012, 0.075),
    ], axis=-1)
    grass_norm = _height_to_normal(g2 * 0.72 + g1 * 0.28, strength=2.6)
    textures["grass"] = (
        _save_np_image("ksa_grass_albedo", grass_rgb, "sRGB"),
        _save_np_image("ksa_grass_normal", grass_norm, "Non-Color"),
    )

    gr1 = _tileable_fbm(sz, octaves=4, base_freq=36, seed=606)
    gr2 = _tileable_fbm(sz, octaves=3, base_freq=90, seed=607)
    gr_v = np.clip(0.065 + (gr1 - 0.5) * 0.055 + (gr2 - 0.5) * 0.045, 0.02, 0.16)
    gravel_rgb = np.stack([gr_v, gr_v, gr_v * 1.03], axis=-1)
    gravel_norm = _height_to_normal(gr2 * 0.75 + gr1 * 0.25, strength=3.4)
    textures["gravel"] = (
        _save_np_image("ksa_gravel_albedo", gravel_rgb, "sRGB"),
        _save_np_image("ksa_gravel_normal", gravel_norm, "Non-Color"),
    )

    # 6. Woven Upholstery Linen / Boucle Micro-Weave (512x512)
    fsz = 512
    fy, fx = np.mgrid[0:fsz, 0:fsz]
    weave = (np.sin(fx * 1.55) * 0.5 + 0.5) * 0.5 + (np.sin(fy * 1.55) * 0.5 + 0.5) * 0.5
    fn = _tileable_fbm(fsz, octaves=3, base_freq=16, seed=707)
    fab_val = np.clip(0.56 + (weave - 0.5) * 0.09 + (fn - 0.5) * 0.07, 0.40, 0.74)
    fab_rgb = np.stack([fab_val * 1.02, fab_val * 0.99, fab_val * 0.93], axis=-1)
    fab_norm = _height_to_normal(weave * 0.7 + fn * 0.3, strength=1.4)
    textures["fabric"] = (
        _save_np_image("ksa_fabric_albedo", fab_rgb, "sRGB"),
        _save_np_image("ksa_fabric_normal", fab_norm, "Non-Color"),
    )

    return textures


# ---------------------------------------------------------------------------
# glTF-Compatible PBR Materials
# ---------------------------------------------------------------------------
def _build_textured_material(name, albedo_img, rough_img=None, normal_img=None,
                             uv_scale=(1.0, 1.0), base_roughness=0.75,
                             normal_strength=0.45, metallic=0.0):
    mat = bpy.data.materials.new(name=name)
    if mat.node_tree is None:
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = base_roughness
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = (uv_scale[0], uv_scale[1], 1.0)
    nt.links.new(tex_coord.outputs["UV"], mapping.inputs["Vector"])

    tex_alb = nt.nodes.new("ShaderNodeTexImage")
    tex_alb.image = albedo_img
    nt.links.new(mapping.outputs["Vector"], tex_alb.inputs["Vector"])
    nt.links.new(tex_alb.outputs["Color"], bsdf.inputs["Base Color"])

    if rough_img is not None:
        tex_r = nt.nodes.new("ShaderNodeTexImage")
        tex_r.image = rough_img
        nt.links.new(mapping.outputs["Vector"], tex_r.inputs["Vector"])
        nt.links.new(tex_r.outputs["Color"], bsdf.inputs["Roughness"])

    if normal_img is not None:
        tex_n = nt.nodes.new("ShaderNodeTexImage")
        tex_n.image = normal_img
        nt.links.new(mapping.outputs["Vector"], tex_n.inputs["Vector"])
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = normal_strength
        nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    return mat


def _build_simple_material(name, base_color, roughness=0.5, metallic=0.0,
                           transmission=0.0, alpha=1.0, ior=1.5,
                           emission_color=None, emission_strength=0.0,
                           thin_wall=False):
    mat = bpy.data.materials.new(name=name)
    if mat.node_tree is None:
        mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = base_color
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["IOR"].default_value = ior
    bsdf.inputs["Alpha"].default_value = alpha
    if "Transmission Weight" in bsdf.inputs:
        bsdf.inputs["Transmission Weight"].default_value = transmission
    if "Thin Wall" in bsdf.inputs:
        bsdf.inputs["Thin Wall"].default_value = thin_wall
    if emission_color is not None:
        bsdf.inputs["Emission Color"].default_value = emission_color
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def create_materials(textures):
    """Create a tight, optimized set of glTF-compatible materials."""
    mats = {}
    mats["concrete"] = _build_textured_material(
        "Mat_Exposed_Concrete",
        textures["concrete"][0],
        textures["concrete"][1],
        textures["concrete"][2],
        uv_scale=(0.35, 0.35),
        normal_strength=0.60,
    )
    mats["timber"] = _build_textured_material(
        "Mat_Warm_Timber",
        textures["timber"][0],
        textures["timber"][1],
        textures["timber"][2],
        uv_scale=(1.0, 1.0),
        normal_strength=0.45,
    )
    mats["basalt"] = _build_textured_material(
        "Mat_Dark_Basalt",
        textures["basalt"][0],
        textures["basalt"][1],
        textures["basalt"][2],
        uv_scale=(0.45, 0.45),
        normal_strength=0.42,
    )
    mats["hearth_stone"] = _build_textured_material(
        "Mat_Hearth_Stone",
        textures["hearth_stone"][0],
        textures["hearth_stone"][1],
        textures["hearth_stone"][2],
        uv_scale=(0.55, 0.55),
        normal_strength=0.72,
    )
    mats["grass"] = _build_textured_material(
        "Mat_Landscape_Grass",
        textures["grass"][0],
        None,
        textures["grass"][1],
        uv_scale=(0.75, 0.75),
        base_roughness=0.88,
        normal_strength=0.60,
    )
    mats["gravel"] = _build_textured_material(
        "Mat_Landscape_Gravel",
        textures["gravel"][0],
        None,
        textures["gravel"][1],
        uv_scale=(0.85, 0.85),
        base_roughness=0.92,
        normal_strength=0.68,
    )
    mats["dark_metal"] = _build_simple_material(
        "Mat_Dark_Metal",
        (0.020, 0.022, 0.025, 1.0),
        roughness=0.38,
        metallic=0.78,
    )
    mats["bronze_accent"] = _build_simple_material(
        "Mat_Bronze_Accent",
        (0.32, 0.21, 0.12, 1.0),
        roughness=0.32,
        metallic=0.84,
    )
    mats["glass"] = _build_simple_material(
        "Mat_Architectural_Glass",
        (0.86, 0.92, 0.94, 1.0),
        roughness=0.015,
        metallic=0.0,
        transmission=0.95,
        alpha=0.16,
        ior=1.52,
        thin_wall=True,
    )
    mats["plaster"] = _build_simple_material(
        "Mat_Interior_Plaster",
        (0.48, 0.45, 0.41, 1.0),
        roughness=0.84,
        metallic=0.0,
    )
    mats["interior_floor"] = _build_simple_material(
        "Mat_Interior_Travertine",
        (0.42, 0.38, 0.33, 1.0),
        roughness=0.38,
        metallic=0.0,
    )
    mats["oak_wood"] = _build_simple_material(
        "Mat_Interior_Oak",
        (0.22, 0.125, 0.068, 1.0),
        roughness=0.44,
        metallic=0.0,
    )
    mats["fabric_sofa"] = _build_textured_material(
        "Mat_Fabric_Neutral",
        textures["fabric"][0],
        None,
        textures["fabric"][1],
        uv_scale=(2.2, 2.2),
        base_roughness=0.88,
        normal_strength=0.35,
    )
    mats["fabric_dark"] = _build_simple_material(
        "Mat_Fabric_Charcoal",
        (0.11, 0.105, 0.10, 1.0),
        roughness=0.86,
        metallic=0.0,
    )
    mats["fabric_warm"] = _build_simple_material(
        "Mat_Fabric_Accent",
        (0.30, 0.17, 0.10, 1.0),
        roughness=0.85,
        metallic=0.0,
    )
    mats["foliage"] = _build_simple_material(
        "Mat_Foliage_Shrub",
        (0.024, 0.056, 0.020, 1.0),
        roughness=0.76,
        metallic=0.0,
    )
    mats["foliage_grass"] = _build_simple_material(
        "Mat_Foliage_Grass",
        (0.055, 0.095, 0.035, 1.0),
        roughness=0.68,
        metallic=0.0,
    )
    mats["curtain"] = _build_simple_material(
        "Mat_Sheer_Curtain",
        (0.68, 0.64, 0.58, 1.0),
        roughness=0.82,
        transmission=0.38,
        alpha=0.70,
        thin_wall=True,
    )
    mats["warm_led"] = _build_simple_material(
        "Mat_Warm_LED",
        (1.0, 0.74, 0.42, 1.0),
        roughness=0.30,
        emission_color=(1.0, 0.70, 0.36, 1.0),
        emission_strength=4.5,
    )
    mats["fire_ember"] = _build_simple_material(
        "Mat_Hearth_Glow",
        (0.95, 0.32, 0.05, 1.0),
        roughness=0.45,
        emission_color=(1.0, 0.34, 0.05, 1.0),
        emission_strength=5.2,
    )
    return mats


# ---------------------------------------------------------------------------
# BMesh Architectural Primitives & Helpers
# ---------------------------------------------------------------------------
def make_empty(name, parent=None, location=(0.0, 0.0, 0.0)):
    empty = bpy.data.objects.new(name, None)
    empty.empty_display_type = "PLAIN_AXES"
    empty.empty_display_size = 0.25
    empty.location = location
    bpy.context.scene.collection.objects.link(empty)
    if parent is not None:
        empty.parent = parent
    return empty


def _box_uv_project(bm, scale=1.0, u_offset=0.0, u_band=None, plank_layer=None, num_planks=12):
    """Assign clean world-aligned box UVs (supporting per-face plank bands in a single mesh)."""
    uv_layer = bm.loops.layers.uv.verify()
    for face in bm.faces:
        n = face.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        band = u_band
        if plank_layer is not None:
            p_idx = face[plank_layer] % num_planks
            band = (p_idx / num_planks + 0.004, (p_idx + 1) / num_planks - 0.004)
        for loop in face.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                u, v = co.x * scale, co.y * scale
            elif ax >= ay and ax >= az:
                u, v = co.y * scale, co.z * scale
            else:
                u, v = co.x * scale, co.z * scale
            if band is not None:
                u0, u1 = band
                u = u0 + ((u % 1.0) * (u1 - u0))
            else:
                u = u + u_offset
            loop[uv_layer].uv = (u, v)


def _finalize_bmesh_object(name, bm, mat, parent, bevel_width=0.0, bevel_segments=1,
                           uv_scale=1.0, u_band=None, smooth=False,
                           plank_layer=None, num_planks=12):
    """Build mesh with origin at its own bounding-box center, scale=(1,1,1), UVs & bevels."""
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bevel_width > 0.0 and len(bm.edges) > 0:
        bmesh.ops.bevel(
            bm,
            geom=list(bm.edges),
            offset=bevel_width,
            segments=bevel_segments,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    # Compute center for predictable local origin
    verts = bm.verts
    if len(verts) > 0:
        min_v = Vector((min(v.co.x for v in verts), min(v.co.y for v in verts), min(v.co.z for v in verts)))
        max_v = Vector((max(v.co.x for v in verts), max(v.co.y for v in verts), max(v.co.z for v in verts)))
        center = (min_v + max_v) * 0.5
    else:
        center = Vector((0.0, 0.0, 0.0))

    _box_uv_project(bm, scale=uv_scale, u_band=u_band, plank_layer=plank_layer, num_planks=num_planks)

    for v in bm.verts:
        v.co -= center

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    if smooth:
        for p in mesh.polygons:
            p.use_smooth = True

    obj = bpy.data.objects.new(name, mesh)
    obj.location = center
    obj.scale = (1.0, 1.0, 1.0)
    obj.rotation_euler = (0.0, 0.0, 0.0)
    if mat is not None:
        obj.data.materials.append(mat)
    bpy.context.scene.collection.objects.link(obj)
    obj.parent = parent
    return obj


def add_box_to_bm(bm, x0, x1, y0, y1, z0, z1):
    """Add an axis-aligned box [x0..x1, y0..y1, z0..z1] into an existing bmesh."""
    cx = (x0 + x1) * 0.5
    cy = (y0 + y1) * 0.5
    cz = (z0 + z1) * 0.5
    sx = abs(x1 - x0)
    sy = abs(y1 - y0)
    sz = abs(z1 - z0)
    res = bmesh.ops.create_cube(bm, size=1.0)
    verts = res["verts"]
    for v in verts:
        v.co.x = cx + v.co.x * sx
        v.co.y = cy + v.co.y * sy
        v.co.z = cz + v.co.z * sz
    return verts


def create_box(name, x0, x1, y0, y1, z0, z1, mat, parent, bevel=0.0, segments=1, uv_scale=1.0):
    bm = bmesh.new()
    add_box_to_bm(bm, x0, x1, y0, y1, z0, z1)
    return _finalize_bmesh_object(name, bm, mat, parent, bevel_width=bevel,
                                  bevel_segments=segments, uv_scale=uv_scale)


def create_h_column(name, cx, cy, z0, z1, size, flange_t, web_t, mat, parent):
    """Create a realistic architectural wide-flange steel H-column."""
    bm = bmesh.new()
    hs = size * 0.5
    # Two flanges along Y + central web along X
    add_box_to_bm(bm, cx - hs, cx + hs, cy + hs - flange_t, cy + hs, z0, z1)
    add_box_to_bm(bm, cx - hs, cx + hs, cy - hs, cy - hs + flange_t, z0, z1)
    add_box_to_bm(bm, cx - web_t * 0.5, cx + web_t * 0.5, cy - hs + flange_t, cy + hs - flange_t, z0, z1)
    # Base & cap plates
    add_box_to_bm(bm, cx - hs - 0.03, cx + hs + 0.03, cy - hs - 0.03, cy + hs + 0.03, z0, z0 + 0.025)
    add_box_to_bm(bm, cx - hs - 0.03, cx + hs + 0.03, cy - hs - 0.03, cy + hs + 0.03, z1 - 0.025, z1)
    return _finalize_bmesh_object(name, bm, mat, parent, bevel_width=0.004, bevel_segments=1)


def create_curtain_wall(name_prefix, p0, p1, z0, z1, bay_count, glass_mat, frame_mat, parent,
                        has_transom=True, transom_z=None):
    """Create a slim dark aluminium curtain wall with recessed glass panes and mullions."""
    x0, y0 = p0
    x1, y1 = p1
    dx, dy = x1 - x0, y1 - y0
    length = math.hypot(dx, dy)
    ux, uy = dx / length, dy / length
    nx, ny = -uy, ux

    mullion_w = 0.044
    mullion_d = 0.088
    glass_t = 0.016

    bm_frame = bmesh.new()
    bm_glass = bmesh.new()

    def _add_oriented_box(bm, s_a, s_b, t_half, za, zb):
        pa_x = x0 + ux * s_a
        pa_y = y0 + uy * s_a
        pb_x = x0 + ux * s_b
        pb_y = y0 + uy * s_b
        pts = [
            Vector((pa_x - nx * t_half, pa_y - ny * t_half, za)),
            Vector((pb_x - nx * t_half, pb_y - ny * t_half, za)),
            Vector((pb_x + nx * t_half, pb_y + ny * t_half, za)),
            Vector((pa_x + nx * t_half, pa_y + ny * t_half, za)),
            Vector((pa_x - nx * t_half, pa_y - ny * t_half, zb)),
            Vector((pb_x - nx * t_half, pb_y - ny * t_half, zb)),
            Vector((pb_x + nx * t_half, pb_y + ny * t_half, zb)),
            Vector((pa_x + nx * t_half, pa_y + ny * t_half, zb)),
        ]
        vs = [bm.verts.new(p) for p in pts]
        faces = [
            (0, 3, 2, 1), (4, 5, 6, 7),
            (0, 1, 5, 4), (1, 2, 6, 5),
            (2, 3, 7, 6), (3, 0, 4, 7),
        ]
        for f in faces:
            bm.faces.new([vs[i] for i in f])

    # Top and bottom tracks
    _add_oriented_box(bm_frame, 0.0, length, mullion_d * 0.5, z0, z0 + 0.045)
    _add_oriented_box(bm_frame, 0.0, length, mullion_d * 0.5, z1 - 0.045, z1)

    if has_transom and transom_z is not None:
        _add_oriented_box(bm_frame, 0.0, length, mullion_d * 0.44, transom_z - 0.018, transom_z + 0.018)

    # Vertical mullions
    for i in range(bay_count + 1):
        s_mid = (i / bay_count) * length
        s_a = max(0.0, s_mid - mullion_w * 0.5)
        s_b = min(length, s_mid + mullion_w * 0.5)
        _add_oriented_box(bm_frame, s_a, s_b, mullion_d * 0.5, z0 + 0.045, z1 - 0.045)

    # Glass panes inside each bay
    for i in range(bay_count):
        s_a = (i / bay_count) * length + mullion_w * 0.45
        s_b = ((i + 1) / bay_count) * length - mullion_w * 0.45
        if has_transom and transom_z is not None:
            _add_oriented_box(bm_glass, s_a, s_b, glass_t * 0.5, z0 + 0.045, transom_z - 0.018)
            _add_oriented_box(bm_glass, s_a, s_b, glass_t * 0.5, transom_z + 0.018, z1 - 0.045)
        else:
            _add_oriented_box(bm_glass, s_a, s_b, glass_t * 0.5, z0 + 0.045, z1 - 0.045)

    f_obj = _finalize_bmesh_object(f"{name_prefix}_Frame", bm_frame, frame_mat, parent, bevel_width=0.003)
    g_obj = _finalize_bmesh_object(f"{name_prefix}_Glass", bm_glass, glass_mat, parent)
    return f_obj, g_obj


def create_timber_slat_panel(name, axis, fixed_coord, span_a, span_b, z0, z1,
                             slat_w, slat_d, pitch, timber_mat, backing_mat, parent, seed=1):
    """Build vertical timber slats in a single optimized mesh with 12 UV plank variations."""
    rng = random.Random(seed)
    # Recessed dark weatherproofing backing & horizontal battens
    bm_back = bmesh.new()
    if axis == "Y":
        sign = -1.0 if fixed_coord < 0 else 1.0
        by0 = fixed_coord - sign * 0.025
        by1 = fixed_coord
        add_box_to_bm(bm_back, span_a, span_b, min(by0, by1), max(by0, by1), z0, z1)
    else:
        sign = -1.0 if fixed_coord < 0 else 1.0
        bx0 = fixed_coord - sign * 0.025
        bx1 = fixed_coord
        add_box_to_bm(bm_back, min(bx0, bx1), max(bx0, bx1), span_a, span_b, z0, z1)
    _finalize_bmesh_object(f"{name}_Backing", bm_back, backing_mat, parent)

    bm_slats = bmesh.new()
    plank_layer = bm_slats.faces.layers.int.new("plank_id")
    pos = span_a + slat_w * 0.5 + 0.01
    while pos + slat_w * 0.5 <= span_b - 0.01:
        p_id = rng.randint(0, 11)
        prev_faces = set(bm_slats.faces)
        if axis == "Y":
            sign = -1.0 if fixed_coord < 0 else 1.0
            sy0 = fixed_coord
            sy1 = fixed_coord + sign * slat_d
            add_box_to_bm(bm_slats, pos - slat_w * 0.5, pos + slat_w * 0.5,
                          min(sy0, sy1), max(sy0, sy1), z0 + 0.01, z1 - 0.01)
        else:
            sign = -1.0 if fixed_coord < 0 else 1.0
            sx0 = fixed_coord
            sx1 = fixed_coord + sign * slat_d
            add_box_to_bm(bm_slats, min(sx0, sx1), max(sx0, sx1),
                          pos - slat_w * 0.5, pos + slat_w * 0.5, z0 + 0.01, z1 - 0.01)
        bm_slats.faces.ensure_lookup_table()
        for f in bm_slats.faces:
            if f not in prev_faces:
                f[plank_layer] = p_id
        pos += pitch

    _finalize_bmesh_object(
        f"{name}_Slats",
        bm_slats,
        timber_mat,
        parent,
        bevel_width=0.003,
        uv_scale=0.35,
        plank_layer=plank_layer,
        num_planks=12,
    )


def create_slab_with_cutout(name, x0, x1, y0, y1, z0, z1, hole, mat, parent, bevel=0.014):
    """Build a true manifold floor slab with a stairwell cutout (no coplanar overlapping seams)."""
    hx0, hx1, hy0, hy1 = hole
    bm = bmesh.new()

    # Build bottom ring (8 outer/inner corners connected into 4 clean quads) and extrude to z1
    ob = [
        bm.verts.new((x0, y0, z0)),
        bm.verts.new((x1, y0, z0)),
        bm.verts.new((x1, y1, z0)),
        bm.verts.new((x0, y1, z0)),
    ]
    ib = [
        bm.verts.new((hx0, hy0, z0)),
        bm.verts.new((hx1, hy0, z0)),
        bm.verts.new((hx1, hy1, z0)),
        bm.verts.new((hx0, hy1, z0)),
    ]
    ot = [
        bm.verts.new((x0, y0, z1)),
        bm.verts.new((x1, y0, z1)),
        bm.verts.new((x1, y1, z1)),
        bm.verts.new((x0, y1, z1)),
    ]
    it = [
        bm.verts.new((hx0, hy0, z1)),
        bm.verts.new((hx1, hy0, z1)),
        bm.verts.new((hx1, hy1, z1)),
        bm.verts.new((hx0, hy1, z1)),
    ]

    for i in range(4):
        j = (i + 1) % 4
        # Bottom faces (downward normal)
        bm.faces.new((ob[i], ib[i], ib[j], ob[j]))
        # Top faces (upward normal)
        bm.faces.new((ot[i], ot[j], it[j], it[i]))
        # Outer rim
        bm.faces.new((ob[i], ob[j], ot[j], ot[i]))
        # Inner stairwell rim
        bm.faces.new((ib[i], it[i], it[j], ib[j]))

    return _finalize_bmesh_object(name, bm, mat, parent, bevel_width=bevel, bevel_segments=2, uv_scale=0.25)


def create_organic_shrub(name, cx, cy, cz, radius, mat, parent, seed=1):
    """Create a varied natural botanical shrub mound with organic surface displacement."""
    rng = random.Random(seed)
    bm = bmesh.new()
    sx_stretch = rng.uniform(0.85, 1.30)
    sy_stretch = rng.uniform(0.85, 1.25)
    sz_stretch = rng.uniform(0.55, 0.85)
    lobe_count = rng.randint(4, 6)
    for _ in range(lobe_count):
        r = radius * rng.uniform(0.36, 0.58)
        ox = rng.uniform(-radius * 0.42, radius * 0.42) * sx_stretch
        oy = rng.uniform(-radius * 0.42, radius * 0.42) * sy_stretch
        oz = r * rng.uniform(0.42, 0.72) * sz_stretch
        res = bmesh.ops.create_icosphere(bm, subdivisions=2, radius=r)
        p_phase = rng.uniform(0.0, 6.28)
        for v in res["verts"]:
            disp = 1.0 + 0.28 * math.sin(v.co.x * 19.0 + p_phase) * math.cos(v.co.y * 19.0 - p_phase) * math.sin(v.co.z * 14.0 + p_phase)
            v.co.x = cx + ox + v.co.x * sx_stretch * disp
            v.co.y = cy + oy + v.co.y * sy_stretch * disp
            v.co.z = cz + oz + v.co.z * sz_stretch * disp
            if v.co.z < cz:
                v.co.z = cz
    return _finalize_bmesh_object(name, bm, mat, parent, smooth=True)


def create_fountain_grass(name, cx, cy, cz, radius, mat, parent, seed=1):
    """Create an arching 2-segment ornamental fountain grass clump with natural blade curve."""
    rng = random.Random(seed)
    bm = bmesh.new()
    blade_count = rng.randint(20, 26)
    for b in range(blade_count):
        ang = (b / blade_count) * 2.0 * math.pi + rng.uniform(-0.18, 0.18)
        ring_r = rng.uniform(0.02, radius * 0.40)
        h = radius * rng.uniform(0.75, 1.45)
        reach = radius * rng.uniform(0.55, 1.15)
        bw = rng.uniform(0.015, 0.024)
        ca, sa = math.cos(ang), math.sin(ang)
        px, py = -sa * bw, ca * bw
        bx, by = cx + ca * ring_r, cy + sa * ring_r
        mx, my, mz = bx + ca * reach * 0.45, by + sa * reach * 0.45, cz + h * 0.72
        tx, ty, tz = bx + ca * reach, by + sa * reach, cz + h * 0.88
        v0 = bm.verts.new((bx - px, by - py, cz))
        v1 = bm.verts.new((bx + px, by + py, cz))
        v2 = bm.verts.new((mx + px * 0.55, my + py * 0.55, mz))
        v3 = bm.verts.new((mx - px * 0.55, my - py * 0.55, mz))
        v4 = bm.verts.new((tx, ty, tz))
        bm.faces.new((v0, v1, v2, v3))
        bm.faces.new((v3, v2, v4))
    return _finalize_bmesh_object(name, bm, mat, parent, smooth=True)


def create_pleated_curtain(name, p0, p1, z0, z1, amplitude, waves, mat, parent):
    """Create a soft architectural sheer drape with sinusoidal vertical pleats."""
    x0, y0 = p0
    x1, y1 = p1
    dx, dy = x1 - x0, y1 - y0
    length = math.hypot(dx, dy)
    ux, uy = dx / length, dy / length
    nx, ny = -uy, ux
    segs = max(12, waves * 4)
    bm = bmesh.new()
    prev_bot = None
    prev_top = None
    for i in range(segs + 1):
        t = i / segs
        off = math.sin(t * waves * 2.0 * math.pi) * amplitude
        px = x0 + ux * (t * length) + nx * off
        py = y0 + uy * (t * length) + ny * off
        vb = bm.verts.new((px, py, z0))
        vt = bm.verts.new((px, py, z1))
        if prev_bot is not None:
            bm.faces.new((prev_bot, vb, vt, prev_top))
        prev_bot, prev_top = vb, vt
    return _finalize_bmesh_object(name, bm, mat, parent, smooth=True)


def create_cylinder(name, cx, cy, z0, z1, radius, segments, mat, parent, bevel=0.0):
    bm = bmesh.new()
    h = z1 - z0
    res = bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=segments,
        radius1=radius,
        radius2=radius,
        depth=h,
    )
    cz = (z0 + z1) * 0.5
    for v in res["verts"]:
        v.co.x += cx
        v.co.y += cy
        v.co.z += cz
    return _finalize_bmesh_object(name, bm, mat, parent, bevel_width=bevel, smooth=True)


# ---------------------------------------------------------------------------
# Architectural Assembly Builders (Exact Required Hierarchy)
# ---------------------------------------------------------------------------
def build_landscape_base(root, mats):
    group = make_empty("Landscape_Base", root)

    # Dark basalt retaining curb perimeter
    bm_curb = bmesh.new()
    add_box_to_bm(bm_curb, -9.20, 9.20, -7.20, -7.06, -0.22, 0.04)
    add_box_to_bm(bm_curb, -9.20, 9.20, 6.76, 6.90, -0.22, 0.04)
    add_box_to_bm(bm_curb, -9.20, -9.06, -7.06, 6.76, -0.22, 0.04)
    add_box_to_bm(bm_curb, 9.06, 9.20, -7.06, 6.76, -0.22, 0.04)
    _finalize_bmesh_object("Site_Retaining_Curb", bm_curb, mats["basalt"], group, bevel_width=0.01)

    # Dark gravel bedding
    create_box("Site_Gravel_Bed", -9.06, 9.06, -7.06, 6.76, -0.22, 0.0, mats["gravel"], group, uv_scale=0.35)

    # Architectural grass lawn beds (left, right, and front corners)
    bm_grass = bmesh.new()
    add_box_to_bm(bm_grass, -8.95, -5.05, -6.95, 6.65, -0.02, 0.015)
    add_box_to_bm(bm_grass, 5.20, 8.95, -6.95, 6.65, -0.02, 0.015)
    add_box_to_bm(bm_grass, -1.65, 1.80, -6.95, -5.25, -0.02, 0.015)
    _finalize_bmesh_object("Site_Lawn_Beds", bm_grass, mats["grass"], group, bevel_width=0.015, uv_scale=0.45)

    # Stepping-stone concrete pavers (front-left & front-right approach paths)
    bm_pavers = bmesh.new()
    # Left stepping-stone court
    for row in range(3):
        py0 = -6.85 + row * 0.68
        py1 = py0 + 0.56
        for col in range(3):
            px0 = -4.75 + col * 1.05
            px1 = px0 + 0.94
            add_box_to_bm(bm_pavers, px0, px1, py0, py1, 0.0, 0.055)
    # Right stepping-stone walk
    for row in range(3):
        py0 = -6.85 + row * 0.68
        py1 = py0 + 0.56
        for col in range(2):
            px0 = 2.15 + col * 1.32
            px1 = px0 + 1.20
            add_box_to_bm(bm_pavers, px0, px1, py0, py1, 0.0, 0.055)
    _finalize_bmesh_object("Stepping_Stone_Pathways", bm_pavers, mats["concrete"], group, bevel_width=0.01, uv_scale=0.4)

    # Varied natural architectural vegetation (organic boxwood shrubs + arching fountain grasses)
    plant_specs = [
        # Front-left garden bed (clustered organically near plinth & steps)
        ("shrub", -8.25, -6.05, 0.42), ("grass", -7.45, -6.30, 0.32), ("shrub", -6.55, -5.95, 0.34),
        ("grass", -5.55, -6.25, 0.28), ("shrub", -8.35, -4.60, 0.44), ("grass", -8.00, -3.10, 0.34),
        ("shrub", -8.15, -1.65, 0.40), ("grass", -8.25, 0.45, 0.36), ("shrub", -8.00, 2.55, 0.46),
        ("shrub", -7.85, 4.75, 0.40), ("grass", -6.10, 5.85, 0.35),
        # Center gravel border between step flights
        ("grass", -1.45, -6.10, 0.28), ("shrub", -0.60, -5.95, 0.34), ("grass", 0.45, -6.25, 0.30),
        ("shrub", 1.35, -6.00, 0.30),
        # Front-right & East garden bed
        ("grass", 5.35, -6.20, 0.28), ("shrub", 6.20, -5.95, 0.38), ("grass", 7.25, -6.25, 0.34),
        ("shrub", 8.20, -5.25, 0.44), ("grass", 8.10, -3.35, 0.34), ("shrub", 8.20, -1.25, 0.42),
        ("grass", 8.15, 1.05, 0.36), ("shrub", 8.05, 3.65, 0.44), ("shrub", 5.75, 5.85, 0.38),
    ]
    for idx, (ptype, sx, sy, sr) in enumerate(plant_specs):
        if ptype == "shrub":
            create_organic_shrub(f"Landscape_Shrub_{idx+1:02d}", sx, sy, 0.005, sr, mats["foliage"], group, seed=700 + idx)
        else:
            create_fountain_grass(f"Landscape_Grass_{idx+1:02d}", sx, sy, 0.005, sr, mats["foliage_grass"], group, seed=800 + idx)

    # Subtle basalt river-stone accents along stepping-stone borders
    rng_p = random.Random(901)
    bm_peb = bmesh.new()
    pebble_anchors = [(-4.95, -6.55), (-4.95, -5.75), (-1.75, -6.45), (1.85, -6.35), (4.95, -6.50)]
    for ax, ay in pebble_anchors:
        for _ in range(4):
            pr = rng_p.uniform(0.06, 0.11)
            ox = ax + rng_p.uniform(-0.22, 0.22)
            oy = ay + rng_p.uniform(-0.28, 0.28)
            res = bmesh.ops.create_icosphere(bm_peb, subdivisions=1, radius=pr)
            for v in res["verts"]:
                v.co.x = ox + v.co.x * rng_p.uniform(0.9, 1.3)
                v.co.y = oy + v.co.y * rng_p.uniform(0.8, 1.2)
                v.co.z = 0.02 + v.co.z * 0.45
    _finalize_bmesh_object("Site_Pebble_Accents", bm_peb, mats["basalt"], group, smooth=True)

    return group


def build_foundation(root, mats):
    group = make_empty("Foundation", root)

    # Recessed shadow reveal base
    create_box("Plinth_Shadow_Skirt", -7.25, 7.25, -4.95, 4.95, 0.0, 0.12, mats["dark_metal"], group, bevel=0.006)
    # Main dark honed basalt plinth
    create_box("Plinth_Basalt_Main", -7.50, 7.50, -5.20, 5.20, 0.12, 0.44, mats["basalt"], group, bevel=0.014, segments=2, uv_scale=0.35)

    # Floating concrete entry terraces & steps (front-left and front-right, cleanly separated)
    create_box("Plinth_Steps_L1", -4.60, -1.95, -5.96, -5.60, 0.08, 0.16, mats["concrete"], group, bevel=0.008, uv_scale=0.4)
    create_box("Plinth_Steps_L2", -4.60, -1.95, -5.58, -5.22, 0.22, 0.30, mats["concrete"], group, bevel=0.008, uv_scale=0.4)
    create_box("Plinth_Steps_L3", -4.60, -1.95, -5.20, -4.75, 0.36, 0.448, mats["concrete"], group, bevel=0.008, uv_scale=0.4)

    create_box("Plinth_Steps_R1", 1.95, 4.85, -5.96, -5.60, 0.08, 0.16, mats["concrete"], group, bevel=0.008, uv_scale=0.4)
    create_box("Plinth_Steps_R2", 1.95, 4.85, -5.58, -5.22, 0.22, 0.30, mats["concrete"], group, bevel=0.008, uv_scale=0.4)
    create_box("Plinth_Steps_R3", 1.95, 4.85, -5.20, -4.75, 0.36, 0.448, mats["concrete"], group, bevel=0.008, uv_scale=0.4)

    return group


def build_structural_frame(root, mats):
    group = make_empty("Structural_Frame", root)
    columns_grp = make_empty("Columns", group)
    beams_grp = make_empty("Beams", group)

    # Ground-floor steel H-columns (Z = 0.44 to 3.44, supporting primary beams)
    col_positions = [
        (-6.00, -4.10), (0.00, -4.10), (6.00, -4.10),
        (-6.00, 0.00), (6.00, 0.00),
        (-6.00, 4.10), (0.00, 4.10), (6.00, 4.10),
    ]
    for idx, (cx, cy) in enumerate(col_positions):
        create_h_column(f"GF_Column_{idx+1:02d}", cx, cy, 0.44, 3.44, 0.22, 0.022, 0.018, mats["dark_metal"], columns_grp)

    # Primary & secondary steel I-beams under Floor_Slab (Z = 3.44 to 3.64)
    bm_beams = bmesh.new()
    # Longitudinal beams (X-axis)
    for by in (-4.10, 0.00, 4.10):
        add_box_to_bm(bm_beams, -6.12, 6.12, by - 0.08, by + 0.08, 3.44, 3.64)
    # Transverse beams (Y-axis)
    for bx in (-6.00, 0.00, 6.00):
        add_box_to_bm(bm_beams, bx - 0.08, bx + 0.08, -4.18, 4.18, 3.44, 3.64)
    _finalize_bmesh_object("GF_Structural_Beams", bm_beams, mats["dark_metal"], beams_grp, bevel_width=0.005)

    return group


def build_ground_floor_glazing(root, mats):
    group = make_empty("Ground_Floor_Glazing", root)

    # Front-Left Living Corner Floor-to-Ceiling Curtain Wall
    create_curtain_wall("GF_Front_Living", (-5.90, -4.10), (-0.12, -4.10), 0.44, 3.44, 3, mats["glass"], mats["dark_metal"], group)
    create_curtain_wall("GF_West_Living", (-6.00, 0.60), (-6.00, -4.00), 0.44, 3.44, 3, mats["glass"], mats["dark_metal"], group)

    # Timber-clad flanking architectural wall bays on West & East rears
    create_box("GF_West_Pier_Wall", -6.04, -5.84, 0.62, 3.20, 0.44, 3.44, mats["dark_metal"], group)
    create_timber_slat_panel("GF_West_Timber", "X", -6.04, 0.64, 3.18, 0.44, 3.44, 0.045, 0.032, 0.070, mats["timber"], mats["dark_metal"], group, seed=11)

    create_box("GF_East_Pier_Wall", 5.84, 6.04, 0.80, 3.20, 0.44, 3.44, mats["dark_metal"], group)
    create_timber_slat_panel("GF_East_Timber", "X", 6.04, 0.82, 3.18, 0.44, 3.44, 0.045, 0.032, 0.070, mats["timber"], mats["dark_metal"], group, seed=12)

    # Center Timber Porch Wing + Recessed Pivot Entrance Alcove (X in [1.35, 3.25], recessed to Y = -3.15)
    create_box("GF_Entry_Porch_Wing", 0.12, 1.40, -4.15, -3.15, 0.44, 3.44, mats["dark_metal"], group)
    create_timber_slat_panel("GF_Entry_Timber_Front", "Y", -4.15, 0.14, 1.38, 0.44, 3.44, 0.045, 0.032, 0.070, mats["timber"], mats["dark_metal"], group, seed=13)
    create_timber_slat_panel("GF_Entry_Timber_Return", "X", 1.40, -4.12, -3.16, 0.44, 3.44, 0.045, 0.032, 0.070, mats["timber"], mats["dark_metal"], group, seed=14)

    # Recessed Pivot Entrance Door Assembly (Y = -3.15, X in [1.40, 3.25])
    create_curtain_wall("GF_Entry_Sidelight", (2.75, -3.15), (3.25, -3.15), 0.44, 3.44, 1, mats["glass"], mats["dark_metal"], group, has_transom=False)
    create_box("GF_Pivot_Door_Frame", 1.40, 2.75, -3.20, -3.10, 0.44, 3.44, mats["dark_metal"], group)
    create_box("GF_Pivot_Door_Leaf", 1.46, 2.69, -3.19, -3.11, 0.47, 3.38, mats["oak_wood"], group, bevel=0.008)
    create_cylinder("GF_Pivot_Door_Handle_Ext", 2.52, -3.23, 1.05, 2.25, 0.016, 12, mats["bronze_accent"], group)
    # Recessed porch soffit warm light strip
    create_box("GF_Entry_Soffit_LED", 1.48, 3.18, -3.65, -3.55, 3.41, 3.44, mats["warm_led"], group)

    # Front-Right Dining/Kitchen Curtain Wall
    create_curtain_wall("GF_Entry_Return_Glass", (3.25, -4.08), (3.25, -3.15), 0.44, 3.44, 1, mats["glass"], mats["dark_metal"], group, has_transom=False)
    create_curtain_wall("GF_Front_Dining", (3.25, -4.10), (5.90, -4.10), 0.44, 3.44, 2, mats["glass"], mats["dark_metal"], group)
    create_curtain_wall("GF_East_Dining", (6.00, -4.00), (6.00, 0.78), 0.44, 3.44, 3, mats["glass"], mats["dark_metal"], group)

    # Rear Garden Glazing (along Y = +4.10)
    create_curtain_wall("GF_Rear_West", (-5.88, 4.10), (-0.12, 4.10), 0.44, 3.44, 3, mats["glass"], mats["dark_metal"], group)
    create_curtain_wall("GF_Rear_East", (0.12, 4.10), (5.88, 4.10), 0.44, 3.44, 3, mats["glass"], mats["dark_metal"], group)

    return group


def build_ground_floor_interior(root, mats):
    group = make_empty("Ground_Floor_Interior", root)

    # Interior travertine floor finish (inset inside glazing lines)
    create_box("GF_Interior_Floor", -5.94, 5.94, -4.04, 4.04, 0.44, 0.46, mats["interior_floor"], group, uv_scale=0.35)
    # Recessed porch stone landing
    create_box("GF_Entry_Landing_Pad", 1.40, 3.25, -4.10, -3.15, 0.44, 0.458, mats["basalt"], group, uv_scale=0.45)

    # Signature Stacked-Stone Hearth Core (clean non-overlapping blocks with 4mm shadow reveals)
    create_box("GF_Hearth_Stone_Front", -0.35, 1.38, -2.55, -1.75, 0.46, 3.44, mats["hearth_stone"], group, bevel=0.01, uv_scale=0.55)
    create_box("GF_Hearth_Stone_Upper", -0.35, 1.38, -1.745, -0.355, 1.28, 3.44, mats["hearth_stone"], group, bevel=0.01, uv_scale=0.55)
    create_box("GF_Hearth_Stone_Base", -0.35, 1.38, -1.745, -0.355, 0.46, 0.86, mats["basalt"], group, bevel=0.008, uv_scale=0.4)
    create_box("GF_Hearth_Stone_Rear", -0.35, 1.38, -0.35, 0.35, 0.46, 3.44, mats["hearth_stone"], group, bevel=0.01, uv_scale=0.55)
    # Linear recessed firebox (open through-view hearth) + horizontal charred logs & ember glow
    create_box("GF_Fireplace_Surround_Bot", -0.36, 1.39, -1.72, -0.38, 0.86, 0.90, mats["dark_metal"], group)
    create_box("GF_Fireplace_Surround_Top", -0.36, 1.39, -1.72, -0.38, 1.22, 1.28, mats["dark_metal"], group)
    create_box("GF_Fireplace_Glow", -0.24, 1.26, -1.42, -0.68, 0.90, 0.96, mats["fire_ember"], group)
    fl1 = create_cylinder("GF_Fireplace_Log_1", 0.50, -1.06, 0.72, 1.30, 0.036, 10, mats["dark_metal"], group)
    fl1.location = (0.50, -1.06, 0.98)
    fl1.rotation_euler = (0.0, math.pi * 0.5, 0.18)
    fl2 = create_cylinder("GF_Fireplace_Log_2", 0.56, -0.96, 0.76, 1.26, 0.032, 10, mats["dark_metal"], group)
    fl2.location = (0.56, -0.96, 1.01)
    fl2.rotation_euler = (0.0, math.pi * 0.5, -0.24)

    # Living Area (West Zone: X in [-5.4, -0.8])
    create_box("GF_Living_Rug", -5.05, -1.45, -3.20, -0.20, 0.46, 0.478, mats["fabric_dark"], group, bevel=0.005)

    # Contemporary L-Sectional Sofa with soft beveled upholstery & angled cushions
    bm_sofa = bmesh.new()
    add_box_to_bm(bm_sofa, -4.75, -2.05, -1.35, -0.45, 0.48, 0.58)
    add_box_to_bm(bm_sofa, -4.75, -3.75, -2.95, -1.35, 0.48, 0.58)
    _finalize_bmesh_object("GF_Sofa_Plinth", bm_sofa, mats["oak_wood"], group, bevel_width=0.006)

    bm_cush = bmesh.new()
    for idx in range(3):
        cx0 = -4.72 + idx * 0.88
        add_box_to_bm(bm_cush, cx0 + 0.015, cx0 + 0.865, -1.33, -0.47, 0.58, 0.81)
    add_box_to_bm(bm_cush, -4.72, -3.77, -2.93, -1.35, 0.58, 0.81)
    add_box_to_bm(bm_cush, -4.75, -2.05, -0.64, -0.44, 0.81, 1.15)
    add_box_to_bm(bm_cush, -4.75, -4.53, -2.95, -0.44, 0.81, 1.15)
    _finalize_bmesh_object("GF_Sofa_Cushions", bm_cush, mats["fabric_sofa"], group, bevel_width=0.036, bevel_segments=3, smooth=True, uv_scale=1.2)

    # Accent throw pillows + draped chaise throw
    p1 = create_box("GF_Sofa_Pillow_1", -4.45, -4.08, -0.82, -0.66, 0.80, 1.10, mats["fabric_warm"], group, bevel=0.025, segments=2)
    p1.rotation_euler = (0.22, 0.0, 0.18)
    p2 = create_box("GF_Sofa_Pillow_2", -2.42, -2.06, -0.82, -0.66, 0.80, 1.10, mats["fabric_dark"], group, bevel=0.025, segments=2)
    p2.rotation_euler = (0.20, 0.0, -0.22)
    p3 = create_box("GF_Sofa_Pillow_3", -4.46, -4.28, -1.52, -1.16, 0.80, 1.08, mats["fabric_sofa"], group, bevel=0.025, segments=2)
    p3.rotation_euler = (0.0, -0.22, 0.12)
    create_box("GF_Sofa_Throw", -4.70, -3.80, -2.75, -2.05, 0.805, 0.835, mats["fabric_warm"], group, bevel=0.014, segments=2)

    # Nesting Coffee Tables + restrained architectural tabletop props (books & ceramic bowl)
    create_cylinder("GF_Coffee_Table_Main", -2.90, -2.10, 0.72, 0.78, 0.52, 28, mats["interior_floor"], group, bevel=0.01)
    create_cylinder("GF_Coffee_Table_Base", -2.90, -2.10, 0.48, 0.72, 0.24, 20, mats["oak_wood"], group)
    create_cylinder("GF_Coffee_Table_Side", -2.20, -2.55, 0.65, 0.70, 0.34, 24, mats["dark_metal"], group, bevel=0.008)
    create_cylinder("GF_Coffee_Table_Side_Stem", -2.20, -2.55, 0.48, 0.65, 0.10, 14, mats["dark_metal"], group)
    create_box("GF_Table_Book_1", -3.14, -2.84, -2.24, -1.98, 0.78, 0.805, mats["fabric_dark"], group, bevel=0.003)
    b2 = create_box("GF_Table_Book_2", -3.11, -2.86, -2.22, -2.00, 0.805, 0.825, mats["plaster"], group, bevel=0.003)
    b2.rotation_euler = (0.0, 0.0, 0.16)
    create_cylinder("GF_Table_Vessel", -2.62, -1.94, 0.78, 0.88, 0.09, 18, mats["bronze_accent"], group, bevel=0.01)

    # Two Accent Lounge Chairs facing hearth
    for idx, (lx, ly) in enumerate([(-1.45, -2.85), (-1.45, -1.45)]):
        create_box(f"GF_Lounge_Chair_Seat_{idx+1}", lx - 0.38, lx + 0.38, ly - 0.38, ly + 0.38, 0.64, 0.80, mats["fabric_sofa"], group, bevel=0.02)
        create_box(f"GF_Lounge_Chair_Back_{idx+1}", lx - 0.40, lx - 0.22, ly - 0.38, ly + 0.38, 0.80, 1.14, mats["fabric_sofa"], group, bevel=0.02)
        create_box(f"GF_Lounge_Chair_Frame_{idx+1}", lx - 0.38, lx + 0.38, ly - 0.38, ly + 0.38, 0.48, 0.64, mats["oak_wood"], group, bevel=0.006)

    # Media Feature Wall & Credenza (North-West living backdrop)
    create_box("GF_Media_Wall_Plaster", -5.20, -2.10, 0.75, 0.92, 0.46, 3.44, mats["plaster"], group)
    create_box("GF_Media_Credenza", -4.85, -2.45, 0.30, 0.75, 0.56, 0.98, mats["oak_wood"], group, bevel=0.01)
    create_box("GF_Media_Screen", -4.35, -2.95, 0.71, 0.75, 1.38, 2.22, mats["dark_metal"], group, bevel=0.006)

    # Rear Partition Wall (separating utility/powder core behind living room)
    create_box("GF_Rear_Partition", -5.90, -1.90, 2.20, 2.36, 0.46, 3.44, mats["plaster"], group)

    # Floating Architectural Staircase (X in [-1.45, 1.05], Y in [1.30, 3.70])
    bm_treads = bmesh.new()
    bm_stringer = bmesh.new()
    steps = 15
    y_start, y_end = 1.15, 3.65
    z_start, z_end = 0.46, 3.98
    for s in range(steps):
        t = (s + 0.5) / steps
        ty = y_start + (y_end - y_start) * (s / steps)
        tz = z_start + (z_end - z_start) * t
        # Oak tread
        add_box_to_bm(bm_treads, -1.42, -0.22, ty, ty + 0.27, tz - 0.03, tz + 0.03)
        # Steel riser spine segment
        add_box_to_bm(bm_stringer, -0.92, -0.72, ty + 0.08, ty + 0.24, tz - 0.18, tz - 0.03)
    _finalize_bmesh_object("GF_Stair_Treads", bm_treads, mats["oak_wood"], group, bevel_width=0.006)
    _finalize_bmesh_object("GF_Stair_Stringer", bm_stringer, mats["dark_metal"], group, bevel_width=0.004)
    # Stair glass balustrade + sloped handrail & brushed standoffs
    create_box("GF_Stair_Balustrade", -0.22, -0.20, 1.15, 3.75, 0.70, 3.98, mats["glass"], group)
    bm_rail = bmesh.new()
    v_rb0 = bm_rail.verts.new((-0.235, 1.15, 1.48))
    v_rb1 = bm_rail.verts.new((-0.185, 1.15, 1.48))
    v_rt1 = bm_rail.verts.new((-0.185, 1.15, 1.53))
    v_rt0 = bm_rail.verts.new((-0.235, 1.15, 1.53))
    v_eb0 = bm_rail.verts.new((-0.235, 3.75, 4.78))
    v_eb1 = bm_rail.verts.new((-0.185, 3.75, 4.78))
    v_et1 = bm_rail.verts.new((-0.185, 3.75, 4.83))
    v_et0 = bm_rail.verts.new((-0.235, 3.75, 4.83))
    bm_rail.faces.new((v_rb0, v_rb1, v_rt1, v_rt0))
    bm_rail.faces.new((v_eb0, v_et0, v_et1, v_eb1))
    bm_rail.faces.new((v_rt0, v_rt1, v_et1, v_et0))
    bm_rail.faces.new((v_rb0, v_eb0, v_eb1, v_rb1))
    bm_rail.faces.new((v_rb0, v_rt0, v_et0, v_eb0))
    bm_rail.faces.new((v_rb1, v_eb1, v_et1, v_rt1))
    _finalize_bmesh_object("GF_Stair_Handrail", bm_rail, mats["dark_metal"], group, bevel_width=0.004)

    # Kitchen & Dining Zone (East Zone: X in [1.8, 5.6])
    # Kitchen Wall Cabinetry (rear right Y in [3.25, 3.98])
    create_box("GF_Kitchen_Cabinets", 1.75, 5.65, 3.28, 3.98, 0.46, 3.42, mats["oak_wood"], group, bevel=0.008)
    create_box("GF_Kitchen_Backsplash", 2.25, 5.15, 3.26, 3.40, 1.38, 2.08, mats["interior_floor"], group)
    create_box("GF_Kitchen_LED", 2.30, 5.10, 3.27, 3.35, 2.05, 2.08, mats["warm_led"], group)

    # Waterfall Kitchen Island (X in [2.2, 4.9], Y in [1.15, 2.15])
    create_box("GF_Kitchen_Island_Base", 2.28, 4.82, 1.22, 2.08, 0.46, 1.32, mats["oak_wood"], group, bevel=0.006)
    create_box("GF_Kitchen_Island_Top", 2.20, 4.90, 1.15, 2.15, 1.32, 1.40, mats["interior_floor"], group, bevel=0.01)
    # 3 Minimalist Bar Stools
    for idx, sx in enumerate([2.70, 3.55, 4.40]):
        create_cylinder(f"GF_Bar_Stool_Seat_{idx+1}", sx, 0.85, 1.08, 1.14, 0.19, 16, mats["fabric_dark"], group, bevel=0.01)
        create_cylinder(f"GF_Bar_Stool_Leg_{idx+1}", sx, 0.85, 0.46, 1.08, 0.03, 12, mats["dark_metal"], group)
    # Dining Table & 4 Chairs (Front-Right Glazed Bay)
    create_box("GF_Dining_Table_Top", 3.55, 5.35, -3.15, -2.10, 1.18, 1.24, mats["oak_wood"], group, bevel=0.012)
    create_box("GF_Dining_Table_Base1", 3.85, 4.02, -2.95, -2.30, 0.46, 1.18, mats["dark_metal"], group, bevel=0.005)
    create_box("GF_Dining_Table_Base2", 4.88, 5.05, -2.95, -2.30, 0.46, 1.18, mats["dark_metal"], group, bevel=0.005)
    for idx, (cx, cy) in enumerate([(4.05, -3.35), (4.85, -3.35), (4.05, -1.90), (4.85, -1.90)]):
        create_box(f"GF_Dining_Chair_{idx+1}", cx - 0.21, cx + 0.21, cy - 0.21, cy + 0.21, 0.46, 0.92, mats["fabric_dark"], group, bevel=0.015)

    return group


def build_floor_slab(root, mats):
    group = make_empty("Floor_Slab", root)

    # Main cantilevered exposed concrete slab (with stairwell opening)
    create_slab_with_cutout(
        "Floor_Slab_Concrete",
        -7.80, 7.80, -5.50, 5.50, 3.64, 3.98,
        hole=(-1.65, 1.25, 1.05, 3.90),
        mat=mats["concrete"],
        parent=group,
        bevel=0.015,
    )

    # Soffit recessed exterior downlight bezels (seated flush inside Floor_Slab soffit)
    bm_lights = bmesh.new()
    for lx in [-6.4, -3.4, -0.4, 2.6, 5.6]:
        add_box_to_bm(bm_lights, lx - 0.08, lx + 0.08, -4.88, -4.72, 3.639, 3.648)
    for ly in [-2.6, 0.2, 3.0]:
        add_box_to_bm(bm_lights, -6.92, -6.76, ly - 0.08, ly + 0.08, 3.639, 3.648)
        add_box_to_bm(bm_lights, 6.76, 6.92, ly - 0.08, ly + 0.08, 3.639, 3.648)
    _finalize_bmesh_object("Floor_Slab_Soffit_Lights", bm_lights, mats["warm_led"], group)

    # Ground-Floor ceiling-mounted cove LEDs & island pendant attached to Floor_Slab soffit (no floating lights)
    bm_cov = bmesh.new()
    add_box_to_bm(bm_cov, -5.65, -0.55, -3.85, -3.77, 3.62, 3.642)
    add_box_to_bm(bm_cov, -5.65, -5.57, -3.85, 0.50, 3.62, 3.642)
    add_box_to_bm(bm_cov, 2.20, 5.65, -3.85, -3.77, 3.62, 3.642)
    _finalize_bmesh_object("GF_Ceiling_Cove_LED", bm_cov, mats["warm_led"], group)

    create_box("GF_Kitchen_Pendant_Rod_L", 2.85, 2.87, 1.64, 1.66, 2.54, 3.64, mats["dark_metal"], group)
    create_box("GF_Kitchen_Pendant_Rod_R", 4.23, 4.25, 1.64, 1.66, 2.54, 3.64, mats["dark_metal"], group)
    create_box("GF_Kitchen_Pendant_Bar", 2.55, 4.55, 1.61, 1.69, 2.48, 2.54, mats["dark_metal"], group, bevel=0.004)
    create_box("GF_Kitchen_Pendant_LED", 2.60, 4.50, 1.62, 1.68, 2.46, 2.485, mats["warm_led"], group)

    return group


def build_upper_floor(root, mats):
    upper = make_empty("Upper_Floor", root)
    timber_grp = make_empty("Timber_Cladding", upper)
    walls_grp = make_empty("Upper_Walls", upper)
    glazing_grp = make_empty("Upper_Glazing", upper)
    interior_grp = make_empty("Upper_Interior", upper)
    balcony_grp = make_empty("Balcony", upper)

    # 1. Upper_Walls (interior floor with stairwell hole + solid architectural backing walls)
    create_slab_with_cutout(
        "UF_Interior_Floor",
        -5.75, 5.55, -3.75, 3.75, 3.98, 4.00,
        hole=(-1.65, 1.25, 1.05, 3.90),
        mat=mats["oak_wood"],
        parent=walls_grp,
        bevel=0.004,
    )

    bm_walls = bmesh.new()
    # Front solid timber-backed bay (split around slit window at X in [2.15, 2.65])
    add_box_to_bm(bm_walls, -0.15, 2.15, -3.82, -3.60, 4.00, 7.08)
    add_box_to_bm(bm_walls, 2.65, 3.45, -3.82, -3.60, 4.00, 7.08)
    # West rear solid bay
    add_box_to_bm(bm_walls, -5.82, -5.60, 0.55, 3.82, 4.00, 7.08)
    # East solid bay (between rear and balcony door)
    add_box_to_bm(bm_walls, 5.40, 5.62, -0.80, 3.82, 4.00, 7.08)
    # Rear solid bays flanking upper gallery glass
    add_box_to_bm(bm_walls, -5.82, -2.10, 3.60, 3.82, 4.00, 7.08)
    add_box_to_bm(bm_walls, 2.10, 5.62, 3.60, 3.82, 4.00, 7.08)
    # Interior partition walls (Master Suite / Gallery / Study)
    add_box_to_bm(bm_walls, -0.15, 0.02, -3.60, 0.90, 4.00, 7.08)
    add_box_to_bm(bm_walls, -5.60, -1.75, 0.90, 1.06, 4.00, 7.08)
    add_box_to_bm(bm_walls, 1.45, 1.62, -3.60, 2.30, 4.00, 7.08)
    _finalize_bmesh_object("UF_Core_Walls", bm_walls, mats["plaster"], walls_grp, bevel_width=0.008)

    # 2. Timber_Cladding (Vertical Cedar/Teak Slats across all solid facade bays)
    create_timber_slat_panel("UF_Front_Timber_L", "Y", -3.83, -0.15, 2.15, 4.00, 7.08, 0.045, 0.034, 0.070, mats["timber"], mats["dark_metal"], timber_grp, seed=21)
    create_timber_slat_panel("UF_Front_Timber_R", "Y", -3.83, 2.65, 3.45, 4.00, 7.08, 0.045, 0.034, 0.070, mats["timber"], mats["dark_metal"], timber_grp, seed=22)
    create_timber_slat_panel("UF_West_Timber", "X", -5.83, 0.55, 3.82, 4.00, 7.08, 0.045, 0.034, 0.070, mats["timber"], mats["dark_metal"], timber_grp, seed=23)
    create_timber_slat_panel("UF_East_Timber", "X", 5.63, -0.80, 3.82, 4.00, 7.08, 0.045, 0.034, 0.070, mats["timber"], mats["dark_metal"], timber_grp, seed=24)
    create_timber_slat_panel("UF_Rear_Timber_L", "Y", 3.83, -5.82, -2.10, 4.00, 7.08, 0.045, 0.034, 0.070, mats["timber"], mats["dark_metal"], timber_grp, seed=25)
    create_timber_slat_panel("UF_Rear_Timber_R", "Y", 3.83, 2.10, 5.62, 4.00, 7.08, 0.045, 0.034, 0.070, mats["timber"], mats["dark_metal"], timber_grp, seed=26)

    # 3. Upper_Glazing (Floor-to-ceiling master suite & study corner glass + dark corner steel columns)
    create_h_column("UF_Corner_Column_SW", -5.80, -3.80, 3.98, 7.08, 0.20, 0.02, 0.016, mats["dark_metal"], glazing_grp)
    create_h_column("UF_Corner_Column_SE", 5.60, -3.80, 3.98, 7.08, 0.20, 0.02, 0.016, mats["dark_metal"], glazing_grp)

    create_curtain_wall("UF_Master_Front", (-5.70, -3.80), (-0.15, -3.80), 3.98, 7.08, 3, mats["glass"], mats["dark_metal"], glazing_grp, has_transom=False)
    create_curtain_wall("UF_Master_West", (-5.80, 0.55), (-5.80, -3.70), 3.98, 7.08, 2, mats["glass"], mats["dark_metal"], glazing_grp, has_transom=False)
    create_curtain_wall("UF_Front_Slit", (2.15, -3.80), (2.65, -3.80), 3.98, 7.08, 1, mats["glass"], mats["dark_metal"], glazing_grp, has_transom=False)
    create_curtain_wall("UF_Study_Front", (3.45, -3.80), (5.50, -3.80), 3.98, 7.08, 2, mats["glass"], mats["dark_metal"], glazing_grp, has_transom=False)
    create_curtain_wall("UF_Balcony_Slider", (5.60, -3.70), (5.60, -0.80), 3.98, 7.08, 2, mats["glass"], mats["dark_metal"], glazing_grp, has_transom=False)
    create_curtain_wall("UF_Rear_Gallery", (-2.10, 3.80), (2.10, 3.80), 3.98, 7.08, 2, mats["glass"], mats["dark_metal"], glazing_grp, has_transom=False)

    # Pleated sheer architectural drapes inside master corner
    create_pleated_curtain("UF_Master_Curtain_W", (-5.65, -3.55), (-5.65, -2.45), 4.01, 7.04, 0.045, 7, mats["curtain"], glazing_grp)
    create_pleated_curtain("UF_Master_Curtain_E", (-0.95, -3.65), (-0.22, -3.65), 4.01, 7.04, 0.045, 5, mats["curtain"], glazing_grp)

    # 4. Upper_Interior (Master Bed, Duvet, Pillows, Nightstands, Stair Guardrail, Study Desk, Cove LEDs)
    # Master Platform Bed
    create_box("UF_Master_Bed_Frame", -3.95, -1.75, -1.95, 0.45, 4.00, 4.30, mats["oak_wood"], interior_grp, bevel=0.01)
    create_box("UF_Master_Headboard", -4.15, -1.55, 0.45, 0.62, 4.00, 5.25, mats["fabric_dark"], interior_grp, bevel=0.018, segments=2)
    create_box("UF_Master_Mattress", -3.85, -1.85, -1.85, 0.42, 4.30, 4.64, mats["fabric_sofa"], interior_grp, bevel=0.03, segments=2)
    create_box("UF_Master_Duvet", -3.89, -1.81, -1.89, -0.35, 4.32, 4.69, mats["fabric_warm"], interior_grp, bevel=0.028, segments=2)
    up_pl = create_box("UF_Master_Pillow_L", -3.65, -2.92, -0.02, 0.36, 4.64, 4.82, mats["fabric_sofa"], interior_grp, bevel=0.03, segments=2)
    up_pl.rotation_euler = (0.14, 0.0, 0.03)
    up_pr = create_box("UF_Master_Pillow_R", -2.78, -2.05, -0.02, 0.36, 4.64, 4.82, mats["fabric_sofa"], interior_grp, bevel=0.03, segments=2)
    up_pr.rotation_euler = (0.14, 0.0, -0.03)
    # Minimalist framed canvas artwork above headboard
    create_box("UF_Master_Art_Frame", -3.55, -2.15, 0.85, 0.89, 5.42, 6.25, mats["dark_metal"], interior_grp, bevel=0.004)
    create_box("UF_Master_Art_Canvas", -3.51, -2.19, 0.84, 0.86, 5.46, 6.21, mats["fabric_warm"], interior_grp)
    # Nightstands & glowing lamps
    for idx, nx in enumerate([-4.55, -1.15]):
        create_box(f"UF_Nightstand_{idx+1}", nx - 0.25, nx + 0.25, 0.05, 0.55, 4.00, 4.52, mats["oak_wood"], interior_grp, bevel=0.008)
        create_cylinder(f"UF_Bedside_Lamp_Base_{idx+1}", nx, 0.30, 4.52, 4.66, 0.05, 12, mats["dark_metal"], interior_grp)
        create_cylinder(f"UF_Bedside_Lamp_Shade_{idx+1}", nx, 0.30, 4.66, 4.92, 0.13, 16, mats["warm_led"], interior_grp)

    # Master Lounge Rug & Accent Chair
    create_box("UF_Master_Rug", -4.85, -1.05, -2.65, 0.50, 4.00, 4.018, mats["fabric_dark"], interior_grp)
    create_box("UF_Master_Chair", -5.05, -4.30, -2.75, -2.00, 4.00, 4.72, mats["fabric_sofa"], interior_grp, bevel=0.02)

    # Study Desk & Chair (East Suite)
    create_box("UF_Study_Desk", 3.60, 5.10, -0.40, 0.38, 4.00, 4.76, mats["oak_wood"], interior_grp, bevel=0.01)
    create_box("UF_Study_Chair", 4.10, 4.60, -1.05, -0.55, 4.00, 4.82, mats["fabric_dark"], interior_grp, bevel=0.015)

    # Upper Stairwell Glass Guardrail
    bm_guard = bmesh.new()
    add_box_to_bm(bm_guard, -1.68, 1.28, 1.02, 1.04, 4.00, 5.05)
    add_box_to_bm(bm_guard, -1.68, -1.66, 1.04, 3.72, 4.00, 5.05)
    add_box_to_bm(bm_guard, 1.26, 1.28, 1.04, 3.72, 4.00, 5.05)
    _finalize_bmesh_object("UF_Stairwell_Guardrail", bm_guard, mats["glass"], interior_grp)

    # Upper Ceiling Warm Cove Strip
    bm_ucov = bmesh.new()
    add_box_to_bm(bm_ucov, -5.55, -0.30, -3.55, -3.47, 7.04, 7.07)
    add_box_to_bm(bm_ucov, -5.55, -5.47, -3.55, 0.45, 7.04, 7.07)
    add_box_to_bm(bm_ucov, 3.55, 5.45, -3.55, -3.47, 7.04, 7.07)
    _finalize_bmesh_object("UF_Ceiling_Cove_LED", bm_ucov, mats["warm_led"], interior_grp)

    # 5. Balcony (Cantilevered right-side terrace deck + frameless glass railing)
    create_box("Balcony_Structure_Deck", 5.62, 7.65, -4.80, 0.40, 3.98, 4.08, mats["dark_metal"], balcony_grp, bevel=0.008)
    # Individual grooved timber decking planks
    bm_deck = bmesh.new()
    py = -4.72
    while py <= 0.30:
        add_box_to_bm(bm_deck, 5.66, 7.56, py, py + 0.14, 4.08, 4.11)
        py += 0.165
    _finalize_bmesh_object("Balcony_Timber_Decking", bm_deck, mats["timber"], balcony_grp, bevel_width=0.004, uv_scale=0.5)

    # Glass balustrade + dark shoe + slim top rail
    bm_shoe = bmesh.new()
    add_box_to_bm(bm_shoe, 5.62, 7.64, -4.80, -4.72, 4.08, 4.18)
    add_box_to_bm(bm_shoe, 7.56, 7.64, -4.72, 0.40, 4.08, 4.18)
    add_box_to_bm(bm_shoe, 5.62, 7.64, 0.32, 0.40, 4.08, 4.18)
    # Slim top cap rail
    add_box_to_bm(bm_shoe, 5.62, 7.64, -4.79, -4.73, 5.10, 5.14)
    add_box_to_bm(bm_shoe, 7.57, 7.63, -4.73, 0.39, 5.10, 5.14)
    add_box_to_bm(bm_shoe, 5.62, 7.64, 0.33, 0.39, 5.10, 5.14)
    _finalize_bmesh_object("Balcony_Railing_Hardware", bm_shoe, mats["dark_metal"], balcony_grp, bevel_width=0.003)

    bm_rglass = bmesh.new()
    add_box_to_bm(bm_rglass, 5.64, 7.60, -4.77, -4.75, 4.18, 5.10)
    add_box_to_bm(bm_rglass, 7.59, 7.61, -4.75, 0.36, 4.18, 5.10)
    add_box_to_bm(bm_rglass, 5.64, 7.60, 0.35, 0.37, 4.18, 5.10)
    _finalize_bmesh_object("Balcony_Glass_Panels", bm_rglass, mats["glass"], balcony_grp)

    return upper


def build_roof_slab(root, mats):
    group = make_empty("Roof_Slab", root)

    # Main cantilevered flat concrete roof slab
    create_box("Roof_Slab_Concrete", -8.05, 8.05, -5.75, 5.75, 7.08, 7.46, mats["concrete"], group, bevel=0.018, segments=2, uv_scale=0.25)

    # Architectural coping parapet & dark gravel ballast roof tray on top
    bm_parapet = bmesh.new()
    add_box_to_bm(bm_parapet, -8.05, 8.05, -5.75, -5.45, 7.46, 7.58)
    add_box_to_bm(bm_parapet, -8.05, 8.05, 5.45, 5.75, 7.46, 7.58)
    add_box_to_bm(bm_parapet, -8.05, -7.75, -5.45, 5.45, 7.46, 7.58)
    add_box_to_bm(bm_parapet, 7.75, 8.05, -5.45, 5.45, 7.46, 7.58)
    _finalize_bmesh_object("Roof_Parapet_Coping", bm_parapet, mats["concrete"], group, bevel_width=0.01, uv_scale=0.3)

    create_box("Roof_Ballast_Membrane", -7.75, 7.75, -5.45, 5.45, 7.46, 7.50, mats["basalt"], group, uv_scale=0.35)

    # Recessed warm soffit downlights (seated flush inside Roof_Slab soffit)
    bm_rlights = bmesh.new()
    for lx in [-6.5, -3.5, -0.5, 2.5, 5.5]:
        add_box_to_bm(bm_rlights, lx - 0.08, lx + 0.08, -4.90, -4.74, 7.079, 7.088)
    _finalize_bmesh_object("Roof_Soffit_Lights", bm_rlights, mats["warm_led"], group)

    return group


# ---------------------------------------------------------------------------
# Lighting, Camera & Preview Rendering
# ---------------------------------------------------------------------------
def setup_studio_lighting_and_world():
    scene = bpy.context.scene
    world = scene.world
    if world.node_tree is None:
        world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()

    # World Shader: Pure #000000 to camera rays, dark twilight reflection gradient to glass/metal
    out = nt.nodes.new("ShaderNodeOutputWorld")
    lp = nt.nodes.new("ShaderNodeLightPath")
    mix_sh = nt.nodes.new("ShaderNodeMixShader")
    bg_cam = nt.nodes.new("ShaderNodeBackground")
    bg_cam.inputs["Color"].default_value = (0.0, 0.0, 0.0, 1.0)
    bg_cam.inputs["Strength"].default_value = 0.0

    bg_refl = nt.nodes.new("ShaderNodeBackground")
    bg_refl.inputs["Strength"].default_value = 0.70
    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    sep_xyz = nt.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (0.015, 0.020, 0.030, 1.0)
    ramp.color_ramp.elements[1].position = 0.35
    ramp.color_ramp.elements[1].color = (0.065, 0.095, 0.145, 1.0)
    e_top = ramp.color_ramp.elements.new(0.85)
    e_top.color = (0.018, 0.026, 0.044, 1.0)

    nt.links.new(tex_coord.outputs["Generated"], sep_xyz.inputs["Vector"])
    nt.links.new(sep_xyz.outputs["Z"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bg_refl.inputs["Color"])
    nt.links.new(lp.outputs["Is Camera Ray"], mix_sh.inputs["Fac"])
    nt.links.new(bg_refl.outputs["Background"], mix_sh.inputs[1])
    nt.links.new(bg_cam.outputs["Background"], mix_sh.inputs[2])
    nt.links.new(mix_sh.outputs["Shader"], out.inputs["Surface"])

    # Architectural Studio Lights (all invisible to camera rays)
    lights_grp = make_empty("Studio_Rig", None)

    def _add_area_light(name, loc, target, energy, size, color, glossy=True, spread_deg=180.0):
        ldata = bpy.data.lights.new(name=name, type="AREA")
        ldata.energy = energy
        ldata.size = size
        ldata.color = color
        if hasattr(ldata, "spread"):
            ldata.spread = math.radians(spread_deg)
        lobj = bpy.data.objects.new(name=name, object_data=ldata)
        lobj.location = loc
        direction = Vector(target) - Vector(loc)
        lobj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        lobj.visible_camera = False
        lobj.visible_glossy = glossy
        lobj.visible_transmission = False
        scene.collection.objects.link(lobj)
        lobj.parent = lights_grp
        return lobj

    def _add_spot_light(name, loc, target, energy, spot_deg, blend, color):
        ldata = bpy.data.lights.new(name=name, type="SPOT")
        ldata.energy = energy
        ldata.spot_size = math.radians(spot_deg)
        ldata.spot_blend = blend
        ldata.shadow_soft_size = 0.12
        ldata.color = color
        lobj = bpy.data.objects.new(name=name, object_data=ldata)
        lobj.location = loc
        direction = Vector(target) - Vector(loc)
        lobj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        lobj.visible_camera = False
        lobj.visible_glossy = False
        lobj.visible_transmission = False
        scene.collection.objects.link(lobj)
        lobj.parent = lights_grp
        return lobj

    def _add_point_light(name, loc, energy, radius, color):
        ldata = bpy.data.lights.new(name=name, type="POINT")
        ldata.energy = energy
        ldata.shadow_soft_size = radius
        ldata.color = color
        lobj = bpy.data.objects.new(name=name, object_data=ldata)
        lobj.location = loc
        lobj.visible_camera = False
        lobj.visible_glossy = False
        lobj.visible_transmission = False
        scene.collection.objects.link(lobj)
        lobj.parent = lights_grp
        return lobj

    # Directional studio key light (sculpts overhangs & timber without flat wash)
    _add_area_light("Key_Light", (-16.0, -13.0, 13.5), (0.0, 0.0, 3.0), energy=12000.0, size=8.5, color=(0.98, 0.96, 0.93))
    # Subtle cool fill light on opposite side to preserve moody chiaroscuro contrast
    _add_area_light("Fill_Light", (16.0, -12.0, 7.0), (0.0, 0.0, 3.0), energy=2800.0, size=11.0, color=(0.76, 0.84, 1.0), glossy=False)
    # Crisp architectural rim light to define concrete roof coping & glass edges against pure black
    _add_area_light("Rim_Light", (7.0, 17.0, 12.0), (0.0, 0.0, 4.0), energy=14500.0, size=9.5, color=(0.86, 0.91, 1.0))
    # Gentle low-level plinth fill so stepping stones and shrubs remain legible
    _add_area_light("Ground_Bounce_Fill", (-7.5, -16.5, 2.0), (0.0, -2.0, 0.8), energy=1600.0, size=12.0, color=(0.84, 0.88, 0.96), glossy=False)

    # Warm 2750K-2900K Interior Architectural Light Pools (restrained, no blown-out walls)
    _add_area_light("Int_GF_Living_Warm", (-3.1, -1.7, 3.34), (-3.1, -1.7, 0.46), energy=185.0, size=2.2, color=(1.0, 0.72, 0.38), glossy=False, spread_deg=85.0)
    _add_area_light("Int_GF_Kitchen_Warm", (3.6, 0.4, 3.34), (3.6, 0.4, 0.46), energy=165.0, size=2.0, color=(1.0, 0.73, 0.40), glossy=False, spread_deg=85.0)
    _add_area_light("Int_GF_Entry_Warm", (2.2, -3.5, 3.34), (2.2, -3.5, 0.46), energy=85.0, size=0.8, color=(1.0, 0.70, 0.36), glossy=False, spread_deg=75.0)
    _add_area_light("Int_UF_Master_Warm", (-2.9, -1.5, 6.94), (-2.9, -1.5, 4.00), energy=185.0, size=2.2, color=(1.0, 0.72, 0.38), glossy=False, spread_deg=85.0)
    _add_area_light("Int_UF_Study_Warm", (4.3, -1.4, 6.94), (4.3, -1.4, 4.00), energy=115.0, size=1.6, color=(1.0, 0.73, 0.40), glossy=False, spread_deg=85.0)

    # Warm 2700K architectural timber grazing uplights + 2400K hearth ember glow
    _add_spot_light("Ext_Timber_Uplight_GF_W", (-6.28, 1.85, 0.52), (-6.04, 1.85, 3.10), energy=140.0, spot_deg=54.0, blend=0.65, color=(1.0, 0.68, 0.32))
    _add_spot_light("Ext_Timber_Uplight_GF_C", (0.75, -4.38, 0.52), (0.75, -4.14, 3.10), energy=110.0, spot_deg=48.0, blend=0.65, color=(1.0, 0.68, 0.32))
    _add_spot_light("Ext_Timber_Uplight_UF_C", (1.05, -4.08, 4.06), (1.05, -3.84, 6.80), energy=130.0, spot_deg=54.0, blend=0.65, color=(1.0, 0.68, 0.32))
    _add_spot_light("Ext_Timber_Uplight_UF_W", (-6.08, 2.15, 4.06), (-5.84, 2.15, 6.80), energy=130.0, spot_deg=54.0, blend=0.65, color=(1.0, 0.68, 0.32))
    _add_point_light("Int_Hearth_Fire_Light", (0.25, -1.05, 1.05), energy=55.0, radius=0.18, color=(1.0, 0.42, 0.08))

    return lights_grp


def create_camera(name, loc, target, lens=50.0, ortho_scale=None, shift_y=0.0, parent=None):
    cam_data = bpy.data.cameras.new(name=name)
    if ortho_scale is not None:
        cam_data.type = "ORTHO"
        cam_data.ortho_scale = ortho_scale
    else:
        cam_data.type = "PERSP"
        cam_data.lens = lens
    cam_data.shift_y = shift_y
    cam_data.clip_start = 0.1
    cam_data.clip_end = 300.0
    cam_obj = bpy.data.objects.new(name=name, object_data=cam_data)
    cam_obj.location = loc
    direction = Vector(target) - Vector(loc)
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.collection.objects.link(cam_obj)
    if parent is not None:
        cam_obj.parent = parent
    return cam_obj


def configure_render_engine(lowres=False):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    cp = bpy.context.preferences.addons["cycles"].preferences
    try:
        cp.compute_device_type = "OPTIX"
        cp.get_devices()
        for dev in cp.devices:
            if dev.type == "OPTIX":
                dev.use = True
        scene.cycles.device = "GPU"
    except Exception:
        scene.cycles.device = "CPU"

    scene.cycles.samples = 24 if lowres else 72
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.025 if lowres else 0.015
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 8
    scene.cycles.diffuse_bounces = 3
    scene.cycles.glossy_bounces = 4
    scene.cycles.transmission_bounces = 6
    scene.cycles.transparent_max_bounces = 6
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = 0.15

    scene.render.image_settings.file_format = "WEBP"
    scene.render.image_settings.quality = 90


def render_view(cam, filename, width, height, lowres=False):
    scene = bpy.context.scene
    scene.camera = cam
    scale = 0.5 if lowres else 1.0
    scene.render.resolution_x = int(width * scale)
    scene.render.resolution_y = int(height * scale)
    scene.render.resolution_percentage = 100
    scene.render.filepath = os.path.join(PREVIEW_DIR, filename)
    bpy.ops.render.render(write_still=True)


# ---------------------------------------------------------------------------
# Verification & Scene Statistics
# ---------------------------------------------------------------------------
def gather_scene_stats(villa_root):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    total_meshes = 0
    total_verts = 0
    total_tris = 0
    group_stats = {}

    def _walk(obj, depth=0):
        nonlocal total_meshes, total_verts, total_tris
        if obj.type == "MESH":
            eval_obj = obj.evaluated_get(depsgraph)
            mesh = eval_obj.to_mesh()
            mesh.calc_loop_triangles()
            tris = len(mesh.loop_triangles)
            verts = len(mesh.vertices)
            eval_obj.to_mesh_clear()
            total_meshes += 1
            total_verts += verts
            total_tris += tris
            top = obj.parent
            while top is not None and top.parent != villa_root and top != villa_root:
                top = top.parent
            gname = top.name if top is not None else obj.name
            if gname not in group_stats:
                group_stats[gname] = {"meshes": 0, "verts": 0, "tris": 0}
            group_stats[gname]["meshes"] += 1
            group_stats[gname]["verts"] += verts
            group_stats[gname]["tris"] += tris
        for child in obj.children:
            _walk(child, depth + 1)

    _walk(villa_root)

    def _tree(obj):
        return {
            "name": obj.name,
            "type": obj.type,
            "loc": [round(c, 3) for c in obj.location],
            "children": [_tree(c) for c in sorted(obj.children, key=lambda x: x.name)],
        }

    return {
        "total_meshes": total_meshes,
        "total_vertices": total_verts,
        "total_triangles": total_tris,
        "materials_count": len(bpy.data.materials),
        "images_count": len(bpy.data.images),
        "group_stats": group_stats,
        "hierarchy_top_groups": [c.name for c in villa_root.children],
    }


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    lowres = "--lowres" in argv
    skip_renders = "--skip-renders" in argv

    configure_blender_environment()
    clear_scene()

    textures = generate_pbr_textures()
    mats = create_materials(textures)

    villa_root = make_empty("KSA_Villa", None, (0.0, 0.0, 0.0))
    landscape = build_landscape_base(villa_root, mats)
    foundation = build_foundation(villa_root, mats)
    structural = build_structural_frame(villa_root, mats)
    gf_glazing = build_ground_floor_glazing(villa_root, mats)
    gf_interior = build_ground_floor_interior(villa_root, mats)
    floor_slab = build_floor_slab(villa_root, mats)
    upper_floor = build_upper_floor(villa_root, mats)
    roof_slab = build_roof_slab(villa_root, mats)

    rig = setup_studio_lighting_and_world()

    # Six Architectural Cameras (level 2-point perspective + shift_y for straight verticals)
    cam_assembled = create_camera(
        "Cam_Assembled_3Q",
        loc=(-25.2, -25.2, 5.2),
        target=(0.0, -0.2, 5.2),
        lens=52.0,
        shift_y=-0.065,
        parent=rig,
    )
    cam_hero_cinematic = create_camera(
        "Cam_Hero_Cinematic",
        loc=(-34.0, -34.0, 5.0),
        target=(0.0, -0.2, 5.0),
        lens=48.0,
        shift_y=0.085,
        parent=rig,
    )
    cam_exploded = create_camera(
        "Cam_Exploded_3Q",
        loc=(-46.5, -46.5, 5.8),
        target=(0.0, -0.2, 5.8),
        lens=48.0,
        shift_y=0.0,
        parent=rig,
    )
    cam_front = create_camera(
        "Cam_Front_Elevation",
        loc=(0.0, -30.0, 3.65),
        target=(0.0, 0.0, 3.65),
        ortho_scale=22.5,
        parent=rig,
    )
    cam_detail = create_camera(
        "Cam_Material_Detail",
        loc=(-4.6, -9.8, 4.75),
        target=(1.4, -3.85, 4.20),
        lens=50.0,
        parent=rig,
    )
    cam_interior = create_camera(
        "Cam_Interior_Living",
        loc=(-5.35, -3.55, 1.62),
        target=(1.55, 0.15, 1.62),
        lens=26.0,
        shift_y=-0.04,
        parent=rig,
    )

    bpy.context.scene.camera = cam_assembled
    configure_render_engine(lowres=lowres)

    # Save assembled .blend source outside frontend/public
    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=BLEND_PATH)

    if not skip_renders:
        # 1. Assembled 3/4 Villa (1920x1080)
        render_view(cam_assembled, "villa-assembled.webp", 1920, 1080, lowres=lowres)
        # 2. Hero Cinematic Composition with upper negative space for KSA headline (1920x1080)
        render_view(cam_hero_cinematic, "villa-hero-cinematic.webp", 1920, 1080, lowres=lowres)
        # 3. Front Elevation (1920x1080)
        render_view(cam_front, "villa-front.webp", 1920, 1080, lowres=lowres)
        # 4. Material Detail (1920x1080)
        render_view(cam_detail, "villa-material-detail.webp", 1920, 1080, lowres=lowres)
        # 5. Interior Perspective (1920x1080)
        render_view(cam_interior, "villa-interior.webp", 1920, 1080, lowres=lowres)

        # 6. Temporary Exploded Preview (non-overlapping vertical Z separation; do NOT save to .blend)
        exploded_offsets = {
            roof_slab: 9.40,
            upper_floor: 7.15,
            floor_slab: 5.65,
            structural: 4.75,
            gf_glazing: 1.05,
            gf_interior: -2.85,
            foundation: -4.05,
            landscape: -5.15,
        }
        for grp, z_off in exploded_offsets.items():
            grp.location.z = z_off
        bpy.context.view_layer.update()

        render_view(cam_exploded, "villa-exploded.webp", 1920, 1080, lowres=lowres)

        # Restore exact assembled coordinates in memory
        for grp in exploded_offsets:
            grp.location.z = 0.0
        bpy.context.view_layer.update()

    stats = gather_scene_stats(villa_root)
    print("KSA_VILLA_STATS_JSON=" + json.dumps(stats))


if __name__ == "__main__":
    main()
