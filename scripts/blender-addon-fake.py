"""Blender 없이 추가 기능의 판정만 시험(가짜 bpy). scripts/blender-addon.test.mjs 가 부른다.
python -I blender-addon-fake.py <추가 기능이 든 폴더> <시험 이름>"""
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
        got = self.items[i]
        self.read += len(got) if isinstance(i, slice) else 1
        return got

    def get(self, name):
        return next((o for o in self.items if o.name == name), None)


bpy = types.ModuleType('bpy')
scene = types.SimpleNamespace(name='Scene', objects=Counted([]))
window = types.SimpleNamespace(scene=scene, view_layer=None, screen=types.SimpleNamespace(areas=[]))
bpy.context = types.SimpleNamespace(window_manager=types.SimpleNamespace(windows=[window], clipboard=''), mode='OBJECT')
bpy.data = types.SimpleNamespace(filepath='', is_dirty=False, materials=[])
bpy.app = types.SimpleNamespace(
    version=(5, 3, 1), version_string='5.3.1', background=False, is_job_running=lambda _: False,
    handlers=types.SimpleNamespace(persistent=lambda f: f, load_post=[], save_post=[]),
    timers=types.SimpleNamespace(is_registered=lambda f: False, register=lambda *a, **k: None, unregister=lambda f: None))
bpy.types = types.SimpleNamespace(Operator=object, Panel=object)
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


globals()['test_' + sys.argv[2]]()
print('OK')
