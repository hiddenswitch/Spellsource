create or replace function spellsource.check_rogue_game_start(deck_id text, game_id bigint) returns spellsource.rogue_run as
$$
declare
    rogue_run spellsource.rogue_run%rowtype;
begin
    update spellsource.rogue_run
    set game = game_id, state = 'IN_MATCH'
    where deck = deck_id and ended_at is null and state <> 'FINISHED'
    returning * into rogue_run;

    if found then
        return rogue_run;
    else
        return null;
    end if;
end;
$$ volatile language plpgsql;


create or replace function spellsource.check_rogue_game_end(game_id bigint, winning_user varchar(36)) returns spellsource.rogue_run as
$$
declare
    rogue_run spellsource.rogue_run%rowtype;
begin
    select * from spellsource.rogue_run where game = game_id for update into rogue_run;

    if not found then
        return null;
    end if;

    if rogue_run.state = 'FINISHED' then
        return rogue_run;
    end if;

    if rogue_run.state <> 'IN_MATCH' or rogue_run.ended_at is not null then
        return null;
    end if;

    if winning_user is distinct from rogue_run.player then
        if rogue_run.lives = 1 then
            update spellsource.rogue_run as r
            set ended_at = now(),
                state    = 'FINISHED',
                lives    = rogue_run.lives - 1
            where r.id = rogue_run.id;
            return null;
        end if;

        update spellsource.rogue_run as r
        set lives = rogue_run.lives - 1, state = 'PRE_MATCH'
        where r.id = rogue_run.id
        returning * into rogue_run;
    end if;

    return rogue_run;
end;
$$ volatile language plpgsql;
