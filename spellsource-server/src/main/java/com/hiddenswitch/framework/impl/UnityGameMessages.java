package com.hiddenswitch.framework.impl;

import com.hiddenswitch.spellsource.common.GameState;
import com.hiddenswitch.spellsource.rpc.Spellsource.*;
import com.hiddenswitch.spellsource.rpc.Spellsource.GameEventTypeMessage.GameEventType;
import com.hiddenswitch.spellsource.rpc.Spellsource.MessageTypeMessage.MessageType;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.actions.GameAction;
import net.demilich.metastone.game.events.AbstractDamageEvent;
import net.demilich.metastone.game.events.AfterSpellCastedEvent;
import net.demilich.metastone.game.events.MissileFired;
import net.demilich.metastone.game.events.Notification;
import net.demilich.metastone.game.events.SpellCastedEvent;
import net.demilich.metastone.game.events.TouchingNotification;

import java.util.ArrayDeque;
import java.util.List;
import java.util.function.Consumer;
import java.util.function.Function;

/** One ordered stream per viewer. The transport and seat lifetime belong to the caller. */
final class UnityGameMessages {
	private final int playerId;
	private final Consumer<ServerToClientMessage.Builder> send;
	private final Function<GameState, EntityChangeSet> changes;
	private final ArrayDeque<GameEvent> powerHistory = new ArrayDeque<>();
	private final ArrayDeque<ServerToClientMessage.Builder> messageBuffer = new ArrayDeque<>();
	private final SpellAnimationTargets targets = new SpellAnimationTargets();
	private int eventCounter;
	private boolean needsPowerHistory;
	private ServerToClientMessage lastUpdate;
	private boolean failed;

	/** Use an already serialized, viewer-specific state even if the live board cannot be converted. */
	synchronized void serverError() {
		if (failed) return;
		failed = true;
		clear();
		var message = lastUpdate == null ? ServerToClientMessage.newBuilder()
				.setGameState(com.hiddenswitch.spellsource.rpc.Spellsource.GameState.getDefaultInstance())
				: lastUpdate.toBuilder();
		send.accept(message.setLocalPlayerId(playerId).setMessageType(MessageType.ON_GAME_END)
				.setId("server-error").setGameOver(GameOver.getDefaultInstance()));
	}

	UnityGameMessages(int playerId, Consumer<ServerToClientMessage.Builder> send) {
		this(playerId, send, ModelConversions::visibleEntities);
	}

	UnityGameMessages(int playerId, Consumer<ServerToClientMessage.Builder> send, Function<GameState, EntityChangeSet> changes) {
		this.playerId = playerId;
		this.send = send;
		this.changes = changes;
	}

	synchronized void clear() {
		messageBuffer.clear();
		targets.finishAction(playerId);
		powerHistory.clear();
	}

	synchronized void restore(GameEvent event) {
		if (powerHistory.size() >= UnityClientBehaviour.MAX_POWER_HISTORY_SIZE) powerHistory.removeFirst();
		powerHistory.addLast(event);
		eventCounter = Math.max(eventCounter, event.getId() + 1);
	}

	synchronized List<GameEvent> history() {
		return List.copyOf(powerHistory);
	}

	static boolean interested(Notification event) {
		return event.isClientInterested() || event instanceof SpellCastedEvent
				|| event instanceof AbstractDamageEvent || event instanceof AfterSpellCastedEvent;
	}

	synchronized void sendNotification(Notification event, GameState gameState) {
		if (event instanceof TouchingNotification touchingNotification) {
			var id = touchingNotification.getEntityReference().getId();
			var event1 = GameEvent.newBuilder()
					.setEventType(touchingNotification.isTouched() ? GameEventType.ENTITY_TOUCHED : GameEventType.ENTITY_UNTOUCHED);
			if (touchingNotification.isTouched()) {
				event1.setEntityTouched(id);
			} else {
				event1.setEntityUntouched(id);
			}
			send.accept(ServerToClientMessage.newBuilder()
					.setMessageType(MessageType.TOUCH)
					.setEvent(event1.build()));
			return;
		}

		var workingContext = GameContext.fromState(gameState);
		targets.observe(workingContext, event, playerId);
		GameEvent.Builder entry;
		if (event instanceof SpellCastedEvent || event instanceof MissileFired) {
			var cue = SpellAnimationTargets.spellAnimationEvent(workingContext, event, playerId);
			if (cue == null) return;
			entry = cue.toBuilder();
		} else {
			if (!event.isClientInterested()) return;
			entry = UnityClientBehaviour.toClientEvent(workingContext, event, playerId);
		}
		if (event.isPowerHistory()) restore(entry.setId(eventCounter).build());
		var message = frame(MessageType.ON_GAME_EVENT, gameState).setEvent(entry);
		targets.track(event, message.getEventBuilder(), playerId);
		messageBuffer.addLast(message);
	}

	ServerToClientMessage.Builder frame(MessageType type, GameState state) {
		return ServerToClientMessage.newBuilder().setLocalPlayerId(playerId).setMessageType(type)
				.setChanges(changes.apply(state)).setGameState(UnityClientBehaviour.getClientGameState(playerId, state));
	}

	synchronized void onConnectionStarted() {
		needsPowerHistory = true;
	}

	synchronized void includeHistory(ServerToClientMessage.Builder message) {
		message.getGameStateBuilder().setHasPowerHistory(true).addAllPowerHistory(powerHistory);
	}

	synchronized void onUpdate(GameState state) {
		flush();
		var message = frame(MessageType.ON_UPDATE, state);
		if (needsPowerHistory) {
			includeHistory(message);
			needsPowerHistory = false;
		}
		lastUpdate = message.build();
		send.accept(message);
	}

	ServerToClientMessage.Builder actionRequest(String id, GameState state, List<GameAction> availableActions) {
		for (int i = 0; i < availableActions.size(); i++) availableActions.get(i).setId(i);
		return frame(MessageType.ON_REQUEST_ACTION, state).setId(id)
				.setActions(ModelConversions.getClientActions(GameContext.fromState(state), availableActions, playerId));
	}

	synchronized void onRequestAction(String id, GameState state, List<GameAction> availableActions) {
		flush();
		send.accept(actionRequest(id, state, availableActions));
	}

	ServerToClientMessage.Builder gameEnd(GameState state, Player winner) {
		var over = GameOver.newBuilder().setLocalPlayerWon(winner != null && winner.getId() == playerId);
		if (winner != null) over.setWinningPlayerId(winner.getId());
		return frame(MessageType.ON_GAME_END, state).setGameOver(over);
	}

	synchronized void onGameOver(GameState state, Player winner) {
		if (failed) return;
		flush();
		send.accept(gameEnd(state, winner));
	}

	synchronized void flush() {
		targets.finishAction(playerId);
		while (!messageBuffer.isEmpty()) send.accept(messageBuffer.removeFirst());
	}
}
