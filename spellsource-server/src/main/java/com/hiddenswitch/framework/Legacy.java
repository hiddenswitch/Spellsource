package com.hiddenswitch.framework;

import com.hiddenswitch.framework.impl.BindAll;
import com.hiddenswitch.framework.impl.WeakVertxMap;
import com.hiddenswitch.spellsource.rpc.Spellsource.*;
import com.hiddenswitch.spellsource.rpc.VertxHiddenSwitchSpellsourceAPIServiceGrpcServer.HiddenSwitchSpellsourceAPIServiceApi;
import io.github.classgraph.ClassGraph;
import io.github.classgraph.ScanResult;
import io.vertx.core.Future;
import io.vertx.core.Vertx;
import io.vertx.core.streams.ReadStream;
import io.vertx.core.streams.WriteStream;
import io.vertx.grpc.server.GrpcServerRequest;
import io.vertx.sqlclient.Row;
import io.vertx.sqlclient.SqlClient;
import io.vertx.sqlclient.Tuple;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.cards.Card;
import net.demilich.metastone.game.cards.CardCatalogue;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import net.demilich.metastone.game.decks.DeckCreateRequest;
import net.demilich.metastone.game.decks.GameDeck;
import net.demilich.metastone.game.entities.heroes.HeroClass;
import net.demilich.metastone.game.spells.desc.condition.Condition;
import net.demilich.metastone.game.spells.desc.condition.ConditionArg;

import java.io.IOException;
import java.util.*;

import static java.util.stream.Collectors.toList;

public class Legacy {
	private static final WeakVertxMap<List<DeckCreateRequest>> PREMADE_DECKS = new WeakVertxMap<>(Legacy::getPremadeDecksPrivate);

	public static BindAll<HiddenSwitchSpellsourceAPIServiceApi> services() {
		return new HiddenSwitchSpellsourceAPIServiceApi() {
			@Override
			public void subscribeGame(GrpcServerRequest<ClientToServerMessage, ServerToClientMessage> grpcServerRequest, ReadStream<ClientToServerMessage> request, WriteStream<ServerToClientMessage> response) {
				request.pause();
				var userId = grpcServerRequest.routingContext().user().subject();
				Games.subscribeGame(userId, grpcServerRequest, response);
			}
		}::bindAll;
	}

	// The card list, its owner and its attributes must come from the same database snapshot.
	// $1 is always the authenticated player. EXISTS avoids multiplying cards by shares.
	public static final String VISIBLE_DECKS = """
			select d.* from spellsource.decks d
			left join spellsource.deck_shares s on s.deck_id=d.id and s.share_recipient_id=$1
			where not d.trashed and (
				($1::text is null and d.is_premade and d.deck_type=1) or d.created_by=$1 or
				(not coalesce(s.trashed_by_recipient,false) and
					((not d.is_premade and s.deck_id is not null) or
					 (d.is_premade and (
						exists(select 1 from keycloak.user_attribute where user_id=$1 and name='%s' and value='%s')
						or exists(select 1 from spellsource.bot_users where id=$1)
					 ))))
			)
			""".formatted(Accounts.SHOW_PREMADE_DECKS, Accounts.WITH_PREMADE_DECKS);
	private static final String LISTED = VISIBLE_DECKS + " and d.deck_type <> " + InventoryCollection.InventoryCollectionDeckType.ROGUE_VALUE;
	private static final String READ_DECKS = """
			select d.*,
				coalesce((select jsonb_agg(jsonb_build_array(c.id,c.card_id) order by c.id)
					from spellsource.cards_in_deck c where c.deck_id=d.id),'[]'::jsonb) cards,
				coalesce((select jsonb_agg(jsonb_build_array(a.attribute,a.string_value) order by a.attribute)
					from spellsource.deck_player_attribute_tuples a where a.deck_id=d.id),'[]'::jsonb) attributes
			from visible d order by d.is_premade, d.name, d.id
			""";

	public static Future<DecksGetAllResponse> getAllDecks(CardCatalogue catalogue, String userId) {
		return Environment.sqlClient().preparedQuery("with visible as (" + LISTED + ") " + READ_DECKS)
				.execute(Tuple.of(userId)).map(rows -> {
					var result = DecksGetAllResponse.newBuilder();
					for (var row : rows) result.addDecks(deckFromRow(catalogue, row));
					return result.build();
				});
	}

	public static Future<List<String>> getAllValidDeckIds(String userId) {
		return Environment.sqlClient().preparedQuery("select id from (" + LISTED + ") visible order by id")
				.execute(Tuple.of(userId)).map(rows -> {
					var ids = new ArrayList<String>(rows.size());
					for (var row : rows) ids.add(row.getString(0));
					return ids;
				});
	}

	public static Future<DecksGetResponse> getDeck(CardCatalogue catalogue, String deckId, String userId) {
		return readDeck(Environment.sqlClient(), catalogue, userId, deckId);
	}

	private static Future<DecksGetResponse> readDeck(SqlClient client, CardCatalogue catalogue, String userId, String deckId) {
		return client.preparedQuery("with visible as (" + VISIBLE_DECKS + " and d.id=$2) " + READ_DECKS)
				.execute(Tuple.of(userId, deckId)).map(rows -> {
					if (rows.size() == 0) throw new IllegalStateException("Deck unavailable");
					return deckFromRow(catalogue, rows.iterator().next());
				});
	}

	public static Future<Void> validateConstructedDeck(SqlClient client, CardCatalogue catalogue, String userId, String deckId) {
		return loadConstructedDeck(client, catalogue, userId, deckId).mapEmpty();
	}

	/** A pending invitation can outlive an edit, a share, or a change to the published catalogue. */
	public static Future<DecksGetResponse> loadConstructedDeck(SqlClient client, CardCatalogue catalogue, String userId, String deckId) {
		if (deckId == null || catalogue == null) return Future.failedFuture("Select a constructed deck");
		return readDeck(client, catalogue, userId, deckId).compose(response -> {
			var collection = response.getCollection();
			if (collection.getDeckType() != InventoryCollection.InventoryCollectionDeckType.CONSTRUCTED) {
				return Future.failedFuture("Select a constructed deck");
			}
			var report = collection.getValidationReport();
			if (!report.getValid()) return Future.failedFuture("Invalid deck: " + String.join(" ", report.getErrorsList()));
			return Future.succeededFuture(response);
		});
	}

	/** Shared decoder for SELECT and the rows returned directly by GraphQL mutations. */
	public static DecksGetResponse deckFromRow(CardCatalogue catalogue, Row row) {
		var id = row.getString("id");
		var inventory = InventoryCollection.newBuilder().setId(id)
				.setDeckType(InventoryCollection.InventoryCollectionDeckType.forNumber(row.getInteger("deck_type")))
				.setFormat(Objects.requireNonNullElse(row.getString("format"), "Spellsource"))
				.setHeroClass(Objects.requireNonNullElse(row.getString("hero_class"), HeroClass.ANY))
				.setName(Objects.requireNonNullElse(row.getString("name"), "Untitled deck"))
				.setType(InventoryCollection.InventoryCollectionType.DECK)
				.setIsStandardDeck(row.getBoolean("is_premade"))
				.setUserId(row.getString("created_by"));
		var cards = row.getJsonArray("cards");
		var valid = new ArrayList<String>(cards.size());
		var missing = new LinkedHashSet<String>();
		for (int index = 0; index < cards.size(); index++) {
			var record = cards.getJsonArray(index);
			var cardId = record.getString(1);
			Card card;
			try {
				card = catalogue.getCardById(cardId);
			} catch (RuntimeException unavailable) {
				card = null;
			}
			// Keep unavailable rows visible so the owner can remove them without losing other copies.
			if (card == null) missing.add(cardId);
			else valid.add(cardId);
			inventory.addInventory(CardRecord.newBuilder().setId(record.getLong(0)).setCount(1)
					.setEntity(Entity.newBuilder().setId(index).setName(card == null ? cardId : card.getName()).setCardId(cardId))
					.addCollectionIds(id));
		}
		var report = validateDeck(catalogue, valid, inventory.getHeroClass(), inventory.getFormat());
		for (var cardId : missing) report.setValid(false).addErrors("Unavailable card: " + cardId);
		inventory.setValidationReport(report);
		var attributes = row.getJsonArray("attributes");
		for (int i = 0; i < attributes.size(); i++) {
			var entry = attributes.getJsonArray(i);
			inventory.addPlayerEntityAttributes(AttributeValueTuple.newBuilder()
					.setAttribute(PlayerEntityAttributesMessage.PlayerEntityAttributes.forNumber(entry.getInteger(0)))
					.setStringValue(Objects.requireNonNullElse(entry.getString(1), "")));
		}
		return DecksGetResponse.newBuilder().setCollection(inventory).setInventoryIdsSize(cards.size()).build();
	}

	private static ValidationReport.Builder validateDeck(CardCatalogue cardCatalogue, List<String> cardIds, String heroClass, String deckFormat) {
		var deck = new GameDeck(cardCatalogue, heroClass, cardIds);
		var validationReport = ValidationReport.newBuilder();
		validationReport.setValid(true);

		// todo: needs valid format
		var context = new GameContext();
		context.setCardCatalogue(cardCatalogue);
		var player1 = new Player(deck, context.getCardCatalogue());
		context.setPlayer1(player1);
		context.setPlayer2(new Player(HeroClass.TEST, context.getCardCatalogue()));
		context.setDeckFormat(context.getCardCatalogue().getFormat(deckFormat));
		if (context.getDeckFormat() == null) {
			validationReport.setValid(false);
			validationReport.addErrors("Invalid Format");
			return validationReport;
		}
		var formatCard = context.getCardCatalogue().getFormatCard(context.getDeckFormat().getName());
		if (formatCard == null) {
			validationReport.setValid(true);
			return validationReport;
		}

		var conditions = (Condition[]) formatCard.getCondition().get(ConditionArg.CONDITIONS);
		for (var condition : conditions) {
			var pass = condition.isFulfilled(context, player1, player1, player1);
			if (!pass) {
				validationReport.setValid(false);
				var error = condition.getDesc().getString(ConditionArg.DESCRIPTION);
				validationReport.addErrors(error);
			}
		}

		return validationReport;
	}

	public static List<DeckCreateRequest> getPremadeDecks() {
		return PREMADE_DECKS.get();
	}

	private static List<DeckCreateRequest> getPremadeDecksPrivate(Vertx ignored) {
		List<String> deckLists;
		ClasspathCardCatalogue.INSTANCE.loadCardsFromPackage();
		try (ScanResult scanResult = new ClassGraph()
				.enableClasspath()
				.acceptPaths("spellsource/decklists/current").scan()) {
			deckLists = scanResult
					.getResourcesWithExtension(".txt")
					.stream()
					.map(resource -> {
						try {
							return resource.loadAsString();
						} catch (IOException e) {
							throw new RuntimeException(e);
						}
					})
					.collect(toList());
			return deckLists.stream()
					.map((deckList) -> DeckCreateRequest.fromDeckList(deckList).setStandardDeck(true))
					.filter(Objects::nonNull)
					.collect(toList());
		} catch (Throwable t) {
			return Collections.emptyList();
		}
	}
}
