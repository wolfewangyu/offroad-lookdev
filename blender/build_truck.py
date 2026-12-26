"""用脚本建一台六轮越野车，烘焙 AO，导出 GLB。

    blender -b -P blender/build_truck.py -- [--ao=2048] [--samples=48] [--preview] [--no-bake]

输出：
    assets/models/truck.glb       模型（UV0 为按米计的平铺 UV，UV1 为 AO 图集）
    assets/models/truck_ao.png    烘焙的环境遮蔽（车身含车轮与地面的遮挡，车轮单独烘焙）
    renders/blender_*.png         加 --preview 时用 Cycles 渲染的模型预览

坐标：Blender 里 X 为车长（车头 +X），Y 为车宽，Z 向上，单位米；导出后 Y 向上。
"""
import os
import sys
import time
from math import cos, pi, radians, sin

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
ARGV = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def arg(name, default):
    for a in ARGV:
        if a.startswith(f"--{name}="):
            return a.split("=", 1)[1]
    return default


AO_SIZE = int(arg("ao", 2048))
AO_SAMPLES = int(arg("samples", 48))
PREVIEW = "--preview" in ARGV
NO_BAKE = "--no-bake" in ARGV

# ---------------------------------------------------------------- 尺寸
WHEEL_R = 0.95          # 轮胎外半径
WHEEL_Z = WHEEL_R       # 轮心高度
WHEEL_Y = 1.42          # 轮心横向位置
AXLES = [2.4, -0.1, -2.2]

# ---------------------------------------------------------------- 材质（three.js 里按名字替换）
MAT_DEFS = {
    "paint_white": dict(color="#E4DFD2", rough=0.42),
    "paint_red": dict(color="#7E1A17", rough=0.40),
    "paint_orange": dict(color="#D9821F", rough=0.36),
    "paint_yellow": dict(color="#E2B62E", rough=0.40),
    "chassis_red": dict(color="#B3261C", rough=0.45),
    "rubber": dict(color="#141516", rough=0.86),
    "glass": dict(color="#1F6F72", rough=0.06, metallic=0.85),
    "metal_dark": dict(color="#1B1D20", rough=0.5, metallic=0.8),
    "chrome": dict(color="#D8D8D8", rough=0.14, metallic=1.0),
    "light": dict(color="#FFF1D0", rough=0.3, emit="#FFE2A8", emit_strength=6.0),
    "plastic_black": dict(color="#0C0C0D", rough=0.6),
}


def srgb(hexstr):
    h = hexstr.lstrip("#")
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple((x / 12.92) if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c)


def get_mat(name):
    m = bpy.data.materials.get(name)
    if m:
        return m
    d = MAT_DEFS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*srgb(d["color"]), 1)
    bsdf.inputs["Roughness"].default_value = d.get("rough", 0.5)
    bsdf.inputs["Metallic"].default_value = d.get("metallic", 0.0)
    if "emit" in d:
        bsdf.inputs["Emission Color"].default_value = (*srgb(d["emit"]), 1)
        bsdf.inputs["Emission Strength"].default_value = d.get("emit_strength", 1.0)
    return m


# ---------------------------------------------------------------- 场景
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
PARTS = []   # (对象, 分组)：body 静态车身，wheel 车轮


def make_obj(name, bm, mat, bevel=0.0, segs=2, bucket="body", angle=40, bevel_angle=30):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    scene.collection.objects.link(ob)
    me.materials.append(get_mat(mat))
    ob["bevel"] = bevel
    ob["segs"] = segs
    ob["angle"] = angle
    ob["bevel_angle"] = bevel_angle
    PARTS.append((ob, bucket))
    return ob


# ---------------------------------------------------------------- 几何小工具
def add_box_m(bm, size, M, taper=1.0):
    ret = bmesh.ops.create_cube(bm, size=1.0)
    verts = ret["verts"]
    bmesh.ops.scale(bm, vec=size, verts=verts)
    if taper != 1.0:
        for v in verts:
            if v.co.z > 0:
                v.co.x *= taper
                v.co.y *= taper
    bmesh.ops.transform(bm, matrix=M, verts=verts)


def box(name, size, loc, mat, rot=None, **kw):
    bm = bmesh.new()
    add_box_m(bm, size, Matrix.Identity(4))
    if rot is not None:
        bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=rot, verts=bm.verts)
    bmesh.ops.translate(bm, vec=loc, verts=bm.verts)
    return make_obj(name, bm, mat, **kw)


def add_cyl(bm, r, depth, loc, axis="Z", segs=24, r2=None):
    ret = bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs,
                                radius1=r, radius2=r if r2 is None else r2, depth=depth)
    verts = ret["verts"]
    if axis == "Y":
        bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=Matrix.Rotation(radians(90), 3, "X"), verts=verts)
    elif axis == "X":
        bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=Matrix.Rotation(radians(90), 3, "Y"), verts=verts)
    bmesh.ops.translate(bm, vec=loc, verts=verts)


def cyl(name, r, depth, loc, axis, mat, segs=24, **kw):
    bm = bmesh.new()
    add_cyl(bm, r, depth, loc, axis, segs)
    return make_obj(name, bm, mat, **kw)


def add_lathe(bm, profile, segs=48, axis="Y", close=False):
    """把 (半径, 轴向位置) 的截面绕轴旋转成面。close=True 时截面首尾相接成实体。"""
    rings = []
    for (r, h) in profile:
        ring = []
        for i in range(segs):
            a = 2 * pi * i / segs
            if axis == "Y":
                co = (r * cos(a), h, r * sin(a))
            elif axis == "Z":
                co = (r * cos(a), r * sin(a), h)
            else:
                co = (h, r * cos(a), r * sin(a))
            ring.append(bm.verts.new(co))
        rings.append(ring)
    pairs = list(zip(rings[:-1], rings[1:]))
    if close:
        pairs.append((rings[-1], rings[0]))
    for a, b in pairs:
        for i in range(segs):
            i2 = (i + 1) % segs
            bm.faces.new((a[i], a[i2], b[i2], b[i]))
    return rings


def add_arc(bm, r0, r1, y0, y1, a0, a1, n, center):
    """绕车轮轴的一段弧形板（挡泥板）：角度从 +X 方向起算，90° 为正上方。"""
    rings = []
    for k in range(n + 1):
        a = radians(a0 + (a1 - a0) * k / n)
        c, s = cos(a), sin(a)
        cx, cz = center[0], center[2]
        rings.append([
            bm.verts.new((cx + r0 * c, y0, cz + r0 * s)),
            bm.verts.new((cx + r1 * c, y0, cz + r1 * s)),
            bm.verts.new((cx + r1 * c, y1, cz + r1 * s)),
            bm.verts.new((cx + r0 * c, y1, cz + r0 * s)),
        ])
    for k in range(n):
        a, b = rings[k], rings[k + 1]
        for i in range(4):
            i2 = (i + 1) % 4
            bm.faces.new((a[i], a[i2], b[i2], b[i]))
    bm.faces.new(rings[0])
    bm.faces.new(rings[-1][::-1])


def fillet(pts, r, closed=False, n=5):
    pts = [Vector(p) for p in pts]
    out = []
    idx = range(len(pts)) if closed else range(1, len(pts) - 1)
    if not closed:
        out.append(pts[0])
    for i in idx:
        p0, p1, p2 = pts[i - 1], pts[i], pts[(i + 1) % len(pts)]
        d0, d1 = p0 - p1, p2 - p1
        rr = min(r, d0.length * 0.45, d1.length * 0.45)
        a, b = p1 + d0.normalized() * rr, p1 + d1.normalized() * rr
        for k in range(n + 1):
            t = k / n
            out.append((1 - t) ** 2 * a + 2 * (1 - t) * t * p1 + t * t * b)
    if not closed:
        out.append(pts[-1])
    return out


def tube(name, pts, radius, mat, closed=False, fillet_r=0.0, res=3, **kw):
    """沿折线生成圆管；fillet_r>0 时把拐角倒圆。"""
    if fillet_r > 0:
        pts = fillet(pts, fillet_r, closed)
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"
    sp = cu.splines.new("POLY")
    sp.points.add(len(pts) - 1)
    for p, co in zip(sp.points, pts):
        p.co = (co[0], co[1], co[2], 1.0)
    sp.use_cyclic_u = closed
    cu.bevel_depth = radius
    cu.bevel_resolution = res
    cu.use_fill_caps = True
    tmp = bpy.data.objects.new(name + "_cu", cu)
    scene.collection.objects.link(tmp)
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(tmp.evaluated_get(dg))
    bpy.data.objects.remove(tmp)
    bpy.data.curves.remove(cu)
    bm = bmesh.new()
    bm.from_mesh(me)
    bpy.data.meshes.remove(me)
    kw.setdefault("angle", 60)
    return make_obj(name, bm, mat, **kw)


def beam(name, p0, p1, w, h, mat, **kw):
    p0, p1 = Vector(p0), Vector(p1)
    d = p1 - p0
    q = Vector((0, 1, 0)).rotation_difference(d.normalized())
    M = Matrix.Translation((p0 + p1) / 2) @ q.to_matrix().to_4x4()
    bm = bmesh.new()
    add_box_m(bm, (w, d.length, h), M)
    return make_obj(name, bm, mat, **kw)


def rod(name, p0, p1, r, mat, segs=16, **kw):
    p0, p1 = Vector(p0), Vector(p1)
    d = p1 - p0
    q = Vector((0, 0, 1)).rotation_difference(d.normalized())
    M = Matrix.Translation((p0 + p1) / 2) @ q.to_matrix().to_4x4()
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r, radius2=r,
                          depth=d.length, matrix=M)
    return make_obj(name, bm, mat, **kw)


def helix(p0, p1, radius, turns, n_per_turn=14):
    p0, p1 = Vector(p0), Vector(p1)
    axis = p1 - p0
    z = axis.normalized()
    x = z.orthogonal().normalized()
    y = z.cross(x)
    n = int(turns * n_per_turn)
    return [p0 + z * (axis.length * i / n)
            + (x * cos(2 * pi * turns * i / n) + y * sin(2 * pi * turns * i / n)) * radius
            for i in range(n + 1)]


def text(name, body, size, loc, mat, depth=0.004):
    """朝 +X 方向（车头）的立体字。"""
    cu = bpy.data.curves.new(name, "FONT")
    cu.body = body
    cu.size = size
    cu.extrude = depth
    cu.align_x = "CENTER"
    cu.align_y = "CENTER"
    tmp = bpy.data.objects.new(name + "_cu", cu)
    scene.collection.objects.link(tmp)
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(tmp.evaluated_get(dg))
    bpy.data.objects.remove(tmp)
    bpy.data.curves.remove(cu)
    me.transform(Matrix(((0, 0, 1, loc[0]), (1, 0, 0, loc[1]), (0, 1, 0, loc[2]), (0, 0, 0, 1))))
    bm = bmesh.new()
    bm.from_mesh(me)
    bpy.data.meshes.remove(me)
    return make_obj(name, bm, mat, angle=30)


# ---------------------------------------------------------------- 车轮（局部坐标，轴向 Y，外侧 +Y）
def build_wheel():
    # 轮胎：胎体截面旋转 + 两排人字形花纹块 + 胎肩块
    bm = bmesh.new()
    prof = [(0.50, -0.27), (0.56, -0.33), (0.64, -0.362), (0.655, -0.376), (0.69, -0.378), (0.705, -0.366),
            (0.80, -0.355), (0.85, -0.32), (0.865, -0.26), (0.865, 0.26), (0.85, 0.32), (0.80, 0.355),
            (0.705, 0.366), (0.69, 0.378), (0.655, 0.376), (0.64, 0.362), (0.56, 0.33), (0.50, 0.27)]
    add_lathe(bm, prof, segs=72, axis="Y", close=True)
    n_lug = 14
    for yoff, psi, phase in ((0.155, 20, 0.0), (-0.155, -20, 0.5)):
        for i in range(n_lug):
            M = (Matrix.Rotation(2 * pi * (i + phase) / n_lug, 4, "Y")
                 @ Matrix.Translation((0, yoff, 0.865 - 0.015 + 0.05))
                 @ Matrix.Rotation(radians(psi), 4, "Z"))
            add_box_m(bm, (0.15, 0.36, 0.10), M, taper=0.8)
    for side, phase in ((1, 0.25), (-1, 0.75)):
        for i in range(n_lug):
            M = (Matrix.Rotation(2 * pi * (i + phase) / n_lug, 4, "Y")
                 @ Matrix.Translation((0, side * 0.335, 0.83))
                 @ Matrix.Rotation(radians(side * 12), 4, "Z"))
            add_box_m(bm, (0.15, 0.13, 0.11), M, taper=0.8)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    make_obj("tire", bm, "rubber", bevel=0.012, segs=1, bucket="wheel", angle=50, bevel_angle=50)

    # 轮辋：外侧法兰 + 深碟壁（闭合截面），内侧法兰
    bm = bmesh.new()
    add_lathe(bm, [(0.60, 0.30), (0.60, 0.35), (0.575, 0.365), (0.52, 0.36), (0.48, 0.32), (0.46, 0.24),
                   (0.455, 0.10), (0.455, 0.06), (0.50, 0.06), (0.52, 0.24), (0.54, 0.30)],
              segs=64, axis="Y", close=True)
    add_lathe(bm, [(0.47, -0.22), (0.47, -0.26), (0.50, -0.31), (0.545, -0.325), (0.575, -0.31),
                   (0.60, -0.35), (0.60, -0.30), (0.52, -0.28), (0.50, -0.22)],
              segs=64, axis="Y", close=True)
    add_cyl(bm, 0.17, 0.18, (0, 0.17, 0), "Y", 32)       # 轮毂
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    make_obj("rim", bm, "paint_orange", bevel=0.008, segs=1, bucket="wheel", angle=40)

    # 带孔的轮盘：二维曲线填充（内圈自动成为孔），再挤出厚度
    cu = bpy.data.curves.new("disc", "CURVE")
    cu.dimensions = "2D"
    cu.fill_mode = "BOTH"
    cu.extrude = 0.02

    def circle(cx, cy, r, n):
        sp = cu.splines.new("POLY")
        sp.points.add(n - 1)
        for i, p in enumerate(sp.points):
            a = 2 * pi * i / n
            p.co = (cx + r * cos(a), cy + r * sin(a), 0, 1)
        sp.use_cyclic_u = True

    circle(0, 0, 0.458, 64)
    for i in range(8):
        a = 2 * pi * (i + 0.5) / 8
        circle(0.345 * cos(a), 0.345 * sin(a), 0.052, 20)
    tmp = bpy.data.objects.new("disc_cu", cu)
    scene.collection.objects.link(tmp)
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(tmp.evaluated_get(dg))
    bpy.data.objects.remove(tmp)
    bpy.data.curves.remove(cu)
    me.transform(Matrix.Translation((0, 0.10, 0)) @ Matrix.Rotation(radians(90), 4, "X"))
    bm = bmesh.new()
    bm.from_mesh(me)
    bpy.data.meshes.remove(me)
    make_obj("rim_disc", bm, "paint_orange", bucket="wheel", angle=40)

    # 制动鼓（透过轮盘孔能看到）与轮毂盖
    bm = bmesh.new()
    add_cyl(bm, 0.47, 0.26, (0, -0.11, 0), "Y", 48)
    add_cyl(bm, 0.11, 0.06, (0, 0.285, 0), "Y", 24)
    make_obj("rim_dark", bm, "metal_dark", bevel=0.006, segs=1, bucket="wheel", angle=40)

    # 螺栓
    bm = bmesh.new()
    for i in range(10):
        a = 2 * pi * i / 10
        add_cyl(bm, 0.024, 0.03, (0.25 * cos(a), 0.135, 0.25 * sin(a)), "Y", 8)
    for i in range(20):
        a = 2 * pi * (i + 0.5) / 20
        add_cyl(bm, 0.016, 0.026, (0.425 * cos(a), 0.133, 0.425 * sin(a)), "Y", 6)
    make_obj("rim_bolts", bm, "chrome", bucket="wheel", angle=40)


# ---------------------------------------------------------------- 车身
def build_body():
    S = (1, -1)

    # ---- 底盘
    for s in S:
        box("rail", (6.3, 0.14, 0.28), (-0.2, s * 0.48, 1.30), "chassis_red", bevel=0.025)
    for x in (2.6, 1.2, -0.1, -1.3, -3.0):
        box("xmember", (0.12, 0.82, 0.2), (x, 0, 1.30), "chassis_red", bevel=0.02)
    box("subframe", (6.0, 1.24, 0.54), (-0.2, 0, 1.72), "metal_dark", bevel=0.03)
    box("skid", (0.6, 1.5, 0.06), (2.95, 0, 1.40), "metal_dark", bevel=0.015,
        rot=Matrix.Rotation(radians(-28), 3, "Y"))

    # ---- 前保险杠
    tube("bumper", [(3.22, -1.55, 1.52), (3.22, 1.55, 1.52)], 0.06, "paint_yellow")
    tube("bumper_low", [(3.22, -1.2, 1.28), (3.22, 1.2, 1.28)], 0.045, "paint_yellow")
    for s in S:
        box("bumper_mnt", (0.4, 0.12, 0.3), (3.02, s * 0.48, 1.42), "chassis_red", bevel=0.02)
        tube("bumper_end", [(3.22, s * 1.2, 1.28), (3.22, s * 1.55, 1.52)], 0.045, "paint_yellow")
        cyl("lamp_housing", 0.12, 0.1, (3.29, s * 0.62, 1.52), "X", "chassis_red", bevel=0.012)
        cyl("lamp_lens", 0.09, 0.02, (3.345, s * 0.62, 1.52), "X", "light")
    box("plate", (0.02, 0.46, 0.18), (3.285, 0, 1.40), "paint_white", bevel=0.004)
    text("plate_text", "300", 0.15, (3.297, 0, 1.40), "metal_dark")
    rod("winch", (3.3, -0.28, 1.20), (3.3, 0.28, 1.20), 0.075, "metal_dark", segs=20)
    box("winch_hook", (0.08, 0.1, 0.16), (3.36, 0, 1.13), "chassis_red", bevel=0.02)

    # ---- 车桥与悬挂
    for ax in AXLES:
        rod("axle", (ax, -1.2, WHEEL_Z), (ax, 1.2, WHEEL_Z), 0.10, "metal_dark", segs=20)
        bm = bmesh.new()
        bmesh.ops.create_uvsphere(bm, u_segments=24, v_segments=12, radius=0.27,
                                  matrix=Matrix.Translation((ax, 0.12, WHEEL_Z)))
        make_obj("diff", bm, "metal_dark", angle=60)
        for s in S:
            bot, top = Vector((ax, s * 0.93, 1.03)), Vector((ax, s * 0.70, 1.47))
            box("outrigger", (0.34, 0.36, 0.08), (ax, s * 0.70, 1.50), "chassis_red", bevel=0.015)
            rod("damper_body", bot, bot.lerp(top, 0.55), 0.055, "chassis_red")
            rod("damper_rod", bot.lerp(top, 0.55), top, 0.028, "chrome")
            tube("spring", helix(bot.lerp(top, 0.12), bot.lerp(top, 0.92), 0.095, 5), 0.02, "chassis_red", res=2)
            beam("arm", (ax, s * 0.55, 1.18), (ax, s * 1.0, 0.97), 0.2, 0.07, "chassis_red", bevel=0.012)

    # ---- 前中轮之间的油箱与踏板
    for s in S:
        box("tank", (0.5, 0.62, 0.46), (1.15, s * 1.38, 1.36), "chassis_red", bevel=0.06)
        box("tank_strap", (0.52, 0.64, 0.04), (1.15, s * 1.38, 1.36), "metal_dark", bevel=0.01)
        box("step", (0.5, 0.24, 0.04), (1.15, s * 1.80, 1.08), "metal_dark", bevel=0.01)
        beam("step_arm", (1.15, s * 1.5, 1.14), (1.15, s * 1.8, 1.08), 0.08, 0.04, "metal_dark", bevel=0)

    # ---- 挡泥板：弧形顶板 + 外侧裙板 + 黄色饰条
    for ax, (a0, a1) in {2.4: (30, 168), -0.1: (38, 165), -2.2: (22, 150)}.items():
        for s in S:
            ya, yb = sorted((s * 1.04, s * 1.83))
            bm = bmesh.new()
            add_arc(bm, 1.065, 1.10, ya, yb, a0, a1, 30, (ax, 0, WHEEL_Z))
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            make_obj("fender", bm, "paint_white", bevel=0.01, segs=1)
            ya, yb = sorted((s * 1.825, s * 1.862))
            bm = bmesh.new()
            add_arc(bm, 1.0, 1.10, ya, yb, a0, a1, 30, (ax, 0, WHEEL_Z))
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            make_obj("fender_skirt", bm, "paint_white", bevel=0.008, segs=1)
            ya, yb = sorted((s * 1.86, s * 1.876))
            bm = bmesh.new()
            add_arc(bm, 1.02, 1.07, ya, yb, a0 + 1, a1 - 1, 30, (ax, 0, WHEEL_Z))
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            make_obj("fender_stripe", bm, "paint_yellow", bevel=0.004, segs=1)

    # ---- 后部箱体
    box("body", (4.2, 2.4, 1.3), (-1.2, 0, 2.65), "paint_white", bevel=0.04)
    rivets = bmesh.new()
    for s in S:
        box("band", (4.1, 0.03, 0.40), (-1.2, s * 1.21, 2.27), "paint_red", bevel=0.01)
        for px in (-2.62, -1.2, 0.22):
            box("panel", (1.34, 0.03, 0.72), (px, s * 1.21, 2.90), "paint_white", bevel=0.012)
            for k in range(7):
                for z in (2.58, 3.22):
                    add_cyl(rivets, 0.014, 0.016, (px - 0.6 + k * 0.2, s * 1.228, z), "Y", 8)
        box("accent", (0.8, 0.03, 0.46), (-1.2, s * 1.235, 2.92), "paint_red", bevel=0.01)
        box("vent", (0.5, 0.03, 0.36), (0.22, s * 1.235, 2.98), "metal_dark", bevel=0.008)
        for k in range(5):
            box("vent_slat", (0.46, 0.02, 0.022), (0.22, s * 1.255, 2.84 + k * 0.07), "paint_white")
    make_obj("rivets", rivets, "metal_dark", angle=40)
    box("rear_door", (0.03, 1.5, 1.0), (-3.315, 0, 2.72), "paint_white", bevel=0.012)
    box("rear_band", (0.03, 1.5, 0.2), (-3.335, 0, 2.3), "paint_red", bevel=0.008)
    for s in S:
        tube("rear_handle", [(-3.33, s * 0.2, 2.5), (-3.39, s * 0.2, 2.5), (-3.39, s * 0.2, 2.9),
                             (-3.33, s * 0.2, 2.9)], 0.018, "metal_dark", fillet_r=0.03)
        box("tail_light", (0.03, 0.22, 0.1), (-3.32, s * 0.95, 2.12), "paint_red", bevel=0.008)
    tube("rear_bumper", [(-3.45, -1.3, 1.62), (-3.45, 1.3, 1.62)], 0.05, "paint_yellow")
    for s in S:
        beam("rear_bumper_mnt", (-3.35, s * 0.48, 1.40), (-3.45, s * 0.48, 1.62), 0.1, 0.1, "chassis_red", bevel=0.01)

    # ---- 车顶：护栏、瞭望舱、天线、空调
    tube("roof_rail", [(-3.2, -1.1, 3.44), (0.8, -1.1, 3.44), (0.8, 1.1, 3.44), (-3.2, 1.1, 3.44)],
         0.022, "metal_dark", closed=True, fillet_r=0.12)
    for x in (-3.2, -2.0, -0.7, 0.8):
        for s in S:
            tube("rail_post", [(x, s * 1.1, 3.3), (x, s * 1.1, 3.44)], 0.018, "metal_dark")
    for y in (-0.4, 0.4):
        for x in (-3.2, 0.8):
            tube("rail_post", [(x, y, 3.3), (x, y, 3.44)], 0.018, "metal_dark")
    box("cupola", (1.1, 1.1, 0.55), (-0.95, 0, 3.575), "paint_orange", bevel=0.04)
    box("cupola_roof", (1.24, 1.24, 0.05), (-0.95, 0, 3.875), "paint_white", bevel=0.015)
    box("cupola_glass_f", (0.02, 0.86, 0.28), (-0.395, 0, 3.63), "glass")
    for s in S:
        box("cupola_glass_s", (0.8, 0.02, 0.28), (-0.95, s * 0.555, 3.63), "glass")
    cyl("beacon", 0.06, 0.1, (-0.6, 0.3, 3.95), "Z", "light")
    rod("antenna1", (-1.35, 0.4, 3.9), (-1.35, 0.4, 5.1), 0.012, "metal_dark", segs=8)
    box("ac", (0.9, 0.8, 0.22), (0.2, 0, 3.41), "paint_white", bevel=0.03)
    cyl("ac_fan", 0.26, 0.02, (0.2, 0, 3.525), "Z", "metal_dark")
    for y in (-0.72, -0.92):
        rod("stack", (1.0, y, 2.0), (1.0, y, 3.8), 0.06, "chrome", segs=20)
        rod("stack_shield", (1.0, y, 2.5), (1.0, y, 3.4), 0.085, "metal_dark", segs=20)
    # 左侧爬梯
    for x in (0.5, 0.8):
        tube("ladder_rail", [(x, 1.27, 2.1), (x, 1.27, 3.42)], 0.02, "metal_dark")
    for k in range(5):
        tube("ladder_rung", [(0.5, 1.27, 2.25 + k * 0.28), (0.8, 1.27, 2.25 + k * 0.28)], 0.016, "metal_dark")

    # ---- 驾驶室
    box("cab", (1.7, 2.1, 1.3), (1.95, 0, 2.65), "paint_white", bevel=0.05)
    for s in S:
        box("windshield", (0.02, 0.9, 0.6), (2.812, s * 0.5, 2.92), "glass")
        box("ws_pillar_side", (0.04, 0.06, 0.62), (2.81, s * 0.99, 2.92), "metal_dark", bevel=0.01)
        box("door", (1.05, 0.03, 1.12), (2.1, s * 1.06, 2.62), "paint_white", bevel=0.012)
        box("door_window", (0.8, 0.02, 0.5), (2.15, s * 1.08, 2.95), "glass")
        box("door_handle", (0.16, 0.03, 0.04), (1.72, s * 1.085, 2.55), "metal_dark", bevel=0.008)
        tube("mirror_arm", [(2.7, s * 1.05, 3.0), (2.78, s * 1.28, 3.0)], 0.015, "metal_dark")
        box("mirror", (0.04, 0.16, 0.32), (2.79, s * 1.30, 2.92), "plastic_black", bevel=0.012)
    box("ws_frame_top", (0.04, 2.0, 0.06), (2.81, 0, 3.25), "metal_dark", bevel=0.01)
    box("ws_frame_bottom", (0.04, 2.0, 0.06), (2.81, 0, 2.59), "metal_dark", bevel=0.01)
    box("ws_pillar", (0.04, 0.07, 0.62), (2.81, 0, 2.92), "metal_dark", bevel=0.01)
    box("grille", (0.03, 1.7, 0.44), (2.81, 0, 2.29), "metal_dark", bevel=0.008)
    for k in range(11):
        box("grille_slat", (0.03, 0.035, 0.38), (2.83, -0.75 + k * 0.15, 2.29), "plastic_black")
    box("cab_roof", (1.6, 2.0, 0.05), (1.95, 0, 3.325), "paint_white", bevel=0.015)
    box("lightbar", (0.06, 1.7, 0.05), (2.62, 0, 3.375), "metal_dark", bevel=0.01)
    for y in (-0.66, -0.22, 0.22, 0.66):
        cyl("roof_lamp_housing", 0.095, 0.11, (2.66, y, 3.47), "X", "metal_dark", bevel=0.012)
        cyl("roof_lamp_lens", 0.075, 0.02, (2.72, y, 3.47), "X", "light")
    rod("antenna2", (1.3, -0.8, 3.35), (1.3, -0.8, 4.7), 0.012, "metal_dark", segs=8)


# ---------------------------------------------------------------- 收尾：倒角、法线、UV
def apply_mods(ob):
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    me.name = old.name
    bpy.data.meshes.remove(old)


def finish(ob):
    if ob["bevel"] > 0:
        m = ob.modifiers.new("bevel", "BEVEL")
        m.width = ob["bevel"]
        m.segments = int(ob["segs"])
        m.limit_method = "ANGLE"
        m.angle_limit = radians(ob["bevel_angle"])
        apply_mods(ob)
    me = ob.data
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    me.set_sharp_from_angle(angle=radians(ob["angle"]))
    m = ob.modifiers.new("wn", "WEIGHTED_NORMAL")
    m.keep_sharp = True
    m.weight = 50
    m.mode = "FACE_AREA"
    apply_mods(ob)


def mesh_arrays(me):
    nv, nl, npoly = len(me.vertices), len(me.loops), len(me.polygons)
    co = np.empty(nv * 3, np.float32)
    me.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3)
    li = np.empty(nl, np.int32)
    me.loops.foreach_get("vertex_index", li)
    pn = np.empty(npoly * 3, np.float32)
    me.polygons.foreach_get("normal", pn)
    pn = pn.reshape(-1, 3)
    lt = np.empty(npoly, np.int32)
    me.polygons.foreach_get("loop_total", lt)
    ls = np.empty(npoly, np.int32)
    me.polygons.foreach_get("loop_start", ls)
    loop_poly = np.empty(nl, np.int32)
    for p in range(npoly):
        loop_poly[ls[p]:ls[p] + lt[p]] = p
    return co, li, pn, loop_poly, ls


def set_uv(me, layer, uvs):
    uv = me.uv_layers.get(layer) or me.uv_layers.new(name=layer)
    uv.data.foreach_set("uv", uvs.astype(np.float32).ravel())


def box_uv(me):
    """按面法线主轴做盒式投影，1 个 UV 单位 = 1 米，用于平铺贴图。"""
    co, li, pn, loop_poly, _ = mesh_arrays(me)
    p = co[li]
    n = pn[loop_poly]
    ax = np.argmax(np.abs(n), axis=1)
    u = np.where(ax == 0, p[:, 1], p[:, 0])
    v = np.where(ax == 2, p[:, 1], p[:, 2])
    set_uv(me, "UVMap", np.stack([u, v], axis=1))


def wheel_uv(me):
    """胎面沿圆周展开，侧壁按平面投影，避免花纹贴图在圆周上拉伸。"""
    co, li, pn, loop_poly, ls = mesh_arrays(me)
    p = co[li]
    n = pn[loop_poly]
    rl = np.maximum(np.hypot(p[:, 0], p[:, 2]), 1e-6)
    radial = np.abs(n[:, 0] * p[:, 0] + n[:, 2] * p[:, 2]) / rl
    ang = np.arctan2(p[:, 2], p[:, 0])
    a0 = ang[ls][loop_poly]
    d = (ang - a0 + pi) % (2 * pi) - pi
    cyl = radial > 0.6
    u = np.where(cyl, (a0 + d) * 0.9, p[:, 0])
    v = np.where(cyl, p[:, 1], p[:, 2])
    set_uv(me, "UVMap", np.stack([u, v], axis=1))


def join(objs, name):
    if len(objs) > 1:
        with bpy.context.temp_override(active_object=objs[0], object=objs[0],
                                       selected_objects=objs, selected_editable_objects=objs):
            bpy.ops.object.join()
    objs[0].name = name
    objs[0].data.name = name
    return objs[0]


# ---------------------------------------------------------------- 组装
t0 = time.time()
build_wheel()
build_body()
print(f"[truck] 零件 {len(PARTS)} 个，用时 {time.time() - t0:.1f}s")

for ob, bucket in PARTS:
    finish(ob)
print(f"[truck] 倒角与法线完成，用时 {time.time() - t0:.1f}s")

# 车轮：局部坐标算 UV，再摆到六个位置
wheel_parts = [ob for ob, b in PARTS if b == "wheel"]
for ob in wheel_parts:
    wheel_uv(ob.data)
tire = join([o for o in wheel_parts if o.name == "tire"], "tire")
rim = join([o for o in wheel_parts if o.name != "tire"], "rim")
wheel_src = [tire, rim]

truck = bpy.data.objects.new("truck", None)
scene.collection.objects.link(truck)
wheels = []
i = 0
for ax in AXLES:
    for s in (1, -1):
        e = bpy.data.objects.new(f"wheel_{i}", None)
        scene.collection.objects.link(e)
        e.parent = truck
        e.location = (ax, s * WHEEL_Y, WHEEL_Z)
        if s < 0:
            e.rotation_euler = (0, 0, pi)
        for src in wheel_src:
            c = src.copy()
            c.data = src.data.copy()
            c.name = f"{src.name}_{i}"
            scene.collection.objects.link(c)
            c.parent = e
            wheels.append(c)
        i += 1
for src in wheel_src:
    bpy.data.objects.remove(src)

# 车身：按材质合并，减少绘制调用
groups = {}
for ob, b in PARTS:
    if b == "body":
        groups.setdefault(ob.data.materials[0].name, []).append(ob)
body = []
for mat, objs in groups.items():
    for ob in objs:
        box_uv(ob.data)
    body.append(join(objs, f"body_{mat}"))
for ob in body:
    ob.parent = truck

mesh_objs = body + wheels
tris = sum(sum(len(p.vertices) - 2 for p in ob.data.polygons) for ob in mesh_objs)
print(f"[truck] 合并后 {len(mesh_objs)} 个网格，{tris} 个三角面，用时 {time.time() - t0:.1f}s")

# ---------------------------------------------------------------- AO 图集与烘焙
world = bpy.data.worlds.new("World")
scene.world = world
world.light_settings.distance = 1.2

# 六个车轮的遮蔽相同（单独烘焙、不受车身影响），所以只展开 wheel_0，其余车轮复用它的 UV
wheel0 = [o for o in wheels if o.name.endswith("_0")]
for ob in mesh_objs:
    me = ob.data
    me.uv_layers.new(name="UVAO")
    me.uv_layers.active = me.uv_layers["UVAO"]
bpy.ops.object.select_all(action="DESELECT")
for ob in body + wheel0:
    ob.select_set(True)
bpy.context.view_layer.objects.active = body[0]
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.uv.smart_project(angle_limit=radians(66), margin_method="FRACTION", island_margin=0.0012,
                         area_weight=0.0, correct_aspect=True, scale_to_bounds=False)
bpy.ops.object.mode_set(mode="OBJECT")
for ob in wheels:
    if ob in wheel0:
        continue
    base = next(o for o in wheel0 if o.name == ob.name[:-2] + "_0")
    uv = np.empty(len(base.data.loops) * 2, np.float32)
    base.data.uv_layers["UVAO"].data.foreach_get("uv", uv)
    ob.data.uv_layers["UVAO"].data.foreach_set("uv", uv)
print(f"[truck] AO 图集展开完成，用时 {time.time() - t0:.1f}s")

bm = bmesh.new()
bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=40)
ground_me = bpy.data.meshes.new("ground")
bm.to_mesh(ground_me)
bm.free()
ground = bpy.data.objects.new("ground", ground_me)
scene.collection.objects.link(ground)
ground_me.materials.append(get_mat("metal_dark"))

if not NO_BAKE:
    img = bpy.data.images.new("truck_ao", AO_SIZE, AO_SIZE, alpha=False)
    img.colorspace_settings.name = "Non-Color"
    img.generated_color = (1, 1, 1, 1)
    for m in bpy.data.materials:
        if not m.use_nodes:
            continue
        node = m.node_tree.nodes.new("ShaderNodeTexImage")
        node.image = img
        node.name = "BAKE"
        for n in m.node_tree.nodes:
            n.select = False
        node.select = True
        m.node_tree.nodes.active = node
    for ob in mesh_objs:
        ob.data.uv_layers["UVAO"].active_render = True
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = AO_SAMPLES
    scene.render.bake.use_clear = False
    scene.render.bake.use_selected_to_active = False
    scene.render.bake.margin = 3
    scene.render.bake.target = "IMAGE_TEXTURES"

    def bake(objs):
        bpy.ops.object.select_all(action="DESELECT")
        for o in objs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]
        bpy.ops.object.bake(type="AO")
        print(f"[truck] 烘焙 {len(objs)} 个网格，用时 {time.time() - t0:.1f}s")

    bake(body)                      # 车身：连同车轮和地面一起遮挡
    for o in body + [ground]:
        o.hide_render = True
    bake(wheel0)                    # 车轮：单独烘焙，这样车轮转动时遮蔽不会跟着转
    for o in body + [ground]:
        o.hide_render = False
    for ob in mesh_objs:
        ob.data.uv_layers["UVMap"].active_render = True
    os.makedirs(os.path.join(ROOT, "assets", "models"), exist_ok=True)
    img.filepath_raw = os.path.join(ROOT, "assets", "models", "truck_ao.png")
    img.file_format = "PNG"
    img.save()
    print(f"[truck] AO 已保存 {AO_SIZE}x{AO_SIZE}，用时 {time.time() - t0:.1f}s")

# ---------------------------------------------------------------- 导出
bpy.data.objects.remove(ground)
bpy.ops.object.select_all(action="DESELECT")
for ob in [truck] + [o for o in scene.objects if o.parent is not None]:
    ob.select_set(True)
bpy.context.view_layer.objects.active = truck
out = os.path.join(ROOT, "assets", "models", "truck.glb")
os.makedirs(os.path.dirname(out), exist_ok=True)
bpy.ops.export_scene.gltf(filepath=out, export_format="GLB", use_selection=True, export_yup=True,
                          export_apply=False, export_texcoords=True, export_normals=True,
                          export_materials="EXPORT", export_animations=False, export_cameras=False,
                          export_lights=False)
print(f"[truck] 导出 {out}，{os.path.getsize(out) / 1e6:.2f} MB，用时 {time.time() - t0:.1f}s")

# ---------------------------------------------------------------- 预览渲染（Cycles）
if PREVIEW:
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 40
    scene.cycles.use_denoising = True
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    world.use_nodes = True
    nt = world.node_tree
    bg = nt.nodes["Background"]
    env = nt.nodes.new("ShaderNodeTexEnvironment")
    env.image = bpy.data.images.load(os.path.join(ROOT, "assets", "hdri",
                                                  "kloofendal_48d_partly_cloudy_puresky_2k.hdr"))
    nt.links.new(env.outputs["Color"], bg.inputs["Color"])
    bg.inputs["Strength"].default_value = 1.0
    sun = bpy.data.lights.new("sun", "SUN")
    sun.energy = 2.5
    sun.angle = radians(4)
    so = bpy.data.objects.new("sun", sun)
    scene.collection.objects.link(so)
    so.rotation_euler = (radians(58), 0, radians(-125))
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=60)
    gme = bpy.data.meshes.new("preview_ground")
    bm.to_mesh(gme)
    bm.free()
    g = bpy.data.objects.new("preview_ground", gme)
    scene.collection.objects.link(g)
    gm = bpy.data.materials.new("preview_ground")
    gm.use_nodes = True
    gm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.12, 0.11, 0.10, 1)
    gm.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.9
    gme.materials.append(gm)
    cam = bpy.data.cameras.new("cam")
    cam.lens = 30
    co = bpy.data.objects.new("cam", cam)
    scene.collection.objects.link(co)
    scene.camera = co
    views = {
        "front_left": ((9.2, 6.4, 1.5), (0.2, 0, 2.0)),
        "side": ((0.0, 11.5, 2.2), (0, 0, 2.0)),
        "rear_right": ((-9.0, -6.0, 2.6), (0, 0, 2.0)),
        "wheel_close": ((4.6, 4.2, 1.1), (2.2, 1.4, 1.1)),
    }
    os.makedirs(os.path.join(ROOT, "renders"), exist_ok=True)
    for name, (pos, tgt) in views.items():
        co.location = pos
        co.rotation_euler = (Vector(tgt) - Vector(pos)).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = os.path.join(ROOT, "renders", f"blender_{name}.png")
        bpy.ops.render.render(write_still=True)
        print(f"[truck] 预览 {name}，用时 {time.time() - t0:.1f}s")
