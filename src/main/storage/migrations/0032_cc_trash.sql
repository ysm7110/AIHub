-- [cc] 방 휴지통 (docs/plans/2026-12-28-room-trash.md, src/main/claudeCode/trash.ts): epoch ms the room was moved to the trash,
-- NULL = an ordinary room. The row and everything that hangs on it (messages, changed files, schedules, 외부 도구) stay
-- until the room is deleted for good. Whoever reads cc_rooms directly decides whether trashed rooms count.
ALTER TABLE cc_rooms ADD COLUMN deleted_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_cc_rooms_deleted ON cc_rooms (deleted_at) WHERE deleted_at IS NOT NULL;
