package com.hiddenswitch.framework.impl;

import net.demilich.metastone.game.entities.heroes.HeroClass;
import net.demilich.metastone.tests.util.TestBase;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class BattlefieldSlotActionsTest extends TestBase {
	@Test
	void clientCanSelectEveryVacancyAndBothSeatsReceiveTheChosenPosition() {
		var format = getDefaultFormat().clone();
		var rules = new ArrayList<>(format.getRuleCardsList());
		rules.add("enchantment_rule_six_unit_battlefield");
		format.setRuleCards(rules.toArray(String[]::new));
		var context = createContext(HeroClass.TEST, HeroClass.TEST, true, format);
		var player = context.getActivePlayer();
		var logic = context.getLogic();
		var card = receiveCard(context, player, "minion_neutral_test");
		player.setMana(10);
		var actions = logic.getValidActions(player.getId());
		var choices = ModelConversions.getClientActions(context, actions, player.getId()).getAllList().stream()
			.filter(action -> action.getSourceId() == card.getId()).findFirst().orElseThrow().getTargetKeyToActionsList();
		assertEquals(List.of(0, 1, 2, 3, 4, 5), choices.stream().map(pair -> pair.getFriendlyBattlefieldIndex()).sorted().toList());
		var chosen = choices.stream().filter(pair -> pair.getFriendlyBattlefieldIndex() == 5).findFirst().orElseThrow();
		logic.performGameAction(player.getId(), actions.stream().filter(action -> action.getId() == chosen.getAction()).findFirst().orElseThrow());
		int id = player.getMinions().get(0).getId();
		for (var viewer : context.getPlayers()) {
			var entities = ModelConversions.getGameState(context, viewer, context.getOpponent(viewer)).getEntitiesList();
			for (var owner : context.getPlayers()) {
				assertTrue(entities.stream().anyMatch(e -> e.getOwner() == owner.getId()
					&& e.getCardId().equals("enchantment_rule_six_unit_battlefield")), "Both seat layouts need their rule marker");
			}
			var entity = entities.stream()
				.filter(e -> e.getId() == id).findFirst().orElseThrow();
			assertEquals(5, entity.getBoardPosition());
		}
	}
}
