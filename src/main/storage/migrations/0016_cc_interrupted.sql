-- [cc] 끊긴 작업 알려 주고 이어가기 (src/main/claudeCode/runMarks.ts, interrupted.ts).
-- 1) One row per run while it works. state = 'running' until the run ends by itself (then the row is deleted).
--    A row that is still 'running' when the app starts belongs to a run that died with the app (reason 'crash');
--    on a normal quit the still-running runs are set to 'interrupted' / 'quit' before the database closes.
--    An 'interrupted' row is the notice shown above the room until the user continues it, closes it or sends a
--    new message (one per room: the newest). Nothing is ever started from these rows by itself.
CREATE TABLE IF NOT EXISTS cc_run_marks (
  run_id     TEXT PRIMARY KEY,
  room_id    TEXT NOT NULL REFERENCES cc_rooms (id) ON DELETE CASCADE,
  state      TEXT NOT NULL DEFAULT 'running',      -- 'running' | 'interrupted'
  reason     TEXT,                                 -- 'quit' | 'crash' (state = 'interrupted')
  started_at INTEGER NOT NULL,
  beat_at    INTEGER NOT NULL,                     -- last saved sign of life (quit: when the app closed)
  detail     TEXT,                                 -- JSON { engine, model?, effort?, sessionOk, prompt?, hadAtt?, noSnap?, changes? }
  log        TEXT,                                 -- JSON CcLogEntry[]: the progress log as last saved (every few seconds)
  message_id INTEGER                               -- the 'log' message written for it at the next start (NULL = not yet)
);
CREATE INDEX IF NOT EXISTS idx_cc_run_marks_room ON cc_run_marks (room_id, state);

-- 2) Messages waiting for a run to end ("끝나면 보내기"): text only, so they are still there after a restart
--    (shown on hold; never sent by themselves after a restart). Attached files are not kept.
CREATE TABLE IF NOT EXISTS cc_queue (
  room_id    TEXT PRIMARY KEY REFERENCES cc_rooms (id) ON DELETE CASCADE,
  items      TEXT NOT NULL,                        -- JSON [{ id, text, createdAt, att }]  att = number of attached files
  updated_at INTEGER NOT NULL
);
