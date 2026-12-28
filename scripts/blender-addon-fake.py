"""Blender 없이 추가 기능의 판정만 시험(가짜 bpy). scripts/blender-addon.test.mjs 가 부른다.
python -I blender-addon-fake.py <추가 기능이 든 폴더> <시험 이름>"""
import contextlib
import json
import os
import sys
import time
import types

sys.dont_write_bytecode = True


class Slot:
    def __init__(self, material):
        self.material = material


class Obj:
    def __init__(self, name, slots, delay=0.0):
        self.name, self._slots, self.delay = name, slots, delay
        self.type, self.parent, self.modifiers = 'EMPTY', None, []
        self.location = self.scale = self.dimensions = (0.0, 0.0, 0.0)
        self.matrix_basis = types.SimpleNamespace(to_euler=lambda: (0.0, 0.0, 0.0))
        self.matrix_world = types.SimpleNamespace(translation=(0.0, 0.0, 0.0))

    @property
    def material_slots(self):
        if self.delay:
            time.sleep(self.delay)
        return self._slots

    def visible_get(self, view_layer=None):
        return True

    def select_get(self, view_layer=None):
        return False


class Counted:
    """a collection that tells how far it was read"""

    def __init__(self, items):
        self.items, self.read = items, 0

    def __iter__(self):
        for x in self.items:
            self.read += 1
            yield x

    def __len__(self):
        return len(self.items)

    def __getitem__(self, i):
        if isinstance(i, str):
            return self.get(i)
        got = self.items[i]
        self.read += len(got) if isinstance(i, slice) else 1
        return got

    def get(self, name):
        return next((o for o in self.items if o.name == name), None)


bpy = types.ModuleType('bpy')
scene = types.SimpleNamespace(name='Scene', objects=Counted([]), unit_settings=types.SimpleNamespace(system='METRIC', scale_length=1.0))
window = types.SimpleNamespace(scene=scene, view_layer=None, screen=types.SimpleNamespace(areas=[]))
bpy.context = types.SimpleNamespace(window_manager=types.SimpleNamespace(windows=[window], clipboard=''), mode='OBJECT')
bpy.data = types.SimpleNamespace(filepath='', is_dirty=False, materials=[])
bpy.app = types.SimpleNamespace(
    version=(5, 3, 1), version_string='5.3.1', background=False, is_job_running=lambda _: False,
    handlers=types.SimpleNamespace(persistent=lambda f: f, load_post=[], save_post=[]),
    timers=types.SimpleNamespace(is_registered=lambda f: False, register=lambda *a, **k: None, unregister=lambda f: None))
bpy.types = types.SimpleNamespace(Operator=object, Panel=object)
bpy.props = types.SimpleNamespace(StringProperty=lambda **k: None)
bpy.utils = types.SimpleNamespace(register_class=lambda c: None, unregister_class=lambda c: None)
sys.modules['bpy'] = bpy

sys.path.insert(0, sys.argv[1])
import aihub_link as addon  # noqa: E402
from aihub_link import views  # noqa: E402

addon.register()


def save_as(path):
    bpy.data.filepath = path
    for f in bpy.app.handlers.save_post:
        f(path)


def request(rid, **target):
    msg = {'id': rid, 'op': 'status', 'args': {}}
    if target:
        msg['target'] = target
    return addon.answer(msg)


def test_target():
    save_as('C:\\room\\a.blend')
    now = addon.current()
    assert request(1, file=now['file'], opens=now['opens'])['ok'], 'same target'
    # saved as another file, the app has not been told yet
    bpy.data.filepath = 'C:\\elsewhere\\secret.blend'
    got = request(2, file=now['file'], opens=now['opens'])
    assert not got['ok'] and got['error'] == 'moved' and 'data' not in got, got
    assert request(3)['ok'] is False, 'no target'
    later = addon.current()
    assert not request(4, file=later['file'], opens=later['opens'] - 1)['ok'], 'older opens'


def test_path_change():
    save_as('C:\\room\\a.blend')
    first = addon.current()['opens']
    save_as('C:\\room\\b.blend')
    save_as('C:\\room\\a.blend')  # before anybody looked
    again = addon.current()['opens']
    assert again >= first + 2, (first, again)
    save_as('C:\\room\\a.blend')  # an ordinary save, and a copy, change nothing
    assert addon.current()['opens'] == again
    bpy.data.filepath = 'C:\\room\\c.blend'  # changed without the handler
    assert addon.current()['opens'] == again + 1


def test_materials():
    mats = [types.SimpleNamespace(name='m%d' % i, use_nodes=False, node_tree=None, diffuse_color=(1, 1, 1, 1)) for i in range(3000)]
    bpy.data.materials = Counted(mats)
    scene.objects = Counted([Obj('o%d' % i, [Slot(mats[0])]) for i in range(20000)])
    got = views.list_materials({})
    assert scene.objects.read <= 5001, scene.objects.read
    assert got['truncated'] and len(got['materials']) <= 500 and got['total'] == 3000, got.get('truncated')
    # a slow scene stops by the clock
    scene.objects = Counted([Obj('s%d' % i, [Slot(mats[0])], 0.002) for i in range(3000)])
    start = time.perf_counter()
    got = views.list_materials({})
    assert time.perf_counter() - start < 1.0 and got['truncated']
    # one object with very many slots
    slots = Counted([Slot(mats[0])] * 100000)
    scene.objects = Counted([Obj('big', slots)])
    got = views.list_materials({})
    assert slots.read <= 20001 and got['truncated'], slots.read
    slots.read = 0
    one = views.get_object({'name': 'big'})
    assert slots.read <= 65 and len(one['materials']) == 64 and one['truncated'], slots.read
    # a small scene is whole
    bpy.data.materials = Counted(mats[:2])
    scene.objects = Counted([Obj('a', [Slot(mats[0])])])
    got = views.list_materials({})
    assert got['truncated'] is False and got['materials'][0]['used_count'] == 1


def test_vectors():
    from aihub_link import edit
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'blender-edit-vectors.json'), encoding='utf-8') as f:
        v = json.load(f)
    a, b = int(v['a'], 16), int(v['b'], 16)
    A, B = edit.public(a), edit.public(b)
    z = edit.shared(a, B)
    assert z == edit.shared(b, A)
    C = edit.commitment(B)
    digits, a2b, b2a = edit.values(z, v['nc'], v['ns'], v['hello'].encode('utf-8'), C, A, B)
    assert [C.hex(), digits, a2b.hex(), b2a.hex()] == [v['commitment'], v['digits'], v['a2b'], v['b2a']]
    for bad in (edit.number(0), edit.number(1), edit.number(edit.PRIME - 1), edit.number(edit.PRIME), A[1:], A + b'\0'):
        try:
            edit.shared(a, bad)
        except Exception:
            continue
        raise AssertionError('accepted a bad public value')
    assert edit.private() != edit.private() and edit.private().bit_length() >= 256


class App:
    """the app's side of a connection that stands, without a pipe"""

    def __init__(self):
        from aihub_link import edit, protocol
        self.edit, self.protocol = edit, protocol
        self.k = (b'1' * 32, b'2' * 32)  # to blender, to app
        self.old = self.k
        self.bound = ('n' * 64, 's' * 64, b'{"hello":1}')
        self.inbox, self.out, self.closed, self.seq = bytearray(), [], False, 0
        save_as('C:\\room\\a.blend')
        addon.S.reset()
        S = addon.S
        S.phase, S.pipe, S.keys, S.bound = 'connected', self, self.k, self.bound
        S.decoder = protocol.Decoder(self.k[0], protocol.MAX_FROM_APP)
        S.state = {key: addon.current()[key] for key in ('file', 'opens', 'dirty', 'mode')}
        S.next_state = time.monotonic() + 1000
        self.reader = protocol.Decoder(self.k[1], protocol.MAX_TO_APP)

    # the pipe the add-on sees
    def send(self, data):
        self.reader.push(data)
        while True:
            msg = self.reader.next()
            if msg is None:
                return
            self.out.append(msg)
            if msg.get('edit') == 'B':
                self.turn(msg)

    def receive(self, limit=None):
        data, self.inbox = bytes(self.inbox), bytearray()
        return data

    def close(self):
        self.closed = True

    # the app
    def say(self, obj, tick=True):
        self.inbox += self.protocol.encode_frame(self.k[0], self.seq, obj, self.protocol.MAX_FROM_APP)
        self.seq += 1
        if tick:
            addon.tick()

    def turn(self, msg):
        B = bytes.fromhex(msg['b'])
        assert self.edit.commitment(B) == self.c
        z = self.edit.shared(self.a, B)
        self.digits, to_blender, to_app = self.edit.values(z, *self.bound, self.c, self.A, B)
        self.k = (to_blender, to_app)
        self.seq = 0
        self.reader = self.protocol.Decoder(to_app, self.protocol.MAX_TO_APP)

    def begin(self):
        self.say({'edit': 'begin'})
        self.c = bytes.fromhex(self.out[-1]['c'])
        self.a = self.edit.private()
        self.A = self.edit.public(self.a)

    def exchange(self):
        self.begin()
        self.say({'edit': 'A', 'a': self.A.hex()})
        assert addon.S.stage == 'confirm' and addon.S.digits == self.digits and len(self.digits) == 6


def change(rid, op='set_transform', until=None, args=None, target=None):
    now = addon.current()
    msg = {'id': rid, 'op': op, 'args': args or {}, 'target': target or {'file': now['file'], 'opens': now['opens']}}
    if op != 'plan':
        msg['until'] = time.time() * 1000 + 5000 if until is None else until
    return msg


def gone(app):
    return app.closed and addon.S.phase == 'idle' and addon.S.edit == 'view'


def test_edit():
    # looking only: a change and a plan are refused when they arrive, and nothing is kept for later
    app = App()
    app.say(change(1))
    app.say(change(2, 'plan', args={'op': 'set_color', 'args': {}}))
    assert [m['error'] for m in app.out] == ['not-open', 'not-open'] and addon.S.queue == [], app.out
    # the same request twice
    app.say(change(1))
    assert gone(app)
    # one side only, in either order
    app = App()
    app.exchange()
    token = addon.S.token
    assert not addon.allow('x' * 32) and not addon.allow('') and not addon.allow(None)
    assert addon.allow(token) and addon.S.edit == 'checking' and not addon.allow(token), 'once'
    app.say({'edit': 'confirm'})
    assert addon.S.edit == 'open' and addon.S.digits is None
    app = App()
    app.exchange()
    app.say({'edit': 'confirm'})
    assert addon.S.edit == 'checking', 'the app alone'
    assert addon.allow(addon.S.token) and addon.S.edit == 'open'
    assert app.out[-1] == {'edit': 'confirm'}
    # anything else while the numbers are compared
    for bad in (change(1), change(1, 'plan'), {'id': 1, 'op': 'status', 'args': {}}):
        app = App()
        app.exchange()
        app.say(bad)
        assert gone(app), bad
    # out of order
    for bad in ({'edit': 'confirm'}, {'edit': 'A', 'a': '00'}, {'edit': 'open'}):
        app = App()
        app.say(bad)
        assert gone(app), bad
    app = App()
    app.begin()
    app.say({'edit': 'begin'})
    assert gone(app), 'once per connection'
    # a public value outside the range
    for value in (0, 1, app.edit.PRIME - 1):
        app = App()
        app.begin()
        app.say({'edit': 'A', 'a': app.edit.number(value).hex()})
        assert gone(app), value
    # bytes under the old key lying across the change of keys
    app = App()
    app.begin()
    app.say({'edit': 'A', 'a': app.A.hex()}, tick=False)
    app.inbox += app.protocol.encode_frame(app.old[0], app.seq, {'edit': 'confirm'}, app.protocol.MAX_FROM_APP)
    addon.tick()
    assert gone(app)
    # someone who knows the old keys puts a change in after the exchange
    app = App()
    app.exchange()
    addon.allow(addon.S.token)
    app.say({'edit': 'confirm'})
    assert addon.S.edit == 'open'
    app.inbox += app.protocol.encode_frame(app.old[0], app.seq, change(9), app.protocol.MAX_FROM_APP)
    addon.tick()
    assert gone(app)
    # 60 seconds
    app = App()
    app.exchange()
    token = addon.S.token
    addon.S.edit_until = time.monotonic() - 1
    addon.tick()
    assert gone(app) and not addon.allow(token)
    app = App()
    app.exchange()
    addon.S.edit_until = time.monotonic() - 1
    assert not addon.allow(addon.S.token) and gone(app), 'the button itself looks at the clock'
    # the button of an earlier connection
    app = App()
    app.exchange()
    token = addon.S.token
    addon.stop('')
    assert not addon.allow(token)
    app = App()
    app.exchange()
    assert not addon.allow(token) and addon.allow(addon.S.token)
    app.say({'edit': 'cancel'})
    assert gone(app)


class Thing(Obj):
    def __init__(self, name, **more):
        super().__init__(name, [])
        self.type, self.library, self.override_library, self.session_uid = 'MESH', None, None, id(self)
        self.data = types.SimpleNamespace(library=None, override_library=None, users=1, session_uid=id(self) + 1)
        self.animation_data, self.constraints = None, []
        self.delta_location, self.delta_rotation_euler, self.delta_scale = (0.0,) * 3, (0.0,) * 3, (1.0,) * 3
        self.location, self.rotation_euler, self.scale = [0.0] * 3, [0.0] * 3, [1.0] * 3
        self.lock_location = self.lock_rotation = self.lock_scale = (False,) * 3
        self.rotation_mode = 'XYZ'
        self.users_scene = (scene,)
        for key, value in more.items():
            setattr(self, key, value)


def test_late_confirm():
    # the confirmation arrives after the 60 seconds, before the periodic look at the clock
    for pressed_here in (True, False):
        app = App()
        app.exchange()
        if pressed_here:
            assert addon.allow(addon.S.token)
        addon.S.edit_until = time.monotonic() - 1
        app.say({'edit': 'confirm'})
        assert gone(app), ('opened late', pressed_here, addon.S.edit)
    app = App()
    app.begin()
    addon.S.edit_until = time.monotonic() - 1
    app.say({'edit': 'A', 'a': app.A.hex()})
    assert gone(app) and app.out[-1].get('edit') == 'commit', 'no second value after the time'


def test_late_change():
    # in time when it arrives, too late when the plan has been made again
    from aihub_link import changes
    pushed, cube = prepare()
    app = App()
    app.exchange()
    addon.allow(addon.S.token)
    app.say({'edit': 'confirm'})
    p = changes.plan('set_transform', {'name': 'Cube', 'location': [9, 9, 9]}, addon.S.opens)
    slow = scene.objects.get

    def late(name):
        time.sleep(0.05)
        return slow(name)

    scene.objects.get = late
    app.say(change(1, until=time.time() * 1000 + 20, args={'plan': p}))
    assert app.out[-1].get('error') == 'late' and cube.location == [0.0] * 3 and not pushed, (app.out[-1], cube.location)


def test_after_card():
    # what is changed between the card and the approval of a new color
    from aihub_link import changes
    pushed, cube = prepare()
    material = types.SimpleNamespace(name='Red', use_nodes=False, node_tree=None, session_uid=5, library=None, diffuse_color=[0.50001, 0, 0, 1])
    slot = Slot(material)
    slot.link = 'DATA'
    cube._slots = [slot]
    bpy.data.materials = Counted([material])

    def plan():
        return changes.plan('set_color', {'name': 'Cube', 'color': [0, 1, 0]}, addon.S.opens)

    def stale(label, obj, name, value):
        p, old = plan(), getattr(obj, name)
        setattr(obj, name, value)
        try:
            assert plan() != p, label
        finally:
            setattr(obj, name, old)
        assert plan() == p, label

    stale('slot moved to the object', slot, 'link', 'OBJECT')
    stale('another material with the same name and color', slot, 'material', types.SimpleNamespace(**dict(vars(material), session_uid=6)))
    stale('color changed less than the card shows', material, 'diffuse_color', [0.50004, 0, 0, 1])
    stale('a modifier added', cube, 'modifiers', [types.SimpleNamespace(type='NODES', name='GeometryNodes', show_viewport=True, show_render=True)])
    socket = types.SimpleNamespace(is_linked=False, default_value=[0.5, 0, 0, 1])
    material.use_nodes = True
    material.node_tree = types.SimpleNamespace(nodes=[types.SimpleNamespace(type='BSDF_PRINCIPLED', inputs={'Base Color': socket})])
    stale('shader color changed less than the card shows', socket, 'default_value', [0.50004, 0, 0, 1])
    p = plan()
    cube.data.users = 2
    try:
        changes.apply('set_color', p, addon.S.opens)
        raise AssertionError('shared mesh taken')
    except changes.Refused as e:
        assert str(e) == 'shared-mesh'


def test_put_back():
    # a change that failed and was put back is told apart; also when the undo step was not made
    from aihub_link import changes
    pushed, cube = prepare()
    for broken in (lambda message: 1 / 0, lambda message: {'CANCELLED'}):
        bpy.ops.ed.undo_push = broken
        p = changes.plan('set_transform', {'name': 'Cube', 'location': [9, 9, 9]}, addon.S.opens)
        try:
            got = changes.apply('set_transform', p, addon.S.opens)
        except changes.Refused as e:
            got = str(e)
        assert got == 'undone' and cube.location == [0.0] * 3, (got, cube.location)


class Group(Counted):
    """bpy.data.meshes and the like"""
    uid = 1000

    def __init__(self, items, make):
        super().__init__(items)
        self.make = make

    def new(self, name, *more):
        Group.uid += 1
        item = self.make(name, *more)
        item.session_uid = Group.uid
        self.items.append(item)
        return item

    def remove(self, item):
        self.items.remove(item)


def outcome(changes, op, args):
    p = changes.plan(op, args, addon.S.opens)
    try:
        return changes.apply(op, p, addon.S.opens)
    except changes.Refused as e:
        return str(e)


def boom(*a, **k):
    raise RuntimeError('broken on purpose')


def fails(times):
    """breaks that often, then works"""
    left = [times]

    def f():
        left[0] -= 1
        if left[0] >= 0:
            boom()
    return f


def test_create():
    # whatever step fails, nothing is left behind; what cannot be taken away is never called undone
    from aihub_link import changes
    pushed, cube = prepare()
    broken = set()

    def step(name):
        return lambda *a, **k: boom() if name in broken else None

    class Bm:
        loops = types.SimpleNamespace(layers=types.SimpleNamespace(uv=types.SimpleNamespace(new=step('uv'))))
        to_mesh, free = staticmethod(step('to_mesh')), staticmethod(lambda: None)

    bmesh = types.ModuleType('bmesh')
    bmesh.new = lambda: boom() if 'bmesh' in broken else Bm()
    bmesh.ops = types.SimpleNamespace(create_cube=step('cube'))
    sys.modules['bmesh'] = bmesh
    bpy.data.meshes = Group([], lambda name: types.SimpleNamespace(name=name, update=step('mesh.update')))
    bpy.data.objects = Group([cube], lambda name, mesh: boom() if 'object' in broken else Thing(name, data=mesh))
    linked = []
    collection = types.SimpleNamespace(name='Collection', session_uid=3, library=None, override_library=None, children_recursive=[],
                                       objects=types.SimpleNamespace(link=lambda o: boom() if 'link' in broken else linked.append(o)))
    scene.collection = collection
    window.view_layer = types.SimpleNamespace(update=step('layer'), active_layer_collection=types.SimpleNamespace(collection=collection, exclude=False))
    bpy.data.scenes = [scene]
    for name in ('bmesh', 'uv', 'cube', 'to_mesh', 'mesh.update', 'object', 'link', 'layer'):
        broken.add(name)
        assert outcome(changes, 'create_object', {'kind': 'cube'}) == ('unsure' if name == 'layer' else 'undone'), name
        assert bpy.data.meshes.items == [] and bpy.data.objects.items == [cube], name
        broken.clear()
    # the object cannot be taken away: the mesh still is, and it is told as not known
    broken.add('link')
    remove, bpy.data.objects.remove = bpy.data.objects.remove, boom
    assert outcome(changes, 'create_object', {'kind': 'cube'}) == 'unsure' and bpy.data.meshes.items == []
    bpy.data.objects.remove = remove
    bpy.data.objects.items[:] = [cube]
    # it says nothing, but the mesh is still there
    remove, bpy.data.meshes.remove = bpy.data.meshes.remove, lambda m: None
    assert outcome(changes, 'create_object', {'kind': 'cube'}) == 'unsure'
    bpy.data.meshes.remove = remove
    bpy.data.meshes.items.clear()
    broken.clear()
    linked.clear()
    got = outcome(changes, 'create_object', {'kind': 'cube', 'name': 'Box'})
    assert got['object'] == 'Box' and len(linked) == 1 and len(bpy.data.meshes) == 1 and len(pushed) == 1, got


def test_color():
    from aihub_link import changes
    pushed, cube = prepare()

    class Mat:
        def __init__(self, name):
            self.name, self.library, self.own, self.use_fake_user, self.use_nodes = name, None, 0, False, True
            self.diffuse_color = [1, 1, 1, 1]
            socket = types.SimpleNamespace(is_linked=False, default_value=[1, 1, 1, 1])
            self.node_tree = types.SimpleNamespace(nodes=[types.SimpleNamespace(type='BSDF_PRINCIPLED', inputs={'Base Color': socket})])

        @property
        def users(self):
            return self.own + bool(self.use_fake_user)

    class Counting:
        link = 'DATA'

        def __init__(self, m):
            self.m, m.own = m, m.own + 1

        @property
        def material(self):
            return self.m

        @material.setter
        def material(self, m):
            self.m.own -= 1
            self.m, m.own = m, m.own + 1

    bpy.data.materials = Group([], Mat)
    wood = bpy.data.materials.new('Wood')
    cube._slots = [Counting(wood)]
    # failed: the material is back, and no mark is left on it
    window.view_layer = types.SimpleNamespace(update=fails(1))
    assert outcome(changes, 'set_color', {'name': 'Cube', 'color': [1, 0, 0]}) == 'undone'
    assert cube._slots[0].material is wood and not wood.use_fake_user and bpy.data.materials.items == [wood] and wood.users == 1
    window.view_layer = types.SimpleNamespace(update=lambda: None)
    # done: nobody uses it any more, and it is kept in the file all the same
    got = outcome(changes, 'set_color', {'name': 'Cube', 'color': [1, 0, 0]})
    assert got['material'] == 'AIHub_Cube' and wood.own == 0 and wood.use_fake_user, got
    # one from another file could not be kept
    away = bpy.data.materials.new('Away')
    away.library = object()
    cube._slots = [Counting(away)]
    try:
        changes.plan('set_color', {'name': 'Cube', 'color': [1, 0, 0]}, addon.S.opens)
        raise AssertionError('a material of another file was taken off')
    except changes.Refused as e:
        assert str(e) == 'linked', e
    # still used elsewhere: nothing about it is touched
    shared = bpy.data.materials.new('Shared')
    other = Counting(shared)
    cube._slots = [Counting(shared)]
    assert outcome(changes, 'set_color', {'name': 'Cube', 'color': [0, 1, 0]})['done'] and other.material is shared and not shared.use_fake_user


def test_scenes():
    # what another scene shows too is not changed: neither planned, nor when it got there after the card
    from aihub_link import changes
    pushed, cube = prepare()
    other = types.SimpleNamespace(name='Other')
    bpy.data.materials = Counted([])
    for op, args in (('set_transform', {'name': 'Cube', 'location': [1, 2, 3]}), ('set_color', {'name': 'Cube', 'color': [1, 0, 0]})):
        p = changes.plan(op, args, addon.S.opens)
        assert p['names']['scene'] == 'Scene'
        cube.users_scene = (scene, other)
        for f in (lambda: changes.plan(op, args, addon.S.opens), lambda: changes.apply(op, p, addon.S.opens)):
            try:
                f()
                raise AssertionError('changed in two scenes: ' + op)
            except changes.Refused as e:
                assert str(e) == 'other-scene', e
        cube.users_scene = (scene,)
    shared = types.SimpleNamespace(name='Shared', session_uid=4, library=None, override_library=None)
    window.view_layer.active_layer_collection = types.SimpleNamespace(collection=shared, exclude=False)
    bpy.data.objects, bpy.data.meshes = Counted([cube]), Counted([])
    scene.collection = types.SimpleNamespace(children_recursive=[shared])
    other.collection = types.SimpleNamespace(children_recursive=[])
    bpy.data.scenes = [scene, other]
    changes.plan('create_object', {'kind': 'cube'}, 0)
    other.collection.children_recursive.append(shared)
    try:
        changes.plan('create_object', {'kind': 'cube'}, 0)
        raise AssertionError('made in two scenes')
    except changes.Refused as e:
        assert str(e) == 'other-scene', e
    assert not pushed and cube.location == [0.0] * 3


def test_welcome():
    # the app proved that it knows the code and is gone before it took us: the code is of no use any more
    for phase, after in (('welcome', 'idle'), ('proving', 'waiting')):
        addon.S.reset()
        addon.S.phase, addon.S.code, addon.S.keys = phase, 'x' * 26, (b'1', b'2')
        addon.S.pipe = types.SimpleNamespace(close=lambda: None)
        addon.lost()
        assert addon.S.phase == after, (phase, addon.S.phase)
        assert (addon.S.code is None and addon.S.keys is None) == (after == 'idle')
    addon.S.reset()


def prepare():
    """a saved file with one cube in object mode, ready to be changed"""
    pushed = []
    wm = bpy.context.window_manager
    window.modal_operators = []
    window.view_layer = types.SimpleNamespace(update=lambda: None)
    scene.session_uid = 7
    wm.is_interface_locked = False
    bpy.context.preferences = types.SimpleNamespace(edit=types.SimpleNamespace(use_global_undo=True, undo_steps=32))
    bpy.context.temp_override = lambda **k: contextlib.nullcontext()
    bpy.ops = types.SimpleNamespace(ed=types.SimpleNamespace(undo_push=lambda message: pushed.append(message)))
    save_as('C:\\room\\a.blend')
    cube = Thing('Cube')
    scene.objects = Counted([cube])
    return pushed, cube


def test_changes():
    from aihub_link import changes
    wm = bpy.context.window_manager
    pushed, cube = prepare()
    ask = {'op': 'set_transform', 'args': {'name': 'Cube', 'location': [1, 2, 3], 'rotation': [0, 0, 90]}}

    def refused(word, f):
        try:
            f()
        except changes.Refused as e:
            assert str(e) == word, (word, str(e))
            return
        raise AssertionError('not refused: ' + word)

    def plan(**more):
        return changes.plan(ask['op'], dict(ask['args'], **more), addon.S.opens)

    p = plan()
    assert p['after']['location'] == [1.0, 2.0, 3.0] and p['before']['location'] == [0.0, 0.0, 0.0]
    assert cube.location == [0.0] * 3 and not pushed, 'a plan changes nothing'
    # changed after the person saw it
    cube.location = [0.00001, 0, 0]
    assert plan()['before']['location'][0] == 0.00001, 'a small difference is shown'
    for v, short in ((1.0000001192092896, 1.0000001), (0.10000000149011612, 0.1), (-0.0, 0.0), (99999.9921875, 99999.99)):
        assert changes._shown(v) == short, (v, changes._shown(v))
    for v in (30, 45, 90, -123.4, 359.99, 36000):
        assert changes._shown(changes._kept(changes.math.radians(v)), True) == v, v
    import random
    for _ in range(20000):
        v = changes._kept(random.uniform(-1, 1) * 10 ** random.randint(-6, 5))
        assert changes._kept(changes._shown(v)) == v and changes._kept(changes.math.radians(changes._shown(v, True))) == v, v
    refused('stale', lambda: changes.apply(p['op'], p, addon.S.opens))
    cube.location = [0.0] * 3
    refused('stale', lambda: changes.apply(p['op'], dict(p, mark='0' * 64), addon.S.opens))
    refused('stale', lambda: changes.apply(p['op'], p, addon.S.opens + 1))
    refused('bad-args', lambda: changes.apply('set_color', p, addon.S.opens))
    assert not pushed
    # done once, one undo step
    assert changes.apply(p['op'], p, addon.S.opens)['done']
    assert cube.location == [1.0, 2.0, 3.0] and abs(cube.rotation_euler[2] - 1.5707963) < 1e-6 and pushed == ['AI Hub: set_transform']
    # something goes wrong half way: put back; when the scene cannot be brought up to date after that, nothing is promised
    for word, times in (('undone', 1), ('unsure', 2)):
        p = plan(location=[5, 5, 5])
        window.view_layer = types.SimpleNamespace(update=fails(times))
        refused(word, lambda: changes.apply(p['op'], p, addon.S.opens))
        assert cube.location == [1.0, 2.0, 3.0] and len(pushed) == 1
    window.view_layer = types.SimpleNamespace(update=lambda: None)

    def with_(obj, name, value, word):
        old = getattr(obj, name)
        setattr(obj, name, value)
        refused(word, plan)
        setattr(obj, name, old)

    lib = object()
    with_(cube, 'library', lib, 'linked')
    with_(cube.data, 'library', lib, 'linked')
    with_(cube, 'override_library', lib, 'linked')
    moving = types.SimpleNamespace(action=None, nla_tracks=[], drivers=[1])
    with_(cube, 'animation_data', moving, 'animated')
    with_(cube, 'animation_data', types.SimpleNamespace(action=lib, nla_tracks=[], drivers=[]), 'animated')
    with_(cube, 'animation_data', types.SimpleNamespace(action=None, nla_tracks=[1], drivers=[]), 'animated')
    with_(cube, 'constraints', [1], 'constrained')
    with_(cube, 'delta_location', (1.0, 0.0, 0.0), 'delta')
    with_(cube, 'delta_scale', (2.0, 1.0, 1.0), 'delta')
    with_(cube, 'lock_location', (False, True, False), 'locked')
    with_(cube, 'rotation_mode', 'QUATERNION', 'rotation-mode')
    with_(bpy.context, 'mode', 'EDIT_MESH', 'not-object-mode')
    with_(bpy.app, 'is_job_running', lambda kind: kind == 'RENDER', 'rendering')
    with_(wm, 'is_interface_locked', True, 'busy')
    with_(window, 'modal_operators', [types.SimpleNamespace(bl_idname='TRANSFORM_OT_translate')], 'busy')
    with_(wm, 'windows', [window, types.SimpleNamespace(scene=object(), modal_operators=[])], 'windows')
    with_(bpy.context.preferences.edit, 'use_global_undo', False, 'no-undo')
    with_(bpy.context.preferences.edit, 'undo_steps', 0, 'no-undo')
    with_(bpy.data, 'filepath', '', 'unsaved')
    # color: only a mesh of its own with at most one slot
    bpy.data.materials = Counted([])

    def color():
        return changes.plan('set_color', {'name': 'Cube', 'color': [1, 0, 0]}, addon.S.opens)

    assert color()['names']['material'] == 'AIHub_Cube'
    for target, name, value, word in ((cube.data, 'users', 2, 'shared-mesh'), (cube, '_slots', [Slot(None), Slot(None)], 'slots'), (cube, 'type', 'LIGHT', 'not-mesh')):
        old = getattr(target, name)
        setattr(target, name, value)
        refused(word, color)
        setattr(target, name, old)
    refused('no-object', lambda: changes.plan('set_color', {'name': 'none', 'color': [1, 0, 0]}, 0))
    for op, args in (('exec', {}), ('set_transform', {'name': 'Cube'}), ('set_transform', {'name': 'Cube', 'scale': [0, 1, 1]}),
                     ('set_transform', {'name': 'Cube', 'location': [float('nan'), 0, 0]}), ('set_color', {'name': 'Cube', 'color': [1, 0, True]}),
                     ('set_color', {'name': 'Cube', 'color': [1, 0, 0], 'code': 'x'}), ('create_object', {'kind': 'monkey'})):
        refused('bad-args', lambda: changes.plan(op, args, 0))
    # through the connection: too late, moved, not a plan
    app = App()
    app.exchange()
    addon.allow(addon.S.token)
    app.say({'edit': 'confirm'})
    p = plan(location=[9, 9, 9])
    app.say(change(1, until=time.time() * 1000 - 1, args={'plan': p}))
    assert app.out[-1] == {'id': 1, 'ok': False, 'error': 'late'} and cube.location == [1.0, 2.0, 3.0]
    bad = change(2, args={'plan': p})
    del bad['until']
    app.say(bad)
    assert app.out[-1]['error'] == 'bad-args'
    app.say(change(3, args={'plan': p}, target={'file': 'C:\\room\\b.blend', 'opens': 0}))
    assert app.out[-1]['error'] == 'moved'
    app.say(change(4, 'plan', args={'op': 'set_transform', 'args': ask['args']}))
    assert app.out[-1]['ok'], app.out[-1]
    app.say(change(5, args={'plan': app.out[-1]['data']}))
    assert app.out[-1]['ok'] and cube.location == [1.0, 2.0, 3.0] and len(pushed) == 2, app.out[-1]


class Exporter:
    """export_scene.fbx: writes what `body` says, or breaks"""

    def __init__(self, folder):
        import struct
        self.folder, self.calls, self.seen, self.done = folder, [], [], {'FINISHED'}
        self.extra, self.after = b'', None
        self.tag = lambda name: b'S' + struct.pack('<I', len(name.encode('utf-8')) + 7) + name.encode('utf-8') + b'\x00\x01Model'
        self.names = None  # None = the ones selected for this call
        self.on = True

    def get_rna_type(self):
        if not self.on:
            raise KeyError('off')

    def __call__(self, filepath, **settings):
        chosen = [o.name for o in overrides[-1]['selected_objects']]
        self.calls.append((chosen, settings))
        with open(filepath, 'wb') as f:
            f.write(b'Kaydara FBX Binary  \x00' + b''.join(self.tag(n) for n in (self.names or chosen)) + self.extra)
        self.seen.append(sorted(os.listdir(self.folder)))
        if self.after:
            self.after()
        return self.done


overrides = []


def exporting(folder):
    """a scene to export from. Returns the exporter and the objects"""
    prepare()
    out = Exporter(folder)
    bpy.ops.export_scene = types.SimpleNamespace(fbx=out)
    bpy.utils.extension_path_user = lambda package, path='', create=False: folder

    @contextlib.contextmanager
    def override(**more):
        overrides.append(more)
        try:
            yield
        finally:
            overrides.pop()

    bpy.context.temp_override = override
    bpy.context.evaluated_depsgraph_get = lambda: None

    def mesh(name, parent=None, **more):
        o = Thing(name, parent=parent, is_instancer=False, matrix_world=[[1.0, 0.0], [0.0, 1.0]], **more)
        o.data.vertices, o.data.polygons = [0] * 8, [0] * 6
        o.shown = types.SimpleNamespace(data=types.SimpleNamespace(vertices=[0] * 16, polygons=[0] * 12), modifiers=[])
        o.evaluated_get = lambda graph: o.shown
        return o

    a = mesh('A')
    b = mesh('B', a)
    c = mesh('C', b)
    solo = mesh('Solo')
    scene.objects = Counted([a, b, c, solo])
    return out, mesh, (a, b, c, solo)


def test_export():
    import tempfile
    from aihub_link import fbx
    with tempfile.TemporaryDirectory() as folder:
        out, mesh, (a, b, c, solo) = exporting(folder)

        def word(f):
            try:
                f()
            except fbx.Refused as e:
                return str(e)
            return 'ok'

        def plan(*names):
            return fbx.plan({'names': list(names)}, 0)

        p = plan('Solo')
        assert (p['objects'], p['faces'], p['nested'], p['scene']) == (['Solo'], 12, False, 'Scene'), p
        # below another one that goes along, however far: also when the one between stays behind
        assert [plan(*n)['nested'] for n in (('A', 'Solo'), ('A', 'B'), ('C', 'A'), ('B',), ('B', 'C'))] == [False, True, True, False, True]
        assert not out.calls and os.listdir(folder) == [], 'a plan writes nothing'
        held = fbx.export(p, 0)
        chosen, settings = out.calls[-1]
        assert chosen == ['Solo'] and settings['bake_space_transform'] is True and settings['use_selection'] is True and settings['object_types'] == {'MESH'}
        assert len(out.seen[-1]) == 1 and fbx.OWN_RE.fullmatch(out.seen[-1][0]) and os.listdir(folder) == [], 'deleted in the same turn'
        assert held['data'].startswith(b'Kaydara') and fbx.told(held)['size'] == len(held['data'])
        fbx.export(plan('C', 'A'), 0)
        assert out.calls[-1][0] == ['C', 'A'] and out.calls[-1][1]['bake_space_transform'] is False
        # refused before anything is written
        calls = len(out.calls)
        for names in ([], ['A'] * 2, ['x'] * 21, 'A', [1], ['a\nb'], None):
            assert word(lambda: fbx.plan({'names': names}, 0)) == 'bad-args', names
        assert word(lambda: fbx.plan({'names': ['A'], 'path': 'C:/x.fbx'}, 0)) == 'bad-args', 'no place is taken'
        assert word(lambda: plan('Nobody')) == 'no-object'

        def with_(obj, name, value, want):
            old = getattr(obj, name)
            setattr(obj, name, value)
            assert word(lambda: plan('Solo')) == want, (want, word(lambda: plan('Solo')))
            setattr(obj, name, old)

        with_(solo, 'type', 'LIGHT', 'mesh-only')
        with_(solo, 'is_instancer', True, 'instancer')
        with_(solo, 'visible_get', lambda view_layer=None: False, 'hidden')
        with_(scene, 'objects', Counted([solo, mesh('Solo', library=object())]), 'same-name')
        with_(solo.shown.data, 'polygons', range(500001), 'too-many-faces')
        with_(solo.shown, 'modifiers', [types.SimpleNamespace(type='NODES')], word_nodes(solo))
        with_(out, 'on', False, 'no-fbx')
        with_(bpy.context, 'mode', 'EDIT_MESH', 'not-object-mode')
        with_(bpy.app, 'is_job_running', lambda kind: kind == 'RENDER', 'rendering')
        with_(bpy.data, 'filepath', '', 'unsaved')
        # only looked at: from another file, animated, locked, without undo are all fine
        with_(solo, 'library', types.SimpleNamespace(name='lib.blend'), 'ok')
        with_(bpy.context.preferences.edit, 'use_global_undo', False, 'ok')
        # another state than on the card
        p = plan('Solo')

        def stale(obj, name, value):
            old = getattr(obj, name)
            setattr(obj, name, value)
            assert word(lambda: fbx.export(p, 0)) == 'stale', name
            setattr(obj, name, old)

        stale(solo, 'matrix_world', [[1.0, 0.0], [0.0, 1.00001]])
        stale(solo.data, 'vertices', [0] * 9)
        stale(solo.shown.data, 'polygons', [0] * 13)
        stale(solo, 'parent', a)
        stale(scene.unit_settings, 'scale_length', 0.01)
        stale(scene.unit_settings, 'system', 'NONE')
        stale(solo, 'modifiers', [types.SimpleNamespace(type='ARRAY', name='x', show_viewport=True, show_render=True)])
        assert word(lambda: fbx.export(p, 1)) == 'stale' and word(lambda: fbx.export(dict(p, objects=['A']), 0)) == 'stale'
        assert word(lambda: fbx.export(p, 0, lambda: True)) == 'late'
        assert len(out.calls) == calls and os.listdir(folder) == []
        # a file that is not what was asked for, or none: thrown away
        for names in (['Solo', 'A'], ['A'], ['Solo', 'Solo'], ['Solo2']):
            out.names = names
            assert word(lambda: fbx.export(p, 0)) == 'export-other', names
        out.names = None
        out.done = {'CANCELLED'}
        assert word(lambda: fbx.export(p, 0)) == 'export-failed'
        out.done = {'FINISHED'}
        out.after = boom
        assert word(lambda: fbx.export(p, 0)) == 'export-failed'
        out.after = None
        size, fbx.SIZE_MAX = fbx.SIZE_MAX, 10
        assert word(lambda: fbx.export(p, 0)) == 'too-large'
        fbx.SIZE_MAX = size
        assert os.listdir(folder) == [], 'nothing is left by what failed'
        # one from another file is called after that file too
        solo.library = types.SimpleNamespace(name='lib.blend')
        out.names = ['Solo_L_lib.blend']
        assert word(lambda: fbx.export(plan('Solo'), 0)) == 'ok'
        solo.library, out.names = None, None
        # where things lie on this PC is not passed on, and nothing moves in the file
        import struct
        path = os.path.abspath(folder).encode('utf-8')
        blend = bpy.data.filepath.encode('utf-8')
        out.extra = b'S' + struct.pack('<I', 30) + fbx.NATIVE + b'S\x07\0\0\0KString' + b'S' + struct.pack('<I', len(blend)) + blend + b'S' + path + b'/pic.png' + blend
        data = fbx.export(plan('Solo'), 0)['data']
        assert path not in data and data.count(blend) == 1 and len(data) == len(b'Kaydara FBX Binary  \x00' + out.tag('Solo') + out.extra)
        assert data.endswith(b' ' * len(path) + b'/pic.png' + blend), 'only the note about the .blend'
        out.extra = b''
        # left behind by a Blender that was ended by force: only ours, only old
        old, new, other = 'aihub-%s.fbx' % ('a' * 32), 'aihub-%s.fbx' % ('b' * 32), 'mine.fbx'
        for name in (old, new, other):
            with open(os.path.join(folder, name), 'wb'):
                pass
        for name in (old, other):
            os.utime(os.path.join(folder, name), (time.time() - 4000,) * 2)
        # one that cannot be removed does not keep the others
        stuck, remove = 'aihub-%s.fbx' % ('0' * 32), os.remove
        with open(os.path.join(folder, stuck), 'wb'):
            pass
        os.utime(os.path.join(folder, stuck), (time.time() - 4000,) * 2)

        def removing(path):
            if path.endswith(stuck):
                raise PermissionError('in use')
            remove(path)

        os.remove = removing
        try:
            fbx.sweep()
        finally:
            os.remove = remove
        assert sorted(os.listdir(folder)) == [stuck, new, other]
        fbx.sweep()
        assert sorted(os.listdir(folder)) == [new, other]


def word_nodes(o):
    """geometry nodes that show instances"""
    o.shown.evaluated_geometry = lambda: types.SimpleNamespace(instances_pointcloud=lambda: types.SimpleNamespace(points=[1]))
    return 'instancer'


def test_export_link():
    import base64
    import hashlib
    import tempfile
    from aihub_link import fbx
    with tempfile.TemporaryDirectory() as folder:
        out, mesh, _ = exporting(folder)
        # not opened by the person: nothing of it
        app = App()
        for rid, op in enumerate(('plan', 'export_fbx', 'export_part')):
            app.say(change(rid, op, args={'op': 'export_fbx', 'args': {'names': ['Solo']}}))
        assert [m['error'] for m in app.out] == ['not-open'] * 3 and not out.calls
        app = App()
        app.exchange()
        addon.allow(addon.S.token)
        app.say({'edit': 'confirm'})
        rid = iter(range(1, 1000))

        def ask(op, args, **more):
            app.say(change(next(rid), op, args=args, **more))
            return app.out[-1]

        def export():
            p = ask('plan', {'op': 'export_fbx', 'args': {'names': ['Solo']}})['data']
            return ask('export_fbx', {'plan': p})['data']

        fbx.PART = 16
        first = export()
        whole = b''
        for at in range(0, first['size'], 16):
            assert ask('export_part', {'id': first['id'], 'at': at + 1})['error'] == 'bad-args'
            got = ask('export_part', {'id': first['id'], 'at': at})['data']
            assert got['id'] == first['id'] and got['at'] == at
            whole += base64.b64decode(got['data'])
        assert len(whole) == first['size'] and hashlib.sha256(whole).hexdigest() == first['sha256']
        assert addon.S.held is None and ask('export_part', {'id': first['id'], 'at': 0})['error'] == 'no-export', 'gone with the last part'
        # a new one takes the place of the old one, also when it fails
        first, second = export(), export()
        assert ask('export_part', {'id': first['id'], 'at': 0})['error'] == 'no-export'
        assert ask('export_part', {'id': second['id'], 'at': 0})['ok']
        assert ask('export_fbx', {'plan': {'op': 'export_fbx', 'objects': ['Solo']}})['error'] == 'stale' and addon.S.held is None
        # 60 seconds, too late, another file, no way out
        export()
        addon.S.held['until'] = time.monotonic() - 1
        addon.tick()
        assert addon.S.held is None
        p = ask('plan', {'op': 'export_fbx', 'args': {'names': ['Solo']}})['data']
        calls = len(out.calls)
        assert ask('export_fbx', {'plan': p}, until=time.time() * 1000 - 1)['error'] == 'late'
        assert ask('export_fbx', {'plan': p}, target={'file': 'C:\\room\\b.blend', 'opens': 0})['error'] == 'moved'
        assert ask('export_fbx', {'plan': p, 'path': 'C:/x.fbx'})['ok'] and len(out.calls) == calls + 1 and os.listdir(folder) == []
        assert addon.S.held
        addon.stop('')
        assert addon.S.held is None, 'gone with the connection'


globals()['test_' + sys.argv[2]]()
print('OK')
