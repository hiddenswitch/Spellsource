package com.hiddenswitch.framework.impl;

import com.hiddenswitch.framework.graphql.AuthoringOpponentMode;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.actions.EndTurnAction;
import net.demilich.metastone.game.actions.GameAction;
import net.demilich.metastone.game.behaviour.Behaviour;
import net.demilich.metastone.game.behaviour.GameStateValueBehaviour;
import net.demilich.metastone.game.cards.Card;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

import java.util.Collections;
import java.util.List;
import java.util.Queue;
import java.util.concurrent.CancellationException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.locks.ReentrantLock;

/**
 * Opponent {@link Behaviour} for authoring matches supporting live switching between
 * {@link AuthoringOpponentMode#AI_AUTO}, {@link AuthoringOpponentMode#PAUSE_ON_TURN},
 * {@link AuthoringOpponentMode#FORCE_ACTION_INDEX}, and single-step {@code ADVANCE_BOT_STEP}.
 */
public final class AuthoringSteerableBehaviour implements Behaviour {
	private static final int STEP_WITH_AI = -1;

	private final ReentrantLock lock = new ReentrantLock();
	private final Queue<Integer> forcedActionIndices = new ConcurrentLinkedQueue<>();
	private final GameStateValueBehaviour aiDelegate;
	private final Runnable onParkedCallback;

	private volatile AuthoringOpponentMode mode = AuthoringOpponentMode.AI_AUTO;
	private volatile List<GameAction> pendingActions = List.of();
	private CompletableFuture<Integer> stepPermit;
	private volatile boolean closed;

	public AuthoringSteerableBehaviour(@Nullable Runnable onParkedCallback) {
		this.onParkedCallback = onParkedCallback;
		this.aiDelegate = new GameStateValueBehaviour();
		this.aiDelegate.setParallel(false)
				.setMaxDepth(2)
				.setLethalTimeout(2000L)
				.setTimeout(200L)
				.setThrowsExceptions(false)
				.setThrowOnInvalidPlan(false);
	}

	public AuthoringOpponentMode getMode() {
		return mode;
	}

	public int getPendingActionsCount() {
		return pendingActions.size();
	}

	public List<GameAction> getPendingActions() {
		return pendingActions;
	}

	public boolean isPausedWaitingForStep() {
		lock.lock();
		try {
			return stepPermit != null && !stepPermit.isDone();
		} finally {
			lock.unlock();
		}
	}

	public void setMode(@NotNull AuthoringOpponentMode newMode, @Nullable Integer forcedActionIndex) {
		CompletableFuture<Integer> toRelease = null;
		int releaseValue = STEP_WITH_AI;
		lock.lock();
		try {
			this.mode = newMode;
			if (newMode == AuthoringOpponentMode.FORCE_ACTION_INDEX && forcedActionIndex != null) {
				if (stepPermit != null && !stepPermit.isDone()) {
					toRelease = stepPermit;
					stepPermit = null;
					releaseValue = forcedActionIndex;
				} else {
					forcedActionIndices.offer(forcedActionIndex);
				}
			} else if (newMode == AuthoringOpponentMode.AI_AUTO) {
				if (stepPermit != null && !stepPermit.isDone()) {
					toRelease = stepPermit;
					stepPermit = null;
					releaseValue = STEP_WITH_AI;
				}
			}
		} finally {
			lock.unlock();
		}
		if (toRelease != null) {
			toRelease.complete(releaseValue);
		}
	}

	/** Unlike a steering command a network action must never be queued for a later turn. */
	public boolean deliverAction(int index) {
		CompletableFuture<Integer> current;
		lock.lock();
		try {
			if (closed || stepPermit == null || stepPermit.isDone() || index < 0 || index >= pendingActions.size()) return false;
			current = stepPermit;
			stepPermit = null;
		} finally {
			lock.unlock();
		}
		return current.complete(index);
	}

	public boolean advanceSingleStep() {
		CompletableFuture<Integer> toRelease = null;
		lock.lock();
		try {
			if (stepPermit != null && !stepPermit.isDone()) {
				toRelease = stepPermit;
				stepPermit = null;
			}
		} finally {
			lock.unlock();
		}
		if (toRelease != null) {
			toRelease.complete(STEP_WITH_AI);
			return true;
		}
		return false;
	}

	public void updatePendingActions(List<GameAction> refreshedActions) {
		lock.lock();
		try {
			if (stepPermit != null && !stepPermit.isDone()) {
				this.pendingActions = refreshedActions != null ? List.copyOf(refreshedActions) : List.of();
			}
		} finally {
			lock.unlock();
		}
	}

	public void close() {
		CompletableFuture<Integer> toCancel;
		lock.lock();
		try {
			closed = true;
			pendingActions = List.of();
			toCancel = stepPermit;
			stepPermit = null;
		} finally {
			lock.unlock();
		}
		if (toCancel != null) {
			toCancel.cancel(true);
		}
	}

	@Override
	public String getName() {
		return "AuthoringSteerableBehaviour";
	}

	@Override
	public List<Card> mulligan(GameContext context, Player player, List<Card> cards) {
		return aiDelegate.mulligan(context, player, cards);
	}

	@Override
	public @Nullable GameAction requestAction(GameContext context, Player player, List<GameAction> validActions) {
		if (closed) {
			throw new CancellationException("Authoring session closed");
		}
		if (validActions == null || validActions.isEmpty()) {
			return new EndTurnAction(player.getId());
		}

		Integer queuedForced = forcedActionIndices.poll();
		if (queuedForced != null) {
			int idx = Math.max(0, Math.min(queuedForced, validActions.size() - 1));
			return validActions.get(idx);
		}

		if (mode == AuthoringOpponentMode.AI_AUTO) {
			return chooseAiAction(context, player, validActions);
		}

		CompletableFuture<Integer> waitFuture;
		lock.lock();
		try {
			if (closed) {
				throw new CancellationException("Authoring session closed");
			}
			if (mode == AuthoringOpponentMode.AI_AUTO) {
				waitFuture = null;
			} else {
				this.pendingActions = List.copyOf(validActions);
				this.stepPermit = new CompletableFuture<>();
				waitFuture = this.stepPermit;
			}
		} finally {
			lock.unlock();
		}

		if (waitFuture == null) {
			return chooseAiAction(context, player, validActions);
		}

		if (onParkedCallback != null) {
			onParkedCallback.run();
		}

		int chosenIndex;
		try {
			chosenIndex = waitFuture.join();
		} catch (Exception e) {
			throw new CancellationException("Authoring opponent step cancelled");
		} finally {
			this.pendingActions = List.of();
		}

		// Re-fetch current valid actions in case board state was steered while paused!
		var currentValid = context.getValidActions();
		if (currentValid == null || currentValid.isEmpty()) {
			return new EndTurnAction(player.getId());
		}
		if (chosenIndex >= 0 && chosenIndex < currentValid.size()) {
			return currentValid.get(chosenIndex);
		}
		return chooseAiAction(context, player, currentValid);
	}

	private GameAction chooseAiAction(GameContext context, Player player, List<GameAction> validActions) {
		var action = aiDelegate.requestAction(context, player, validActions);
		if (action != null) {
			return action;
		}
		return validActions.get(validActions.size() - 1);
	}

	@Override
	public boolean isHuman() {
		return false;
	}

	@Override
	public void onGameOver(GameContext context, int playerId, int winningPlayerId) {
	}

	@Override
	public Behaviour clone() {
		// During GameStateValueBehaviour lookahead tree search on a cloned GameContext,
		// always use pure non-blocking AI lookahead rather than pausing on step permits.
		var sim = new GameStateValueBehaviour();
		sim.setParallel(false).setMaxDepth(1).setThrowsExceptions(false).setThrowOnInvalidPlan(false);
		return sim;
	}
}
