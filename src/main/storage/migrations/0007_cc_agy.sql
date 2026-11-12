-- [cc] Antigravity tab: rooms with engine 'antigravity' (cc_rooms.engine is free TEXT, no change needed there)
-- get an agy model slug ('' = agy default model). Claude / Codex rooms keep ''.
-- session_id holds the agy conversation_id for `--conversation <id>`.
-- Attachment records need no schema change: they live in cc_messages.content JSON ("attachments").
ALTER TABLE cc_rooms ADD COLUMN model_slug TEXT NOT NULL DEFAULT '';
