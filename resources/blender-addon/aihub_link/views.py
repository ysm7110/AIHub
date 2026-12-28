# SPDX-License-Identifier: GPL-3.0-or-later
"""The only things AI Hub can ask for. All of them look; none changes anything, runs code or takes a file path."""
import base64
import itertools
import math
import os
import struct
import time
import zlib

import bpy

LIST_MAX = 500
# a big scene is not read to its end: Blender stands still while it is
SCAN_OBJECTS = 5000
SCAN_SLOTS = 20000
SCAN_SECONDS = 0.2
NAMES_MAX = 20
OWN_MAX = 64


class Refused(Exception):
    pass


def _num(v):
    f = float(v)
    return round(f, 4) if math.isfinite(f) else 0.0


def _vec(v):
    return [_num(x) for x in v]


def view_area():
    for window in bpy.context.window_manager.windows:
        for area in window.screen.areas:
            if area.type == 'VIEW_3D':
                region = next((r for r in area.regions if r.type == 'WINDOW'), None)
                if region and region.width > 8 and region.height > 8:
                    return window, area, region
    return None


def rendering():
    return bpy.app.is_job_running('RENDER')


def status(args):
    scene = bpy.context.window_manager.windows[0].scene if bpy.context.window_manager.windows else bpy.context.scene
    return {'file': os.path.basename(bpy.data.filepath), 'saved': bool(bpy.data.filepath), 'dirty': bpy.data.is_dirty,
            'version': bpy.app.version_string, 'mode': bpy.context.mode, 'rendering': rendering(),
            'scene': scene.name, 'objects': len(scene.objects)}


def _scene():
    wm = bpy.context.window_manager
    return (wm.windows[0].scene, wm.windows[0].view_layer) if wm.windows else (bpy.context.scene, bpy.context.view_layer)


def list_objects(args):
    scene, layer = _scene()
    out = []
    until = time.perf_counter() + SCAN_SECONDS
    for o in scene.objects:
        if len(out) >= LIST_MAX or time.perf_counter() > until:
            break
        out.append({'name': o.name, 'type': o.type, 'parent': o.parent.name if o.parent else None,
                    'visible': o.visible_get(view_layer=layer), 'selected': o.select_get(view_layer=layer)})
    total = len(scene.objects)
    return {'scene': scene.name, 'total': total, 'truncated': len(out) < total, 'objects': out}


def get_object(args):
    name = args.get('name')
    if not isinstance(name, str) or not name or len(name) > 255:
        raise Refused('bad-args')
    scene, layer = _scene()
    o = scene.objects.get(name)
    if o is None:
        raise Refused('no-object')
    d = {'name': o.name, 'type': o.type, 'parent': o.parent.name if o.parent else None,
         'location': _vec(o.location), 'rotation_degrees': _vec(math.degrees(a) for a in o.matrix_basis.to_euler()),
         'scale': _vec(o.scale), 'dimensions': _vec(o.dimensions), 'world_location': _vec(o.matrix_world.translation),
         'visible': o.visible_get(view_layer=layer),
         'materials': [s.material.name if s.material else None for s in itertools.islice(o.material_slots, OWN_MAX)],
         'modifiers': [m.type for m in itertools.islice(o.modifiers, OWN_MAX)],
         'truncated': len(o.material_slots) > OWN_MAX or len(o.modifiers) > OWN_MAX}
    if o.type == 'MESH':
        d['vertices'] = len(o.data.vertices)
        d['faces'] = len(o.data.polygons)
        d['mesh_users'] = o.data.users
        if o.mode == 'EDIT':
            d['note'] = 'edit-mode'  # counts are from when editing started
    return d


def _color(m):
    if m.use_nodes and m.node_tree:
        node = next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        if node:
            socket = node.inputs.get('Base Color')
            if socket is not None:
                return None if socket.is_linked else _vec(socket.default_value)
    return _vec(m.diffuse_color)


def list_materials(args):
    scene, _ = _scene()
    until = time.perf_counter() + SCAN_SECONDS
    used = {}  # material name -> [count, first names]
    slots = objects = 0
    partial = False
    for o in scene.objects:
        if objects >= SCAN_OBJECTS or slots >= SCAN_SLOTS or time.perf_counter() > until:
            partial = True
            break
        objects += 1
        own = o.material_slots
        for slot in itertools.islice(own, SCAN_SLOTS - slots):
            slots += 1
            if slot.material:
                got = used.setdefault(slot.material.name, [0, []])
                got[0] += 1
                if len(got[1]) < NAMES_MAX and o.name not in got[1]:
                    got[1].append(o.name)
        if slots >= SCAN_SLOTS and len(own) > 0:
            partial = True
    out = []
    until = time.perf_counter() + SCAN_SECONDS
    total = len(bpy.data.materials)
    for m in bpy.data.materials:
        if len(out) >= LIST_MAX or time.perf_counter() > until:
            break
        count, names = used.get(m.name, (0, []))
        out.append({'name': m.name, 'color': _color(m), 'used_by': names, 'used_count': count})
    # truncated: the list is not whole, or not every object was looked at (then the uses are at least these)
    return {'total': total, 'truncated': partial or len(out) < total, 'uses_partial': partial, 'materials': out}


def _png(width, height, rgba):
    stride = width * 4
    rows = b''.join(b'\x00' + rgba[y * stride:(y + 1) * stride] for y in range(height - 1, -1, -1))

    def chunk(kind, body):
        return struct.pack('>I', len(body)) + kind + body + struct.pack('>I', zlib.crc32(kind + body))

    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b''))


def capture(args):
    """One 3D view drawn off screen: never the window, another editor, a popup, and no file is written."""
    edge = args.get('maxEdge')
    if type(edge) is not int or not 64 <= edge <= 1568:
        raise Refused('bad-args')
    if bpy.app.background:
        raise Refused('no-view')
    if rendering():
        raise Refused('rendering')
    found = view_area()
    if not found:
        raise Refused('no-view')
    window, area, region = found
    import gpu
    space = area.spaces.active
    r3d = space.region_3d
    k = min(1.0, edge / max(region.width, region.height))
    width, height = max(1, int(region.width * k)), max(1, int(region.height * k))
    off = gpu.types.GPUOffScreen(width, height)
    try:
        off.draw_view3d(window.scene, window.view_layer, space, region, r3d.view_matrix, r3d.window_matrix,
                        do_color_management=True)
        with off.bind():
            buf = gpu.state.active_framebuffer_get().read_color(0, 0, width, height, 4, 0, 'UBYTE')
    finally:
        off.free()
    buf.dimensions = width * height * 4
    raw = bytearray(bytes(buf))
    raw[3::4] = b'\xff' * (width * height)
    return {'width': width, 'height': height, 'png': base64.b64encode(_png(width, height, bytes(raw))).decode('ascii')}


OPS = {'status': status, 'list_objects': list_objects, 'get_object': get_object,
       'list_materials': list_materials, 'capture': capture}
