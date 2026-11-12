-- [cc] Room sections (user folders in the room sidebar), one list per engine tab.
-- Deleting a section moves its rooms to "섹션 없음" (section_id = NULL; main also clears it explicitly).
CREATE TABLE IF NOT EXISTS cc_sections (
  id         TEXT PRIMARY KEY,
  engine     TEXT NOT NULL,                 -- 'claude' | 'codex' | 'antigravity'
  name       TEXT NOT NULL,
  sort       INTEGER NOT NULL DEFAULT 0,    -- ascending = top to bottom
  collapsed  INTEGER NOT NULL DEFAULT 0,    -- 1 = folded in the sidebar
  created_at INTEGER NOT NULL               -- epoch ms
);
CREATE INDEX IF NOT EXISTS idx_cc_sections_engine ON cc_sections (engine, sort);

ALTER TABLE cc_rooms ADD COLUMN section_id TEXT REFERENCES cc_sections (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_cc_rooms_section ON cc_rooms (section_id);
