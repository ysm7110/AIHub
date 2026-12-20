-- [cc] 처음 켤 때 한 번 옮기기 (src/main/claudeCode/roomHelpers.ts moveRegistrationOnce), kept in the database.
-- helper_move = 1: this room may get helpers from the one-time move. Only rooms that exist NOW and were eligible
--   (Claude, not AI 회의, not 읽기만, no helpers yet). Rooms made later stay 0; a person who saves the room's settings
--   or its helpers clears it (a helper someone switched off is never switched on again by the move).
-- cc_helper_move: one row once the move has been decided (done in the same transaction as the room changes, so a
--   retry after a crash can never give helpers twice).
ALTER TABLE cc_rooms ADD COLUMN helper_move INTEGER NOT NULL DEFAULT 0;
UPDATE cc_rooms SET helper_move = 1
  WHERE engine = 'claude' AND team_id IS NULL AND permission <> 'read' AND helpers = '';
CREATE TABLE cc_helper_move (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  done_at INTEGER NOT NULL,
  matched INTEGER NOT NULL,
  rooms INTEGER NOT NULL,
  templates INTEGER NOT NULL
);
