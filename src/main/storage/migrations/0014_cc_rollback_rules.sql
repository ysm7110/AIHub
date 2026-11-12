-- [cc] 1) 되돌리기 지점 for work folders that are not git repositories: the snapshots of such a run live in a private
--    git folder under %APPDATA%\ai-hub\snapshots\<hash of the work folder> (never a .git inside the user's folder).
--    shadow = 1 marks those runs (repo = the work folder itself). Existing rows stay 0 (= the folder's own git repo).
ALTER TABLE cc_run_changes ADD COLUMN shadow INTEGER NOT NULL DEFAULT 0;

-- 2) One-level "되돌리기 취소" per room: the folder state right before the last revert (pre_tree, kept alive with
--    refs/aihub/undo/<room id>) and right after it (post_tree), the files it touched and the run logs it marked.
CREATE TABLE IF NOT EXISTS cc_revert_undo (
  room_id    TEXT PRIMARY KEY REFERENCES cc_rooms (id) ON DELETE CASCADE,
  undo_id    TEXT NOT NULL,
  repo       TEXT NOT NULL,
  shadow     INTEGER NOT NULL DEFAULT 0,
  pre_tree   TEXT NOT NULL,
  post_tree  TEXT NOT NULL,
  paths      TEXT NOT NULL,                        -- JSON string[]
  marks      TEXT NOT NULL,                        -- JSON { [runId]: string[] } paths marked 되돌림 by this revert
  message_id INTEGER,                              -- the system line carrying the [되돌리기 취소] button
  created_at INTEGER NOT NULL
);

-- 3) 승인 규칙 (Claude Code rooms): JSON [{ id, tool, match?, action }]. NULL = not converted yet: the room's
--    allowed_tools ("이 방에서 계속 허용") are read as allow rules. allowed_tools keeps being written (whole-tool
--    allow rules), so nothing is lost.
ALTER TABLE cc_rooms ADD COLUMN rules TEXT;
