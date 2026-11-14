-- [cc] 계획 먼저 받기 (Claude Code rooms): 1 = a request the user sends in the room starts in the CLI's plan mode.
-- Claude shows a plan card and changes nothing until the user presses [이대로 진행]; after that the room's own
-- permission level, rules and approval cards apply as always. 0 = off (default; every existing room).
ALTER TABLE cc_rooms ADD COLUMN plan_first INTEGER NOT NULL DEFAULT 0;
