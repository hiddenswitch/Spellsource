package com.hiddenswitch.spellsource.sandbox;

import com.hiddenswitch.spellsource.testutils.RandomDeck;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.actions.GameAction;
import net.demilich.metastone.game.behaviour.Behaviour;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.cards.CardCatalogue;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import net.demilich.metastone.game.decks.DeckFormat;
import net.demilich.metastone.game.decks.GameDeck;
import net.demilich.metastone.game.logic.GameLogic;
import net.demilich.metastone.tests.util.DebugContext;
import net.demilich.metastone.tests.util.TestBase;
import net.demilich.metastone.tests.util.TestBehaviour;
import org.jetbrains.annotations.NotNull;

import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Isolated {@link TestBase} subclass that injects the current project's
 * {@link net.demilich.metastone.game.cards.catalogues.ConcatenatedCardCatalogues}
 * into {@link #runGym} and {@link #createContext}, and captures deterministic
 * action/board transcripts + {@code Trace.replayWithLogs} output.
 */
public class SandboxTestBase extends TestBase {

	public static final class SandboxDebugContext extends DebugContext {
		private final List<String> transcript;
		private final AtomicInteger stepCounter = new AtomicInteger(0);

		public SandboxDebugContext(
				Player player1,
				Player player2,
				GameLogic logic,
				DeckFormat deckFormat,
				CardCatalogue cardCatalogue,
				List<String> transcript
		) {
			super(player1, player2, logic, deckFormat);
			setCardCatalogue(cardCatalogue);
			this.transcript = transcript;
		}

		@Override
		public void init() {
			startTrace();
			super.init();
			traceMulligans(Collections.emptyList(), Collections.emptyList());
			if (transcript != null) {
				transcript.add("=== GYM TRANSCRIPT START ===");
				transcript.add(formatBoardSummary(this, "Initial State (Turn " + getTurn() + ")"));
			}
		}

		@Override
		public void performAction(int playerId, GameAction gameAction) {
			int step = stepCounter.getAndIncrement();
			String desc;
			try {
				desc = gameAction.getDescription(this, playerId);
			} catch (Exception e) {
				desc = gameAction.getClass().getSimpleName();
			}
			super.performAction(playerId, gameAction);
			if (transcript != null) {
				transcript.add(formatBoardSummary(this,
						String.format("[Turn %d] Player %d, Action #%d: %s", getTurn(), playerId, step, desc)));
			}
		}

		@Override
		public void endTurn() {
			super.endTurn();
			if (transcript != null) {
				transcript.add(formatBoardSummary(this,
						String.format("[Turn %d] Start Turn for Player %d", getTurn(), getActivePlayerId())));
			}
		}

		private static String formatBoardSummary(GameContext ctx, String header) {
			var sb = new StringBuilder(header);
			for (int p = 0; p < 2; p++) {
				var player = ctx.getPlayer(p);
				var hero = player.getHero();
				sb.append(String.format("\n  P%d: %dHP (+%dArmor) %d/%dMana Hand:%d Deck:%d Board:[",
						p, hero.getHp(), hero.getArmor(), player.getMana(), player.getMaxMana(),
						player.getHand().size(), player.getDeck().size()));
				var minions = player.getMinions();
				for (int m = 0; m < minions.size(); m++) {
					var minion = minions.get(m);
					if (m > 0) {
						sb.append(", ");
					}
					sb.append(String.format("%s %d/%d", minion.getName(), minion.getAttack(), minion.getHp()));
				}
				sb.append("]");
			}
			return sb.toString();
		}
	}

	@Override
	public DeckFormat getDefaultFormat() {
		var catalogue = SandboxExecutionScope.currentCatalogue();
		var base = catalogue.spellsource() != null ? catalogue.spellsource() : catalogue.all();
		return new DeckFormat()
				.withName(base.getName())
				.withCardSets(catalogue.all().getSets())
				.setRuleCards(base.getRuleCards())
				.setValidDeckCondition(base.getValidDeckCondition())
				.setSecondPlayerBonusCards(base.getSecondPlayerBonusCards());
	}

	@Override
	public void runGym(GymConsumer consumer, String heroClass1, String heroClass2) {
		var catalogue = SandboxExecutionScope.currentCatalogue();
		var defaultFormat = getDefaultFormat();
		var format = new DeckFormat()
				.withName(defaultFormat.getName())
				.withCardSets(catalogue.all().getSets())
				.setRuleCards(defaultFormat.getRuleCards())
				.setValidDeckCondition(defaultFormat.getValidDeckCondition());
		format.setSecondPlayerBonusCards(new String[0]);

		var scope = SandboxExecutionScope.currentScope();
		var transcript = scope != null ? scope.newTranscriptBuffer() : null;

		SandboxDebugContext context = new SandboxDebugContext(
				new Player(heroClass1, catalogue),
				new Player(heroClass2, catalogue),
				new GameLogic() {
					@Override
					public int determineBeginner(int... playerIds) {
						return GameContext.PLAYER_1;
					}
				},
				format,
				catalogue,
				transcript
		);
		context.setBehaviours(new Behaviour[]{new TestBehaviour(), new TestBehaviour()});
		context.getPlayers().forEach(p -> p.setAttribute(Attribute.DISABLE_FATIGUE));
		context.init();
		Player player = context.getActivePlayer();
		Player opponent = context.getOpponent(player);
		try {
			consumer.run(context, player, opponent);
		} finally {
			if (transcript != null) {
				transcript.add("=== GYM TRANSCRIPT END ===");
			}
		}
	}

	@Override
	public void runGym(GymConsumer consumer) {
		runGym(consumer, getDefaultHeroClass(), getDefaultHeroClass());
	}

	@Override
	public DebugContext createContext(String hero1, String hero2, boolean shouldInit, DeckFormat deckFormat) {
		var catalogue = SandboxExecutionScope.currentCatalogue();
		var baseFormat = ClasspathCardCatalogue.INSTANCE.spellsource() != null
				? ClasspathCardCatalogue.INSTANCE.spellsource()
				: deckFormat;
		Player player1 = new Player(RandomDeck.randomDeck(hero1, baseFormat), "Player 1", catalogue);
		Player player2 = new Player(RandomDeck.randomDeck(hero2, baseFormat), "Player 2", catalogue);

		var scope = SandboxExecutionScope.currentScope();
		var transcript = scope != null ? scope.newTranscriptBuffer() : null;

		SandboxDebugContext context = new SandboxDebugContext(
				player1,
				player2,
				new GameLogic() {
					@Override
					public int determineBeginner(int... playerIds) {
						return GameContext.PLAYER_1;
					}
				},
				deckFormat,
				catalogue,
				transcript
		);
		context.setBehaviours(new Behaviour[]{new TestBehaviour(), new TestBehaviour()});
		if (shouldInit) {
			context.init();
		}
		return context;
	}

	public static void runScopedDeckGym(@NotNull GymConsumer consumer, @NotNull GameDeck deck1, @NotNull GameDeck deck2) {
		var catalogue = SandboxExecutionScope.currentCatalogue();
		var scope = SandboxExecutionScope.currentScope();
		var transcript = scope != null ? scope.newTranscriptBuffer() : null;
		var format = catalogue.getSmallestSupersetFormat(deck1, deck2);

		SandboxDebugContext context = new SandboxDebugContext(
				new Player(deck1, catalogue),
				new Player(deck2, catalogue),
				new GameLogic() {
					@Override
					public int determineBeginner(int... playerIds) {
						return 0;
					}

					@Override
					protected int getStarterCards() {
						return 0;
					}

					@Override
					protected int getSecondPlayerBonusStarterCards() {
						return 0;
					}
				},
				format,
				catalogue,
				transcript
		);
		context.setBehaviours(new Behaviour[]{new TestBehaviour(), new TestBehaviour()});
		context.init();
		try {
			consumer.run(context, context.getActivePlayer(), context.getOpponent(context.getActivePlayer()));
		} finally {
			if (transcript != null) {
				if (context.getTrace() != null && !context.getTrace().getActions().isEmpty()) {
					transcript.addAll(context.getTrace().replayWithLogs(catalogue));
				}
				transcript.add("=== GYM TRANSCRIPT END ===");
			}
		}
	}
}
