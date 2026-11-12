-- [cc] Exact model a room really used: the full model id the CLI reported at the room's last run (e.g.
-- 'claude-opus-5-5' for a room set to the alias 'opus' or to 기본). '' = not run yet / unknown. Cleared when the
-- room's model setting changes. Existing rooms keep working as they are (model / model_slug are untouched).
ALTER TABLE cc_rooms ADD COLUMN last_model TEXT NOT NULL DEFAULT '';
