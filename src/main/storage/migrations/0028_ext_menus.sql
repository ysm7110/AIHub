-- [cc/ext] 고른 Unity 메뉴 (docs/plans/2026-12-26-unity-custom-menu.md, src/main/extTools/servers/unityMenus.ts).
-- ext_menus: the menus of a project the person lets its AIs ASK for (every call still needs its card). They belong to the
--   project, not to a room, and stay when a room is deleted. project = the real folder, letter by letter (not projectKey(): Game and game may be two); path = as the program
--   lists it; file = the script it is written in (Assets/…); hash = sha256 of that whole file when it was picked: another
--   content = not allowed any more. Picked again = a new row with a new id, so an open card of the old one is never good again.
-- ext_calls (0027) has one more outcome since then: 'called' = the program took the call, what came of it is not known.
CREATE TABLE IF NOT EXISTS ext_menus (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id TEXT NOT NULL,
  project   TEXT NOT NULL,
  path      TEXT NOT NULL,
  file      TEXT NOT NULL,
  hash      TEXT NOT NULL,
  picked_at INTEGER NOT NULL,
  UNIQUE (server_id, project, path)
);
