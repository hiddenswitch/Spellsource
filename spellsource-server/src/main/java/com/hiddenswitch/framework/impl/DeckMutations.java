package com.hiddenswitch.framework.impl;

import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.Legacy;
import com.hiddenswitch.framework.graphql.DecksUpdateInput;
import com.hiddenswitch.spellsource.rpc.Spellsource.DecksGetResponse;
import com.hiddenswitch.spellsource.rpc.Spellsource.PlayerEntityAttributesMessage.PlayerEntityAttributes;
import io.vertx.core.Future;
import io.vertx.sqlclient.Tuple;
import net.demilich.metastone.game.cards.CardCatalogue;
import net.demilich.metastone.game.decks.DeckCreateRequest;

import java.util.List;
import java.util.UUID;
import java.util.NoSuchElementException;

/** Each GraphQL mutation is one SQL statement. No read before the write, cache invalidation or second fetch. */
final class DeckMutations {
	private DeckMutations() {}

	// Data-modifying CTEs share a snapshot. Compose the new inventory from RETURNING rows,
	// never by re-reading the base tables and hoping to see writes from the same statement.
	private static final String RESULT = """
			select d.*,
				coalesce((select jsonb_agg(jsonb_build_array(id,card_id) order by id) from cards),'[]'::jsonb) cards,
				coalesce((select jsonb_agg(jsonb_build_array(attribute,string_value) order by attribute) from attributes),'[]'::jsonb) attributes
			from changed d
			""";
	private static final String CREATE = """
			with changed as (
				insert into spellsource.decks(id,created_by,last_edited_by,name,hero_class,format,deck_type)
				values ($2,$1,$1,$3,$4,$5,1) returning *
			), cards as (
				insert into spellsource.cards_in_deck(deck_id,card_id)
				select d.id,c.card_id from changed d cross join unnest($6::text[]) c(card_id)
				returning id,card_id
			), attributes as (
				select attribute,string_value from spellsource.deck_player_attribute_tuples where false
			)
			""" + RESULT;

	private static final String DUPLICATE = """
			with source as (
				select * from spellsource.decks
				where id=$2 and not trashed and deck_type=1
					and (created_by=$1 or is_premade or permitted_to_duplicate)
			), changed as (
				insert into spellsource.decks(id,created_by,last_edited_by,name,hero_class,format,deck_type)
				select $3,$1,$1,name || ' Copy',hero_class,format,deck_type from source returning *
			), cards as (
				insert into spellsource.cards_in_deck(deck_id,card_id)
				select d.id,c.card_id from changed d cross join spellsource.cards_in_deck c
				where c.deck_id=$2 order by c.id returning id,card_id
			), attributes as (
				insert into spellsource.deck_player_attribute_tuples(deck_id,attribute,string_value)
				select d.id,a.attribute,a.string_value from changed d cross join spellsource.deck_player_attribute_tuples a
				where a.deck_id=$2 returning attribute,string_value
			)
			""" + RESULT;

	private static final String UPDATE = """
			with changed as (
				update spellsource.decks set last_edited_by=$1, name=coalesce($3,name), hero_class=coalesce($4,hero_class)
				where id=$2 and created_by=$1 and not trashed and not is_premade and deck_type=1 returning *
			), remaining as (
				select c.id,c.card_id,row_number() over (partition by c.card_id order by c.id) as copy
				from spellsource.cards_in_deck c join changed d on d.id=c.deck_id
				where not (c.id=any($5::bigint[]))
			), pulls as (
				select card_id,count(*) copies from unnest($6::text[]) as ids(card_id) group by card_id
			), removed as (
				delete from spellsource.cards_in_deck c using changed d
				where c.deck_id=d.id and (c.id=any($5::bigint[]) or c.id in (
					select r.id from remaining r join pulls p on r.card_id=p.card_id and r.copy<=p.copies
				)) returning c.id
			), added as (
				insert into spellsource.cards_in_deck(deck_id,card_id)
				select d.id,c.card_id from changed d cross join unnest($7::text[]) c(card_id)
				returning id,card_id
			), cards as (
				select id,card_id from remaining where id not in (select id from removed)
				union all select id,card_id from added
			), cleared as (
				delete from spellsource.deck_player_attribute_tuples a using changed d
				where a.deck_id=d.id and a.attribute=$8 and $9::text is null
			), assigned as (
				insert into spellsource.deck_player_attribute_tuples(deck_id,attribute,string_value)
				select d.id,$8,$9 from changed d where $9::text is not null
				on conflict (deck_id,attribute) do update set string_value=excluded.string_value
				returning attribute,string_value
			), attributes as (
				select a.attribute,a.string_value from spellsource.deck_player_attribute_tuples a
				join changed d on a.deck_id=d.id where a.attribute is distinct from $8
				union all select attribute,string_value from assigned
			)
			""" + RESULT;

	private static final String DELETE = "with source as (" + Legacy.VISIBLE_DECKS + """
				and d.id=$2 and d.deck_type=1
			), trashed as (
				update spellsource.decks d set trashed=true,last_edited_by=$1 from source s
				where s.id=d.id and s.created_by=$1 and not s.is_premade returning d.id
			), hidden as (
				insert into spellsource.deck_shares(deck_id,share_recipient_id,trashed_by_recipient)
				select id,$1,true from source where is_premade or created_by<>$1
				on conflict (deck_id,share_recipient_id) do update set trashed_by_recipient=true returning deck_id
			)
			select id from trashed union all select deck_id from hidden
			""";

	private static <T> List<T> items(List<T> values) {
		return values == null ? List.of() : values;
	}

	// Allow incomplete drafts, but never write card identifiers the live game cannot resolve.
	private static void checkCards(CardCatalogue catalogue, List<String> cards) {
		for (String id : items(cards)) {
			try {
				if (catalogue.getCardDescription(id) != null) continue;
			} catch (NullPointerException | NoSuchElementException unavailable) {
				throw new IllegalArgumentException("This card is unavailable: " + id, unavailable);
			}
			throw new IllegalArgumentException("This card is unavailable: " + id);
		}
	}

	private static Future<DecksGetResponse> write(CardCatalogue catalogue, String sql, Tuple params) {
		return Environment.sqlClient().preparedQuery(sql).execute(params).map(rows -> {
			if (rows.size() != 1) throw new IllegalArgumentException("Deck unavailable");
			return Legacy.deckFromRow(catalogue, rows.iterator().next());
		});
	}

	static Future<DecksGetResponse> create(CardCatalogue catalogue, String user, DeckCreateRequest request) {
		checkCards(catalogue, request.getCardIds());
		var name = request.getName().strip();
		if (name.isEmpty()) return Future.failedFuture("Enter a deck name");
		var params = Tuple.of(user, UUID.randomUUID().toString(), name, request.getHeroClass(),
				request.getFormat(), request.getCardIds().toArray(String[]::new));
		return write(catalogue, CREATE, params);
	}

	static Future<DecksGetResponse> update(CardCatalogue catalogue, String user, DecksUpdateInput input) {
		checkCards(catalogue, input.getPushCardIds());
		var assignment = input.getSetPlayerEntityAttribute();
		var unset = input.getUnsetPlayerEntityAttribute();
		if (assignment != null && unset != null) return Future.failedFuture("Choose one attribute change");
		String key = assignment == null ? unset : assignment.getAttribute().name();
		Integer attribute = key == null ? null : PlayerEntityAttributes.valueOf(key).getNumber();
		String name = input.getSetName() == null ? null : input.getSetName().strip();
		if (name != null && name.isEmpty()) return Future.failedFuture("Enter a deck name");
		var params = Tuple.of(user, input.getDeckId(), name, input.getSetHeroClass())
				.addArrayOfLong(items(input.getPullAllInventoryIds()).toArray(Long[]::new))
				.addArrayOfString(items(input.getPullAllCardIds()).toArray(String[]::new))
				.addArrayOfString(items(input.getPushCardIds()).toArray(String[]::new))
				.addInteger(attribute).addString(assignment == null ? null : assignment.getStringValue());
		return write(catalogue, UPDATE, params);
	}

	static Future<DecksGetResponse> duplicate(CardCatalogue catalogue, String user, String deckId) {
		return write(catalogue, DUPLICATE, Tuple.of(user, deckId, UUID.randomUUID().toString()));
	}

	static Future<Boolean> delete(String user, String deckId) {
		return Environment.sqlClient().preparedQuery(DELETE).execute(Tuple.of(user, deckId)).map(rows -> rows.size() == 1);
	}
}
