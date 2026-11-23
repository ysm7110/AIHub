-- [cc] 자동 교차 검토 room override (Claude Code + Codex rooms). 'auto' = follow the global switch
-- (settings claudeCode.autoReview, default on), 'on' = always, 'off' = never. Review cards are role 'system'
-- messages with a "review" key in their content JSON (no schema change).
ALTER TABLE cc_rooms ADD COLUMN review_mode TEXT NOT NULL DEFAULT 'auto';
