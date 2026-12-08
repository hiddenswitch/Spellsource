alter table spellsource.rogue_choice
    add column pack_size integer not null default 1,
    add constraint rogue_choice_pack_size check (
        pack_size = 1 or (
            pack_size between 3 and 5
            and type = 'STANDARD'
            and can_pick = 1
            and not repopulate
            and cardinality(cards) = 3 * pack_size
        )
    );

comment on column spellsource.rogue_choice.pack_size is
    'Number of consecutive cards awarded together. Individual rewards have a pack size of one.';
