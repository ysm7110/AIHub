-- [cc] HEAD moved during a run (`git pull`, checkout, merge … outside the app or by the AI): src/main/claudeCode/changes.ts,
--    rule in changesCore.ts. All but start_head are written in the same UPDATE as end_tree.
--    start_head = HEAD at the start: a commit, 'none' (private snapshot folder / no commit yet) or '?' (could not be
--                 read: the run is 'unknown'). NULL only in rows from before this column (read as before).
--    head_check = 'same' (no HEAD move during the run) | 'moved' (judged: excluded / mixed below) | 'unknown' (could
--                 not judge: every revert of the run is refused). NULL with a start_head = the end was never saved.
--    end_head   = result commit of the last move that brought changes in ('moved' only): base of the diff of mixed paths.
--    excluded   = JSON string[] of paths only that move brought: not the run's work (list, diff, review skip them).
--    mixed      = JSON string[] of paths the AI changed on top of what that move brought: kept in the list.
--    A path in excluded / mixed of a run is never reverted automatically, by that run or by an earlier one.
ALTER TABLE cc_run_changes ADD COLUMN start_head TEXT;
ALTER TABLE cc_run_changes ADD COLUMN head_check TEXT;
ALTER TABLE cc_run_changes ADD COLUMN end_head TEXT;
ALTER TABLE cc_run_changes ADD COLUMN excluded TEXT;
ALTER TABLE cc_run_changes ADD COLUMN mixed TEXT;
