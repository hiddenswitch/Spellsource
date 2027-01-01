package com.hiddenswitch.framework.impl;

import com.hiddenswitch.framework.graphql.AuthoringBoardMinionInput;
import com.hiddenswitch.framework.graphql.AuthoringMatchMode;
import com.hiddenswitch.framework.graphql.AuthoringPlayerScenarioInput;
import com.hiddenswitch.framework.graphql.ScenarioInput;
import com.hiddenswitch.framework.graphql.StartAuthoringMatchInput;
import io.vertx.core.json.DecodeException;
import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class AuthoringScenarioTests {
	@Test
	void redundantWorkshopPedestalSurvivesMatchStartWithoutChangingTheRevision() {
		var portrait = "/art/" + "a".repeat(64) + ".png";
		var pedestal = "/art/" + "b".repeat(64) + ".png";
		var layout = new JsonObject().put("preset", "middle_tray").put("baseCardSprite", pedestal).encode();
		var art = new JsonObject().put("sprite", new JsonObject().put("named", portrait).put("flipX", true).put("overrideFlip", true))
				.put("battlefieldCardSprite", new JsonObject().put("named", pedestal)).put("cardLayoutJson", layout);
		var desc = new JsonObject().put("name", "Hen").put("type", "MINION").put("baseAttack", 1)
				.put("baseHp", 2).put("art", art);
		var animated = "/art/" + "c".repeat(64) + ".aseprite";
		var animation = new JsonObject().put("sprite", new JsonObject().put("named", animated))
				.put("particleHierarchyJson", "{\"actorEvents\":{\"death\":{\"tag\":\"Fall\"}}}")
				.put("statusVisualJson", "{\"outline\":{}}").put("cardLayoutJson", layout)
				.put("vfxProgramJson", "{\"revision\":2}").put("skinOverridesJson", "{\"board\":{}}");
		var goose = desc.copy().put("name", "Goose").put("art", animation);
		var cards = new JsonObject()
				.put("minion_hen", new JsonObject().put("cardDesc", desc).put("artHash", "a".repeat(64)))
				.put("minion_goose", new JsonObject().put("cardDesc", goose).put("artHash", "c".repeat(64)));
		var board = List.of(AuthoringBoardMinionInput.builder().setCardId("minion_hen").build(),
				AuthoringBoardMinionInput.builder().setCardId("minion_goose").build());
		var player = AuthoringPlayerScenarioInput.builder().setBoardMinions(board).build();
		var input = StartAuthoringMatchInput.builder().setProjectId("nest").setMode(AuthoringMatchMode.BOT)
				.setDraftCardsOverride(cards).setScenario(ScenarioInput.builder().setPlayer0(player).build()).build();
		var catalogue = ClasspathCardCatalogue.INSTANCE;
		catalogue.loadCardsFromPackage();
		AuthoringMatchManager.registerRevisionForTesting("nest", "rev", "author", Map.of(), null, true);
		try {
			var match = AuthoringMatchManager.startAuthoringMatch("author", input, catalogue)
					.toCompletionStage().toCompletableFuture().join();
			var context = AuthoringMatchManager.inspectLiveContextForTesting(match.getSessionId());
			var hen = context.getPlayer(0).getMinions().get(0);
			var sent = ModelConversions.getEntity(context, hen, 0).getArt();
			assertEquals(portrait, sent.getSprite().getNamed());
			assertTrue(sent.getSprite().getFlipX() && sent.getSprite().getOverrideFlip());
			assertEquals(layout, sent.getCardLayoutJson());
			var sentGoose = ModelConversions.getEntity(context, context.getPlayer(0).getMinions().get(1), 0).getArt();
			assertEquals(animated, sentGoose.getSprite().getNamed());
			assertEquals(layout, sentGoose.getCardLayoutJson());
			assertEquals(animation.getString("particleHierarchyJson"), sentGoose.getParticleHierarchyJson());
			assertEquals(animation.getString("statusVisualJson"), sentGoose.getStatusVisualJson());
			assertEquals(animation.getString("vfxProgramJson"), sentGoose.getVfxProgramJson());
			assertEquals(animation.getString("skinOverridesJson"), sentGoose.getSkinOverridesJson());
			assertEquals(pedestal, art.getJsonObject("battlefieldCardSprite").getString("named"));

			art.put("unknownSprite", new JsonObject());
			assertThrows(DecodeException.class, () -> AuthoringMatchManager.startAuthoringMatch("author", input, catalogue));
			art.remove("unknownSprite");
			art.getJsonObject("battlefieldCardSprite").put("named", portrait);
			assertThrows(DecodeException.class, () -> AuthoringMatchManager.startAuthoringMatch("author", input, catalogue));
		} finally {
			AuthoringMatchManager.clearInMemoryStateForTesting();
		}
	}

	@Test
	void seedsMinionsOnBothPlayersBoards() {
		var catalogue = ClasspathCardCatalogue.INSTANCE;
		catalogue.loadCardsFromPackage();
		var board = new JsonArray().add(new JsonObject().put("cardId", "minion_beruel"));
		var player = new JsonObject().put("boardMinions", board);
		var scenario = new JsonObject().put("player0", player).put("player1", player);
		var context = AuthoringMatchManager.buildScenarioContext("test-author", scenario, catalogue);
		for (int owner = 0; owner < 2; owner++) {
			var minions = context.getPlayer(owner).getMinions();
			assertEquals(1, minions.size());
			assertEquals(owner, minions.get(0).getOwner());
			assertEquals(owner, minions.get(0).getAttributeValue(Attribute.SUMMONED_BY_PLAYER));
		}
	}
}
