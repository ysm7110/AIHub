-- [cc] 1) Compare send: rooms that answered the same question side by side share a compare group id
--    (the origin room + one room per other engine, same work folder). NULL = not linked.
ALTER TABLE cc_rooms ADD COLUMN compare_group_id TEXT;
CREATE INDEX IF NOT EXISTS idx_cc_rooms_compare ON cc_rooms (compare_group_id);

-- 2) Scheduled runs (main-side scheduler, only while the app runs). rule = JSON (CcScheduleRule).
--    Deleting a room deletes its schedules (and their history).
CREATE TABLE IF NOT EXISTS cc_schedules (
  id          TEXT PRIMARY KEY,
  room_id     TEXT NOT NULL REFERENCES cc_rooms (id) ON DELETE CASCADE,
  prompt      TEXT NOT NULL,
  rule        TEXT NOT NULL,                 -- JSON: {"type":"daily","time":"09:00"} ...
  enabled     INTEGER NOT NULL DEFAULT 1,
  next_run_at INTEGER,                       -- epoch ms; NULL = nothing planned (off / one-shot done)
  last_run_at INTEGER,
  last_status TEXT,                          -- CcScheduleStatus
  last_note   TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cc_schedules_room ON cc_schedules (room_id);
CREATE INDEX IF NOT EXISTS idx_cc_schedules_next ON cc_schedules (enabled, next_run_at);

-- history of every attempt (runs and skips); also used for the daily run cap
CREATE TABLE IF NOT EXISTS cc_schedule_runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_id TEXT NOT NULL REFERENCES cc_schedules (id) ON DELETE CASCADE,
  room_id     TEXT NOT NULL,
  at          INTEGER NOT NULL,              -- epoch ms
  status      TEXT NOT NULL,                 -- CcScheduleStatus
  note        TEXT NOT NULL DEFAULT '',
  caught_up   INTEGER NOT NULL DEFAULT 0     -- 1 = missed while the app was off, run once at start
);
CREATE INDEX IF NOT EXISTS idx_cc_schedule_runs_at ON cc_schedule_runs (at);
CREATE INDEX IF NOT EXISTS idx_cc_schedule_runs_sched ON cc_schedule_runs (schedule_id, at);
