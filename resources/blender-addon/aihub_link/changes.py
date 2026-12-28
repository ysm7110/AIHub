# SPDX-License-Identifier: GPL-3.0-or-later
"""The only three changes: make a basic object, move / turn / scale one, give one a new color.

First a plan: which scene, collection, object and mesh, what is there now, exactly what would be there afterwards, and a
mark of all of that (unrounded). The person sees the plan. To carry it out the plan is made again in the same turn; one
letter of difference and nothing is changed. Exactly one undo step is left, after the change. No operator that depends on
the mode or the selection, no code, no file.
"""
import hashlib
import json
import math
import struct

import bpy

from . import views

KINDS = ('cube', 'sphere', 'cylinder', 'cone', 'plane')
NAMES = {'cube': 'Cube', 'sphere': 'Sphere', 'cylinder': 'Cylinder', 'cone': 'Cone', 'plane': 'Plane'}
CHANNELS = ('location', 'rotation', 'scale')
LOCATION_MAX = 100000.0
ROTATION_MAX = 36000.0
SCALE_MIN, SCALE_MAX = 0.001, 1000.0
NAME_MAX = 63
Refused = views.Refused


def _text(v, limit=NAME_MAX):
    if not isinstance(v, str) or not v or len(v.encode('utf-8')) > limit or any(ord(c) < 32 or 127 <= ord(c) < 160 for c in v):
        raise Refused('bad-args')
    return v


def _vec(v, low, high):
    if not isinstance(v, (list, tuple)) or len(v) != 3:
        raise Refused('bad-args')
    out = []
    for x in v:
        if type(x) not in (int, float) or not math.isfinite(x) or not low <= x <= high:
            raise Refused('bad-args')
        out.append(float(x) + 0.0)  # -0 is 0, also after JSON
    return out


def _channel(name, v):
    if name == 'location':
        return _vec(v, -LOCATION_MAX, LOCATION_MAX)
    if name == 'rotation':
        return _vec(v, -ROTATION_MAX, ROTATION_MAX)
    return _vec(v, SCALE_MIN, SCALE_MAX)


def _window():
    wm = bpy.context.window_manager
    if not wm.windows:
        raise Refused('busy')
    return wm.windows[0]


def ready(undo=True):
    """What must hold to plan and, again, right before changing. undo = a step back must be possible (not for fbx.py, which
    changes nothing)."""
    wm = bpy.context.window_manager
    window = _window()
    if any(w.scene != window.scene for w in wm.windows):
        raise Refused('windows')
    if bpy.app.is_job_running('RENDER'):
        raise Refused('rendering')
    if wm.is_interface_locked:
        raise Refused('busy')
    # (the finished render stays in the list until the next event: the job above is what counts)
    if any(m.bl_idname != 'RENDER_OT_render' for w in wm.windows for m in w.modal_operators):
        raise Refused('busy')
    if bpy.context.mode != 'OBJECT':
        raise Refused('not-object-mode')
    if not bpy.data.filepath:
        raise Refused('unsaved')
    edit = bpy.context.preferences.edit
    if undo and (not edit.use_global_undo or edit.undo_steps < 1):
        raise Refused('no-undo')
    return window


def _foreign(data):
    return data.library is not None or data.override_library is not None


def _object(scene, name):
    o = scene.objects.get(_text(name, 255))
    if o is None:
        raise Refused('no-object')
    if _foreign(o) or (o.data is not None and _foreign(o.data)):
        raise Refused('linked')
    # the card names one scene: what lies in another one too would change there unseen
    if any(s != scene for s in o.users_scene):
        raise Refused('other-scene')
    return o


def _in_other_scene(collection, scene):
    return any(s != scene and (s.collection == collection or collection in s.collection.children_recursive) for s in bpy.data.scenes)


def _kept(v):
    """as Blender keeps it: 32 bit"""
    return struct.unpack('f', struct.pack('f', v))[0]


def _shown(v, turn=False):
    """The shortest number that is this very value for Blender: two that differ never look the same. turn = shown in degrees"""
    full = math.degrees(v) if turn else v
    for digits in range(1, 17):
        short = float('%.*g' % (digits, full))
        if _kept(math.radians(short) if turn else short) == _kept(v):
            return short + 0.0
    return full + 0.0


def _unique(wanted, taken):
    if wanted not in taken:
        return wanted
    stem = wanted.encode('utf-8')[:NAME_MAX - 4].decode('utf-8', 'ignore')
    for i in range(1, 1000):
        name = '%s.%03d' % (stem, i)
        if name not in taken:
            return name
    raise Refused('failed')


def _moved_by_something(o):
    a = o.animation_data
    if a is not None and (a.action is not None or len(a.nla_tracks) or len(a.drivers)):
        raise Refused('animated')
    if len(o.constraints):
        raise Refused('constrained')


def _create(window, args):
    if set(args) - {'kind', 'name', 'location', 'rotation', 'scale'} or args.get('kind') not in KINDS:
        raise Refused('bad-args')
    scene = window.scene
    collection = window.view_layer.active_layer_collection.collection
    if _foreign(collection) or window.view_layer.active_layer_collection.exclude:
        raise Refused('linked')
    if _in_other_scene(collection, scene):
        raise Refused('other-scene')
    wanted = _text(args['name']) if 'name' in args else NAMES[args['kind']]
    name = _unique(wanted, set(o.name for o in bpy.data.objects) | set(m.name for m in bpy.data.meshes))
    after = {'kind': args['kind'], 'location': _channel('location', args.get('location', [0, 0, 0])),
             'rotation': _channel('rotation', args.get('rotation', [0, 0, 0])),
             'scale': _channel('scale', args.get('scale', [1, 1, 1]))}
    names = {'object': name, 'collection': collection.name, 'scene': scene.name}
    return {}, after, names, [scene.session_uid, collection.session_uid]


def _transform(window, args):
    if set(args) - {'name', *CHANNELS} or not any(c in args for c in CHANNELS):
        raise Refused('bad-args')
    o = _object(window.scene, args.get('name'))
    _moved_by_something(o)
    if any(tuple(o.delta_location)) or any(tuple(o.delta_rotation_euler)) or tuple(o.delta_scale) != (1.0, 1.0, 1.0):
        raise Refused('delta')
    raw = {'location': list(o.location), 'rotation': list(o.rotation_euler), 'scale': list(o.scale)}
    locks = {'location': list(o.lock_location), 'rotation': list(o.lock_rotation), 'scale': list(o.lock_scale)}
    before, after = {}, {}
    for c in CHANNELS:
        if c not in args:
            continue
        after[c] = _channel(c, args[c])
        if any(locks[c]):
            raise Refused('locked')
        if c == 'rotation' and o.rotation_mode != 'XYZ':
            raise Refused('rotation-mode')
        before[c] = [_shown(v, c == 'rotation') for v in raw[c]]
    state = [window.scene.session_uid, o.session_uid, o.data.session_uid if o.data else 0, raw, locks,
             o.rotation_mode, o.parent.session_uid if o.parent else 0]
    return before, after, {'object': o.name, 'scene': window.scene.name}, state


def _raw_color(m):
    """the same color without the rounding of the card, so that the smallest change of it is seen"""
    if m is None:
        return None
    socket = None
    if m.use_nodes and m.node_tree:
        node = next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        socket = node.inputs.get('Base Color') if node else None
    return [list(m.diffuse_color), None if socket is None else bool(socket.is_linked),
            None if socket is None else list(socket.default_value)]


def _base_color(raw):
    """what the card shows of it: red, green, blue. None = from a texture or nodes"""
    if raw is None or raw[1]:
        return None
    return [_shown(v) for v in (raw[0] if raw[2] is None else raw[2])[:3]]


def _color(window, args):
    if set(args) - {'name', 'color'}:
        raise Refused('bad-args')
    color = _vec(args.get('color'), 0.0, 1.0)
    o = _object(window.scene, args.get('name'))
    if o.type != 'MESH':
        raise Refused('not-mesh')
    if o.data.users != 1:
        raise Refused('shared-mesh')
    if len(o.material_slots) > 1:
        raise Refused('slots')
    slot = o.material_slots[0] if len(o.material_slots) else None
    old = slot.material if slot else None
    # one from another file is not saved here once nobody uses it
    if old is not None and old.library is not None:
        raise Refused('linked')
    name = _unique(('AIHub_' + o.name).encode('utf-8')[:NAME_MAX].decode('utf-8', 'ignore'), set(m.name for m in bpy.data.materials))
    before = {'material': old.name if old else None, 'color': _base_color(_raw_color(old))}
    state = [window.scene.session_uid, o.session_uid, o.data.session_uid, len(o.material_slots),
             slot.link if slot else '', old.session_uid if old else 0, _raw_color(old),
             # a modifier may decide what is seen: one added or switched after the card is another state
             [[m.type, m.name, m.show_viewport, m.show_render] for m in o.modifiers]]
    return before, {'color': color}, {'object': o.name, 'material': name, 'scene': window.scene.name}, state


MAKE = {'create_object': _create, 'set_transform': _transform, 'set_color': _color}


def plan(op, args, opens):
    if op not in MAKE or not isinstance(args, dict):
        raise Refused('bad-args')
    window = ready()
    before, after, names, state = MAKE[op](window, args)
    whole = json.dumps([op, bpy.data.filepath, opens, state, before, after, names], sort_keys=True, ensure_ascii=True)
    return {'op': op, 'before': before, 'after': after, 'names': names, 'mark': hashlib.sha256(whole.encode('ascii')).hexdigest()}


def _args_of(sent):
    """the arguments that make this very plan again"""
    op, after, names = sent['op'], sent['after'], sent['names']
    if op == 'create_object':
        return dict(after, name=names['object'])
    return dict(after, name=names['object'])


def _fill(mesh, kind):
    import bmesh
    bm = bmesh.new()
    try:
        bm.loops.layers.uv.new('UVMap')
        if kind == 'cube':
            bmesh.ops.create_cube(bm, size=2.0, calc_uvs=True)
        elif kind == 'sphere':
            bmesh.ops.create_uvsphere(bm, u_segments=32, v_segments=16, radius=1.0, calc_uvs=True)
        elif kind == 'plane':
            bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=1.0, calc_uvs=True)
        else:
            bmesh.ops.create_cone(bm, cap_ends=True, segments=32, radius1=1.0, radius2=1.0 if kind == 'cylinder' else 0.0,
                                  depth=2.0, calc_uvs=True)
        bm.to_mesh(mesh)
    finally:
        bm.free()
    mesh.update()


# Each step of a change is noted right away as (put it back, is it back?), before anything else can go wrong.

def _made(undo, group, item):
    uid = item.session_uid
    undo.append((lambda: group.remove(item), lambda: all(x.session_uid != uid for x in group)))


def _put_back(window, undo):
    """Every step is tried, also when another one fails. True only when everything was looked at and is as it was."""
    for put, _ in reversed(undo):
        try:
            put()
        except Exception as e:
            print('AI Hub Link: put back', type(e).__name__)
    try:
        window.view_layer.update()  # the scene follows, and only then it is looked at
        return all([back() for _, back in undo])
    except Exception:
        return False


def _do_create(window, p, undo):
    after, name = p['after'], p['names']['object']
    collection = window.view_layer.active_layer_collection.collection
    mesh = bpy.data.meshes.new(name)
    _made(undo, bpy.data.meshes, mesh)
    _fill(mesh, after['kind'])
    o = bpy.data.objects.new(name, mesh)
    _made(undo, bpy.data.objects, o)
    if o.name != name:
        raise RuntimeError('another name')
    o.location = after['location']
    o.rotation_euler = [math.radians(v) for v in after['rotation']]
    o.scale = after['scale']
    collection.objects.link(o)


def _do_transform(window, p, undo):
    o = window.scene.objects[p['names']['object']]
    attrs = {'location': 'location', 'rotation': 'rotation_euler', 'scale': 'scale'}
    for c, value in p['after'].items():
        attr = attrs[c]
        old = list(getattr(o, attr))
        undo.append((lambda attr=attr, old=old: setattr(o, attr, old), lambda attr=attr, old=old: list(getattr(o, attr)) == old))
        setattr(o, attr, [math.radians(v) for v in value] if c == 'rotation' else value)


def _do_color(window, p, undo):
    o = window.scene.objects[p['names']['object']]
    color = [*p['after']['color'], 1.0]
    mat = bpy.data.materials.new(p['names']['material'])
    _made(undo, bpy.data.materials, mat)
    if mat.name != p['names']['material']:
        raise RuntimeError('another name')
    mat.diffuse_color = color
    if mat.node_tree is None:
        mat.use_nodes = True
    node = next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    if node is None:
        raise RuntimeError('no shader')
    node.inputs['Base Color'].default_value = color
    if len(o.material_slots):
        slot = o.material_slots[0]
        old = slot.material
        undo.append((lambda: setattr(o.material_slots[0], 'material', old), lambda: o.material_slots[0].material == old))
        slot.material = mat
        # Blender leaves out what nobody uses when the file is saved: the person's material is kept
        if old is not None and old.users == 0:
            undo.append((lambda: setattr(old, 'use_fake_user', False), lambda: not old.use_fake_user))
            old.use_fake_user = True
    else:
        undo.append((lambda: o.data.materials.clear(), lambda: len(o.data.materials) == 0))
        o.data.materials.append(mat)


DO = {'create_object': _do_create, 'set_transform': _do_transform, 'set_color': _do_color}


def _push(window, op):
    with bpy.context.temp_override(window=window):
        if 'CANCELLED' in (bpy.ops.ed.undo_push(message='AI Hub: ' + op) or ()):
            raise RuntimeError('no undo step')


def apply(op, sent, opens, late=lambda: False):
    """sent = the plan the person saw; late() = the app has stopped waiting. Raises Refused('undone') when the change was
    tried and everything put back, Refused('unsure') only when something may be half done. Any other refusal: not begun."""
    if not isinstance(sent, dict) or sent.get('op') != op:
        raise Refused('bad-args')
    try:
        fresh = plan(op, _args_of(sent), opens)
    except (KeyError, TypeError):
        raise Refused('bad-args')
    if fresh != sent:
        raise Refused('stale')
    window = _window()
    # making the plan again takes time: the clock once more, right before the first write
    if late():
        raise Refused('late')
    undo = []
    try:
        DO[op](window, fresh, undo)
        window.view_layer.update()
        _push(window, op)
    except Exception as e:
        print('AI Hub Link:', op, type(e).__name__)
        raise Refused('undone' if _put_back(window, undo) else 'unsure')
    return {'done': True, 'op': op, **fresh['names']}
