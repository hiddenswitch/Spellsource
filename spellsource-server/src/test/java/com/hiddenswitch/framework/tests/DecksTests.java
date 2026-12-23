package com.hiddenswitch.framework.tests;

import com.hiddenswitch.framework.Client;
import com.hiddenswitch.framework.GraphQL;
import com.hiddenswitch.framework.Legacy;
import com.hiddenswitch.framework.tests.impl.FrameworkTestBase;
import io.vertx.core.DeploymentOptions;
import io.vertx.core.Future;
import io.vertx.core.ThreadingModel;
import io.vertx.core.Vertx;
import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import io.vertx.ext.web.client.WebClient;
import io.vertx.junit5.VertxTestContext;
import net.demilich.metastone.game.cards.Card;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import net.demilich.metastone.game.cards.catalogues.ListCardCatalogue;
import net.demilich.metastone.tests.util.TestBase;
import org.junit.jupiter.api.Test;

import java.util.List;

import static io.vertx.await.Async.await;
import static org.junit.jupiter.api.Assertions.*;

public class DecksTests extends FrameworkTestBase {
	private static final String FIELDS = "id name heroClass format userId inventory { id cardId count }";
	private static final String UPDATE = "mutation Edit($input: DecksUpdateInput!) { updateDeck(input:$input) { collection { " + FIELDS + " } } }";
	private static final String CREATE = "mutation Create($input: DecksPutInput!) { createDeck(input:$input) { collection { " + FIELDS + " } } }";

	static Future<String> startDeckGraphQL(Vertx vertx) {
		return vertx.deployVerticle(GraphQL.class, new DeploymentOptions().setThreadingModel(ThreadingModel.VIRTUAL_THREAD));
	}

	private static Future<JsonObject> execute(Client client, String query, JsonObject variables) {
		var http = WebClient.create(Vertx.currentContext().owner());
		return http.post(GraphQL.defaultPort(), "localhost", "/graphql")
				.putHeader("Authorization", "Bearer " + client.getAccessToken().getToken())
				.sendJsonObject(new JsonObject().put("query", query).put("variables", variables))
				.map(response -> response.bodyAsJsonObject()).onComplete(ignored -> http.close());
	}

	private static JsonObject data(JsonObject response) {
		assertNull(response.getJsonArray("errors"), response::encode);
		return response.getJsonObject("data");
	}

	static Future<JsonObject> createRandomDeck(Client client) {
		var randomDeck = TestBase.randomDeck();
		var input = new JsonObject().put("name", "Test Deck").put("format", randomDeck.getFormat().getName())
				.put("heroClass", randomDeck.getHeroClass())
				.put("cardIds", new JsonArray(randomDeck.getCards().stream().map(Card::getCardId).toList()));
		return execute(client, CREATE, new JsonObject().put("input", input))
				.map(reply -> data(reply).getJsonObject("createDeck").getJsonObject("collection"));
	}

	private static JsonObject edit(Client client, JsonObject input) {
		return data(await(execute(client, UPDATE, new JsonObject().put("input", input))))
				.getJsonObject("updateDeck").getJsonObject("collection");
	}

	private static List<String> ids(JsonObject deck) {
		return deck.getJsonArray("inventory").stream().map(value -> ((JsonObject) value).getString("cardId")).sorted().toList();
	}

	private void run(Vertx vertx, VertxTestContext context, java.util.function.Consumer<Client> test) {
		testVirtual(vertx, context, () -> {
			await(startGateway(vertx));
			await(startDeckGraphQL(vertx));
			var client = new Client(vertx);
			try {
				await(client.createAndLogin());
				test.accept(client);
			} finally {
				client.close();
			}
		});
	}

	@Test
	public void editReturnsExactlyTheStoredCopiesAndInventoryIds(Vertx vertx, VertxTestContext context) {
		run(vertx, context, client -> {
			var deck = await(createRandomDeck(client));
			var id = deck.getString("id");
			assertEquals(30, ids(deck).size());
			for (var item : deck.getJsonArray("inventory")) assertEquals(1, ((JsonObject)item).getInteger("count"));
			var first = deck.getJsonArray("inventory").getJsonObject(0);
			var copy = first.getString("cardId");
			var updated = edit(client, new JsonObject().put("deckId", id).put("setName", "After edit")
					.put("pullAllInventoryIds", new JsonArray().add(first.getValue("id")))
					.put("pushCardIds", new JsonArray().add(copy).add(copy).add(copy)));
			assertEquals(32, ids(updated).size());
			assertTrue(updated.getJsonArray("inventory").stream().noneMatch(row ->
					((JsonObject)row).getValue("id").equals(first.getValue("id"))));
			var reduced = edit(client, new JsonObject().put("deckId", id)
					.put("pullAllCardIds", new JsonArray().add(copy).add(copy)));
			assertEquals(ids(deck), ids(reduced));
			assertEquals("After edit", reduced.getString("name"));
			var read = data(await(execute(client, "query Read($id:String!){ deck(deckId:$id){ collection { " + FIELDS + " } } }",
					new JsonObject().put("id",id))));
			assertEquals(reduced, read.getJsonObject("deck").getJsonObject("collection"));
		});
	}

	@Test
	public void removedCatalogueCardIsReportedAndRemainsRemovable(Vertx vertx, VertxTestContext context) {
		run(vertx, context, client -> {
			var deck = await(createRandomDeck(client));
			var removedId = ids(deck).get(0);
			var catalogue = new ListCardCatalogue(ClasspathCardCatalogue.INSTANCE);
			catalogue.removeCard(removedId);
			var result = await(Legacy.getDeck(catalogue, deck.getString("id"), deck.getString("userId"))).getCollection();
			assertFalse(result.getValidationReport().getValid());
			assertTrue(result.getValidationReport().getErrorsList().contains("Unavailable card: " + removedId));
			assertEquals(30, result.getInventoryCount());
		});
	}

	@Test
	public void duplicateBelongsToUserAndHidingStarterDoesNotDeleteCopy(Vertx vertx, VertxTestContext context) {
		run(vertx, context, client -> {
			var starters = await(client.decks());
			assertEquals(Legacy.getPremadeDecks().size(), starters.getDecksCount());
			var starter = starters.getDecks(0).getCollection();
			var variables = new JsonObject().put("id", starter.getId());
			var copy = data(await(execute(client, "mutation Copy($id:String!){duplicateDeck(deckId:$id){collection { " + FIELDS + " }}}",
					variables))).getJsonObject("duplicateDeck").getJsonObject("collection");
			assertEquals(client.getUserEntity().getId(), copy.getString("userId"));
			assertEquals(starter.getHeroClass(), copy.getString("heroClass"));
			assertEquals(starter.getFormat(), copy.getString("format"));
			assertEquals(starter.getInventoryList().stream().map(c -> c.getEntity().getCardId()).sorted().toList(), ids(copy));
			assertTrue(data(await(execute(client, "mutation Delete($id:String!){deleteDeck(deckId:$id)}", variables))).getBoolean("deleteDeck"));
			var remaining = await(client.decks()).getDecksList();
			assertTrue(remaining.stream().noneMatch(d -> d.getCollection().getId().equals(starter.getId())));
			assertTrue(remaining.stream().anyMatch(d -> d.getCollection().getId().equals(copy.getString("id"))));
			assertEquals("Retitled", edit(client, new JsonObject().put("deckId", copy.getString("id"))
					.put("setName","Retitled")).getString("name"));
		});
	}

	@Test
	public void publicDeckBrowserOnlySeesStarterDecks(Vertx vertx, VertxTestContext context) {
		run(vertx, context, client -> {
			var privateDeck = await(createRandomDeck(client));
			var http = WebClient.create(vertx);
			try {
				var query = new JsonObject().put("query", "{ decks { collection { id isStandardDeck } } }");
				var reply = await(http.post(GraphQL.defaultPort(), "localhost", "/graphql").sendJsonObject(query));
				var starters = data(reply.bodyAsJsonObject()).getJsonArray("decks");
				assertFalse(starters.isEmpty());
				for (var item : starters) assertTrue(((JsonObject)item).getJsonObject("collection").getBoolean("isStandardDeck"));
				query.put("query", "query($id:String!){ deck(deckId:$id){ collection { id } } }")
						.put("variables", new JsonObject().put("id", privateDeck.getString("id")));
				var denied = await(http.post(GraphQL.defaultPort(), "localhost", "/graphql").sendJsonObject(query));
				assertNotNull(denied.bodyAsJsonObject().getJsonArray("errors"));
			} finally {
				http.close();
			}
		});
	}

	@Test
	public void failedWriteLeavesNoPartialChangesAndCannotRemoveOtherDeckRows(Vertx vertx, VertxTestContext context) {
		run(vertx, context, client -> {
			var original = await(createRandomDeck(client));
			var other = await(createRandomDeck(client));
			var id = original.getString("id");
			var row = other.getJsonArray("inventory").getJsonObject(0).getValue("id");
			var updated = edit(client, new JsonObject().put("deckId",id).put("pullAllInventoryIds",new JsonArray().add(row)));
			assertEquals(original, updated);
			var rejected = await(execute(client, UPDATE, new JsonObject().put("input", new JsonObject()
					.put("deckId", id).put("setName", "Should roll back")
					.put("pullAllCardIds",new JsonArray().add(ids(original).get(0)))
					.put("pushCardIds",new JsonArray().add("invalid_unknown_card_for_rollback_test")))));
			assertNotNull(rejected.getJsonArray("errors"));
			for (var expected : List.of(original, other)) {
				var read = data(await(execute(client, "query Read($id:String!){deck(deckId:$id){collection { " + FIELDS + " }}}",
						new JsonObject().put("id",expected.getString("id")))));
				assertEquals(expected, read.getJsonObject("deck").getJsonObject("collection"));
			}
		});
	}
}
