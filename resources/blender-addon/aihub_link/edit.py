# SPDX-License-Identifier: GPL-3.0-or-later
"""The second key, made only when the person wants AI Hub to change things. Standard library only, no bpy.

Diffie-Hellman with the 2048 bit group 14 of RFC 3526, a commitment first, then six digits that both screens show and
the person compares. Whoever sits in the middle of two connections gets two different numbers; whoever only passed the
messages on does not know the new keys. The other side is src/main/extTools/servers/blenderPipe.ts in AI Hub.
"""
import hashlib
import hmac
import secrets

GENERATOR = 2
PRIME = int(
    'FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74'
    '020BBEA63B139B22514A08798E3404DDEF9519B3CD3A431B302B0A6DF25F1437'
    '4FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED'
    'EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF05'
    '98DA48361C55D39A69163FA8FD24CF5F83655D23DCA3AD961C62F356208552BB'
    '9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B'
    'E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF695581718'
    '3995497CEA956AE515D2261898FA051015728E5A8AACAA68FFFFFFFFFFFFFFFF', 16)
SIZE = 256  # bytes of a public value and of the shared one


def fields(*parts):
    """every part with its length (4 bytes, big end first); text as UTF-8"""
    out = bytearray()
    for part in parts:
        raw = part.encode('utf-8') if isinstance(part, str) else bytes(part)
        out += len(raw).to_bytes(4, 'big') + raw
    return bytes(out)


def number(value):
    return value.to_bytes(SIZE, 'big')


def private():
    return secrets.randbits(320) | (1 << 319)


def public(x):
    return number(pow(GENERATOR, x, PRIME))


def commitment(b_public):
    return hashlib.sha256(fields('commit', b_public)).digest()


def shared(x, theirs):
    """theirs = the other's public value, exactly 256 bytes, between 2 and p - 2; else ValueError"""
    value = int.from_bytes(theirs, 'big')
    if len(theirs) != SIZE or not 2 <= value <= PRIME - 2:
        raise ValueError('bad public value')
    return number(pow(value, x, PRIME))


def values(z, nc, ns, hello, c, a, b):
    """(six digits, key app->blender, key blender->app). hello = the bytes of the hello text as it was sent."""
    t = hashlib.sha256(fields('1', 'app', 'blender', nc, ns, hello, c, a, b)).digest()

    def mac(*parts):
        return hmac.new(z, fields(*parts), hashlib.sha256).digest()

    digits = '%06d' % (int.from_bytes(mac('sas', t)[:8], 'big') % 1000000)
    return digits, mac('edit', 'a2b', t), mac('edit', 'b2a', t)
