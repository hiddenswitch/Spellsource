package com.hiddenswitch.framework.impl;

import com.hiddenswitch.spellsource.rpc.Spellsource;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import net.demilich.metastone.game.targeting.EntityReference;
import net.demilich.metastone.tests.util.TestBase;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

class SignatureTooltipTests extends TestBase {
	@BeforeAll
	static void loadCatalogue() {
		ClasspathCardCatalogue.INSTANCE.loadCardsFromPackage();
	}

	@Test
	void bothPlayersSeeTheOpposingChampionsCurrentSignature() {
		runGym((context, player, opponent) -> {
			player.setAttribute(Attribute.SIGNATURE, "token_berry");
			for (String id : List.of("spell_future_sight", "missing_former_card")) {
				opponent.setAttribute(Attribute.SIGNATURE, id);
				var expected = context.getCardById(id.equals("missing_former_card") ? "token_berry" : id);
				var enemyTarget = context.resolveTarget(player, player.getHero(), EntityReference.ENEMY_SIGNATURE);
				assertEquals(expected.getCardId(), enemyTarget.get(0).getSourceCard().getCardId());
				for (var viewer : context.getPlayers()) {
					var message = Spellsource.ServerToClientMessage.newBuilder()
							.setMessageType(Spellsource.MessageTypeMessage.MessageType.ON_UPDATE)
							.setGameState(UnityClientBehaviour.getClientGameState(viewer.getId(), context.getGameStateCopy())).build();
					var heroes = GraphQLGameBridge.toGraphQL(message).getGameState().getEntities();
					for (var owner : context.getPlayers()) {
						var hero = heroes.stream().filter(e -> e.getId() == owner.getHero().getId()).findFirst().orElseThrow();
						var tooltip = hero.getTooltips().stream().filter(t -> t.getKeywords().contains("signature"))
								.findFirst().orElseThrow();
						assertTrue(tooltip.getText().contains(owner == player ? "Berry" : expected.getName()), tooltip::getText);
					}
				}
			}
		});
	}
}
