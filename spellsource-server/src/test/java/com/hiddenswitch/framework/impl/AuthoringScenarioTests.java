package com.hiddenswitch.framework.impl;

import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;

class AuthoringScenarioTests {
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
