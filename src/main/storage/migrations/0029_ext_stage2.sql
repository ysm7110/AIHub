-- [cc/ext] 외부 도구 2단계 2A (docs/plans/2026-12-26-external-tools-stage2.md, src/main/extTools/). A room that was switched on
-- before works as before: no row here = Claude 'ask', Codex 'ask', nothing paused, new rooms start switched off.
-- Permission values (ai_*): none | read | ask. Any other value (a newer app) is read as none. Judged in gateCore.ts judge().
-- ext_projects: what the person set for a project. project = the real folder, letter by letter
--   as in ext_menus. ext_rooms and ext_calls have it like that from now on too; their older rows have projectKey() of it.
--   guid = Unity's productGUID when new_rooms was last switched on ('' = it could not be read): another one there now = another
--   project in the same folder, so new rooms do not take anything over. new_rooms = "새 방에도 켜기": NULL = nobody decided yet
--   (switching the first room on makes it 1), 0 = off, 1 = on. ai_antigravity is not used yet.
CREATE TABLE IF NOT EXISTS ext_projects (
  server_id      TEXT NOT NULL,
  project        TEXT NOT NULL,
  guid           TEXT NOT NULL DEFAULT '',
  new_rooms      INTEGER,
  ai_claude      TEXT NOT NULL DEFAULT 'ask',
  ai_codex       TEXT NOT NULL DEFAULT 'ask',
  ai_antigravity TEXT NOT NULL DEFAULT 'read',
  PRIMARY KEY (server_id, project)
);

-- ext_common: paused = [모든 방 멈춤]. The rooms' own switches stay as they are.
CREATE TABLE IF NOT EXISTS ext_common (
  server_id TEXT PRIMARY KEY,
  paused    INTEGER NOT NULL DEFAULT 0
);

-- level = what this room may do at most: project (as the project says) | ask | read. Any other value = nothing.
ALTER TABLE ext_rooms ADD COLUMN level TEXT NOT NULL DEFAULT 'project';
