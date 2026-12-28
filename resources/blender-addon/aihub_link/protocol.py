# SPDX-License-Identifier: GPL-3.0-or-later
"""Connect code, pipe name, mutual proof and message framing. Standard library only, no bpy.

The other side is src/main/extTools/servers/blenderPipe.ts in AI Hub; both must say the same.
"""
import hashlib
import hmac
import json
import secrets
import struct

VERSION = 1
ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
CODE_LENGTH = 26  # 130 random bits
MAX_HANDSHAKE = 4096
MAX_FROM_APP = 1024 * 1024
MAX_TO_APP = 8 * 1024 * 1024
MAC_LENGTH = 32


class ProtocolError(Exception):
    pass


def new_code():
    return ''.join(secrets.choice(ALPHABET) for _ in range(CODE_LENGTH))


def show_code(code):
    return ' '.join(code[i:i + 4] for i in range(0, len(code), 4))


def normalize(text):
    s = ''.join(text.split()).replace('-', '').upper()
    return s if len(s) == CODE_LENGTH and all(c in ALPHABET for c in s) else None


def mac(key, *parts):
    if isinstance(key, str):
        key = key.encode('ascii')
    return hmac.new(key, b'|'.join(p.encode('utf-8') if isinstance(p, str) else p for p in parts), hashlib.sha256).digest()


def pipe_name(code):
    return '\\\\.\\pipe\\aihub-blender-' + mac(code, 'aihub-blender/1 pipe').hex()[:32]


def first_message():
    nc = secrets.token_hex(32)
    return nc, (json.dumps({'v': VERSION, 'nc': nc}) + '\n').encode('ascii')


def answer_app(code, nc, line, hello):
    """line = the app's answer. Returns (bytes to send, key app->blender, key blender->app).
    Raises when the app did not prove that it knows the code."""
    try:
        m = json.loads(line)
        ns, got = m['ns'], bytes.fromhex(m['mac'])
    except (ValueError, KeyError, TypeError) as e:
        raise ProtocolError('bad answer') from e
    if not isinstance(ns, str) or len(ns) != 64 or any(c not in '0123456789abcdef' for c in ns):
        raise ProtocolError('bad answer')
    if not hmac.compare_digest(got, mac(code, 'app', str(VERSION), nc, ns)):
        raise ProtocolError('not the app')
    text = json.dumps(hello, ensure_ascii=False)
    out = (json.dumps({'hello': text, 'mac': mac(code, 'blender', str(VERSION), nc, ns, text).hex()}, ensure_ascii=False) + '\n').encode('utf-8')
    if len(out) > MAX_HANDSHAKE:
        raise ProtocolError('hello too long')
    # what the change keys are tied to later (edit.py): the bytes exactly as they went
    return out, mac(code, 'key', 'a2b', nc, ns), mac(code, 'key', 'b2a', nc, ns), (nc, ns, text.encode('utf-8'))


def encode_frame(key, seq, obj, limit):
    body = json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    if len(body) > limit:
        raise ProtocolError('message too long')
    n = struct.pack('>Q', seq)
    return struct.pack('>I', len(body)) + n + body + hmac.new(key, n + body, hashlib.sha256).digest()


class Decoder:
    """length(4) + number(8) + content + HMAC(32). Any surprise ends the connection."""

    def __init__(self, key, limit):
        self.key = key
        self.limit = limit
        self.seq = 0
        self.buf = bytearray()

    def push(self, data):
        self.buf += data

    def next(self):
        """One message, or None. One at a time: the key may change between two."""
        if len(self.buf) >= 12:
            size, seq = struct.unpack_from('>IQ', self.buf)
            if size > self.limit:
                raise ProtocolError('message too long')
            end = 12 + size + MAC_LENGTH
            if len(self.buf) < end:
                return None
            signed = bytes(self.buf[4:12 + size])
            if seq != self.seq or not hmac.compare_digest(bytes(self.buf[12 + size:end]), hmac.new(self.key, signed, hashlib.sha256).digest()):
                raise ProtocolError('bad message')
            self.seq += 1
            message = json.loads(signed[8:].decode('utf-8'))
            del self.buf[:end]
            return message
        return None
