# SPDX-License-Identifier: GPL-3.0-or-later
"""A named pipe client that never blocks Blender: _winapi (part of CPython) overlapped I/O, no threads.

A plain open() of the pipe does not work: a read that waits holds back every write on the same handle.
"""
import _winapi

GENERIC_READ = 0x80000000
GENERIC_WRITE = 0x40000000
# whoever owns the pipe must not be able to act as this Windows user (SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS)
NO_IMPERSONATION = 0x00100000


class Pipe:
    def __init__(self, name):
        """Raises OSError when there is no such pipe (or it is busy)."""
        self.h = _winapi.CreateFile(name, GENERIC_READ | GENERIC_WRITE, 0, _winapi.NULL, _winapi.OPEN_EXISTING,
                                    _winapi.FILE_FLAG_OVERLAPPED | NO_IMPERSONATION, _winapi.NULL)
        self.reading = None
        self.writing = None
        self.out = []

    def send(self, data):
        self.out.append(data)
        self._write()

    def _write(self):
        while True:
            if self.writing:
                if _winapi.WaitForSingleObject(self.writing.event, 0) != _winapi.WAIT_OBJECT_0:
                    return
                self.writing.GetOverlappedResult(False)
                self.writing = None
            if not self.out:
                return
            self.writing, _ = _winapi.WriteFile(self.h, self.out.pop(0), overlapped=True)

    def receive(self, limit=4 * 1024 * 1024):
        """What has arrived (b'' = nothing). Raises OSError when the other side is gone."""
        self._write()
        got = []
        size = 0
        while size < limit:
            if not self.reading:
                self.reading, _ = _winapi.ReadFile(self.h, 65536, overlapped=True)
            if _winapi.WaitForSingleObject(self.reading.event, 0) != _winapi.WAIT_OBJECT_0:
                break
            self.reading.GetOverlappedResult(False)
            data = bytes(self.reading.getbuffer() or b'')
            self.reading = None
            got.append(data)
            size += len(data)
        return b''.join(got)

    def close(self):
        if self.h is None:
            return
        for ov in (self.reading, self.writing):
            if ov:
                try:
                    ov.cancel()
                    ov.GetOverlappedResult(True)
                except OSError:
                    pass
        self.reading = self.writing = None
        self.out = []
        _winapi.CloseHandle(self.h)
        self.h = None
