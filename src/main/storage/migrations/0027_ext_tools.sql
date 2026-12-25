-- [cc/ext] 외부 도구 연동 (src/main/extTools/). Both tables go with the room.
-- ext_rooms: a room's switch per external program. project = the real project folder it was switched on for (another
--   folder = it does not count). blocked = [이 방의 연결 차단], kept until the person lifts it.
CREATE TABLE IF NOT EXISTS ext_rooms (
  room_id   TEXT NOT NULL REFERENCES cc_rooms (id) ON DELETE CASCADE,
  server_id TEXT NOT NULL,
  on_off    INTEGER NOT NULL DEFAULT 0,
  blocked   INTEGER NOT NULL DEFAULT 0,
  project   TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (room_id, server_id)
);

-- ext_calls: what was called and how it ended. NEVER the values sent, the results, error texts or tickets.
--   kind = read | change; decision = auto | allowed | refused; outcome = '' (not run) | ok | fail | unsure;
--   reason = why refused (ExtRefuse in gateCore.ts). Kept 30 days, at most 2,000 rows (store.ts).
CREATE TABLE IF NOT EXISTS ext_calls (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  at        INTEGER NOT NULL,
  room_id   TEXT NOT NULL REFERENCES cc_rooms (id) ON DELETE CASCADE,
  run_id    TEXT NOT NULL,
  ai        TEXT NOT NULL,
  server_id TEXT NOT NULL,
  project   TEXT NOT NULL,
  tool      TEXT NOT NULL,
  kind      TEXT NOT NULL,
  decision  TEXT NOT NULL,
  outcome   TEXT NOT NULL,
  reason    TEXT NOT NULL,
  ms        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ext_calls_at ON ext_calls (at);
CREATE INDEX IF NOT EXISTS idx_ext_calls_room ON ext_calls (room_id);
