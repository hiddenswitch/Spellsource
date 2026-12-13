package com.hiddenswitch.spellsource.tests.cards;

import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.behaviour.Behaviour;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import net.demilich.metastone.game.logic.GameLogic;
import net.demilich.metastone.tests.util.DebugContext;
import net.demilich.metastone.tests.util.TestBehaviour;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class RecastIsolationTests extends TestBase {
	private static final ClasspathCardCatalogue CATALOGUE = ClasspathCardCatalogue.INSTANCE;

	@BeforeAll
	static void loadCatalogue() {
		CATALOGUE.loadCardsFromPackage();
	}

	/** Force a second game to use the same spell between the damage and
	 * repeat decision of the first, without relying on scheduler timing. */
	private static final class InterleavingLogic extends GameLogic {
		Runnable otherGame;

		@Override
		public void endOfSequence() {
			super.endOfSequence();
			if (otherGame != null) {
				var cast = otherGame;
				otherGame = null;
				CompletableFuture.runAsync(cast).orTimeout(10, TimeUnit.SECONDS).join();
			}
		}
	}

	private DebugContext game(InterleavingLogic logic) {
		var context = new DebugContext(new Player(getDefaultHeroClass(), CATALOGUE),
				new Player(getDefaultHeroClass(), CATALOGUE), logic, getDefaultFormat());
		context.setBehaviours(new Behaviour[]{new TestBehaviour(), new TestBehaviour()});
		context.init();
		return context;
	}

	@Test
	void sourceMineRepeatsEvenWhenAnotherGameKilledNothing() {
		var desc = CATALOGUE.getCardById("token_source_mine").getDesc().getTrigger().getSpell();
		var spell = desc.create();
		var logic = new InterleavingLogic();
		var context = game(logic);
		var player = context.getActivePlayer();
		var source = playMinionCard(context, player, 1, 3);
		playMinionCard(context, player, 1, 2);
		var survivor = playMinionCard(context, player, 1, 4);
		logic.otherGame = () -> runGym((other, caster, opponent) -> {
			var mine = playMinionCard(other, caster, 1, 3);
			var neighbor = playMinionCard(other, caster, 1, 4);
			spell.cast(other, caster, desc, mine, null);
			assertEquals(2, neighbor.getHp());
		});
		spell.cast(context, player, desc, source, null);
		assertEquals(2, survivor.getHp(), "The first hit killed the adjacent unit, so the next one takes damage too");
	}

	@Test
	void vaszRepeatsUntilAUnitInThisGameDies() {
		var desc = CATALOGUE.getCardById("minion_vasz_the_sellsword").getDesc().getBattlecry().getSpell();
		var spell = desc.create();
		var logic = new InterleavingLogic();
		var context = game(logic);
		var player = context.getActivePlayer();
		var source = playMinionCard(context, player, 1, 5);
		playMinionCard(context, player, 1, 2);
		logic.otherGame = () -> runGym((other, caster, opponent) -> {
			var vasz = playMinionCard(other, caster, 1, 5);
			playMinionCard(other, opponent, 1, 1);
			spell.cast(other, caster, desc, vasz, null);
			assertTrue(opponent.getMinions().isEmpty());
		});
		spell.cast(context, player, desc, source, null);
		assertEquals(1, player.getMinions().size(), "The other game's kill must not end this opener");
	}
}
