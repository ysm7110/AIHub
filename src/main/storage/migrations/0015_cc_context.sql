-- [cc] 대화 용량 (context meter): how full the room's conversation is, as last reported by its CLI.
-- JSON { "used": tokens now in the conversation, "window": the model's limit or null (unknown), "at": epoch ms,
-- "approx": true when the number is only an upper estimate }. NULL = not known yet (no run since this feature,
-- or a new conversation). Written at the end of a run (and while it runs); cleared when the session restarts.
ALTER TABLE cc_rooms ADD COLUMN context TEXT;
