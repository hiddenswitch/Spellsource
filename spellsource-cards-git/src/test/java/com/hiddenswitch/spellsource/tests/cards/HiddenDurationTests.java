package com.hiddenswitch.spellsource.tests.cards;

import net.demilich.metastone.game.cards.Attribute;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

public class HiddenDurationTests extends TestBase {
	@Test
	public void onlyExplicitlyTimedHiddenExpires() {
		runGym((context, player, opponent) -> {
			var serpent = playMinionCard(context, player, "minion_giant_serpent");
			var oni = playMinionCard(context, player, "minion_oni_courier");
			context.endTurn();
			assertTrue(serpent.hasAttribute(Attribute.STEALTH));
			context.endTurn();
			assertFalse(serpent.hasAttribute(Attribute.STEALTH));
			context.endTurn();
			assertFalse(serpent.hasAttribute(Attribute.STEALTH));
			assertTrue(oni.hasAttribute(Attribute.STEALTH));
		});
	}

	@Test
	public void smokescreenExpiresAtStartOfCastersNextTurn() {
		runGym((context, player, opponent) -> {
			var target = playMinionCard(context, opponent, "minion_neutral_test");
			playCard(context, player, "spell_smokescreen", target);
			assertTrue(target.hasAttribute(Attribute.STEALTH));
			context.endTurn();
			assertTrue(target.hasAttribute(Attribute.STEALTH));
			context.endTurn();
			assertFalse(target.hasAttribute(Attribute.STEALTH));
		});
	}

	@Test
	public void attackingRevealsUntimedHidden() {
		runGym((context, player, opponent) -> {
			var oni = playMinionCard(context, player, "minion_oni_courier");
			context.endTurn();
			context.endTurn();
			assertTrue(oni.hasAttribute(Attribute.STEALTH));
			attack(context, player, oni, opponent.getHero());
			assertFalse(oni.hasAttribute(Attribute.STEALTH));
		});
	}

}
