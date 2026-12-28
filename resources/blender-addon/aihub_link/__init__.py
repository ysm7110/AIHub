# SPDX-License-Identifier: GPL-3.0-or-later
"""AI Hub Link: a panel in the 3D view sidebar. Nothing connects by itself.

The person presses [연결 번호 복사]: a one-time code is made here and copied. For two minutes the pipe whose name
follows from the code is looked for. AI Hub (given the code by the person) opens it, proves first that it knows the
code, then Blender proves it. The code is never written to a file and is forgotten after the handshake.
"""
import os
import time
import uuid

import bpy

from . import pipe, protocol, views

WAIT_S = 120.0
HANDSHAKE_S = 5.0
RETRY_S = 0.5
TICK_S = 0.05
STATE_S = 0.5
QUEUE_MAX = 32


class Session:
    def __init__(self):
        self.run = uuid.uuid4().hex  # this start of Blender
        self.opens = 0  # goes up when a file is opened AND when the path changes
        self.path = None
        self.message = ''
        self.reset()

    def reset(self):
        self.phase = 'idle'  # idle | waiting | proving | welcome | connected
        self.code = None
        self.until = 0.0
        self.next_try = 0.0
        self.pipe = None
        self.nonce = None
        self.line = bytearray()
        self.keys = None
        self.decoder = None
        self.sent = 0
        self.queue = []
        self.seen = set()
        self.state = None
        self.next_state = 0.0
        self.deadline = 0.0


S = Session()


def get_clipboard():
    return bpy.context.window_manager.clipboard


def set_clipboard(text):
    bpy.context.window_manager.clipboard = text


def clear_clipboard(code):
    """Only when what lies there is still this code."""
    try:
        if code and protocol.normalize(get_clipboard()[:200]) == code:
            set_clipboard('')
    except Exception:  # no clipboard: nothing to clear
        pass


def redraw():
    wm = bpy.context.window_manager
    for window in wm.windows if wm else []:
        for area in window.screen.areas:
            if area.type == 'VIEW_3D':
                area.tag_redraw()


def stop(message):
    if S.pipe:
        S.pipe.close()
    clear_clipboard(S.code)
    S.reset()
    S.message = message
    redraw()


def conflicts():
    """Other add-ons that give an AI a way into Blender."""
    return sorted(k for k in bpy.context.preferences.addons.keys() if 'mcp' in k.lower() and 'aihub' not in k.lower())


def start():
    if S.phase != 'idle':
        stop('')
    if conflicts():
        S.message = '다른 AI 연결 추가 기능이 켜져 있어요. 끄고 다시 해 주세요.'
        redraw()
        return False
    S.reset()
    S.code = protocol.new_code()
    set_clipboard(protocol.show_code(S.code))
    S.phase = 'waiting'
    S.until = time.monotonic() + WAIT_S
    S.message = '복사했어요. 2분 안에 AI Hub 에 붙여넣으세요.'
    if not bpy.app.timers.is_registered(tick):
        bpy.app.timers.register(tick, first_interval=TICK_S, persistent=True)
    redraw()
    return True


def track():
    """Another path = another target, also when it comes back to an earlier one (A, B, A)."""
    if S.path != bpy.data.filepath:
        if S.path is not None:
            S.opens += 1
        S.path = bpy.data.filepath


def current():
    track()
    return {'file': bpy.data.filepath, 'opens': S.opens, 'dirty': bpy.data.is_dirty, 'mode': bpy.context.mode}


def hello():
    d = {'pid': os.getpid(), 'run': S.run, 'dir': os.path.dirname(os.path.abspath(__file__)), 'version': '.'.join(str(n) for n in bpy.app.version)}
    d.update(current())
    return d


def send(obj):
    S.pipe.send(protocol.encode_frame(S.keys[1], S.sent, obj, protocol.MAX_TO_APP))
    S.sent += 1


def answer(msg):
    rid = msg.get('id') if isinstance(msg, dict) else None
    op = msg.get('op') if isinstance(msg, dict) else None
    args = msg.get('args') if isinstance(msg, dict) else None
    if type(rid) is not int or rid in S.seen:
        raise protocol.ProtocolError('bad request')  # a request is done once
    S.seen.add(rid)
    # asked in the very turn that looks: the file may have changed since the app was last told
    target = msg.get('target')
    track()
    if not isinstance(target, dict) or target.get('file') != bpy.data.filepath or target.get('opens') != S.opens:
        S.next_state = 0.0
        return {'id': rid, 'ok': False, 'error': 'moved'}
    fn = views.OPS.get(op) if isinstance(op, str) else None
    if fn is None:
        return {'id': rid, 'ok': False, 'error': 'bad-op'}
    if not isinstance(args, dict):
        return {'id': rid, 'ok': False, 'error': 'bad-args'}
    try:
        return {'id': rid, 'ok': True, 'data': fn(args)}
    except views.Refused as e:
        return {'id': rid, 'ok': False, 'error': str(e)}
    except Exception as e:  # never take the timer down
        print('AI Hub Link:', op, type(e).__name__, e)
        return {'id': rid, 'ok': False, 'error': 'failed'}


def lost():
    """The pipe broke, or what came was not right."""
    if S.phase == 'connected':
        stop('연결이 끊겼어요. 다시 연결하려면 번호를 새로 복사하세요.')
        return
    # before the app took us: keep looking until the code is too old
    S.pipe.close()
    S.pipe = None
    S.line = bytearray()
    S.phase = 'waiting'
    S.next_try = time.monotonic() + RETRY_S


def step(now):
    if S.phase == 'waiting':
        if now < S.next_try:
            return
        S.next_try = now + RETRY_S
        try:
            S.pipe = pipe.Pipe(protocol.pipe_name(S.code))
        except OSError:
            return
        S.nonce, first = protocol.first_message()
        S.pipe.send(first)
        S.phase = 'proving'
        S.deadline = now + HANDSHAKE_S
        return
    if S.phase == 'proving':
        S.line += S.pipe.receive(protocol.MAX_HANDSHAKE)
        if b'\n' not in S.line:
            if len(S.line) > protocol.MAX_HANDSHAKE or now > S.deadline:
                raise protocol.ProtocolError('no answer')
            return
        line, rest = bytes(S.line).split(b'\n', 1)
        me = hello()
        out, to_blender, to_app = protocol.answer_app(S.code, S.nonce, line, me)
        S.state = {k: me[k] for k in ('file', 'opens', 'dirty', 'mode')}  # a change from now on is told
        S.keys = (to_blender, to_app)
        S.decoder = protocol.Decoder(to_blender, protocol.MAX_FROM_APP)
        S.sent = 0
        S.pipe.send(out)
        S.line = bytearray(rest)
        S.phase = 'welcome'
        return
    data = S.pipe.receive()
    if S.line:
        data = bytes(S.line) + data
        S.line = bytearray()
    for msg in S.decoder.feed(data):
        if S.phase == 'welcome':
            if msg != {'welcome': True}:
                raise protocol.ProtocolError('no welcome')
            clear_clipboard(S.code)
            S.code = None
            S.phase = 'connected'
            S.next_state = now + STATE_S
            S.message = ''
            redraw()
            continue
        S.queue.append(msg)
        if len(S.queue) > QUEUE_MAX:
            raise protocol.ProtocolError('too many')
    if S.phase == 'welcome':
        if now > S.deadline:
            raise protocol.ProtocolError('no welcome')
        return
    if now >= S.next_state:
        S.next_state = now + STATE_S
        state = current()
        if state != S.state:
            S.state = state
            send({'event': 'state', 'state': state})
    if S.queue:  # one request per tick, so the screen keeps being drawn
        send(answer(S.queue.pop(0)))


def tick():
    if S.phase == 'idle':
        return None
    now = time.monotonic()
    if S.phase != 'connected' and now > S.until:
        stop('2분이 지났어요. 번호를 새로 복사하세요.')
        return None
    try:
        step(now)
    except (OSError, ValueError, protocol.ProtocolError):
        if S.pipe:
            lost()
    except Exception as e:
        print('AI Hub Link:', type(e).__name__, e)
        stop('연결을 끊었어요. 번호를 새로 복사하세요.')
    return TICK_S if S.phase != 'idle' else None


@bpy.app.handlers.persistent
def on_load(*args):
    S.opens += 1
    S.path = bpy.data.filepath
    S.next_state = 0.0  # tell the app at once


@bpy.app.handlers.persistent
def on_save(*args):
    track()


class AIHUB_OT_copy_code(bpy.types.Operator):
    bl_idname = 'aihub.copy_code'
    bl_label = '연결 번호 복사'
    bl_description = 'AI Hub 의 Blender 창에 붙여넣을 한 번짜리 번호를 만들어 복사해요'

    def execute(self, context):
        start()
        return {'FINISHED'}


class AIHUB_OT_disconnect(bpy.types.Operator):
    bl_idname = 'aihub.disconnect'
    bl_label = '연결 끊기'

    def execute(self, context):
        stop('연결을 끊었어요.')
        return {'FINISHED'}


class AIHUB_PT_panel(bpy.types.Panel):
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = 'AI Hub'
    bl_label = 'AI Hub'

    def draw(self, context):
        col = self.layout.column()
        if S.phase == 'connected':
            col.label(text='AI Hub 와 연결됐어요.', icon='CHECKMARK')
            col.operator('aihub.disconnect')
            return
        col.operator('aihub.copy_code', icon='COPYDOWN')
        if S.phase != 'idle':
            col.operator('aihub.disconnect', text='그만두기')
        if S.message:
            col.label(text=S.message)
        col.separator()
        col.label(text='이 번호는 AI Hub 의')
        col.label(text='Blender 창에만 붙여넣으세요.')
        col.label(text='대화에는 붙여넣지 마세요.')


CLASSES = (AIHUB_OT_copy_code, AIHUB_OT_disconnect, AIHUB_PT_panel)


def register():
    for c in CLASSES:
        bpy.utils.register_class(c)
    S.path = None
    bpy.app.handlers.load_post.append(on_load)
    bpy.app.handlers.save_post.append(on_save)
    try:
        track()
    except AttributeError:  # no file data yet while Blender starts
        pass


def unregister():
    stop('')
    if bpy.app.timers.is_registered(tick):
        bpy.app.timers.unregister(tick)
    if on_load in bpy.app.handlers.load_post:
        bpy.app.handlers.load_post.remove(on_load)
    if on_save in bpy.app.handlers.save_post:
        bpy.app.handlers.save_post.remove(on_save)
    for c in reversed(CLASSES):
        bpy.utils.unregister_class(c)
