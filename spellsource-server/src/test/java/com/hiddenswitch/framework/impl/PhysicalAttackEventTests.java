package com.hiddenswitch.framework.impl;

import net.demilich.metastone.game.actions.PhysicalAttackAction;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.entities.Entity;
import net.demilich.metastone.game.events.PhysicalAttackEvent;
import net.demilich.metastone.tests.util.TestBase;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class PhysicalAttackEventTests extends TestBase {
	@Test
	void attackUsesTheDefendersBoardOwnerWhenOwnershipIsMissing() {
		runGym((ctx, player, opponent) -> {
			var attacker = playMinionCard(ctx, player, "minion_neutral_test");
			var defender = opponent.getHero();
			var hp = defender.getHp();
			var attack = new PhysicalAttackAction(attacker.getReference());
			attack.setTargetReference(defender.getReference());
			defender.setOwner(Entity.NO_OWNER);

			attack.execute(ctx, player.getId());

			assertEquals(opponent.getId(), defender.getOwner());
			assertEquals(hp - attacker.getAttack(), defender.getHp());
			assertTrue(ctx.getAttackerReferenceStack().isEmpty());
		});
	}

	@Test
	void redirectedAttackUsesTheActualMinionsBoardEvenOnTheAttackersSide() {
		runGym((ctx, player, opponent) -> {
			var attacker = playMinionCard(ctx, player, "minion_neutral_test");
			var redirected = playMinionCard(ctx, player, "minion_neutral_test");
			var hp = opponent.getHero().getHp();
			var attack = new PhysicalAttackAction(attacker.getReference());
			attack.setTargetReference(opponent.getHero().getReference());
			ctx.setTargetOverride(redirected.getReference());
			redirected.setOwner(Entity.NO_OWNER);

			attack.execute(ctx, player.getId());

			assertEquals(player.getId(), redirected.getOwner());
			assertEquals(0, redirected.getHp());
			assertEquals(0, attacker.getHp());
			assertEquals(hp, opponent.getHero().getHp());
			assertTrue(ctx.getAttackerReferenceStack().isEmpty());
		});
	}

	@Test
	void detachedDefenderDoesNotConsumeAnAttackOrLeakItsReference() {
		runGym((ctx, player, opponent) -> {
			var attacker = playMinionCard(ctx, player, "minion_neutral_test");
			var defender = opponent.getHero().getCopy();
			var hp = defender.getHp();
			var attacks = attacker.getAttributeValue(Attribute.NUMBER_OF_ATTACKS);
			ctx.getLogic().fight(player, attacker, defender, null);
			assertEquals(hp, defender.getHp());
			assertEquals(attacks, attacker.getAttributeValue(Attribute.NUMBER_OF_ATTACKS));
			assertTrue(ctx.getAttackerReferenceStack().isEmpty());
		});
	}

	@Test
	void detachedEventTargetKeepsItsIdentityWithoutBorrowingEitherPlayersWeapon() {
		runGym((ctx, player, opponent) -> {
			var defender = opponent.getHero().getCopy();
			var event = new PhysicalAttackEvent(ctx, player.getHero(), defender, 2);
			for (var viewer : ctx.getPlayers()) {
				var target = ModelConversions.getClientEvent(ctx, event, viewer.getId()).getTarget();
				assertEquals(Entity.NO_OWNER, target.getOwner());
				assertEquals(defender.getSourceCard().getCardId(), target.getCardId());
				assertEquals(0, target.getExtraAttack());
				assertFalse(target.getPlayable());
			}
		});
	}
}
