-- [cc] Claude Code tab: rooms (work folder + model + permission level) and their messages.
CREATE TABLE IF NOT EXISTS cc_rooms (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  cwd           TEXT NOT NULL,
  model         TEXT NOT NULL DEFAULT 'default',   -- 'default' | 'opus' | 'sonnet' | 'haiku'
  permission    TEXT NOT NULL DEFAULT 'ask',       -- 'read' | 'ask' | 'edit'
  allowed_tools TEXT NOT NULL DEFAULT '[]',        -- JSON array of tool names
  session_id    TEXT,                              -- Claude Code session to resume
  created_at    INTEGER NOT NULL,                  -- epoch ms
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cc_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id    TEXT NOT NULL REFERENCES cc_rooms (id) ON DELETE CASCADE,
  role       TEXT NOT NULL,                        -- 'user' | 'assistant' | 'tool' | 'system' | 'error'
  content    TEXT NOT NULL,                        -- JSON { text, tool? }
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cc_messages_room ON cc_messages (room_id, id);
