-- The opponent deck is reused for each match. Keep the original encounter and its
-- card list so a preview, a retry and the actual match all describe the same boss.
create table spellsource.rogue_boss_encounter (
    run_id bigint not null references spellsource.rogue_run(id) on delete cascade,
    level integer not null check (level between 1 and 8),
    name text not null,
    hero_class text not null,
    cards text[] not null,
    primary key (run_id, level)
);
comment on table spellsource.rogue_boss_encounter is '@omit';
alter table spellsource.rogue_boss_encounter enable row level security;
revoke all on spellsource.rogue_boss_encounter from public, website;

-- Earlier runs only retained the current opponent. Preserve its exact card list.
insert into spellsource.rogue_boss_encounter (run_id, level, name, hero_class, cards)
select r.id, r.bosses_defeated + 1, d.hero_class, d.hero_class,
       array(select c.card_id from spellsource.cards_in_deck c where c.deck_id = d.id and c.card_id !~ '^level_[0-9]+$')
from spellsource.rogue_run r join spellsource.decks d on d.id = r.opponent_deck
where r.bosses_defeated < 8 and d.hero_class <> '';

create function spellsource.prepare_rogue_boss(run bigint, encounter_level integer, candidate jsonb, preview jsonb)
returns void language plpgsql set search_path = pg_catalog, spellsource as $$
declare
    opponent text;
    boss spellsource.rogue_boss_encounter;
begin
    select opponent_deck into strict opponent from spellsource.rogue_run where id = run for update;
    insert into spellsource.rogue_boss_encounter (run_id, level, name, hero_class, cards)
    select run, encounter_level + offset_level, spec->>'name', spec->>'heroClass',
           array(select jsonb_array_elements_text(spec->'cards'))
    from (values (0, candidate), (1, preview)) plans(offset_level, spec)
    where encounter_level + offset_level <= 8
    on conflict (run_id, level) do nothing;

    select * into strict boss from spellsource.rogue_boss_encounter where run_id = run and level = encounter_level;
    update spellsource.decks set hero_class = boss.hero_class where id = opponent;
    perform spellsource.set_cards_in_deck(opponent, array_append(boss.cards, 'level_' || encounter_level));
end
$$;
comment on function spellsource.prepare_rogue_boss(bigint, integer, jsonb, jsonb) is '@omit';
revoke all on function spellsource.prepare_rogue_boss(bigint, integer, jsonb, jsonb) from public, website;

-- Each array index corresponds to an encounter, including a null entry when the
-- original deck from a pre-migration match can no longer be recovered.
create function spellsource.rogue_run_boss_names(rr spellsource.rogue_run)
returns text[] language sql stable security definer set search_path = pg_catalog, spellsource as $$
    select array(
        select encounter.name
        from spellsource.rogue_run r
        cross join lateral generate_series(1, least(8, r.bosses_defeated + 2)) as levels(n)
        left join spellsource.rogue_boss_encounter encounter on encounter.run_id = r.id and encounter.level = n
        where r.id = rr.id and r.player = spellsource.get_user_id()
        order by n
    );
$$;
revoke all on function spellsource.rogue_run_boss_names(spellsource.rogue_run) from public;
grant execute on function spellsource.rogue_run_boss_names(spellsource.rogue_run) to website;
