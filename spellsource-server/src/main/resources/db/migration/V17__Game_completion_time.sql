alter table spellsource.games add column completed_at timestamptz;
create function spellsource.record_game_completion_time() returns trigger language plpgsql as $$
begin
    if new.status = 'FINISHED' and old.status is distinct from new.status then
        new.completed_at := clock_timestamp();
    end if;
    return new;
end;
$$;
create trigger game_completion_time before update of status on spellsource.games
    for each row execute function spellsource.record_game_completion_time();
