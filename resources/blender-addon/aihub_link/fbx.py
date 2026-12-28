# SPDX-License-Identifier: GPL-3.0-or-later
"""One .fbx of the mesh objects the person approved. It changes nothing in Blender and leaves no undo step.

The app never sends a place or a setting. The file is written under a random name into this add-on's own folder in Blender's
settings, read at once and deleted in the same turn; the app then fetches the bytes in parts and puts them where the person said.
As with a change there is a plan first (what the person sees), made again right before exporting: one difference and nothing is done.
"""
import base64
import hashlib
import json
import os
import re
import secrets
import struct
import time

import bpy

from . import changes, views

OP = 'export_fbx'
PART_OP = 'export_part'
OBJECTS_MAX = 20
FACES_MAX = 500000
SIZE_MAX = 64 * 1024 * 1024
PART = 3 * 1024 * 1024
HOLD_S = 60.0
OLD_S = 3600
OWN_RE = re.compile(r'aihub-[0-9a-f]{32}\.fbx')
# how the file names an object: its name, this, all with the length in front
MODEL = b'\x00\x01Model'
NATIVE = b'Original|ApplicationNativeFile'
Refused = views.Refused

# Measured with Unity 6000.3 (docs/plans/2026-12-28-external-tools-blender.md, 3D): the vertices end up where they are in Blender.
SETTINGS = {
    'check_existing': False, 'use_selection': True, 'use_visible': False, 'use_active_collection': False, 'collection': '',
    'batch_mode': 'OFF', 'object_types': {'MESH'}, 'use_mesh_modifiers': True, 'add_leaf_bones': False, 'bake_anim': False,
    'path_mode': 'STRIP', 'embed_textures': False, 'use_custom_props': False,
    'global_scale': 1.0, 'apply_unit_scale': True, 'apply_scale_options': 'FBX_SCALE_ALL', 'use_space_transform': True,
    'axis_forward': '-Z', 'axis_up': 'Y',
}


def _folder(create):
    return bpy.utils.extension_path_user(__package__, path='export', create=create)


def sweep():
    """Takes away what an earlier Blender that was ended by force left behind: only files with a name of ours, older than an hour."""
    try:
        folder = _folder(False)
        for name in os.listdir(folder):
            path = os.path.join(folder, name)
            try:
                if OWN_RE.fullmatch(name) and time.time() - os.lstat(path).st_mtime > OLD_S:
                    os.remove(path)
            except OSError:  # this one is in use: the others still go
                pass
    except Exception:  # no folder yet, or it cannot be read: nothing depends on it
        pass


def _available():
    try:
        bpy.ops.export_scene.fbx.get_rna_type()
    except Exception:
        raise Refused('no-fbx')


def _objects(window, names):
    if not isinstance(names, list) or not 1 <= len(names) <= OBJECTS_MAX:
        raise Refused('bad-args')
    found = {changes._text(name, 255): [] for name in names}
    if len(found) != len(names):
        raise Refused('bad-args')
    for o in window.scene.objects:
        if o.name in found:
            found[o.name].append(o)
    out = []
    for name in names:
        if not found[name]:
            raise Refused('no-object')
        if len(found[name]) > 1:  # one of them comes from another file
            raise Refused('same-name')
        o = found[name][0]
        if o.type != 'MESH':
            raise Refused('mesh-only')
        if not o.visible_get(view_layer=window.view_layer):
            raise Refused('hidden')
        if o.is_instancer:  # it would bring other objects along
            raise Refused('instancer')
        out.append(o)
    return out


def _nested(objects):
    """is any of them below another one, however far?"""
    ids = {o.session_uid for o in objects}
    for o in objects:
        up = o.parent
        while up is not None:
            if up.session_uid in ids:
                return True
            up = up.parent
    return False


def _instances(evaluated):
    """Geometry nodes may show instances: the exporter leaves them out without a word."""
    if not any(m.type == 'NODES' for m in evaluated.modifiers):
        return False
    shape = evaluated.evaluated_geometry()  # kept in a name: the cloud is gone with it
    cloud = shape.instances_pointcloud()
    return cloud is not None and len(cloud.points) > 0


def _planned(names, opens):
    window = changes.ready(undo=False)
    _available()
    objects = _objects(window, names)
    faces, state = 0, []
    with bpy.context.temp_override(window=window):
        graph = bpy.context.evaluated_depsgraph_get()
        for o in objects:
            now = o.evaluated_get(graph)
            if _instances(now):
                raise Refused('instancer')
            mesh = now.data
            faces += len(mesh.polygons)
            state.append([o.session_uid, o.data.session_uid, [list(row) for row in o.matrix_world], o.parent.session_uid if o.parent else 0,
                          len(o.data.vertices), len(o.data.polygons), len(mesh.vertices), len(mesh.polygons),
                          [[m.type, m.name, m.show_viewport, m.show_render] for m in o.modifiers],
                          [[s.link, s.material.session_uid if s.material else 0] for s in o.material_slots]])
    if faces > FACES_MAX:
        raise Refused('too-many-faces')
    p = {'op': OP, 'objects': list(names), 'faces': faces, 'nested': _nested(objects), 'scene': window.scene.name}
    units = window.scene.unit_settings  # the size in the file goes by them
    whole = json.dumps([p, bpy.data.filepath, opens, window.scene.session_uid, units.system, units.scale_length, state], sort_keys=True, ensure_ascii=True)
    p['mark'] = hashlib.sha256(whole.encode('ascii')).hexdigest()
    return p, window, objects


def plan(args, opens):
    if not isinstance(args, dict) or set(args) != {'names'}:
        raise Refused('bad-args')
    return _planned(args['names'], opens)[0]


def _label(o):
    """what the exporter calls it: one from another file gets the name of that file behind its own"""
    return '%s_L_%s' % (o.name, o.library.name) if o.library else o.name


def only(data, names):
    """Are exactly these objects in the file, each once?"""
    if not data.startswith(b'Kaydara FBX Binary') or data.count(MODEL) != len(names):
        return False
    tags = [name.encode('utf-8') + MODEL for name in names]
    return all(data.count(b'S' + struct.pack('<I', len(tag)) + tag) == 1 for tag in tags)


def without_places(data, path, folder):
    """The exporter notes where the .blend lies, and pictures as if they lay in the folder of the .fbx: both with the name of the
    Windows user in them, and there is no switch for that. The file may be passed on, so they are overwritten with blanks of the
    same length: everything in the file stays where it is."""
    folder = os.path.abspath(folder).encode('utf-8')  # long, and ours alone: nothing else in the file looks like it
    data = data.replace(folder, b' ' * len(folder))
    path = path.encode('utf-8')
    key = data.find(NATIVE)
    at = data.find(b'S' + struct.pack('<I', len(path)) + path, key, key + len(NATIVE) + 100 + len(path)) + 5
    return data if key < 0 or at < 5 else data[:at] + b' ' * len(path) + data[at + len(path):]


def _written(window, objects, nested):
    """the bytes of the file; nothing of it stays on the disk"""
    sweep()
    path = None
    try:
        folder = _folder(True)
        path = os.path.join(folder, 'aihub-%s.fbx' % secrets.token_hex(16))
        # the person's own selection is not touched: only this call sees another one
        with bpy.context.temp_override(window=window, selected_objects=objects, active_object=objects[0], object=objects[0]):
            # with a child below an exported parent the baked form puts grandchildren in the wrong place
            done = bpy.ops.export_scene.fbx(filepath=path, bake_space_transform=not nested, **SETTINGS)
        if 'FINISHED' not in done:
            raise Refused('export-failed')
        if os.path.getsize(path) > SIZE_MAX:
            raise Refused('too-large')
        with open(path, 'rb') as f:
            return without_places(f.read(SIZE_MAX + 1), bpy.data.filepath, folder)
    except (RuntimeError, OSError, ValueError, TypeError) as e:
        print('AI Hub Link:', OP, type(e).__name__)
        raise Refused('export-failed')
    finally:
        if path is not None:
            try:
                os.remove(path)
            except FileNotFoundError:
                pass
            except OSError as e:  # the next sweep takes it
                print('AI Hub Link: remove', type(e).__name__)


def export(sent, opens, late=lambda: False):
    """sent = the plan the person saw. Returns what is kept until the app has fetched it (see part)."""
    if not isinstance(sent, dict) or sent.get('op') != OP:
        raise Refused('bad-args')
    fresh, window, objects = _planned(sent.get('objects'), opens)
    if fresh != sent:
        raise Refused('stale')
    if late():
        raise Refused('late')
    names = [_label(o) for o in objects]
    data = _written(window, objects, fresh['nested'])
    if not only(data, names):
        raise Refused('export-other')
    return {'id': secrets.token_hex(16), 'data': data, 'until': time.monotonic() + HOLD_S}


def told(held):
    return {'id': held['id'], 'size': len(held['data']), 'sha256': hashlib.sha256(held['data']).hexdigest()}


def part(held, args):
    """(the answer, is it the last one?)"""
    at = args.get('at')
    if held is None or args.get('id') != held['id']:
        raise Refused('no-export')
    if set(args) != {'id', 'at'} or type(at) is not int or at % PART or not 0 <= at < len(held['data']):
        raise Refused('bad-args')
    piece = held['data'][at:at + PART]
    return {'id': held['id'], 'at': at, 'data': base64.b64encode(piece).decode('ascii')}, at + PART >= len(held['data'])
