-- [cc] 캐시 만료 전 안내 (Claude Code rooms, src/main/claudeCode/cacheWarn.ts). 1 = on (default for every existing and
-- new room), 0 = the user switched it off in this room's settings.
ALTER TABLE cc_rooms ADD COLUMN cache_warn INTEGER NOT NULL DEFAULT 1;
