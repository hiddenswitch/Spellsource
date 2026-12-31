package com.hiddenswitch.framework.impl;

import io.vertx.core.Vertx;
import io.vertx.core.VertxOptions;
import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.*;

class AuthoringCombatPreviewTests {
	private static final ClasspathCardCatalogue CARDS = ClasspathCardCatalogue.INSTANCE;

	@BeforeAll
	static void loadCatalogue() {
		CARDS.loadCardsFromPackage();
	}

	private static JsonObject duel() {
		return new JsonObject("""
				{"turn":15,"attackerIndex":0,"target":{"player":1,"index":0},
				 "player0":{"heroCardId":"hero_zara","heroPowerCardId":"hero_power_hatch_eggs","hp":23,"maxHp":30,
				 "mana":8,"maxMana":8,"boardMinions":[{"cardId":"minion_darkshard_duelist"}],"handCardIds":["minion_reckless_hero"]},
				 "player1":{"heroCardId":"hero_ascella_aeon","heroPowerCardId":"hero_power_rise","hp":21,"maxHp":30,
				 "mana":7,"maxMana":8,"boardMinions":[{"cardId":"minion_forest_magistrate"}],
				 "deckCardIds":["minion_holdout_soldier","minion_holdout_soldier"]}}
				""");
	}

	private static JsonObject end(JsonObject view) {
		var frames = view.getJsonArray("frames");
		return frames.getJsonObject(frames.size() - 1);
	}

	private static JsonObject unit(JsonObject frame, int id) {
		return frame.getJsonObject("gameState").getJsonArray("entities").stream()
				.map(JsonObject.class::cast).filter(entity -> entity.getInteger("id") == id)
				.findFirst().orElseThrow();
	}

	private static List<JsonObject> events(JsonObject view, String type) {
		return view.getJsonArray("frames").stream().map(JsonObject.class::cast)
				.map(frame -> frame.getJsonObject("event"))
				.filter(event -> event != null && type.equals(event.getString("eventType"))).toList();
	}

	@Test
	void resolvesPrintedUnitsWithoutPlayingTheirOpeners() {
		var result = AuthoringCombatPreview.resolve(duel(), CARDS);
		int source = result.getInteger("sourceId");
		int target = result.getInteger("targetId");
		for (String seat : List.of("friend", "opponent")) {
			var view = result.getJsonObject(seat);
			var opening = view.getJsonObject("initial");
			boolean friend = seat.equals("friend");
			assertEquals("ON_UPDATE", opening.getString("messageType"));
			assertEquals(friend ? 0 : 1, opening.getInteger("localPlayerId"));
			assertEquals(friend, opening.getJsonObject("gameState").getBoolean("isLocalPlayerTurn"));
			assertEquals(15, opening.getJsonObject("gameState").getInteger("turnNumber"));
			assertEquals(7, unit(opening, source).getInteger("hp"));
			assertEquals(3, unit(opening, target).getInteger("hp"));
			assertEquals(friend, view.encode().contains("minion_reckless_hero"));
			assertEquals(!friend, view.encode().contains("minion_holdout_soldier"));

			var attacks = events(view, "PHYSICAL_ATTACK");
			assertEquals(1, attacks.size());
			assertEquals(source, attacks.getFirst().getJsonObject("source").getInteger("id"));
			assertEquals(target, attacks.getFirst().getJsonObject("target").getInteger("id"));
			assertEquals(friend, attacks.getFirst().getBoolean("isSourcePlayerLocal"));
			var damage = events(view, "DAMAGE");
			assertEquals(2, damage.size());
			assertTrue(damage.stream().allMatch(event -> "PHYSICAL".equals(event.getJsonObject("damage").getString("damageType"))));
			assertEquals(List.of(6, 7), damage.stream().map(event -> event.getInteger("value")).sorted().toList());
			assertFalse(events(view, "KILL").isEmpty());
			assertEquals("ON_UPDATE", end(view).getString("messageType"));
			assertEquals(1, unit(end(view), source).getInteger("hp"));
			assertEquals("GRAVEYARD", unit(end(view), target).getJsonObject("location").getString("zone"));
		}
	}

	@Test
	void targetsTheSelectedUnitAndRunsItsAftermath() {
		var input = duel();
		input.getJsonObject("player1").getJsonArray("boardMinions")
				.add(new JsonObject().put("cardId", "minion_channeled_spirit"));
		input.getJsonObject("target").put("index", 1);
		var result = AuthoringCombatPreview.resolve(input, CARDS);
		var view = result.getJsonObject("friend");
		var victim = unit(view.getJsonObject("initial"), result.getInteger("targetId"));
		assertEquals("minion_channeled_spirit", victim.getString("cardId"));
		var survivor = end(view).getJsonObject("gameState").getJsonArray("entities").stream()
				.map(JsonObject.class::cast).filter(entity -> "minion_forest_magistrate".equals(entity.getString("cardId")))
				.findFirst().orElseThrow();
		assertEquals(8, survivor.getInteger("attack"));
		assertEquals(5, survivor.getInteger("hp"));
		assertEquals(5, unit(end(view), result.getInteger("sourceId")).getInteger("hp"));
	}

	@Test
	void respectsArmorAndWoundedStatsWhenAttackingAHero() {
		var input = duel();
		input.getJsonObject("target").put("index", -1);
		input.getJsonObject("player1").put("armor", 2);
		input.getJsonObject("player0").getJsonArray("boardMinions").getJsonObject(0)
				.put("attack", 5).put("hp", 4).put("maxHp", 9);
		var result = AuthoringCombatPreview.resolve(input, CARDS);
		var finalFrame = end(result.getJsonObject("friend"));
		assertEquals(18, unit(finalFrame, result.getInteger("targetId")).getInteger("hp"));
		assertEquals(4, unit(finalFrame, result.getInteger("sourceId")).getInteger("hp"));
		assertEquals(9, unit(finalFrame, result.getInteger("sourceId")).getInteger("maxHp"));
	}

	@Test
	void rejectsIllegalAttacksAndUntrustedScenarioData() {
		var guarded = duel();
		guarded.getJsonObject("player1").getJsonArray("boardMinions")
				.add(new JsonObject().put("cardId", "minion_bone_guard"));
		assertThrows(IllegalArgumentException.class, () -> AuthoringCombatPreview.resolve(guarded, CARDS));
		for (var target : List.of(new JsonObject().put("player", 0).put("index", 0),
				new JsonObject().put("player", 1).put("index", 1))) {
			assertThrows(IllegalArgumentException.class, () -> AuthoringCombatPreview.resolve(duel().put("target", target), CARDS));
		}
		for (var overrides : List.of(new JsonObject().put("mana", -1), new JsonObject().put("hp", 1.5),
				new JsonObject().put("attributes", new JsonObject()),
				new JsonObject().put("deckCardIds", JsonArray.of("hero_power_rise")),
				new JsonObject().put("deckCardIds", JsonArray.of("missing_id")),
				new JsonObject().put("deckCardIds", new JsonArray(java.util.Collections.nCopies(61, "minion_reckless_hero"))),
				new JsonObject().put("boardMinions", JsonArray.of(new JsonObject().put("cardId", "minion_reckless_hero")
						.put("attributes", new JsonObject()))))) {
			var input = duel();
			input.getJsonObject("player0").mergeIn(overrides);
			assertThrows(IllegalArgumentException.class, () -> AuthoringCombatPreview.resolve(input, CARDS));
		}
	}

	@Test
	void apiChecksAccessUsesProjectCardsAndLeavesNoLiveSession() throws Exception {
		String project = UUID.randomUUID().toString();
		String owner = UUID.randomUUID().toString();
		var draft = CARDS.getCardDescription("minion_forest_magistrate").clone();
		draft.setId("minion_preview_defender");
		draft.setBaseAttack(4);
		AuthoringMatchManager.registerRevisionForTesting(project, "head", owner, Map.of(draft.getId(), draft), null, true);
		var input = duel();
		input.getJsonObject("player1").getJsonArray("boardMinions").getJsonObject(0).put("cardId", draft.getId());
		var vertx = Vertx.vertx(new VertxOptions().setEventLoopPoolSize(2));
		try {
			assertTrue(AuthoringMatchManager.previewCombat(null, project, input.encode(), CARDS).failed());
			assertTrue(AuthoringMatchManager.previewCombat("intruder", project, input.encode(), CARDS).failed());
			assertTrue(AuthoringMatchManager.previewCombat(owner, project, " ".repeat(49153), CARDS).failed());
			assertNull(AuthoringMatchManager.getAuthoringMatchState(owner, "active", null).result());
			var payload = vertx.getOrCreateContext().executeBlocking(() ->
					AuthoringMatchManager.previewCombat(owner, project, input.encode(), CARDS))
					.compose(future -> future).toCompletionStage().toCompletableFuture().get(20, TimeUnit.SECONDS);
			var result = new JsonObject(payload);
			assertEquals(3, unit(end(result.getJsonObject("friend")), result.getInteger("sourceId")).getInteger("hp"));
			assertNull(AuthoringMatchManager.getAuthoringMatchState(owner, "active", null).result());
			assertNull(AuthoringMatchManager.getAuthoringMatchState(owner, null, "combat-preview").result());
		} finally {
			vertx.close().toCompletionStage().toCompletableFuture().get(10, TimeUnit.SECONDS);
			AuthoringMatchManager.clearInMemoryStateForTesting();
		}
	}
}
