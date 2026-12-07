package com.hiddenswitch.spellsource.tests.cards;

import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.spells.AddAttributeSpell;
import net.demilich.metastone.game.targeting.TargetSelection;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

public class HiddenDurationTests extends TestBase {
	@Test
	public void printedHiddenExpiresAtEndOfNextTurn() {
		runGym((context, player, opponent) -> {
			var serpent = playMinionCard(context, player, "minion_giant_serpent");
			var oni = playMinionCard(context, player, "minion_oni_courier");
			context.endTurn();
			assertTrue(serpent.hasAttribute(Attribute.STEALTH));
			context.endTurn();
			assertTrue(serpent.hasAttribute(Attribute.STEALTH), "Giant Serpent should remain Hidden on its owner's next turn");
			context.endTurn();
			assertFalse(serpent.hasAttribute(Attribute.STEALTH));
			assertFalse(oni.hasAttribute(Attribute.STEALTH), "Printed Hidden on Oni Courier should expire too");
		});
	}

	@Test
	public void smokescreenExpiresAtEndOfCastersNextTurn() {
		runGym((context, player, opponent) -> {
			var target = playMinionCard(context, opponent, "minion_neutral_test");
			playCard(context, player, "spell_smokescreen", target);
			assertTrue(target.hasAttribute(Attribute.STEALTH));
			context.endTurn();
			context.endTurn();
			assertTrue(target.hasAttribute(Attribute.STEALTH), "Smokescreen should last through the start of the caster's next turn");
			context.endTurn();
			assertFalse(target.hasAttribute(Attribute.STEALTH));
		});
	}

	@Test
	public void refreshingHiddenOutlastsThePrintedExpiry() {
		runGym((context, player, opponent) -> {
			var serpent = playMinionCard(context, player, "minion_giant_serpent");
			context.endTurn();
			context.endTurn();
			playCard(context, player, "spell_smokescreen", serpent);
			context.endTurn();
			assertTrue(serpent.hasAttribute(Attribute.STEALTH), "A later grant should survive the printed expiry");
			context.endTurn();
			assertTrue(serpent.hasAttribute(Attribute.STEALTH));
			context.endTurn();
			assertFalse(serpent.hasAttribute(Attribute.STEALTH));
		});
	}

	@Test
	public void hiddenGrantedToACardLastsFromItsSummon() {
		runGym((context, player, opponent) -> {
			var card = receiveCard(context, player, "minion_neutral_test");
			context.getLogic().castSpell(player.getId(), AddAttributeSpell.create(Attribute.STEALTH),
					card.getReference(), card.getReference(), TargetSelection.NONE, true, null);
			context.endTurn();
			context.endTurn();
			context.endTurn();
			context.endTurn();
			var minion = playMinionCard(context, player, card);
			assertTrue(minion.hasAttribute(Attribute.STEALTH));
			context.endTurn();
			context.endTurn();
			assertTrue(minion.hasAttribute(Attribute.STEALTH));
			context.endTurn();
			assertFalse(minion.hasAttribute(Attribute.STEALTH));
		});
	}

	@Test
	public void attackingStillRevealsHiddenBeforeExpiry() {
		runGym((context, player, opponent) -> {
			var serpent = playMinionCard(context, player, "minion_giant_serpent");
			context.endTurn();
			context.endTurn();
			attack(context, player, serpent, opponent.getHero());
			assertFalse(serpent.hasAttribute(Attribute.STEALTH));
		});
	}

	@Test
	public void hiddenWithASpecialRevealConditionStillExpires() {
		runGym((context, player, opponent) -> {
			var target = playMinionCard(context, player, "minion_neutral_test");
			playCard(context, player, "minion_shadowveiler", target);
			assertTrue(target.hasAttribute(Attribute.STEALTH));
			context.endTurn();
			context.endTurn();
			assertTrue(target.hasAttribute(Attribute.STEALTH));
			context.endTurn();
			assertFalse(target.hasAttribute(Attribute.STEALTH));
		});
	}
}
