-- [cc] AI 회의 (team chat tab, kind 'team'): Claude Code / Codex / Antigravity talk in one meeting room.
-- 1) The meeting room itself (settings). Sections of the team tab live in cc_sections with engine = 'team'.
CREATE TABLE IF NOT EXISTS cc_teams (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  cwd              TEXT NOT NULL,
  mode             TEXT NOT NULL DEFAULT 'discuss',   -- 'discuss' | 'review' | 'mention'
  max_rounds       INTEGER NOT NULL DEFAULT 3,        -- 1..10
  pause_each_round INTEGER NOT NULL DEFAULT 1,        -- 1 = wait for [다음 라운드] after every round
  writer           TEXT,                              -- engine allowed to edit files; NULL = everyone read-only
  section_id       TEXT REFERENCES cc_sections (id) ON DELETE SET NULL,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

-- 2) Participants are ordinary engine rooms (own CLI session, messages, run logs, changed files) marked with the
--    meeting they belong to. They are hidden from the engine tabs and deleted with the meeting.
ALTER TABLE cc_rooms ADD COLUMN team_id TEXT REFERENCES cc_teams (id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_cc_rooms_team ON cc_rooms (team_id);

-- speaking order + the last meeting message each participant has already been given (only newer ones are sent)
CREATE TABLE IF NOT EXISTS cc_team_members (
  team_id  TEXT NOT NULL REFERENCES cc_teams (id) ON DELETE CASCADE,
  engine   TEXT NOT NULL,
  room_id  TEXT NOT NULL REFERENCES cc_rooms (id) ON DELETE CASCADE,
  sort     INTEGER NOT NULL DEFAULT 0,
  seen_id  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (team_id, engine)
);

-- 3) The meeting transcript (user, system notes, one row per participant remark). content = JSON
--    { text, round?, ref?: { roomId, runId }, log?, error? }
CREATE TABLE IF NOT EXISTS cc_team_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id    TEXT NOT NULL REFERENCES cc_teams (id) ON DELETE CASCADE,
  speaker    TEXT NOT NULL,                           -- 'user' | 'system' | 'claude' | 'codex' | 'antigravity'
  content    TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cc_team_messages_team ON cc_team_messages (team_id, id);
