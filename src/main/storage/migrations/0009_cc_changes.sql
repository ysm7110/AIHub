-- [cc] 1) Changed-files tracking: git tree snapshots taken at the start / end of each run (src/main/claudeCode/changes.ts).
--    The trees are also kept alive in the repository with refs/aihub/<runId>/start|end (pruned to 50 runs per room).
--    The file list shown in the chat lives in the run log JSON ($.log.changes); this table is the trusted source for
--    diff / revert (the renderer never passes tree ids).
CREATE TABLE IF NOT EXISTS cc_run_changes (
  run_id     TEXT PRIMARY KEY,
  room_id    TEXT NOT NULL REFERENCES cc_rooms (id) ON DELETE CASCADE,
  repo       TEXT NOT NULL,                        -- git top-level folder (absolute)
  start_tree TEXT NOT NULL,
  end_tree   TEXT,                                 -- NULL while running / when the end snapshot failed
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cc_run_changes_room ON cc_run_changes (room_id, created_at);

-- 2) Conversation search: trigram full-text index over user / assistant message text (substring match, any language).
--    rowid = cc_messages.id. Kept in sync by triggers (room deletes cascade to cc_messages and fire the delete trigger).
CREATE VIRTUAL TABLE IF NOT EXISTS cc_msg_fts USING fts5 (text, tokenize = 'trigram');

INSERT INTO cc_msg_fts (rowid, text)
  SELECT id, coalesce(json_extract(content, '$.text'), '')
    FROM cc_messages
   WHERE role IN ('user', 'assistant') AND json_valid(content);

CREATE TRIGGER IF NOT EXISTS cc_msg_fts_ai AFTER INSERT ON cc_messages
  WHEN new.role IN ('user', 'assistant') AND json_valid(new.content)
BEGIN
  INSERT INTO cc_msg_fts (rowid, text) VALUES (new.id, coalesce(json_extract(new.content, '$.text'), ''));
END;

CREATE TRIGGER IF NOT EXISTS cc_msg_fts_ad AFTER DELETE ON cc_messages
  WHEN old.role IN ('user', 'assistant')
BEGIN
  DELETE FROM cc_msg_fts WHERE rowid = old.id;
END;

CREATE TRIGGER IF NOT EXISTS cc_msg_fts_au AFTER UPDATE OF content ON cc_messages
  WHEN new.role IN ('user', 'assistant')
BEGIN
  DELETE FROM cc_msg_fts WHERE rowid = old.id;
  INSERT INTO cc_msg_fts (rowid, text)
    SELECT new.id, coalesce(json_extract(new.content, '$.text'), '') WHERE json_valid(new.content);
END;
