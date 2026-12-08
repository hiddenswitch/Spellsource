-- Older clients appended a row each time the deck owner changed their Signature.
delete from spellsource.deck_player_attribute_tuples older
using spellsource.deck_player_attribute_tuples newer
where older.deck_id = newer.deck_id and older.attribute = newer.attribute and older.id < newer.id;

alter table spellsource.deck_player_attribute_tuples
    add constraint deck_player_attribute_tuples_deck_attribute_key unique (deck_id, attribute);
