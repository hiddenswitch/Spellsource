package com.hiddenswitch.framework.impl;

import com.hiddenswitch.spellsource.rpc.Spellsource;
import io.vertx.core.Future;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import net.demilich.metastone.game.decks.GameDeck;
import net.demilich.metastone.tests.util.TestBase;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class TriggerHistoryTests extends TestBase {
	@BeforeAll
	static void loadCatalogue() {
		ClasspathCardCatalogue.INSTANCE.loadCardsFromPackage();
	}

	@Test
	void opposingStartOfGameHistoryIncludesOnlyTheCardThatActuallyRevealsItself() {
		runGym((gym, player, opponent) -> {
			var catalogue = ClasspathCardCatalogue.INSTANCE;
			var deck = new GameDeck(catalogue, "TEST", List.of("minion_test_deal_1"));
			var server = new ServerGameContext("history", List.of(
					new Configuration().setPlayerId(0).setUserId("owner").setDeck(deck),
					new Configuration().setPlayerId(1).setUserId("opponent").setDeck(deck)), catalogue, null);
			server.setGameState(gym.getGameStateCopy());
			var owner = server.getPlayer(opponent.getId());
			var opposingHistory = collectHistory(server.getClient(player.getId()));
			var localHistory = collectHistory(server.getClient(owner.getId()));

			var wynk = putOnTopOfDeck(server, owner, "minion_aegwynn");
			putOnTopOfDeck(server, owner, "minion_fifi_fizzlewarp");
			server.getLogic().startGameForPlayer(owner);

			assertTrue(localHistory.stream().anyMatch(e -> e.getSource().getCardId().equals("minion_fifi_fizzlewarp")));
			var opposing = opposingHistory.stream().filter(e -> e.getSource().getCardId().equals("minion_aegwynn"))
					.findFirst().orElseThrow();
			assertFalse(opposingHistory.stream().anyMatch(e -> e.getSource().getCardId().equals("minion_fifi_fizzlewarp")));
			assertFalse(opposing.getIsSourcePlayerLocal());
			assertFalse(opposing.getSource().hasLocation());
			assertNotEquals(wynk.getId(), opposing.getSource().getId());
			assertEquals(0, opposing.getTriggerFired().getTriggerSourceId());
			var local = localHistory.stream().filter(e -> e.getSource().getCardId().equals("minion_aegwynn"))
					.findFirst().orElseThrow();
			assertTrue(local.getIsSourcePlayerLocal());
			assertEquals(wynk.getId(), local.getSource().getId());
			assertFalse(local.getSource().hasLocation());
			assertEquals(wynk.getId(), local.getTriggerFired().getTriggerSourceId());
			var message = Spellsource.ServerToClientMessage.newBuilder()
					.setMessageType(Spellsource.MessageTypeMessage.MessageType.ON_GAME_EVENT)
					.setEvent(opposing).build();
			var source = GraphQLGameBridge.toGraphQL(message).getEvent().getSource();
			assertEquals("Grandmage Wynk", source.getName());
			assertEquals(owner.getId(), source.getOwner());
		});
	}

	@SuppressWarnings("unchecked")
	private List<Spellsource.GameEvent> collectHistory(UnityClientBehaviour client) {
		var events = new ArrayList<Spellsource.GameEvent>();
		RetryMessageProducer<Spellsource.ServerToClientMessage> writer = mock(RetryMessageProducer.class);
		when(writer.write(any())).thenAnswer(call -> {
			Spellsource.ServerToClientMessage message = call.getArgument(0);
			if (message.hasEvent() && message.getEvent().getIsPowerHistory()) {
				events.add(message.getEvent());
			}
			return Future.succeededFuture();
		});
		assertDoesNotThrow(() -> {
			var field = UnityClientBehaviour.class.getDeclaredField("writer");
			field.setAccessible(true);
			field.set(client, writer);
		});
		return events;
	}
}
