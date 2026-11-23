-- [cc] Unity 연결 'AI 안내' (Claude Code + Codex rooms). 0 = off (default). On: config/unity.default.json hint
-- (+ unity.user.json) is added to the system prompt (Claude) / to the first message of a thread (Codex).
ALTER TABLE cc_rooms ADD COLUMN unity_hint INTEGER NOT NULL DEFAULT 0;
