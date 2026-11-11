-- [cc] Codex tab: rooms get an engine ('claude' | 'codex') and a Codex reasoning effort.
-- 0005 is reserved for the API tab (0005_api.sql). Existing rooms stay Claude Code rooms.
ALTER TABLE cc_rooms ADD COLUMN engine TEXT NOT NULL DEFAULT 'claude';   -- 'claude' | 'codex'
ALTER TABLE cc_rooms ADD COLUMN effort TEXT NOT NULL DEFAULT 'default';  -- codex: 'default' | 'low' | 'medium' | 'high'
CREATE INDEX IF NOT EXISTS idx_cc_rooms_engine ON cc_rooms (engine, updated_at);
