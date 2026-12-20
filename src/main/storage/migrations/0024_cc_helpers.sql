-- [cc] 도우미 (방에서 다른 AI 부르기, Claude Code + Codex rooms). See src/main/codex/collabCore.ts.
-- helpers  = comma list of the AIs this room may call: 'claude' | 'codex' | 'antigravity' (never the room's own engine;
--            '' = none, the default)
-- delegate = 'advice' (helpers read only, default) | 'edit' (Claude / Codex helpers may change files in the room folder;
--            only while the room's permission is 'edit')
-- quota_note = AI 잔여량 안내 switch of a Claude room (0 = off). A room with helpers gets the note anyway.
-- The old collab column (0023) is no longer read. Moved here without giving anything new:
--   Codex 'review' -> helpers claude + advice, 'dev' -> helpers claude + edit (advice when the room is not 'edit')
--   Claude 'on' (잔여량 안내 only) -> quota_note 1, NO helpers
ALTER TABLE cc_rooms ADD COLUMN helpers TEXT NOT NULL DEFAULT '';
ALTER TABLE cc_rooms ADD COLUMN delegate TEXT NOT NULL DEFAULT 'advice';
ALTER TABLE cc_rooms ADD COLUMN quota_note INTEGER NOT NULL DEFAULT 0;
UPDATE cc_rooms SET helpers = 'claude',
  delegate = CASE WHEN collab = 'dev' AND permission = 'edit' THEN 'edit' ELSE 'advice' END
  WHERE engine = 'codex' AND team_id IS NULL AND collab IN ('review', 'dev');
UPDATE cc_rooms SET quota_note = 1 WHERE engine = 'claude' AND collab = 'on';
