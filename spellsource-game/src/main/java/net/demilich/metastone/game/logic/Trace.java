package net.demilich.metastone.game.logic;

import com.fasterxml.jackson.annotation.JsonIgnore;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.actions.GameAction;
import net.demilich.metastone.game.cards.CardCatalogue;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import net.demilich.metastone.game.decks.DeckCreateRequest;
import com.hiddenswitch.spellsource.common.GameState;
import io.vertx.core.json.Json;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.cards.Card;
import net.demilich.metastone.game.decks.DeckFormat;
import net.demilich.metastone.game.targeting.IdFactoryImpl;
import org.apache.commons.lang3.builder.ToStringBuilder;
import org.jetbrains.annotations.Nullable;

import java.io.Serializable;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.CancellationException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import java.util.function.BiConsumer;
import java.util.stream.Collectors;

/**
 * Stores information about a game context that allows you to reproduce exactly what happened in the match.
 * <p>
 * Given the seed, starting conditions and index of each action in the available actions that a player chose, the game
 * will reproduce.
 *
 * @see #dump() to create a string you can save and later load.
 * @see #load(String) to recreate this object from a dumped string.
 * @see #replayContext(boolean, Consumer) to replay a context after loading it from a string. Provide
 * {@code skipLastAction: true} as the argument if the last action throws an exception (useful for debugging). Provide
 * {@code recorder} is useful if you'd like to process each {@link GameContext} (useful for recording replays).
 */
public class Trace implements Serializable, Cloneable {
	private static final long serialVersionUID = 4L;
	private long seed;
	private int catalogueVersion;
	private String contentVersion;

	public String getContentVersion() {
		return contentVersion;
	}

	private CardCatalogue catalogueForReplay() {
		if (cardCatalogue != null) return cardCatalogue;
		if (contentVersion != null) {
			throw new IllegalStateException("Load the catalogue for content version " + contentVersion + " before replay");
		}
		return ClasspathCardCatalogue.INSTANCE;
	}

	public void setContentVersion(String contentVersion) {
		this.contentVersion = contentVersion;
	}
	private List<String> heroClasses;
	private List<String> startingHeroCardIds;

	public List<String> getStartingHeroCardIds() {
		return startingHeroCardIds;
	}

	public void setStartingHeroCardIds(List<String> ids) {
		startingHeroCardIds = ids;
	}
	private List<DeckTrace> deckCardIds;
	private String deckFormatName;
	private List<String> deckFormatSets;
	private List<String> secondPlayerBonusCards;
	private List<String> ruleCards;

	public List<String> getRuleCards() {
		return ruleCards;
	}

	public void setRuleCards(List<String> ruleCards) {
		this.ruleCards = ruleCards;
	}
	private List<MulliganTrace> mulligans;
	private List<Integer> actions = new ArrayList<>();
	private String id;
	private boolean traceErrors;
	private int version = 5;
	@JsonIgnore
	private transient List<GameAction> rawActions = new ArrayList<>();
	@JsonIgnore
	private transient CardCatalogue cardCatalogue;
	@JsonIgnore
	private transient boolean actionsShared;

	public Trace() {
	}

	@JsonIgnore
	public void setStartState(GameState gameState) {
		Player[] players = new Player[]{gameState.getPlayer1(), gameState.getPlayer2()};
		DeckFormat deckFormat = gameState.getDeckFormat();
		deckFormatSets = deckFormat.getSetsList();
		deckFormatName = deckFormat.getName();
		secondPlayerBonusCards = deckFormat.getSecondPlayerBonusCardsList();
		ruleCards = deckFormat.getRuleCardsList();
		setHeroClasses(Arrays.asList(null, null));
		startingHeroCardIds = new ArrayList<>(2);
		setDeckCardIds(Arrays.asList(new DeckTrace().setPlayerId(0), new DeckTrace().setPlayerId(1)));
		for (int i = 0; i < 2; i++) {
			getHeroClasses().set(i, players[i].getHero().getHeroClass());
			startingHeroCardIds.add(players[i].getHero().getSourceCard().getCardId());
			var deck = players[i].getDeck();
			int n = deck.size();
			List<String> cardIds = new ArrayList<>(n);
			for (int j = 0; j < n; j++) {
				cardIds.add(deck.get(j).getCardId());
			}
			getDeckCardIds().get(i).setCardIds(cardIds);
		}
	}

	public void setSeed(long seed) {
		this.seed = seed;
	}

	public long getSeed() {
		return seed;
	}

	public void setCatalogueVersion(int catalogueVersion) {
		this.catalogueVersion = catalogueVersion;
	}

	public int getCatalogueVersion() {
		return catalogueVersion;
	}

	public List<Integer> getActions() {
		return actions;
	}

	@JsonIgnore
	public void addAction(GameAction action) {
		if (actionsShared) {
			actions = actions == null ? new ArrayList<>() : new ArrayList<>(actions);
			rawActions = rawActions == null ? new ArrayList<>() : new ArrayList<>(rawActions);
			actionsShared = false;
		}
		actions.add(action.getId());
		rawActions.add(action);
	}

	@JsonIgnore
	public GameContext replayContext() {
		return replayContext(isTraceErrors(), null);
	}

	@JsonIgnore
	public GameContext replayContext(boolean skipLastAction) {
		return replayContext(skipLastAction, null);
	}

	/**
	 * Creates a game context and replays it using data from this trace. A {@link Consumer} can be optionally specified
	 * that receives the game context before every action taken by either player.
	 *
	 * @param skipLastAction
	 * @param beforeRequestActionHandler
	 * @return
	 */
	@JsonIgnore
	public GameContext replayContext(boolean skipLastAction, @Nullable Consumer<GameContext> beforeRequestActionHandler) {
		return replayContext(skipLastAction, beforeRequestActionHandler, catalogueForReplay());
	}

	/**
	 * Creates a game context and replays it using data from this trace. A {@link Consumer} can be optionally specified
	 * that receives the game context before every action taken by either player.
	 *
	 * @param skipLastAction
	 * @param beforeRequestActionHandler
	 * @param cardCatalogue
	 * @return
	 */
	@JsonIgnore
	public GameContext replayContext(boolean skipLastAction, @Nullable Consumer<GameContext> beforeRequestActionHandler, CardCatalogue cardCatalogue) {
		this.cardCatalogue = cardCatalogue;
		AtomicInteger nextAction = new AtomicInteger();
		GameContext gameContext = new GameContext();
		restoreStartingStateTo(gameContext);
		gameContext.getTrace().setContentVersion(contentVersion);

		List<Integer> behaviourActions = actions;
		if (skipLastAction) {
			behaviourActions = behaviourActions.subList(0, behaviourActions.size() - 1);
		}

		gameContext.setBehaviour(
				0, new TraceBehaviour(0, mulligans, nextAction, behaviourActions, beforeRequestActionHandler));
		gameContext.setBehaviour(
				1, new TraceBehaviour(1, mulligans, nextAction, behaviourActions, beforeRequestActionHandler));

		try {
			gameContext.init();
			gameContext.resume();
		} catch (CancellationException ex) {
			// DO NOT REMOVE, resume throws cancellation on purpose.
		}
		return gameContext;
	}

	/** Replay only recorded decisions. Never interpret cancellation in a nested choice
	 * or an invalid action as a successful restoration of a live turn. */
	public GameContext recover(CardCatalogue catalogue, @Nullable GameContext scenario) {
		return recover(catalogue, scenario, null);
	}

	/** Observe the actual selected action, including choices requested inside another action. */
	public GameContext recover(CardCatalogue catalogue, @Nullable GameContext scenario,
	                           @Nullable BiConsumer<GameContext, GameAction> decision) {
		cardCatalogue = catalogue;
		var game = scenario == null ? new GameContext() : scenario;
		if (scenario == null) restoreStartingStateTo(game);
		game.getTrace().setContentVersion(contentVersion);
		var next = new AtomicInteger();
		for (int player = 0; player < 2; player++) {
			game.setBehaviour(player, new TraceBehaviour(player, mulligans, next, actions, null, decision));
		}
		try {
			if (scenario == null) {
				game.init();
				game.startTurn(game.getActivePlayerId());
			}
			while (next.get() < actions.size()) {
				int before = next.get();
				boolean continuing = game.takeActionInTurn();
				if (next.get() <= before || game.updateAndGetGameOver()) {
					throw new IllegalStateException("Cannot resume trace at action " + before);
				}
				if (!continuing) game.startTurn(game.getActivePlayerId());
			}
		} catch (CancellationException invalid) {
			throw new IllegalStateException("Missing or invalid recorded choice at " + next.get(), invalid);
		}
		if (!actions.equals(game.getTrace().getActions()) || game.getTrace().isTraceErrors() || game.updateAndGetGameOver()) {
			throw new IllegalStateException("Trace did not reach a playable action boundary");
		}
		return game;
	}

	public void restoreStartingStateTo(GameContext context) {
		if (version >= 5 && this.cardCatalogue != null) {
			context.setCardCatalogue(this.cardCatalogue);
		}

		// Compatibility with previous deck formats
		DeckFormat deckFormat = new DeckFormat();
		if (secondPlayerBonusCards != null) {
			deckFormat.setSecondPlayerBonusCards(secondPlayerBonusCards.toArray(new String[0]));
		}
		if (deckFormatSets != null) {
			deckFormat.withCardSets(deckFormatSets);
		}
		if (deckFormatName != null) {
			if (deckFormatSets == null || deckFormatSets.size() == 0) {
				deckFormat = context.getCardCatalogue().getFormat(deckFormatName);
			} else {
				deckFormat.setName(deckFormatName);
				var pinnedFormat = context.getCardCatalogue().getFormat(deckFormatName);
				if (pinnedFormat != null) deckFormat.setRuleCards(pinnedFormat.getRuleCards());
			}
		}

		// Compatibility with previous traces
		if (getCatalogueVersion() == 1 && secondPlayerBonusCards == null) {
			deckFormat.setSecondPlayerBonusCards(new String[]{"spell_the_coin"});
		}
		if (ruleCards != null) {
			deckFormat = deckFormat.clone().setRuleCards(ruleCards.toArray(String[]::new));
		}
		context.setDeckFormat(deckFormat);

		if (heroClasses != null && deckCardIds != null) {
			for (int i = 0; i < 2; i++) {
				var deck = DeckCreateRequest.fromCardIds(heroClasses.get(i), deckCardIds.get(i).getCardIds())
						.withFormat(deckFormatName);
				if (startingHeroCardIds != null) deck.withHeroCardId(startingHeroCardIds.get(i));
				context.setPlayer(i, new Player(deck.toGameDeck(context.getCardCatalogue()), "Player " + i, context.getCardCatalogue()));
			}
		} else if (heroClasses != null) {
			context.setPlayer(0, new Player(heroClasses.get(0), context.getCardCatalogue()));
			context.setPlayer(1, new Player(heroClasses.get(1), context.getCardCatalogue()));
		} else {
			context.setPlayer(0, new Player());
			context.setPlayer(1, new Player());
		}

		GameLogic logic = new GameLogic((IdFactoryImpl) context.getLogic().getIdFactory(), getSeed());
		logic.setContext(context);
		context.setLogic(logic);
	}

	public String dump() {
		return Json.encodePrettily(this);
	}

	public static Trace load(String trace) {
		return Json.decodeValue(trace, Trace.class);
	}

	public List<String> getHeroClasses() {
		return heroClasses;
	}

	public Trace setHeroClasses(List<String> heroClasses) {
		this.heroClasses = heroClasses;
		return this;
	}

	public List<DeckTrace> getDeckCardIds() {
		return deckCardIds;
	}

	public Trace setDeckCardIds(List<DeckTrace> deckCardIds) {
		this.deckCardIds = deckCardIds;
		return this;
	}

	public String getDeckFormatName() {
		return deckFormatName;
	}

	public Trace setDeckFormatName(String deckFormatName) {
		this.deckFormatName = deckFormatName;
		return this;
	}

	public List<String> getDeckFormatSets() {
		return deckFormatSets;
	}

	public Trace setDeckFormatSets(List<String> deckFormatSets) {
		this.deckFormatSets = deckFormatSets;
		return this;
	}

	public List<String> getSecondPlayerBonusCards() {
		return secondPlayerBonusCards;
	}

	public Trace setSecondPlayerBonusCards(List<String> secondPlayerBonusCards) {
		this.secondPlayerBonusCards = secondPlayerBonusCards;
		return this;
	}

	public List<MulliganTrace> getMulligans() {
		return mulligans;
	}

	public Trace setMulligans(List<MulliganTrace> mulligans) {
		this.mulligans = mulligans;
		return this;
	}

	public Trace setActions(List<Integer> actions) {
		this.actions = actions;
		this.actionsShared = false;
		return this;
	}

	public String getId() {
		return id;
	}

	public Trace setId(String id) {
		this.id = id;
		return this;
	}

	public boolean isTraceErrors() {
		return traceErrors;
	}

	public Trace setTraceErrors(boolean traceErrors) {
		this.traceErrors = traceErrors;
		return this;
	}

	@JsonIgnore
	public List<GameAction> getRawActions() {
		return rawActions;
	}

	@JsonIgnore
	public Trace setRawActions(List<GameAction> rawActions) {
		this.rawActions = rawActions;
		this.actionsShared = false;
		return this;
	}

	public int getVersion() {
		return version;
	}

	public Trace setVersion(int version) {
		this.version = version;
		return this;
	}

	@Override
	public Trace clone() {
		try {
			Trace clone = (Trace) super.clone();
			this.actionsShared = true;
			clone.actionsShared = true;
			return clone;
		} catch (Exception ex) {
			throw new RuntimeException(ex);
		}
	}


	@Override
	public String toString() {
		return new ToStringBuilder(this)
				.append("id", getId())
				.toString();
	}

	public JsonObject toJson() {
		return JsonObject.mapFrom(this);
	}

	/**
	 * Replays this trace and returns a list of human-readable log lines describing each action taken.
	 * <p>
	 * Useful for debugging MassTest crashes: load a trace from JSON, call this method, and inspect the log to see
	 * exactly what happened before the crash.
	 *
	 * @return A list of log lines, one per action plus board state summaries.
	 */
	@JsonIgnore
	public List<String> replayWithLogs() {
		return replayWithLogs(catalogueForReplay());
	}

	/**
	 * Replays this trace and returns a list of human-readable log lines describing each action taken.
	 *
	 * @param cardCatalogue The card catalogue to use for replay.
	 * @return A list of log lines.
	 */
	@JsonIgnore
	public List<String> replayWithLogs(CardCatalogue cardCatalogue) {
		List<String> logs = new ArrayList<>();
		AtomicInteger actionIndex = new AtomicInteger();

		logs.add("=== TRACE REPLAY START ===");
		logs.add("Seed: " + seed);
		if (heroClasses != null) {
			logs.add("Player 0 hero class: " + heroClasses.get(0));
			logs.add("Player 1 hero class: " + heroClasses.get(1));
		}
		if (deckCardIds != null) {
			for (int i = 0; i < deckCardIds.size(); i++) {
				logs.add("Player " + i + " deck: " + deckCardIds.get(i).getCardIds());
			}
		}

		try {
			replayContext(false, ctx -> {
				int idx = actionIndex.getAndIncrement();
				var validActions = ctx.getValidActions();
				int chosenActionIdx = idx < actions.size() ? actions.get(idx) : -1;
				GameAction chosenAction = (chosenActionIdx >= 0 && chosenActionIdx < validActions.size())
						? validActions.get(chosenActionIdx) : null;

				StringBuilder sb = new StringBuilder();
				sb.append(String.format("[Turn %d] Player %d, Action #%d (choice %d of %d): ",
						ctx.getTurn(), ctx.getActivePlayerId(), idx, chosenActionIdx, validActions.size()));

				if (chosenAction != null) {
					try {
						sb.append(chosenAction.getDescription(ctx, ctx.getActivePlayerId()));
					} catch (Exception e) {
						sb.append(chosenAction.getClass().getSimpleName()).append(" (description failed: ").append(e.getMessage()).append(")");
					}
				} else {
					sb.append("(no action resolved)");
				}

				// Board state summary
				for (int p = 0; p < 2; p++) {
					var player = ctx.getPlayer(p);
					var hero = player.getHero();
					sb.append(String.format("\n  P%d: %dHP %dMana Hand:%d Deck:%d Board:[",
							p, hero.getHp(), player.getMana(), player.getHand().size(), player.getDeck().size()));
					var minions = player.getMinions();
					for (int m = 0; m < minions.size(); m++) {
						var minion = minions.get(m);
						if (m > 0) sb.append(", ");
						sb.append(String.format("%s %d/%d", minion.getName(), minion.getAttack(), minion.getHp()));
					}
					sb.append("]");
				}

				logs.add(sb.toString());
			}, cardCatalogue);
		} catch (Exception e) {
			logs.add("=== CRASH: " + e.getClass().getSimpleName() + ": " + e.getMessage() + " ===");
			var trace = e.getStackTrace();
			for (int i = 0; i < Math.min(trace.length, 10); i++) {
				logs.add("  at " + trace[i]);
			}
		}

		logs.add("=== TRACE REPLAY END ===");
		return logs;
	}

	public void setCardCatalogue(CardCatalogue cardCatalogue) {
		this.cardCatalogue = cardCatalogue;
	}

	public CardCatalogue getCardCatalogue() {
		return cardCatalogue;
	}
}
