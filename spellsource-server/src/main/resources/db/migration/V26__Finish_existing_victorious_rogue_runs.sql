-- Older servers recorded the eighth victory before attempting to close the run.
-- Use the repair time when no completion timestamp was recorded.
update spellsource.rogue_run
set state = 'FINISHED',
    ended_at = coalesce(ended_at, current_timestamp)
where bosses_defeated >= 8
  and state <> 'FINISHED'
  and lives > 0;
