-- [cc/ext] 외부 도구 2B "일부 자동 허용" (docs/plans/2026-12-28-external-tools-2b.md, src/main/extTools/). ai_claude / ai_codex may also hold
-- 'auto' from now on (judged in gateCore.ts judge(); an older app reads it as no access). ext_rooms.level never holds 'auto'.
-- auto_new_rooms = "일부 자동 허용도 새 방에 넘기기": 0 = a new room asks every time (its level is stored as 'ask'), 1 = as the project says.
-- It must not come back to life quietly: it goes back to 0 with "새 방에도 켜기", with the last AI that has 'auto', and when the
-- folder is confirmed for another project (guid). A trigger, so that it also holds while an older app uses this file.
ALTER TABLE ext_projects ADD COLUMN auto_new_rooms INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER IF NOT EXISTS ext_projects_auto_new_rooms AFTER UPDATE ON ext_projects
WHEN NEW.auto_new_rooms <> 0
  AND (NEW.new_rooms IS NOT 1 OR NEW.guid <> OLD.guid OR (NEW.ai_claude <> 'auto' AND NEW.ai_codex <> 'auto'))
BEGIN
  UPDATE ext_projects SET auto_new_rooms = 0 WHERE server_id = NEW.server_id AND project = NEW.project;
END;
