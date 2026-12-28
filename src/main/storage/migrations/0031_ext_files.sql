-- [cc/ext] 외부 도구 3단계 Blender (docs/plans/2026-12-28-external-tools-blender.md, src/main/extTools/). Blender's switches and permissions
-- belong to the room's work folder (`project`), its work to one .blend file in it.
-- ext_rooms.file = the file the person last picked for the room, real path ('' = none, or not saved yet). Only a reminder: which open
--   file a room works on is held in memory, and it is picked again after it was reopened, saved as another one or connected anew.
-- ext_calls.file = the file the call was about ('' = the program has none like it, or not saved yet).
ALTER TABLE ext_rooms ADD COLUMN file TEXT NOT NULL DEFAULT '';
ALTER TABLE ext_calls ADD COLUMN file TEXT NOT NULL DEFAULT '';
