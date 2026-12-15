-- [cc] Claude 협업 room setting (Codex rooms only). 'off' = Codex cannot call ask_claude by itself (default),
-- 'review' = Claude reads only, 'dev' = Claude may edit files in the room folder (only while the room is 수정 허용).
-- See src/main/codex/collabCore.ts.
ALTER TABLE cc_rooms ADD COLUMN collab TEXT NOT NULL DEFAULT 'off';
