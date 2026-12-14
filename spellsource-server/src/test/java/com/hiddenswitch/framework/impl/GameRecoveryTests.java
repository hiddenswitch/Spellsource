package com.hiddenswitch.framework.impl;

import com.hiddenswitch.spellsource.rpc.Spellsource.ActionTypeMessage.ActionType;
import com.hiddenswitch.spellsource.rpc.Spellsource.MessageTypeMessage.MessageType;
import com.hiddenswitch.spellsource.rpc.Spellsource.ServerToClientMessage;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.actions.GameAction;
import net.demilich.metastone.game.behaviour.PlayRandomBehaviour;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CancellationException;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.*;

class GameRecoveryTests {
	private final List<ServerToClientMessage> sent = new ArrayList<>();
	private final AtomicInteger restores = new AtomicInteger();
	private final AtomicInteger actions = new AtomicInteger();

	private GameContext deal() {
		var catalogue = ClasspathCardCatalogue.INSTANCE;
		catalogue.loadCardsFromPackage();
		return AuthoringMatchManager.buildScenarioContext("author", new JsonObject().put("seed", 17L), catalogue);
	}

	private GameContext replay() {
		restores.incrementAndGet();
		return deal();
	}

	private ServerGameContext game(int failures) {
		var game = new ServerGameContext("42", deal(), frame -> sent.add(frame.build())) {
			@Override
			public void onDidPerformGameAction(int playerId, GameAction action) {
				super.onDidPerformGameAction(playerId, action);
				if (actions.incrementAndGet() <= failures) {
					getPlayer1().getHero().setHp(1);
					throw new IllegalStateException("failure after turn mutation");
				}
			}
		};
		for (int player = 0; player < 2; player++) {
			game.setBehaviour(player, new PlayRandomBehaviour() {
				@Override
				public GameAction requestAction(GameContext ctx, Player p, List<GameAction> choices) {
					return choices.stream().filter(a -> a.getActionType() == ActionType.END_TURN).findFirst().orElseThrow();
				}
			});
		}
		return game;
	}

	@Test
	void restoresExactlyOnceAfterMutationAndContinuesOnTheCorrectTurn() {
		var game = game(1);
		game.playPrepared(true, () -> actions.get() < 2, this::replay);
		assertEquals(1, restores.get());
		assertEquals(2, game.getTrace().getActions().size());
		assertEquals(2, game.getTurn());
		assertEquals(0, game.getActivePlayerId());
		assertTrue(game.getPlayer1().getHero().getHp() > 1);
		assertFalse(game.getTrace().isTraceErrors());
		assertTrue(sent.stream().anyMatch(m -> m.getMessageType() == MessageType.ON_UPDATE && m.getGameState().getTurnNumber() == 2));
		assertFalse(sent.stream().anyMatch(ServerToClientMessage::hasGameOver));
	}

	@Test
	void secondFailureEndsWithOneServerErrorAndNoWinner() {
		var game = game(2);
		assertThrows(IllegalStateException.class, () -> game.playPrepared(true, () -> true, this::replay));
		assertEquals(2, actions.get());
		assertFailedOnce(game);
	}

	@Test
	void invalidTraceDoesNotResumeAPartialReplay() {
		var game = game(1);
		game.getTrace().setActions(new ArrayList<>(List.of(Integer.MAX_VALUE)));
		assertThrows(IllegalStateException.class, () -> game.playPrepared(true, () -> true, this::replay));
		assertEquals(1, actions.get());
		assertFailedOnce(game);
	}

	@Test
	void normalCancellationDoesNotRecoverOrReportAnError() {
		var game = game(0);
		game.setBehaviour(0, new PlayRandomBehaviour() {
			@Override
			public GameAction requestAction(GameContext ctx, Player p, List<GameAction> choices) {
				throw new CancellationException();
			}
		});
		game.playPrepared(true, () -> true, this::replay);
		assertEquals(0, restores.get());
		assertFalse(sent.stream().anyMatch(ServerToClientMessage::hasGameOver));
	}

	private void assertFailedOnce(ServerGameContext game) {
		assertEquals(1, restores.get());
		assertTrue(game.getTrace().isTraceErrors());
		assertEquals(1, sent.stream().filter(ServerToClientMessage::hasGameOver).count());
		var last = sent.getLast();
		assertEquals(MessageType.ON_GAME_END, last.getMessageType());
		assertEquals("server-error", last.getId());
		assertTrue(last.hasGameState());
		assertFalse(last.getGameOver().hasWinningPlayerId());
		assertFalse(last.hasActions());
	}
}
