package com.hiddenswitch.framework.impl;

import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.Games;
import com.hiddenswitch.framework.graphql.*;
import com.hiddenswitch.spellsource.rpc.Spellsource;
import com.hiddenswitch.spellsource.rpc.Spellsource.ActionTypeMessage.ActionType;
import com.hiddenswitch.spellsource.rpc.Spellsource.CardTypeMessage.CardType;
import com.hiddenswitch.spellsource.rpc.Spellsource.MessageTypeMessage.MessageType;
import com.hiddenswitch.spellsource.rpc.Spellsource.ZonesMessage.Zones;
import io.vertx.await.Async;
import io.vertx.core.Future;
import io.vertx.core.Vertx;
import io.vertx.core.eventbus.MessageConsumer;
import io.vertx.core.eventbus.MessageProducer;
import io.vertx.core.json.Json;
import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import io.vertx.sqlclient.Tuple;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.GameScope;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.actions.EndTurnAction;
import net.demilich.metastone.game.actions.GameAction;
import net.demilich.metastone.game.behaviour.Behaviour;
import net.demilich.metastone.game.behaviour.ChooseLastBehaviour;
import net.demilich.metastone.game.cards.*;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import net.demilich.metastone.game.cards.catalogues.ConcatenatedCardCatalogues;
import net.demilich.metastone.game.cards.catalogues.ListCardCatalogue;
import net.demilich.metastone.game.cards.desc.CardDesc;
import net.demilich.metastone.game.decks.DeckCreateRequest;
import net.demilich.metastone.game.decks.DeckFormat;
import net.demilich.metastone.game.decks.GameDeck;
import net.demilich.metastone.game.entities.Actor;
import net.demilich.metastone.game.entities.Entity;
import net.demilich.metastone.game.entities.HasCard;
import net.demilich.metastone.game.entities.heroes.Hero;
import net.demilich.metastone.game.entities.heroes.HeroClass;
import net.demilich.metastone.game.entities.minions.Minion;
import net.demilich.metastone.game.entities.weapons.Weapon;
import net.demilich.metastone.game.logic.*;
import net.demilich.metastone.game.targeting.EntityReference;
import net.demilich.metastone.game.targeting.IdFactoryImpl;
import net.demilich.metastone.game.targeting.TargetSelection;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.locks.ReentrantLock;

/**
 * Manages isolated per-project authoring matches, live board/opponent steering, and
 * durable 3-tier game snapshot compatibility ({@code PINNED}, {@code FAST_FORWARD}, {@code TRANSPLANT}).
 */
public final class AuthoringMatchManager {
	private static final Logger LOGGER = LoggerFactory.getLogger(AuthoringMatchManager.class);
	private static final AtomicLong SYNTHETIC_GAME_ID_SEQ = new AtomicLong(900_000_000L);

	private static final ConcurrentHashMap<String, LiveAuthoringSession> SESSIONS_BY_ID = new ConcurrentHashMap<>();
	private static final ConcurrentHashMap<String, LiveAuthoringSession> SESSIONS_BY_GAME_ID = new ConcurrentHashMap<>();
	private static final ConcurrentHashMap<String, WebglSeat> WEBGL_SEATS = new ConcurrentHashMap<>();
	private static volatile @Nullable OpenFgaClient OPEN_FGA_CLIENT = initOpenFgaClientFromEnv();

	private static @Nullable OpenFgaClient initOpenFgaClientFromEnv() {
		String apiUrl = System.getenv("OPENFGA_API_URL");
		String storeId = System.getenv("OPENFGA_STORE_ID");
		String modelId = System.getenv("OPENFGA_MODEL_ID");
		if (apiUrl != null && !apiUrl.isBlank() && storeId != null && !storeId.isBlank()) {
			return OpenFgaClient.http(apiUrl, storeId, modelId);
		}
		return null;
	}

	public static void setOpenFgaClientForTesting(@Nullable OpenFgaClient client) {
		OPEN_FGA_CLIENT = client;
	}
	private static final ConcurrentHashMap<String, LiveAuthoringSession> SESSIONS_BY_OWNER = new ConcurrentHashMap<>();
	private static final ConcurrentHashMap<String, StoredSnapshot> SNAPSHOTS_CACHE = new ConcurrentHashMap<>();
	private static final ConcurrentHashMap<String, StoredRevision> IN_MEMORY_REVISIONS = new ConcurrentHashMap<>();
	private static final ConcurrentHashMap<String, String> IN_MEMORY_PROJECT_HEAD = new ConcurrentHashMap<>();
	private static final ConcurrentHashMap<String, String> IN_MEMORY_PROJECT_OWNER = new ConcurrentHashMap<>();
	private static final ConcurrentHashMap<String, Boolean> IN_MEMORY_PROJECT_SHARED = new ConcurrentHashMap<>();

	private AuthoringMatchManager() {
	}

	public record StoredRevision(
			@NotNull String projectId,
			@NotNull String revisionId,
			@NotNull String ownerSub,
			@NotNull Map<String, CardDesc> draftCards,
			@Nullable JsonObject encounterSpec,
			@Nullable JsonObject entries
	) {
		StoredRevision(String projectId, String revisionId, String ownerSub, Map<String, CardDesc> draftCards, JsonObject encounterSpec) {
			this(projectId, revisionId, ownerSub, draftCards, encounterSpec, null);
		}
	}

	public record StoredSnapshot(
			@NotNull String snapshotId,
			@NotNull String projectId,
			@Nullable String parentSnapshotId,
			@NotNull String pinnedRevisionId,
			@NotNull String ownerSub,
			@NotNull String label,
			@NotNull JsonObject cardsManifestJson,
			@NotNull JsonObject traceJson,
			@NotNull JsonObject gameStateJson,
			@Nullable JsonObject scenarioSpecJson,
			int turnNumber,
			int activePlayerId
	) {
	}

	private record ActionSignature(
			int step,
			int activePlayerId,
			ActionType actionType,
			String sourceCardId,
			String targetCardId
	) {
	}

	private record ResolvedMatchContext(
			@NotNull GameContext context,
			@NotNull CardCatalogue activeCatalogue,
			@NotNull Map<String, CardDesc> activeDraftCards,
			@Nullable AuthoringSnapshotCompatibilityMode appliedTier,
			@Nullable String behavioralDiffSummary,
			@Nullable JsonObject scenarioSpecJson,
			boolean startedMidTurn
	) {
	}

	/**
	 * Registers an in-memory project revision for fast deterministic JUnit testing without requiring Docker/Postgres.
	 */
	public static void registerRevisionForTesting(
			@NotNull String projectId,
			@NotNull String revisionId,
			@NotNull String ownerSub,
			@NotNull Map<String, CardDesc> draftCards,
			@Nullable JsonObject encounterSpec,
			boolean setAsHead
	) {
		var cloned = new LinkedHashMap<String, CardDesc>();
		for (var e : draftCards.entrySet()) {
			var copy = e.getValue().clone();
			if (copy.getId() == null || copy.getId().isEmpty()) {
				copy.setId(e.getKey());
			}
			cloned.put(copy.getId(), copy);
		}
		IN_MEMORY_PROJECT_OWNER.put(projectId, ownerSub);
		IN_MEMORY_REVISIONS.put(projectId + ":" + revisionId,
				new StoredRevision(projectId, revisionId, ownerSub, cloned, encounterSpec));
		if (setAsHead) {
			IN_MEMORY_PROJECT_HEAD.put(projectId, revisionId);
		}
	}

	public static void setProjectSharedForTesting(@NotNull String projectId, boolean isShared) {
		IN_MEMORY_PROJECT_SHARED.put(projectId, isShared);
	}

	public static void clearInMemoryStateForTesting() {
		for (var s : SESSIONS_BY_ID.values()) {
			s.close();
		}
		SESSIONS_BY_ID.clear();
		SESSIONS_BY_GAME_ID.clear();
		SESSIONS_BY_OWNER.clear();
		WEBGL_SEATS.clear();
		SNAPSHOTS_CACHE.clear();
		IN_MEMORY_REVISIONS.clear();
		IN_MEMORY_PROJECT_HEAD.clear();
		IN_MEMORY_PROJECT_OWNER.clear();
		IN_MEMORY_PROJECT_SHARED.clear();
	}

	private static void tagActiveAuthoringSpan(
			@Nullable String userId,
			@Nullable String projectId,
			@Nullable String sessionId,
			@Nullable String gameId
	) {
		var span = io.opentracing.util.GlobalTracer.get().activeSpan();
		if (span == null) {
			return;
		}
		if (userId != null && !userId.isBlank()) {
			span.setTag("enduser.id", userId);
		}
		if (projectId != null && !projectId.isBlank()) {
			span.setTag("spellsource.project_id", projectId);
		}
		if (sessionId != null && !sessionId.isBlank()) {
			span.setTag("spellsource.session.id", sessionId);
		}
		if (gameId != null && !gameId.isBlank()) {
			span.setTag("spellsource.game_id", gameId);
		}
	}

	/** Run a private turn against the project's cards. Never claim a transport or save a playable revision. */
	static Future<String> previewCombat(String userId, String projectId, String scenario, CardCatalogue baseCatalogue) {
		if (userId == null || userId.isBlank()) return Future.failedFuture("Sign in to preview combat.");
		if (projectId == null || projectId.isBlank() || scenario == null || scenario.length() > 49152)
			return Future.failedFuture("Invalid preview position.");
		return loadProjectRevision(userId, projectId, null, null).compose(revision -> runMatchSetup(() -> {
			CardCatalogue catalogue;
			if (revision.entries() != null) {
				catalogue = loadPlayable(SqlCachedCardCatalogue.currentContentVersion(), revision.entries(), null);
			} else {
				if (baseCatalogue == null) ClasspathCardCatalogue.INSTANCE.loadCardsFromPackage();
				catalogue = buildOverlayCatalogue(revision.draftCards(),
						baseCatalogue == null ? ClasspathCardCatalogue.INSTANCE : baseCatalogue);
			}
			return AuthoringCombatPreview.resolve(new JsonObject(scenario), catalogue).encode();
		}));
	}

	public static Future<AuthoringMatchConnection> startAuthoringMatch(
			@NotNull String userId,
			@NotNull StartAuthoringMatchInput input,
			@Nullable CardCatalogue baseCatalogue
	) {
		tagActiveAuthoringSpan(userId, input.getProjectId(), null, null);
		ClasspathCardCatalogue.INSTANCE.loadCardsFromPackage();
		final CardCatalogue effectiveBase = baseCatalogue != null ? baseCatalogue : ClasspathCardCatalogue.INSTANCE;

		return loadProjectRevision(userId, input.getProjectId(), input.getRevisionId(), input.getDraftCardsOverride())
				.compose(rev -> {
					Future<StoredSnapshot> snapFut = input.getFromSnapshotId() != null && !input.getFromSnapshotId().isBlank()
							? loadSnapshot(userId, input.getProjectId(), input.getFromSnapshotId())
							: Future.succeededFuture(null);

					return snapFut.compose(snapshot -> runMatchSetup(() -> {
						boolean pinned = snapshot != null && (input.getCompatibilityMode() == null
								|| input.getCompatibilityMode() == AuthoringSnapshotCompatibilityMode.PINNED);
						String historicalVersion = snapshot == null ? null : snapshot.traceJson().getString("contentVersion");
						var selection = snapshot != null ? snapshot.scenarioSpecJson() :
								input.getScenario() == null ? null : JsonObject.mapFrom(input.getScenario());
						var head = pinned ? null : preparePlayable(rev, effectiveBase, selection);
						CardCatalogue historical = null;
						if (historicalVersion != null) {
							historical = restorePlayable(snapshot.projectId(), historicalVersion);
						}
						var resolved = buildMatchContext(userId, input, rev, snapshot,
								head == null ? effectiveBase : head.catalogue(), historical);
						resolved.context().getTrace().setContentVersion(pinned ? historicalVersion : head.version());
						var sessionId = UUID.randomUUID().toString();
						var gameId = Long.toString(SYNTHETIC_GAME_ID_SEQ.incrementAndGet());
						var playerKey = "authoring-" + sessionId;
						var playerSecret = UUID.randomUUID().toString();
						var mode = input.getMode() != null ? input.getMode() : AuthoringMatchMode.BOT;

						var session = new LiveAuthoringSession(
								sessionId,
								gameId,
								input.getProjectId(),
								pinned ? snapshot.pinnedRevisionId() : rev.revisionId(),
								snapshot != null ? snapshot.snapshotId() : null,
								userId,
								playerKey,
								playerSecret,
								mode,
								resolved.appliedTier(),
								resolved.behavioralDiffSummary(),
								resolved.context(),
								resolved.activeCatalogue(),
								resolved.activeDraftCards(),
								resolved.scenarioSpecJson(),
								resolved.startedMidTurn()
						);
						if (snapshot != null) session.restorePowerHistory(snapshot);

						SESSIONS_BY_OWNER.putIfAbsent(userId, session);
						SESSIONS_BY_ID.put(sessionId, session);
						SESSIONS_BY_GAME_ID.put(gameId, session);
						tagActiveAuthoringSpan(userId, session.projectId, sessionId, gameId);
						session.start(Vertx.currentContext() != null ? Vertx.currentContext().owner() : null, userId);
						session.awaitQuiescent(10_000L);
						return session;
					})).compose(session -> persistLiveSessionAsync(session)
							.map(v -> session.toConnectionPayload()));
				});
	}

	// A room ID identifies a constructed challenge. A Workshop ticket is a separate,
	// single-claim capability for player 1 of an already prepared, private game.
	public static Future<String> inviteOpponent(String user, String sessionId) {
		var session = SESSIONS_BY_ID.get(sessionId);
		if (session == null || !session.ownerSub.equals(user) || !session.ownerSub.equals(session.webglSeat))
			return Future.failedFuture("Open your own playtest to invite an opponent.");
		synchronized (WEBGL_SEATS) {
			if (session.closed.get() || session.gameLoopFinished.isDone() || session.concessionRequested
					|| session.opponentUser != null || session.vertx == null || !session.isSelected())
				return Future.failedFuture("This match cannot accept another player.");
			session.opponentBehaviour.setMode(AuthoringOpponentMode.PAUSE_ON_TURN, null);
			session.joinTicket = sessionId + "." + UUID.randomUUID();
			session.renewChallenge();
			return Future.succeededFuture(session.joinTicket);
		}
	}

	public static Future<AuthoringMatchConnection> joinOpponent(String user, String ticket) {
		if (user == null || ticket == null || ticket.length() != 73) return Future.failedFuture("Invitation unavailable.");
		var session = SESSIONS_BY_ID.get(ticket.substring(0, 36));
		synchronized (WEBGL_SEATS) {
			if (session == null || !ticket.equals(session.joinTicket) || user.equals(session.ownerSub)
					|| session.closed.get() || session.concessionRequested || session.gameLoopFinished.isDone()
					|| session.challengeDeadline <= System.currentTimeMillis()
					|| (session.opponentUser != null && !user.equals(session.opponentUser)))
				return Future.failedFuture("Invitation unavailable.");
			if (session.opponentUser == null) {
				if (WEBGL_SEATS.containsKey(user)) return Future.failedFuture("Finish the current playtest before joining.");
				var seat = new WebglSeat(session.vertx, user);
				seat.active = session;
				WEBGL_SEATS.put(user, seat);
				session.opponentUser = user;
				var client = new UnityClientBehaviour(session.context, user, 1, frame -> session.publishOpponent(frame.build()));
				session.opponentMessages = client.messages();
				session.context.getClients().add(client);
				session.renewChallenge();
			}
			// Never return the owner's connection payload, hand, action menu or credentials.
			return Future.succeededFuture(new AuthoringMatchConnection.Builder()
					.setSessionId(session.sessionId).setGameId(session.gameId)
					.setPlayerKey("authoring-opponent-" + session.sessionId).setPlayerSecret(session.opponentSecret)
					.setActiveRevisionId(session.activeRevisionId).setTurnNumber(session.context.getTurn())
					.setActivePlayerId(session.context.getActivePlayerId()).build());
		}
	}

	public static Future<AuthoringMatchConnection> startSharedSnapshotMatch(String token, @Nullable String callerUserId) {
		return runMatchSetup(() -> {
			var rows = Async.await(Environment.sqlClient().preparedQuery("""
					select s.* from spellsource.authoring_share_links l
					join spellsource.authoring_game_snapshots s on s.id=l.snapshot_id
					join spellsource.authoring_projects p on p.id=s.project_id
					where l.id=$1
					  and l.scope='SNAPSHOT'
					  and l.revoked_at is null
					  and (l.expires_at is null or l.expires_at > clock_timestamp())
					  and not p.is_archived
					""").execute(Tuple.of(UUID.fromString(token))));
			if (rows.size() != 1) throw new IllegalArgumentException("Play link unavailable");
			var row = rows.iterator().next();
			var snapshot = snapshotFromRow(row, row.getString("created_by_sub"));
			var version = snapshot.traceJson().getString("contentVersion");
			var catalogue = restorePlayable(snapshot.projectId(), version);
			var context = replaySnapshotDeterministic(snapshot, catalogue, null);
			context.getTrace().setContentVersion(version);
			String sessionId = UUID.randomUUID().toString();
			var session = new LiveAuthoringSession(sessionId, Long.toString(SYNTHETIC_GAME_ID_SEQ.incrementAndGet()),
					snapshot.projectId(), snapshot.pinnedRevisionId(), snapshot.snapshotId(), "ephemeral:" + sessionId,
					"authoring-guest-" + sessionId, UUID.randomUUID().toString(), AuthoringMatchMode.BOT,
					AuthoringSnapshotCompatibilityMode.PINNED, null, context, catalogue,
					Map.of(), snapshot.scenarioSpecJson(), true);
			session.restorePowerHistory(snapshot);
			SESSIONS_BY_ID.put(sessionId, session);
			SESSIONS_BY_GAME_ID.put(session.gameId, session);
			session.start(Vertx.currentContext().owner(), callerUserId);
			session.awaitQuiescent(10_000L);
			return session.toConnectionPayload();
		});
	}

	public static Future<AuthoringMatchConnection> startSharedAuthoringMatch(
			@Nullable String callerUserId,
			@Nullable String projectId,
			@NotNull String cardKey,
			@Nullable CardCatalogue baseCatalogue
	) {
		if (cardKey.isBlank()) {
			return Future.failedFuture("cardKey is required");
		}
		ClasspathCardCatalogue.INSTANCE.loadCardsFromPackage();
		final CardCatalogue effectiveBase = baseCatalogue != null ? baseCatalogue : ClasspathCardCatalogue.INSTANCE;

		return loadSharedProjectRevision(callerUserId, projectId, cardKey.trim(), effectiveBase)
				.compose(rev -> runMatchSetup(() -> {
					var playable = preparePlayable(rev, effectiveBase, null);
					var overlay = playable.catalogue();
					Card targetCard;
					try {
						targetCard = overlay.getCardById(cardKey.trim());
					} catch (Exception e) {
						targetCard = null;
					}
					if (targetCard == null) {
						throw new IllegalArgumentException("Shared card not found in catalogue: " + cardKey);
					}

					var rawHeroClass = targetCard.getDesc() != null ? targetCard.getDesc().getHeroClass() : null;
					var heroClass = (rawHeroClass != null
							&& !rawHeroClass.isBlank()
							&& !HeroClass.ANY.equals(rawHeroClass)
							&& !HeroClass.INHERIT.equals(rawHeroClass))
							? rawHeroClass
							: HeroClass.BLUE;

					int startMana = Math.max(1, Math.min(10, targetCard.getBaseManaCost()));
					var handIds = new JsonArray();
					var equipIds = new JsonArray();
					if (targetCard.getCardType() == CardType.HERO_POWER || GameLogic.isMetadataCardType(targetCard.getCardType())) {
						equipIds.add(targetCard.getCardId());
					} else {
						handIds.add(targetCard.getCardId());
					}
					var fillerDeck = buildFallbackDeckIds(heroClass, rev.draftCards(), overlay, 16);
					for (int i = 0; i < Math.min(2, fillerDeck.size()); i++) {
						handIds.add(fillerDeck.get(i));
					}
					var deckArr = new JsonArray();
					for (var cid : fillerDeck) {
						deckArr.add(cid);
					}
					var botDeck = buildFallbackDeckIds(HeroClass.RED, Map.of(), overlay, 16);
					var botHand = new JsonArray();
					for (int i = 0; i < Math.min(3, botDeck.size()); i++) {
						botHand.add(botDeck.get(i));
					}
					var botDeckArr = new JsonArray();
					for (var cid : botDeck) {
						botDeckArr.add(cid);
					}

					var scenarioJson = new JsonObject()
							.put("seed", 1960L)
							.put("player0", new JsonObject()
									.put("heroClass", heroClass)
									.put("mana", startMana)
									.put("maxMana", startMana)
									.put("handCardIds", handIds)
									.put("equipmentCardIds", equipIds)
									.put("deckCardIds", deckArr))
							.put("player1", new JsonObject()
									.put("heroClass", HeroClass.RED)
									.put("mana", Math.max(1, startMana - 1))
									.put("maxMana", Math.max(1, startMana - 1))
									.put("handCardIds", botHand)
									.put("deckCardIds", botDeckArr));

					var sessionOwner = (callerUserId != null && callerUserId.equals(rev.ownerSub()) && projectId != null && !projectId.isBlank())
							? callerUserId
							: "ephemeral:" + UUID.randomUUID();
					var ctx = buildScenarioContext(sessionOwner, scenarioJson, overlay);
					ctx.getTrace().setContentVersion(playable.version());

					var sessionId = UUID.randomUUID().toString();
					var gameId = Long.toString(SYNTHETIC_GAME_ID_SEQ.incrementAndGet());
					var playerKey = "authoring-shared-" + sessionId;
					var playerSecret = UUID.randomUUID().toString();

					var session = new LiveAuthoringSession(
							sessionId,
							gameId,
							rev.projectId(),
							rev.revisionId(),
							null,
							sessionOwner,
							playerKey,
							playerSecret,
							AuthoringMatchMode.BOT,
							null,
							"Shared card preview match (" + targetCard.getName() + ")",
							ctx,
							overlay,
							rev.draftCards(),
							scenarioJson,
							true
					);

					SESSIONS_BY_ID.put(sessionId, session);
					SESSIONS_BY_GAME_ID.put(gameId, session);
					session.start(Vertx.currentContext() != null ? Vertx.currentContext().owner() : null, callerUserId);
					session.awaitQuiescent(10_000L);
					return session;
				})).compose(session -> persistLiveSessionAsync(session)
						.map(v -> session.toConnectionPayload()));
	}

	public static Future<AuthoringMatchSteerResult> playAuthoringMatchAction(
			@Nullable String callerUserId,
			@NotNull String sessionId,
			@NotNull String playerSecret,
			int actionIndex
	) {
		var session = (sessionId.isBlank() || "active".equalsIgnoreCase(sessionId)) && callerUserId != null
				? SESSIONS_BY_OWNER.get(callerUserId)
				: SESSIONS_BY_ID.get(sessionId);
		if (session == null) {
			return Future.failedFuture("Authoring match session not found");
		}
		boolean secretValid = !playerSecret.isBlank() && Objects.equals(session.playerSecret, playerSecret);
		boolean ownerValid = callerUserId != null && !session.ownerSub.startsWith("ephemeral:") && Objects.equals(session.ownerSub, callerUserId);
		if (!secretValid && !ownerValid) {
			return Future.failedFuture("Not authorized to act on authoring match session");
		}
		tagActiveAuthoringSpan(callerUserId != null ? callerUserId : session.ownerSub, session.projectId, session.sessionId, session.gameId);
		return Environment.executeBlocking(() -> {
			session.submitPlayerAction(actionIndex);
			return session.toSteerResult(true, "Executed action #" + actionIndex + " (Turn " + session.getTurnNumber() + ")");
		}).compose(res -> persistLiveSessionAsync(session).map(v -> res));
	}

	public static Future<AuthoringMatchSteerResult> steerAuthoringMatch(
			@NotNull String userId,
			@NotNull SteerAuthoringMatchInput input
	) {
		var session = findAuthorizedSession(userId, input.getSessionId(), input.getGameId());
		if (session == null) {
			return Future.failedFuture("Authoring match session not found or unauthorized");
		}
		tagActiveAuthoringSpan(userId, session.projectId, session.sessionId, session.gameId);
		return Environment.executeBlocking(() -> session.steer(input))
				.compose(result -> persistLiveSessionAsync(session).map(v -> result));
	}

	public enum SeatClientMode {
		DUAL_CONTROLLER,
		SPECTATOR
	}

	public enum SpectatorHandVisibility {
		/** Default for spectator invitees: shows the inviter's (Seat 0) hand only. Never hides both hands. */
		INVITER_HAND_ONLY,
		/** Optional match setting: allows spectators to see both players' hands. */
		BOTH_HANDS
	}

	// Receipt recovery checks the exact transport, including a parked seat. It must
	// never clone the running simulation or serialize its action/history graph.
	public static boolean isSeatActive(String user, String sessionId, String gameId) {
		var session = SESSIONS_BY_ID.get(sessionId);
		return session != null
				&& (user.equals(session.webglSeat) || user.equals(session.opponentUser) || session.sharedClients.containsKey(user))
				&& gameId.equals(session.gameId)
				&& !session.closed.get() && !session.concessionRequested && !session.gameLoopFinished.isDone();
	}

	public static Future<AuthoringMatchSteerResult> getAuthoringMatchState(
			@NotNull String userId,
			@Nullable String sessionId,
			@Nullable String gameId
	) {
		var session = findAuthorizedSession(userId, sessionId, gameId);
		// A guest owns this transport, even though the draft belongs to its author.
		// The transport subject may inspect its exact parked seat without gaining project access.
		if (session == null && sessionId != null) {
			var assigned = SESSIONS_BY_ID.get(sessionId);
			if (assigned != null && userId.equals(assigned.webglSeat)) session = assigned;
		}
		if (session == null || session.closed.get() || (gameId != null && !gameId.equals(session.gameId))) {
			return Future.succeededFuture(null);
		}
		return Future.succeededFuture(session.toSteerResult(true, "Active authoring session state"));
	}

	public static Future<AuthoringGameSnapshotPayload> saveAuthoringSnapshot(
			@NotNull String userId,
			@NotNull SaveAuthoringSnapshotInput input
	) {
		var session = findAuthorizedSession(userId, input.getSessionId(), input.getGameId());
		if (session == null) {
			return Future.failedFuture("Authoring match session not found or unauthorized");
		}
		if (!session.projectId.equals(input.getProjectId())) {
			return Future.failedFuture("Session does not belong to project " + input.getProjectId());
		}
		tagActiveAuthoringSpan(userId, session.projectId, session.sessionId, session.gameId);
		return Environment.executeBlocking(() -> {
			var stored = session.captureSnapshot(
					input.getParentSnapshotId(),
					input.getLabel() != null && !input.getLabel().isBlank()
							? input.getLabel().trim()
							: "Turn " + session.getTurnNumber() + " Snapshot"
			);
			if (IN_MEMORY_PROJECT_OWNER.containsKey(stored.projectId())) SNAPSHOTS_CACHE.put(stored.snapshotId(), stored);
			return stored;
		}).compose(stored -> persistSnapshotAsync(stored).map(v -> new AuthoringGameSnapshotPayload.Builder()
				.setSnapshotId(stored.snapshotId())
				.setProjectId(stored.projectId())
				.setPinnedRevisionId(stored.pinnedRevisionId())
				.setLabel(stored.label())
				.setTurnNumber(stored.turnNumber())
				.setActivePlayerId(stored.activePlayerId())
				.setTraceJson(stored.traceJson().getMap())
				.setGameStateJson(stored.gameStateJson().getMap())
				.setCardsManifestJson(stored.cardsManifestJson().getMap())
				.build()));
	}

	/**
	 * Executes a Player 0 action on an authoring session synchronously and waits until the turn loop settles.
	 */
	public static void performPlayerAction(
			@NotNull String userId,
			@NotNull String sessionId,
			int actionIndex
	) {
		var session = findAuthorizedSession(userId, sessionId, null);
		if (session == null) {
			throw new IllegalArgumentException("Authoring session not found or unauthorized: " + sessionId);
		}
		session.submitPlayerAction(actionIndex);
	}

	public static List<GameAction> getValidPlayerActions(@NotNull String userId, @NotNull String sessionId) {
		var session = findAuthorizedSession(userId, sessionId, null);
		if (session == null) {
			throw new IllegalArgumentException("Authoring session not found or unauthorized: " + sessionId);
		}
		return session.getParkedPlayerActions();
	}

	public static @Nullable GameContext inspectLiveContextForTesting(@NotNull String sessionId) {
		var s = SESSIONS_BY_ID.get(sessionId);
		return s != null ? s.context : null;
	}

	private static @Nullable LiveAuthoringSession findAuthorizedSession(
			@NotNull String userId,
			@Nullable String sessionId,
			@Nullable String gameId
	) {
		LiveAuthoringSession session = null;
		if (sessionId != null && !sessionId.isBlank() && !"active".equalsIgnoreCase(sessionId.trim())) {
			session = SESSIONS_BY_ID.get(sessionId);
		} else if (gameId != null && !gameId.isBlank()) {
			session = SESSIONS_BY_GAME_ID.get(gameId);
		} else {
			session = SESSIONS_BY_OWNER.get(userId);
		}
		if (session == null || !Objects.equals(session.ownerSub, userId)) {
			return null;
		}
		return session;
	}

	// ─── Catalogue & Revision Loading ──────────────────────────────────────────

	private record Playable(String version, CardCatalogue catalogue) {}

	static <T> Future<T> runMatchSetup(Callable<T> setup) {
		var context = Vertx.currentContext();
		return context == null ? Environment.executeBlocking(setup) : Async.vt(context.owner(), setup);
	}

	private static Playable preparePlayable(StoredRevision revision, CardCatalogue fallback, JsonObject selection) {
		var releaseId = AuthoringCatalogues.resolve(selection);
		if (releaseId != null && revision.entries() == null)
			throw new IllegalArgumentException("A catalogue requires a saved project revision.");
		if (revision.entries() == null) {
			if (fallback instanceof SqlCachedCardCatalogue) {
				var version = SqlCachedCardCatalogue.currentContentVersion();
				return new Playable(version, SqlCachedCardCatalogue.atContentVersion(version));
			}
			return new Playable(null, buildOverlayCatalogue(revision.draftCards(), fallback));
		}
		var entries = revision.entries().copy();
		for (var key : entries.fieldNames()) {
			var module = entries.getJsonObject(key).getJsonObject("scriptModule");
			if (module != null) module.remove("source");
		}
		var collectionVersion = SqlCachedCardCatalogue.currentContentVersion();
		var catalogue = loadPlayable(collectionVersion, entries, releaseId);
		var rows = Async.await(Environment.sqlClient().preparedQuery("""
				with cutoff as (
				  update spellsource.content_clock set version = version + 1, writer = pg_current_xact_id()
				  where singleton returning version
				)
				insert into spellsource.authoring_playable_content(version,project_id,revision_id,entries,collection_version,catalogue_release_id)
				select version,$1,$2,$3,$4::text::numeric,$5 from cutoff returning version::text
				""").execute(Tuple.of(UUID.fromString(revision.projectId()), UUID.fromString(revision.revisionId()), entries, collectionVersion, releaseId)));
		var version = rows.iterator().next().getString(0);
		return new Playable(version, catalogue);
	}

	private static CardCatalogue restorePlayable(String projectId, String version) {
		var rows = Async.await(Environment.sqlClient().preparedQuery("""
				select entries, collection_version::text, catalogue_release_id from spellsource.authoring_playable_content where version=$1::text::numeric and project_id=$2
				""").execute(Tuple.of(version, UUID.fromString(projectId))));
		if (rows.size() != 1) throw new IllegalArgumentException("Missing playable content for snapshot");
		var release = rows.iterator().next();
		return loadPlayable(release.getString(1), release.getJsonObject(0), release.getUUID(2));
	}

	private static CardCatalogue loadPlayable(String version, JsonObject entries, UUID releaseId) {
		var catalogue = AuthoringCatalogues.open(version, releaseId);
		var bound = entries.copy();
		var ids = new JsonObject();
		var modules = new JsonObject();
		for (var key : bound.fieldNames()) {
			var entry = bound.getJsonObject(key);
			var desc = entry.getJsonObject("cardDesc", entry);
			ids.put(key, desc.getString("id", key));
			var module = entry.getJsonObject("scriptModule");
			if (module != null) modules.put(module.getString("moduleId"), "draft/" + ids.getString(key));
		}
		for (var key : bound.fieldNames()) {
			var entry = bound.getJsonObject(key);
			var desc = entry.getJsonObject("cardDesc", entry);
			catalogue.bind("draft/" + ids.getString(key), desc, entry.getJsonObject("scriptModule"), ids, modules);
		}
		var cards = parseCardsMap(bound);
		catalogue.loadCards(prepareDraftCards(cards));
		return catalogue;
	}

	public static CardCatalogue buildOverlayCatalogue(
			@NotNull Map<String, CardDesc> draftCards,
			@NotNull CardCatalogue baseCatalogue
	) {
		if (draftCards.isEmpty()) {
			return baseCatalogue;
		}
		var draftList = new ListCardCatalogue();
		draftList.loadCards(prepareDraftCards(draftCards));
		return new ConcatenatedCardCatalogues(List.of(draftList, baseCatalogue));
	}

	private static List<CardDesc> prepareDraftCards(Map<String, CardDesc> draftCards) {
		var prepared = new ArrayList<CardDesc>(draftCards.size());
		for (var entry : draftCards.entrySet()) {
			var desc = entry.getValue().clone();
			if (desc.getId() == null || desc.getId().isBlank()) {
				desc.setId(entry.getKey());
			}
			if (desc.getSet() == null || desc.getSet().isBlank()) {
				desc.setSet("CUSTOM");
			}
			if (desc.getHeroClass() == null && (desc.getHeroClasses() == null || desc.getHeroClasses().length == 0)) {
				desc.setHeroClass(HeroClass.ANY);
			}
			prepared.add(desc);
		}
		return prepared;
	}

	@SuppressWarnings("unchecked")
	private static Map<String, CardDesc> parseCardsMap(@Nullable Object rawCardsMap) {
		var result = new LinkedHashMap<String, CardDesc>();
		if (rawCardsMap == null) {
			return result;
		}
		JsonObject obj;
		if (rawCardsMap instanceof JsonObject jo) {
			obj = jo;
		} else if (rawCardsMap instanceof Map<?, ?> m) {
			obj = new JsonObject((Map<String, Object>) m);
		} else if (rawCardsMap instanceof String s && !s.isBlank()) {
			obj = new JsonObject(s);
		} else {
			return result;
		}

		for (var cardKey : obj.fieldNames()) {
			var rawEntry = obj.getValue(cardKey);
			if (!(rawEntry instanceof JsonObject) && !(rawEntry instanceof Map<?, ?>)) {
				continue;
			}
			var entryObj = rawEntry instanceof JsonObject jo
					? jo
					: new JsonObject((Map<String, Object>) rawEntry);
			var descObj = entryObj.containsKey("cardDesc") && entryObj.getValue("cardDesc") instanceof JsonObject
					? entryObj.getJsonObject("cardDesc").copy()
					: entryObj.copy();
			if (!descObj.containsKey("id") || descObj.getString("id") == null || descObj.getString("id").isBlank()) {
				descObj.put("id", cardKey);
			}
			var artHash = entryObj.getString("artHash");
			var desc = AuthoringCardArt.decode(descObj);
			if (artHash != null && !artHash.isBlank()) {
				var existingArt = desc.getArt() != null ? desc.getArt().toBuilder() : Spellsource.Art.newBuilder();
				var path = "/art/" + artHash.toLowerCase(Locale.ROOT);
				// A hash can also identify a layered animation. Keep its format
				// and preserve sprite metadata such as pivot and flip overrides.
				if (!existingArt.getSprite().getNamed().equals(path + ".aseprite")) {
					Environment.getArtBytesByHash(artHash);
					existingArt.setSprite(existingArt.getSprite().toBuilder().setNamed(path + ".png"));
				}
				desc.setArt(existingArt.build());
			}
			result.put(desc.getId(), desc);
		}
		return result;
	}

	private static JsonObject serializeCardsManifest(Map<String, CardDesc> draftCards) {
		var out = new JsonObject();
		for (var e : draftCards.entrySet()) {
			out.put(e.getKey(), new JsonObject().put("cardDesc", new JsonObject(Json.encode(e.getValue()))));
		}
		return out;
	}

	private static Future<StoredRevision> loadSharedProjectRevision(
			@Nullable String callerUserId,
			@Nullable String projectId,
			@NotNull String cardKey,
			@NotNull CardCatalogue effectiveBase
	) {
		if (projectId == null || projectId.isBlank()) {
			return Future.succeededFuture(new StoredRevision(
					"catalog-" + cardKey,
					"catalog",
					callerUserId != null ? callerUserId : "ephemeral:catalog",
					Map.of(),
					null
			));
		}

		var knownOwner = IN_MEMORY_PROJECT_OWNER.get(projectId);
		if (knownOwner != null) {
			boolean isShared = Boolean.TRUE.equals(IN_MEMORY_PROJECT_SHARED.get(projectId));
			boolean isOwner = callerUserId != null && knownOwner.equals(callerUserId);
			if (!isShared && !isOwner) {
				return Future.failedFuture("Shared authoring card not found or project is private");
			}
			var headRevId = IN_MEMORY_PROJECT_HEAD.get(projectId);
			var stored = headRevId != null ? IN_MEMORY_REVISIONS.get(projectId + ":" + headRevId) : null;
			if (stored == null) {
				return Future.failedFuture("Shared authoring revision not found");
			}
			return Future.succeededFuture(stored);
		}

		if (Vertx.currentContext() == null || Environment.sqlClient() == null) {
			return Future.failedFuture("Shared authoring project not found: " + projectId);
		}

		UUID projectUuid;
		try {
			projectUuid = UUID.fromString(projectId.trim());
		} catch (IllegalArgumentException e) {
			return Future.failedFuture("Invalid shared project UUID: " + projectId);
		}

		String sql = """
				SELECT p.owner_sub,
				       p.is_shared,
				       r.id AS revision_id,
				       r.cards_map,
				       r.encounter_spec,
				       ($2::text IS NOT NULL AND EXISTS (
				         SELECT 1 FROM spellsource.authoring_project_members m
				         WHERE m.project_id = p.id AND m.user_sub = $2::text
				       )) AS is_member
				FROM spellsource.authoring_projects p
				JOIN spellsource.authoring_revisions r ON r.id = p.head_revision_id
				WHERE p.id = $1 AND p.is_archived = false
				""";

		return Environment.sqlClient()
				.preparedQuery(sql)
				.execute(Tuple.of(projectUuid, callerUserId))
				.compose(rows -> {
					if (rows.size() == 0) {
						return Future.failedFuture("Shared authoring project not found");
					}
					var row = rows.iterator().next();
					var ownerSub = row.getString("owner_sub");
					boolean isShared = Boolean.TRUE.equals(row.getBoolean("is_shared"));
					boolean isMember = Boolean.TRUE.equals(row.getBoolean("is_member"));
					boolean isOwner = callerUserId != null && callerUserId.equals(ownerSub);
					if (!isShared && !isOwner && !isMember) {
						return Future.failedFuture("Shared authoring card not found or project is private");
					}
					var revId = row.getUUID("revision_id").toString();
					var entries = row.getJsonObject("cards_map");
					AuthoringClassIds.resolveDraft(projectId.trim(), entries).resolve(row.getJsonObject("encounter_spec"));
					var draftCards = parseCardsMap(entries);
					return Future.succeededFuture(new StoredRevision(
							projectId.trim(),
							revId,
							ownerSub,
							draftCards,
							row.getJsonObject("encounter_spec"), entries
					));
				});
	}

	private static Future<StoredRevision> loadProjectRevision(
			String userId,
			String projectId,
			@Nullable String revisionId,
			@Nullable Object draftCardsOverride
	) {
		var knownOwner = IN_MEMORY_PROJECT_OWNER.get(projectId);
		if (knownOwner != null) {
			if (!knownOwner.equals(userId)) {
				return Future.failedFuture("Not authorized to access project " + projectId);
			}
			var targetRevId = (revisionId != null && !revisionId.isBlank())
					? revisionId
					: IN_MEMORY_PROJECT_HEAD.get(projectId);
			var stored = targetRevId != null ? IN_MEMORY_REVISIONS.get(projectId + ":" + targetRevId) : null;
			if (stored == null) {
				return Future.failedFuture("Revision " + targetRevId + " not found in project " + projectId);
			}
			if (draftCardsOverride != null) {
				var merged = new LinkedHashMap<>(stored.draftCards());
				merged.putAll(parseCardsMap(draftCardsOverride));
				return Future.succeededFuture(new StoredRevision(projectId, stored.revisionId(), userId, merged, stored.encounterSpec()));
			}
			return Future.succeededFuture(stored);
		}

		if (Vertx.currentContext() == null) {
			if (draftCardsOverride != null) {
				var revId = revisionId != null && !revisionId.isBlank() ? revisionId : "ephemeral-rev";
				return Future.succeededFuture(new StoredRevision(projectId, revId, userId, parseCardsMap(draftCardsOverride), null));
			}
			return Future.failedFuture("Project not found: " + projectId);
		}

		UUID projectUuid;
		try {
			projectUuid = UUID.fromString(projectId);
		} catch (IllegalArgumentException e) {
			return Future.failedFuture("Invalid project UUID: " + projectId);
		}

		boolean requireWriteAccess = draftCardsOverride != null;
		String sql;
		Tuple params;
		if (revisionId != null && !revisionId.isBlank()) {
			sql = requireWriteAccess
					? """
					SELECT r.id, r.cards_map, r.encounter_spec
					FROM spellsource.authoring_revisions r
					WHERE r.project_id = $1 AND r.id = $2
					  AND (
					    EXISTS (
					      SELECT 1 FROM spellsource.authoring_project_members m
					      WHERE m.project_id = r.project_id AND m.user_sub = $3 AND m.role IN ('OWNER', 'EDITOR')
					    )
					    OR EXISTS (
					      SELECT 1 FROM spellsource.authoring_thread_members tm
					      WHERE tm.project_id = r.project_id AND tm.user_sub = $3 AND tm.role = 'EDITOR'
					    )
					  )
					"""
					: """
					SELECT r.id, r.cards_map, r.encounter_spec
					FROM spellsource.authoring_revisions r
					JOIN spellsource.authoring_projects p ON p.id = r.project_id
					WHERE r.project_id = $1 AND r.id = $2 AND NOT p.is_archived
					  AND (
					    p.owner_sub = $3
					    OR p.is_shared
					    OR EXISTS (
					      SELECT 1 FROM spellsource.authoring_project_members m
					      WHERE m.project_id = r.project_id AND m.user_sub = $3
					    )
					    OR EXISTS (
					      SELECT 1 FROM spellsource.authoring_thread_members tm
					      WHERE tm.project_id = r.project_id AND tm.user_sub = $3
					    )
					  )
					""";
			params = Tuple.of(projectUuid, UUID.fromString(revisionId), userId);
		} else {
			sql = requireWriteAccess
					? """
					SELECT r.id, r.cards_map, r.encounter_spec
					FROM spellsource.authoring_projects p
					JOIN spellsource.authoring_revisions r ON r.id = p.head_revision_id
					WHERE p.id = $1
					  AND (
					    EXISTS (
					      SELECT 1 FROM spellsource.authoring_project_members m
					      WHERE m.project_id = p.id AND m.user_sub = $2 AND m.role IN ('OWNER', 'EDITOR')
					    )
					    OR EXISTS (
					      SELECT 1 FROM spellsource.authoring_thread_members tm
					      WHERE tm.project_id = p.id AND tm.user_sub = $2 AND tm.role = 'EDITOR'
					    )
					  )
					"""
					: """
					SELECT r.id, r.cards_map, r.encounter_spec
					FROM spellsource.authoring_projects p
					JOIN spellsource.authoring_revisions r ON r.id = p.head_revision_id
					WHERE p.id = $1 AND NOT p.is_archived
					  AND (
					    p.owner_sub = $2
					    OR p.is_shared
					    OR EXISTS (
					      SELECT 1 FROM spellsource.authoring_project_members m
					      WHERE m.project_id = p.id AND m.user_sub = $2
					    )
					    OR EXISTS (
					      SELECT 1 FROM spellsource.authoring_thread_members tm
					      WHERE tm.project_id = p.id AND tm.user_sub = $2
					    )
					  )
					""";
			params = Tuple.of(projectUuid, userId);
		}

		return Environment.sqlClient().preparedQuery(sql).execute(params).compose(rows -> {
			if (rows.size() == 0) {
				return Future.failedFuture("Project or revision not found or unauthorized");
			}
			var row = rows.iterator().next();
			var resolvedRevId = row.getUUID("id").toString();
			var entries = row.getJsonObject("cards_map").copy();
			if (draftCardsOverride != null) {
				var overrides = draftCardsOverride instanceof String str ? new JsonObject(str) : JsonObject.mapFrom(draftCardsOverride);
				entries.mergeIn(overrides);
			}
			AuthoringClassIds.resolveDraft(projectId, entries).resolve(row.getJsonObject("encounter_spec"));
			var draftCards = parseCardsMap(entries);
			return Future.succeededFuture(new StoredRevision(
					projectId,
					resolvedRevId,
					userId,
					draftCards,
					row.getJsonObject("encounter_spec"), entries
			));
		});
	}

	private static Future<StoredSnapshot> loadSnapshot(String userId, String projectId, String snapshotId) {
		var cached = SNAPSHOTS_CACHE.get(snapshotId);
		if (cached != null) {
			if (!cached.projectId().equals(projectId)) {
				return Future.failedFuture("Snapshot not found or unauthorized");
			}
			if (cached.ownerSub().equals(userId)) {
				return Future.succeededFuture(cached);
			}
			if (Vertx.currentContext() == null) {
				return Future.failedFuture("Snapshot not found or unauthorized");
			}
		}
		if (Vertx.currentContext() == null) {
			return Future.failedFuture("Snapshot not found: " + snapshotId);
		}
		return Environment.sqlClient().preparedQuery("""
				SELECT s.id, s.project_id, s.parent_snapshot_id, s.pinned_revision_id, s.label,
				       s.cards_manifest_json, s.trace_json, s.game_state_json, s.scenario_spec_json,
				       s.turn_number, s.active_player_id
				FROM spellsource.authoring_game_snapshots s
				JOIN spellsource.authoring_projects p ON p.id = s.project_id
				WHERE s.id = $1 AND s.project_id = $2 AND NOT p.is_archived
				  AND (
				    p.owner_sub = $3
				    OR p.is_shared
				    OR EXISTS (
				      SELECT 1 FROM spellsource.authoring_project_members m
				      WHERE m.project_id = s.project_id AND m.user_sub = $3
				    )
				    OR EXISTS (
				      SELECT 1 FROM spellsource.authoring_thread_members tm
				      WHERE tm.project_id = s.project_id AND tm.user_sub = $3
				    )
				  )
				""")
				.execute(Tuple.of(UUID.fromString(snapshotId), UUID.fromString(projectId), userId))
				.compose(rows -> {
					if (rows.size() == 0) {
						return Future.failedFuture("Snapshot not found or unauthorized");
					}
					var r = rows.iterator().next();
					var snap = snapshotFromRow(r, userId);
					return Future.succeededFuture(snap);
				});
	}

	private static StoredSnapshot snapshotFromRow(io.vertx.sqlclient.Row r, String userId) {
		return new StoredSnapshot(
			r.getUUID("id").toString(),
			r.getUUID("project_id").toString(),
			r.getUUID("parent_snapshot_id") != null ? r.getUUID("parent_snapshot_id").toString() : null,
			r.getUUID("pinned_revision_id").toString(),
			userId,
			r.getString("label"),
			r.getJsonObject("cards_manifest_json"),
			r.getJsonObject("trace_json"),
			r.getJsonObject("game_state_json"),
			r.getJsonObject("scenario_spec_json"),
			r.getInteger("turn_number"),
			r.getInteger("active_player_id")
	);
	}

	// ─── 3-Tier Snapshot Replay & Match Initialization ─────────────────────────

	private static ResolvedMatchContext buildMatchContext(
			String userId,
			StartAuthoringMatchInput input,
			StoredRevision headRevision,
			@Nullable StoredSnapshot snapshot,
			CardCatalogue headCatalogue, CardCatalogue historical
	) {

		if (snapshot != null) {
			var requestedTier = input.getCompatibilityMode() != null
					? input.getCompatibilityMode()
					: AuthoringSnapshotCompatibilityMode.PINNED;
			var pinnedCards = parseCardsMap(snapshot.cardsManifestJson());
			var pinnedCatalogue = historical != null ? historical : buildOverlayCatalogue(pinnedCards, headCatalogue);

			if (requestedTier == AuthoringSnapshotCompatibilityMode.PINNED) {
				var replayed = replaySnapshotDeterministic(snapshot, pinnedCatalogue, null);
				return new ResolvedMatchContext(
						replayed,
						pinnedCatalogue,
						pinnedCards,
						AuthoringSnapshotCompatibilityMode.PINNED,
						"Exact deterministic replay at pinned revision " + snapshot.pinnedRevisionId(),
						snapshot.scenarioSpecJson(),
						true
				);
			}

			if (requestedTier == AuthoringSnapshotCompatibilityMode.TRANSPLANT) {
				var transplanted = AuthoringGameStateSerializer.transplant(snapshot.gameStateJson(), headCatalogue);
				return new ResolvedMatchContext(
						transplanted,
						headCatalogue,
						headRevision.draftCards(),
						AuthoringSnapshotCompatibilityMode.TRANSPLANT,
						"Transplanted saved GameState onto revision " + headRevision.revisionId(),
						null,
						true
				);
			}

			// Tier 2: FAST_FORWARD — replay against pinned first for action signatures & baseline state,
			// then replay against HEAD validating (actionType, sourceCardId, targetCardId) step-by-step!
			var expectedSigs = new ArrayList<ActionSignature>();
			try {
				var pinnedCtx = replaySnapshotDeterministic(snapshot, pinnedCatalogue, expectedSigs);
				var fastForwardCtx = replaySnapshot(snapshot, headCatalogue, null, expectedSigs);
				if (fastForwardCtx.getTrace() != null && fastForwardCtx.getTrace().isTraceErrors()) {
					throw new IllegalStateException("Trace replay emitted traceErrors under HEAD revision");
				}
				var diffSummary = computeBehavioralDiffSummary(pinnedCtx, fastForwardCtx, headRevision.revisionId());
				return new ResolvedMatchContext(
						fastForwardCtx,
						headCatalogue,
						headRevision.draftCards(),
						AuthoringSnapshotCompatibilityMode.FAST_FORWARD,
						diffSummary,
						snapshot.scenarioSpecJson(),
						true
				);
			} catch (Exception divergence) {
				LOGGER.info("Snapshot {} FAST_FORWARD diverged on revision {} ({}); falling back to Tier 3 TRANSPLANT",
						snapshot.snapshotId(), headRevision.revisionId(), divergence.getMessage());
				var transplanted = AuthoringGameStateSerializer.transplant(snapshot.gameStateJson(), headCatalogue);
				return new ResolvedMatchContext(
						transplanted,
						headCatalogue,
						headRevision.draftCards(),
						AuthoringSnapshotCompatibilityMode.TRANSPLANT,
						"Historical trace diverged (" + divergence.getMessage()
								+ "); transplanted saved GameState onto revision " + headRevision.revisionId(),
						null,
						true
				);
			}
		}

		// Custom ScenarioInput
		if (input.getScenario() != null) {
			var scenarioJson = JsonObject.mapFrom(input.getScenario());
			var ctx = buildScenarioContext(userId, scenarioJson, headCatalogue);
			return new ResolvedMatchContext(
					ctx,
					headCatalogue,
					headRevision.draftCards(),
					null,
					null,
					scenarioJson,
					true
			);
		}

		// ROGUE_ENCOUNTER mode
		if (input.getMode() == AuthoringMatchMode.ROGUE_ENCOUNTER
				|| input.getRogueEncounter() != null
				|| headRevision.encounterSpec() != null) {
			var rogueJson = input.getRogueEncounter() != null
					? JsonObject.mapFrom(input.getRogueEncounter())
					: (headRevision.encounterSpec() != null ? headRevision.encounterSpec() : new JsonObject());
			var ctx = buildRogueEncounterContext(userId, rogueJson, headRevision.draftCards(), headCatalogue);
			return new ResolvedMatchContext(
					ctx,
					headCatalogue,
					headRevision.draftCards(),
					null,
					null,
					null,
					false
			);
		}

		// Standard BOT / HOTSEAT_STEERED authoring match with draft cards in Player 0's deck
		var ctx = buildStandardDraftDeckContext(userId, headRevision.draftCards(), headCatalogue);
		return new ResolvedMatchContext(
				ctx,
				headCatalogue,
				headRevision.draftCards(),
				null,
				null,
				null,
				false
		);
	}

	private static ActionSignature extractActionSignature(int step, GameContext ctx, GameAction action) {
		String sourceCardId = "";
		if (action instanceof HasCard hc && hc.getSourceCard() != null) {
			sourceCardId = Objects.toString(hc.getSourceCard().getCardId(), "");
		} else if (action.getSourceReference() != null && !action.getSourceReference().equals(EntityReference.NONE)) {
			try {
				var src = ctx.resolveSingleTarget(action.getSourceReference());
				if (src != null && src.getSourceCard() != null) {
					sourceCardId = Objects.toString(src.getSourceCard().getCardId(), "");
				}
			} catch (Exception ignored) {
			}
		}

		String targetCardId = "";
		if (action.getTargetReference() != null && !action.getTargetReference().equals(EntityReference.NONE)) {
			try {
				var tgt = ctx.resolveSingleTarget(action.getTargetReference());
				if (tgt != null && tgt.getSourceCard() != null) {
					targetCardId = Objects.toString(tgt.getSourceCard().getCardId(), "");
				}
			} catch (Exception ignored) {
			}
		}
		return new ActionSignature(step, ctx.getActivePlayerId(), action.getActionType(), sourceCardId, targetCardId);
	}

	private static GameContext replaySnapshotDeterministic(
			StoredSnapshot snapshot,
			CardCatalogue catalogue,
			@Nullable List<ActionSignature> recordedSigs
	) {
		return replaySnapshot(snapshot, catalogue, recordedSigs, null);
	}

	private static GameContext replaySnapshot(StoredSnapshot snapshot, CardCatalogue catalogue,
	                                          @Nullable List<ActionSignature> recorded,
	                                          @Nullable List<ActionSignature> expected) {
		var trace = Trace.load(snapshot.traceJson().encode());
		var scenario = snapshot.scenarioSpecJson() == null ? null
				: buildScenarioContext(snapshot.ownerSub(), snapshot.scenarioSpecJson(), catalogue);
		// Let the game loop own turn transitions and nested decisions. In particular,
		// EndTurnAction already ends the turn and should never be executed twice.
		var step = new AtomicInteger();
		var restored = trace.recover(catalogue, scenario, (ctx, action) -> {
			int index = step.getAndIncrement();
			if (recorded == null && expected == null) return;
			var signature = extractActionSignature(index, ctx, action);
			if (recorded != null) recorded.add(signature);
			if (expected != null) {
				if (index >= expected.size()) throw new IllegalStateException("Unexpected decision " + index);
				validateSignatureMatch(expected.get(index), signature);
			}
		});
		if (expected != null && step.get() != expected.size()) {
			throw new IllegalStateException("Replayed " + step.get() + " of " + expected.size() + " historical actions");
		}
		if (restored.getTurn() != snapshot.turnNumber() || restored.getActivePlayerId() != snapshot.activePlayerId()) {
			throw new IllegalStateException("Replay did not reach the saved turn and active player");
		}
		return restored;
	}

	private static void validateSignatureMatch(ActionSignature expected, ActionSignature actual) {
		if (expected.activePlayerId() != actual.activePlayerId()
				|| expected.actionType() != actual.actionType()
				|| !Objects.equals(expected.sourceCardId(), actual.sourceCardId())
				|| !Objects.equals(expected.targetCardId(), actual.targetCardId())) {
			throw new IllegalStateException(String.format(
					"Step %d expected (%s, src=%s, tgt=%s) but HEAD produced (%s, src=%s, tgt=%s)",
					expected.step(),
					expected.actionType(), expected.sourceCardId(), expected.targetCardId(),
					actual.actionType(), actual.sourceCardId(), actual.targetCardId()
			));
		}
	}

	private static String computeBehavioralDiffSummary(
			GameContext pinnedCtx,
			GameContext headCtx,
			String revisionId
	) {
		var diffs = new ArrayList<String>();
		for (int pid = 0; pid < 2; pid++) {
			var pOld = pinnedCtx.getPlayer(pid);
			var pNew = headCtx.getPlayer(pid);
			if (pOld.getHero().getHp() != pNew.getHero().getHp()) {
				int delta = pNew.getHero().getHp() - pOld.getHero().getHp();
				diffs.add(String.format("Player %d Hero HP: %d -> %d (%+d)",
						pid, pOld.getHero().getHp(), pNew.getHero().getHp(), delta));
			}
			if (pOld.getHero().getArmor() != pNew.getHero().getArmor()) {
				int delta = pNew.getHero().getArmor() - pOld.getHero().getArmor();
				diffs.add(String.format("Player %d Armor: %d -> %d (%+d)",
						pid, pOld.getHero().getArmor(), pNew.getHero().getArmor(), delta));
			}
			if (pOld.getMana() != pNew.getMana() || pOld.getMaxMana() != pNew.getMaxMana()) {
				diffs.add(String.format("Player %d Mana: %d/%d -> %d/%d",
						pid, pOld.getMana(), pOld.getMaxMana(), pNew.getMana(), pNew.getMaxMana()));
			}
			if (pOld.getHand().size() != pNew.getHand().size()) {
				diffs.add(String.format("Player %d Hand size: %d -> %d",
						pid, pOld.getHand().size(), pNew.getHand().size()));
			}
			var oldBoard = describeMinions(pOld.getMinions());
			var newBoard = describeMinions(pNew.getMinions());
			if (!oldBoard.equals(newBoard)) {
				diffs.add(String.format("Player %d Board: [%s] -> [%s]", pid, oldBoard, newBoard));
			}
		}
		if (diffs.isEmpty()) {
			return "Fast-forwarded onto revision " + revisionId + " with identical board state at Turn " + headCtx.getTurn();
		}
		return "Fast-forwarded onto revision " + revisionId + ": " + String.join("; ", diffs);
	}

	private static String describeMinions(List<Minion> minions) {
		var parts = new ArrayList<String>(minions.size());
		for (var m : minions) {
			parts.add(m.getSourceCard().getCardId() + "(" + m.getAttack() + "/" + m.getHp() + ")");
		}
		return String.join(", ", parts);
	}

	// ─── Scenario, Rogue Encounter & Standard Context Builders ─────────────────

	static GameContext buildScenarioContext(
			String userId,
			JsonObject scenarioJson,
			CardCatalogue catalogue
	) {
		long seed = scenarioJson.getLong("seed", 42L) != null ? scenarioJson.getLong("seed", 42L) : 42L;
		var selected = scenarioJson.getString("formatName");
		var baseFormat = selected != null ? AuthoringCatalogues.select(catalogue, selected)
				: catalogue.spellsource() != null ? catalogue.spellsource() : catalogue.all();
		if (selected != null) {
			for (var side : List.of("player0", "player1")) {
				var spec = scenarioJson.getJsonObject(side);
				if (spec == null || spec.getString("heroClass") == null || !catalogue.getBaseClasses(catalogue.all()).contains(spec.getString("heroClass")))
					throw new IllegalArgumentException("Specify a valid hero class for each player.");
				for (var zone : List.of("deckCardIds", "handCardIds")) {
					var ids = spec.getJsonArray(zone);
					if (ids == null) throw new IllegalArgumentException("Specify hand and deck IDs for both players.");
					for (var id : ids) {
						var card = catalogue.getCards().get(id);
						if (card == null || !baseFormat.isInFormat(card))
							throw new IllegalArgumentException("Card is unavailable in " + selected + ": " + id);
					}
				}
			}
		}
		var format = new DeckFormat()
				.withName(baseFormat.getName())
				.withCardSets(selected != null ? baseFormat.getSets() : catalogue.all().getSets())
				.setRuleCards(baseFormat.getRuleCards())
				.setSecondPlayerBonusCards(new String[0]);

		var ctx = new GameContext(catalogue, format);
		var logic = new GameLogic(new IdFactoryImpl(), seed) {
			@Override
			public int determineBeginner(int... playerIds) {
				return GameContext.PLAYER_1;
			}
		};
		logic.setContext(ctx);
		ctx.setLogic(logic);

		// GameContext resolves the named format again when installing its catalogue.
		// Keep the explicit scenario zones instead of applying a second opening bonus.
		if (selected != null) ctx.setDeckFormat(format.setValidDeckCondition(baseFormat.getValidDeckCondition()));
		var p0Spec = scenarioJson.getJsonObject("player0", new JsonObject());
		var p1Spec = scenarioJson.getJsonObject("player1", new JsonObject());
		var specs = List.of(p0Spec != null ? p0Spec : new JsonObject(), p1Spec != null ? p1Spec : new JsonObject());

		for (int pid = 0; pid < 2; pid++) {
			var spec = specs.get(pid);
			var heroClass = spec.getString("heroClass", HeroClass.BROWN);
			if (heroClass == null || heroClass.isBlank()) {
				heroClass = HeroClass.BROWN;
			}
			Player player;
			try {
				player = new Player(heroClass, catalogue);
			} catch (Exception e) {
				player = new Player(HeroClass.BROWN, catalogue);
			}
			player.setId(pid);
			player.getAttributes().put(Attribute.USER_ID, pid == 0 ? userId : "authoring-bot");
			player.setName(pid == 0 ? "Author" : "Scenario Opponent");
			ctx.setPlayer(pid, player);
		}

		ctx.setBehaviour(0, new ChooseLastBehaviour());
		ctx.setBehaviour(1, new ChooseLastBehaviour());
		ctx.init();
		ctx.startTurn(GameContext.PLAYER_1);

		for (int pid = 0; pid < 2; pid++) {
			var p = ctx.getPlayer(pid);
			p.getHand().clear();
			p.getDeck().clear();
			p.getSetAsideZone().clear();
			applyPlayerScenarioSpec(ctx, pid, specs.get(pid), catalogue);
		}
		logic.endOfSequence();

		var scenarioTrace = ctx.getTrace();
		scenarioTrace.setSeed(seed);
		scenarioTrace.setStartState(ctx.getGameStateCopy());
		scenarioTrace.setMulligans(List.of());
		scenarioTrace.setActions(new ArrayList<>());
		return ctx;
	}

	@SuppressWarnings("unchecked")
	private static void applyPlayerScenarioSpec(
			GameContext ctx,
			int pid,
			JsonObject spec,
			CardCatalogue catalogue
	) {
		var logic = ctx.getLogic();
		var player = ctx.getPlayer(pid);

		var heroCardId = spec.getString("heroCardId");
		if (heroCardId != null && !heroCardId.isBlank()) {
			var heroCard = catalogue.getCardById(heroCardId);
			if (heroCard.getCardType() == CardType.HERO) {
				Hero customHero = heroCard.hero();
				customHero.setId(player.getHero().getId());
				customHero.setOwner(pid);
				player.setHero(customHero);
				player.updateLookup(customHero);
			}
		}

		var heroPowerCardId = spec.getString("heroPowerCardId");
		if (heroPowerCardId != null && !heroPowerCardId.isBlank()) {
			var hpCard = catalogue.getCardById(heroPowerCardId);
			hpCard.setId(logic.generateId());
			hpCard.setOwner(pid);
			player.getHeroPowerZone().clear();
			hpCard.moveOrAddTo(ctx, Zones.HERO_POWER);
		}

		var deckCardIds = spec.getJsonArray("deckCardIds");
		if (deckCardIds != null) {
			player.getDeck().clear();
			for (int i = 0; i < deckCardIds.size(); i++) {
				var cid = deckCardIds.getString(i);
				if (cid != null && !cid.isBlank()) {
					var c = catalogue.getCardById(cid);
					c.setId(logic.generateId());
					c.setOwner(pid);
					c.moveOrAddTo(ctx, Zones.DECK);
				}
			}
		}

		var equipmentIds = spec.getJsonArray("equipmentCardIds");
		if (equipmentIds != null) {
			for (int i = 0; i < equipmentIds.size(); i++) {
				var eid = equipmentIds.getString(i);
				if (eid != null && !eid.isBlank()) {
					var eCard = catalogue.getCardById(eid);
					if (eCard.getDesc().getOnInitialized() != null) {
						ctx.setIgnoreEvents(true);
						logic.castSpell(pid, eCard.getDesc().getOnInitialized(), player.getReference(),
								EntityReference.NONE, TargetSelection.NONE, false, null);
						ctx.setIgnoreEvents(false);
					}
				}
			}
		}

		var handCardIds = spec.getJsonArray("handCardIds");
		if (handCardIds != null) {
			player.getHand().clear();
			for (int i = 0; i < handCardIds.size(); i++) {
				var cid = handCardIds.getString(i);
				if (cid != null && !cid.isBlank()) {
					logic.receiveCard(pid, catalogue.getCardById(cid));
				}
			}
		}

		var boardMinions = spec.getJsonArray("boardMinions");
		if (boardMinions != null) {
			for (int i = 0; i < boardMinions.size(); i++) {
				var mSpec = boardMinions.getJsonObject(i);
				var cid = mSpec.getString("cardId");
				if (cid == null || cid.isBlank()) {
					continue;
				}
				var card = catalogue.getCardById(cid);
				if (card.getCardType() == CardType.MINION) {
					card.setOwner(pid);
					card.setId(logic.generateId());
					Minion minion = card.minion();
					if (logic.summon(pid, minion, card, -1, false)) {
						minion.getAttributes().remove(Attribute.SUMMONING_SICKNESS);
						if (mSpec.getInteger("attack") != null) {
							int atk = mSpec.getInteger("attack");
							minion.setBaseAttack(atk);
							minion.setAttack(atk);
						}
						if (mSpec.getInteger("hp") != null) {
							int hp = mSpec.getInteger("hp");
							minion.setBaseHp(hp);
							logic.setHpAndMaxHp(minion, hp);
						}
						var attrsObj = mSpec.getValue("attributes");
						if (attrsObj instanceof JsonObject jo) {
							for (var k : jo.fieldNames()) {
								try {
									minion.getAttributes().put(Attribute.valueOf(k), jo.getValue(k));
								} catch (IllegalArgumentException ignored) {
								}
							}
						} else if (attrsObj instanceof Map<?, ?> map) {
							for (var entry : ((Map<String, Object>) map).entrySet()) {
								try {
									minion.getAttributes().put(Attribute.valueOf(entry.getKey()), entry.getValue());
								} catch (IllegalArgumentException ignored) {
								}
							}
						}
					}
				}
			}
		}

		var graveyardIds = spec.getJsonArray("graveyardCardIds");
		if (graveyardIds != null) {
			for (int i = 0; i < graveyardIds.size(); i++) {
				var cid = graveyardIds.getString(i);
				if (cid != null && !cid.isBlank()) {
					var c = catalogue.getCardById(cid);
					Entity e;
					if (c.getCardType() == CardType.MINION) {
						Actor m = c.minion();
						m.setId(logic.generateId());
						m.setOwner(pid);
						e = m;
					} else {
						c.setId(logic.generateId());
						c.setOwner(pid);
						e = c;
					}
					e.moveOrAddTo(ctx, Zones.GRAVEYARD);
				}
			}
		}

		Integer requestedMana = spec.getInteger("mana");
		int maxMana = Objects.requireNonNullElse(spec.getInteger("maxMana"), Objects.requireNonNullElse(requestedMana, 1));
		int mana = Objects.requireNonNullElse(requestedMana, maxMana);
		player.setMaxMana(maxMana);
		player.setMana(mana);

		if (spec.getInteger("maxHp") != null) {
			player.getHero().setMaxHp(spec.getInteger("maxHp"));
		}
		if (spec.getInteger("hp") != null) {
			int hp = spec.getInteger("hp");
			if (hp > player.getHero().getMaxHp()) {
				player.getHero().setMaxHp(hp);
			}
			player.getHero().setHp(hp);
		}
		if (spec.getInteger("armor") != null) {
			player.getHero().getAttributes().put(Attribute.ARMOR, spec.getInteger("armor"));
		}
	}

	private static GameContext buildRogueEncounterContext(
			String userId,
			JsonObject rogueJson,
			Map<String, CardDesc> draftCards,
			CardCatalogue catalogue
	) {
		long seed = rogueJson.getLong("seed", 1337L) != null ? rogueJson.getLong("seed", 1337L) : 1337L;
		var playerHeroClass = Objects.requireNonNullElse(rogueJson.getString("playerHeroClass"), HeroClass.COPPER);
		var bossHeroClass = Objects.requireNonNullElse(rogueJson.getString("bossHeroClass"), HeroClass.RED);

		var playerDeckIds = jsonArrayToStrings(rogueJson.getJsonArray("playerDeckCardIds"));
		if (playerDeckIds.isEmpty()) {
			playerDeckIds = buildFallbackDeckIds(playerHeroClass, draftCards, catalogue, 15);
		}
		for (var eq : jsonArrayToStrings(rogueJson.getJsonArray("playerEquipmentCardIds"))) {
			playerDeckIds.add(eq);
		}
		// Auto-include any draft equipment treasures if not already listed
		for (var desc : draftCards.values()) {
			if (desc.getType() == CardType.ENCHANTMENT
					&& desc.getAttributes() != null
					&& Boolean.TRUE.equals(desc.getAttributes().get(Attribute.EQUIPMENT))
					&& !playerDeckIds.contains(desc.getId())) {
				playerDeckIds.add(desc.getId());
			}
		}

		var bossDeckIds = jsonArrayToStrings(rogueJson.getJsonArray("bossDeckCardIds"));
		if (bossDeckIds.isEmpty()) {
			bossDeckIds = buildFallbackDeckIds(bossHeroClass, Map.of(), catalogue, 20);
		}
		var scalingId = rogueJson.getString("scalingEnchantmentCardId");
		if (scalingId != null && !scalingId.isBlank()) {
			bossDeckIds.add(scalingId);
		}

		var format = new DeckFormat()
				.withName("Rogue")
				.withCardSets(catalogue.all().getSets())
				.setRuleCards(CardCatalogue.DEFAULT_RULE_CARDS);

		var p0Deck = new GameDeck(catalogue, playerHeroClass, playerDeckIds);
		p0Deck.setFormat(format);
		var p1Deck = new GameDeck(catalogue, bossHeroClass, bossDeckIds);
		p1Deck.setFormat(format);

		var ctx = new GameContext(catalogue, format);
		var p0 = Player.forUser(userId, 0, p0Deck, catalogue);
		p0.setName("Author");
		var p1 = Player.forUser("rogue-boss", 1, p1Deck, catalogue);
		p1.setName("Rogue Boss");

		var bossHeroCardId = rogueJson.getString("bossHeroCardId");
		if (bossHeroCardId != null && !bossHeroCardId.isBlank()) {
			var heroCard = catalogue.getCardById(bossHeroCardId);
			if (heroCard.getCardType() == CardType.HERO) {
				Hero bossHero = heroCard.hero();
				var bossHpCardId = rogueJson.getString("bossHeroPowerCardId");
				if (bossHpCardId != null && !bossHpCardId.isBlank()) {
					p1.getHeroPowerZone().clear();
					p1.getHeroPowerZone().add(catalogue.getCardById(bossHpCardId));
				}
				p1.setHero(bossHero);
			}
		} else if (rogueJson.getString("bossHeroPowerCardId") != null && !rogueJson.getString("bossHeroPowerCardId").isBlank()) {
			p1.getHeroPowerZone().clear();
			p1.getHeroPowerZone().add(catalogue.getCardById(rogueJson.getString("bossHeroPowerCardId")));
		}

		ctx.setPlayer(0, p0);
		ctx.setPlayer(1, p1);
		var logic = new GameLogic(new IdFactoryImpl(), seed);
		logic.setContext(ctx);
		ctx.setLogic(logic);
		return ctx;
	}

	private static GameContext buildStandardDraftDeckContext(
			String userId,
			Map<String, CardDesc> draftCards,
			CardCatalogue catalogue
	) {
		String heroClass = HeroClass.BROWN;
		for (var d : draftCards.values()) {
			if (d.getHeroClass() != null && !d.getHeroClass().equals(HeroClass.ANY) && !d.getHeroClass().equals("TEST")) {
				if (catalogue.getHeroCard(d.getHeroClass()) != null) {
					heroClass = d.getHeroClass();
					break;
				}
			}
		}
		var p0Ids = buildFallbackDeckIds(heroClass, draftCards, catalogue, 30);
		var p1Ids = buildFallbackDeckIds(HeroClass.RED, Map.of(), catalogue, 30);

		var baseFmt = catalogue.spellsource() != null ? catalogue.spellsource() : catalogue.all();
		var format = new DeckFormat()
				.withName(baseFmt.getName())
				.withCardSets(catalogue.all().getSets())
				.setRuleCards(baseFmt.getRuleCards())
				.setSecondPlayerBonusCards(baseFmt.getSecondPlayerBonusCards());

		GameDeck d0 = new GameDeck(catalogue, heroClass, p0Ids);
		d0.setFormat(format);
		GameDeck d1 = new GameDeck(catalogue, HeroClass.RED, p1Ids);
		d1.setFormat(format);

		var ctx = new GameContext(catalogue, format);
		var p0 = Player.forUser(userId, 0, d0, catalogue);
		p0.setName("Author");
		var p1 = Player.forUser("authoring-bot", 1, d1, catalogue);
		p1.setName("Authoring Bot");
		ctx.setPlayer(0, p0);
		ctx.setPlayer(1, p1);
		var logic = new GameLogic(new IdFactoryImpl(), 20261208L);
		logic.setContext(ctx);
		ctx.setLogic(logic);
		return ctx;
	}

	private static List<String> buildFallbackDeckIds(
			String heroClass,
			Map<String, CardDesc> draftCards,
			CardCatalogue catalogue,
			int targetSize
	) {
		var ids = new ArrayList<String>();
		for (var desc : draftCards.values()) {
			if (desc.getType() == CardType.MINION || desc.getType() == CardType.SPELL || desc.getType() == CardType.WEAPON) {
				if (desc.isCollectible()) {
					ids.add(desc.getId());
					if (ids.size() < targetSize) {
						ids.add(desc.getId());
					}
				}
			}
		}
		var neutrals = catalogue.queryNeutrals(catalogue.spellsource() != null ? catalogue.spellsource() : catalogue.all());
		int idx = 0;
		while (ids.size() < targetSize && !neutrals.isEmpty()) {
			ids.add(neutrals.get(idx % neutrals.size()).getCardId());
			idx++;
		}
		return ids;
	}

	private static List<String> jsonArrayToStrings(@Nullable JsonArray arr) {
		if (arr == null) {
			return new ArrayList<>();
		}
		var out = new ArrayList<String>(arr.size());
		for (int i = 0; i < arr.size(); i++) {
			var s = arr.getString(i);
			if (s != null && !s.isBlank()) {
				out.add(s);
			}
		}
		return out;
	}

	// ─── Live Virtual-Thread Session & Steering Engine ─────────────────────────

	private static final class LiveAuthoringSession {
		final String sessionId;
		final String gameId;
		final String projectId;
		final String activeRevisionId;
		final @Nullable String originSnapshotId;
		final String ownerSub;
		final String playerKey;
		final String playerSecret;
		final AuthoringMatchMode mode;
		final @Nullable AuthoringSnapshotCompatibilityMode appliedTier;
		final @Nullable String behavioralDiffSummary;
		final ServerGameContext context;
		final CardCatalogue activeCatalogue;
		final Map<String, CardDesc> activeDraftCards;
		final @Nullable JsonObject scenarioSpecJson;
		final boolean startedMidTurn;

		final ReentrantLock stateLock = new ReentrantLock();
		final AuthoringPlayer0Behaviour player0Behaviour;
		final AuthoringSteerableBehaviour opponentBehaviour;
		final AtomicBoolean closed = new AtomicBoolean(false);
		private volatile boolean concessionRequested;
		private int concedingPlayer;
		private volatile String opponentUser;
		private final String opponentSecret = UUID.randomUUID().toString();
		private volatile String joinTicket;
		private volatile long challengeDeadline;
		private volatile long challengeTimer = -1;
		private volatile String opponentReply;
		private volatile UnityGameMessages opponentMessages;

		private synchronized void renewChallenge() {
			if (joinTicket == null || closed.get()) return;
			if (challengeTimer >= 0) vertx.cancelTimer(challengeTimer);
			long hour = TimeUnit.HOURS.toMillis(1);
			challengeDeadline = System.currentTimeMillis() + hour;
			challengeTimer = vertx.setTimer(hour, timer -> {
				synchronized (WEBGL_SEATS) {
					synchronized (this) {
						if (challengeTimer != timer || closed.get() || gameLoopFinished.isDone()) return;
						joinTicket = null;
						if (opponentUser == null) {
							if (mode == AuthoringMatchMode.BOT) opponentBehaviour.setMode(AuthoringOpponentMode.AI_AUTO, null);
							return;
						}
						if (!markConcession(context.getActivePlayerId())) return;
					}
					releaseConcession();
				}
			});
		}
		private volatile boolean boardEdited;
		private final CompletableFuture<Void> gameLoopFinished = new CompletableFuture<>();
		final UnityGameMessages messages;
		final AtomicInteger callbackSeq = new AtomicInteger(1);

		private volatile CompletableFuture<Void> quiescentSignal = new CompletableFuture<>();
		private Thread gameThread;
		private @Nullable Vertx vertx;
		private volatile String pendingReply;
		private long parkedExpiry = -1;

		LiveAuthoringSession(
				String sessionId,
				String gameId,
				String projectId,
				String activeRevisionId,
				@Nullable String originSnapshotId,
				String ownerSub,
				String playerKey,
				String playerSecret,
				AuthoringMatchMode mode,
				@Nullable AuthoringSnapshotCompatibilityMode appliedTier,
				@Nullable String behavioralDiffSummary,
				GameContext context,
				CardCatalogue activeCatalogue,
				Map<String, CardDesc> activeDraftCards,
				@Nullable JsonObject scenarioSpecJson,
				boolean startedMidTurn
		) {
			this.sessionId = sessionId;
			this.gameId = gameId;
			this.projectId = projectId;
			this.activeRevisionId = activeRevisionId;
			this.originSnapshotId = originSnapshotId;
			this.ownerSub = ownerSub;
			this.playerKey = playerKey;
			this.playerSecret = playerSecret;
			this.mode = mode;
			this.appliedTier = appliedTier;
			this.behavioralDiffSummary = behavioralDiffSummary;
			this.context = Games.createGame(gameId, context, frame -> publish(frame.build()));
			this.messages = this.context.getClient(0).messages();
			this.activeCatalogue = activeCatalogue;
			this.activeDraftCards = activeDraftCards;
			this.scenarioSpecJson = scenarioSpecJson;
			this.startedMidTurn = startedMidTurn;

			this.player0Behaviour = new AuthoringPlayer0Behaviour(this::onParkedAtActionBoundary);
			this.opponentBehaviour = new AuthoringSteerableBehaviour(this::onParkedAtActionBoundary);
			if (mode == AuthoringMatchMode.HOTSEAT_STEERED) {
				this.opponentBehaviour.setMode(AuthoringOpponentMode.PAUSE_ON_TURN, null);
			}
			this.context.setBehaviour(0, this.player0Behaviour);
			this.context.setBehaviour(1, this.opponentBehaviour);
		}

		private volatile @Nullable String webglSeat;
		private final ConcurrentHashMap<String, SeatClientMode> sharedClients = new ConcurrentHashMap<>();
		private volatile SpectatorHandVisibility spectatorHandVisibility = SpectatorHandVisibility.INVITER_HAND_ONLY;
		private final Object seat0ActionLock = new Object();
		private volatile @Nullable String lastSeat0ActorSub;

		void start(@Nullable Vertx vertx, @Nullable String authenticatedSeat) {
			this.vertx = vertx;
			if (vertx != null && authenticatedSeat != null) {
				webglSeat = authenticatedSeat;
				synchronized (WEBGL_SEATS) {
					var seat = WEBGL_SEATS.computeIfAbsent(authenticatedSeat, user -> new WebglSeat(vertx, user));
					if (seat.active == null) seat.active = this;
					else scheduleParkedExpiry();
				}
			}

			this.gameThread = Thread.ofVirtual()
					.name("authoring-match-" + sessionId)
					.start(this::runGameLoop);
		}

		private GameContext recoveryScenario() {
			// Edits and transplanted snapshots are not recorded as trace decisions.
			// Replaying their indices on another board could perform a different action.
			if (boardEdited || appliedTier == AuthoringSnapshotCompatibilityMode.TRANSPLANT) {
				throw new IllegalStateException("Trace cannot reproduce an edited board");
			}
			return scenarioSpecJson == null ? null : buildScenarioContext(ownerSub, scenarioSpecJson, activeCatalogue);
		}

		private void runGameLoop() {
			try {
				try {
					context.playPrepared(startedMidTurn, () -> !closed.get() && !concessionRequested,
							this::recoveryScenario);
				} catch (CancellationException ignored) {
					// Closing a behaviour wakes its parked action.
				}
				if (concessionRequested && !closed.get() && !context.updateAndGetGameOver()) {
					context.concede(concedingPlayer);
					context.applyPendingConcede();
				}
				onParkedAtActionBoundary();
				gameLoopFinished.complete(null);
				// The owner keeps the final board. Free the visitor for their next invitation.
				synchronized (WEBGL_SEATS) {
					releaseOpponent();
				}
			} catch (Throwable failure) {
				// Never advertise a partially executed turn as a parked, resumable game.
				LOGGER.warn("Authoring match {} terminated with error", sessionId, failure);
				close();
				gameLoopFinished.completeExceptionally(failure);
				quiescentSignal.completeExceptionally(failure);
				if (vertx != null && !IN_MEMORY_PROJECT_OWNER.containsKey(projectId) && !ownerSub.startsWith("ephemeral:")) {
					vertx.runOnContext(ignored -> {
						var client = Environment.sqlClient();
						if (client != null) client.preparedQuery("""
								UPDATE spellsource.authoring_live_sessions SET status='ENDED', updated_at=clock_timestamp()
								WHERE id=$1 AND status='ACTIVE'
								""").execute(Tuple.of(UUID.fromString(sessionId)))
								.onFailure(error -> LOGGER.warn("Could not mark failed match {} ended", sessionId, error));
					});
				}
			} finally {
				if (concessionRequested) close();
			}
		}

		private void requestConcession() { requestConcession(0); }

		private void requestConcession(int player) {
			if (markConcession(player)) releaseConcession();
		}

		private synchronized boolean markConcession(int player) {
			if (closed.get() || concessionRequested) return false;
			concedingPlayer = player;
			concessionRequested = true;
			return true;
		}

		private void releaseConcession() {
			// Release a parked action. The game thread records and publishes the outcome
			// before retiring its transport, including when the bot was taking its turn.
			player0Behaviour.close();
			opponentBehaviour.close();
			if (gameLoopFinished.isDone()) close();
		}

		private void onParkedAtActionBoundary() {
			messages.flush();
			pushClientStateAndActionsIfParked();
			quiescentSignal.complete(null);
		}

		void awaitQuiescent(long timeoutMillis) {
			try {
				quiescentSignal.get(timeoutMillis, TimeUnit.MILLISECONDS);
			} catch (java.util.concurrent.ExecutionException failure) {
				throw new IllegalStateException("Authoring match terminated unexpectedly", failure.getCause());
			} catch (Exception e) {
				throw new IllegalStateException("Timed out waiting for authoring match " + sessionId + " to settle", e);
			}
		}

		private final Object quiescenceLock = new Object();

		private void resetQuiescent() {
			synchronized (quiescenceLock) {
				if (quiescentSignal.isDone()) quiescentSignal = new CompletableFuture<>();
			}
		}

		void submitPlayerAction(int actionIndex) {
			if (closed.get() || context.updateAndGetGameOver()) {
				throw new IllegalStateException("Authoring match has already ended");
			}
			resetQuiescent();
			if (!player0Behaviour.deliverAction(actionIndex)) {
				quiescentSignal.complete(null);
				throw new IllegalStateException("Not currently awaiting a Player 0 action (activePlayerId=" + context.getActivePlayerId() + ")");
			}
			renewChallenge();
			awaitQuiescent(10_000L);
		}

		List<GameAction> getParkedPlayerActions() {
			return player0Behaviour.getPendingActions();
		}

		int getTurnNumber() {
			stateLock.lock();
			try {
				return context.getTurn();
			} finally {
				stateLock.unlock();
			}
		}

		AuthoringMatchSteerResult steer(SteerAuthoringMatchInput input) {
			if (joinTicket != null && (input.getCommand() == null || "SET_OPPONENT_MODE".equals(input.getCommand().name())
					|| "ADVANCE_BOT_STEP".equals(input.getCommand().name())))
				throw new IllegalStateException("The invited player controls the opponent.");
			String summary;
			switch (input.getCommand()) {
				case DRAW_OR_INJECT_CARD -> {
					stateLock.lock();
					try {
						int pid = input.getPlayerIndex() != null ? input.getPlayerIndex() : 0;
						if (pid != 0 && pid != 1) {
							throw new IllegalArgumentException("playerIndex must be 0 or 1");
						}
						var player = context.getPlayer(pid);
						var logic = context.getLogic();
						Card card;
						if (input.getCardDescJson() != null && !input.getCardDescJson().isBlank()) {
							var desc = AuthoringCardArt.decode(new JsonObject(input.getCardDescJson()));
							if (desc.getId() == null || desc.getId().isBlank()) {
								desc.setId(input.getCardId() != null && !input.getCardId().isBlank()
										? input.getCardId()
										: "adhoc_" + UUID.randomUUID().toString().substring(0, 8));
							}
							if (desc.getSet() == null || desc.getSet().isBlank()) {
								desc.setSet("CUSTOM");
							}
							if (desc.getHeroClass() == null && (desc.getHeroClasses() == null || desc.getHeroClasses().length == 0)) {
								desc.setHeroClass(HeroClass.ANY);
							}
							card = desc.create();
							context.addTempCard(card);
						} else if (input.getCardId() != null && !input.getCardId().isBlank()) {
							card = context.getCardById(input.getCardId());
							if (card == null) {
								throw new IllegalArgumentException("Unknown cardId: " + input.getCardId());
							}
						} else {
							throw new IllegalArgumentException("DRAW_OR_INJECT_CARD requires cardId or cardDescJson");
						}

						var targetZone = input.getZone() != null ? input.getZone() : AuthoringSteerZone.HAND;
						switch (targetZone) {
							case HAND -> {
								logic.receiveCard(pid, card);
								summary = "Injected " + card.getCardId() + " into Player " + pid + " HAND";
							}
							case BATTLEFIELD -> {
								if (card.getCardType() == CardType.MINION) {
									card.setId(logic.generateId());
									card.setOwner(pid);
									card.moveOrAddTo(context, Zones.SET_ASIDE_ZONE);
									Minion m = card.minion();
									logic.summon(pid, m, card, -1, false);
									summary = "Summoned " + card.getCardId() + " onto Player " + pid + " BATTLEFIELD";
								} else if (card.getCardType() == CardType.WEAPON) {
									card.setId(logic.generateId());
									card.setOwner(pid);
									card.moveOrAddTo(context, Zones.SET_ASIDE_ZONE);
									Weapon w = card.weapon();
									logic.equipWeapon(pid, w, card, false);
									summary = "Equipped " + card.getCardId() + " for Player " + pid;
								} else {
									logic.receiveCard(pid, card);
									summary = "Non-actor card " + card.getCardId() + " placed into Player " + pid + " HAND";
								}
							}
							case TOP_OF_DECK -> {
								logic.insertIntoDeck(player, card, player.getDeck().size());
								summary = "Placed " + card.getCardId() + " on TOP_OF_DECK for Player " + pid;
							}
							case GRAVEYARD -> {
								card.setId(logic.generateId());
								card.setOwner(pid);
								card.moveOrAddTo(context, Zones.GRAVEYARD);
								summary = "Placed " + card.getCardId() + " into Player " + pid + " GRAVEYARD";
							}
							default -> throw new IllegalArgumentException("Unsupported zone: " + targetZone);
						}
						logic.endOfSequence();
						refreshParkedValidActions();
					} finally {
						stateLock.unlock();
					}
					pushClientStateAndActionsIfParked();
					return toSteerResult(true, summary);
				}

				case REMOVE_OR_DAMAGE_ENTITY -> {
					stateLock.lock();
					try {
						Integer targetId = input.getTargetEntityId();
						if (targetId == null) {
							throw new IllegalArgumentException("REMOVE_OR_DAMAGE_ENTITY requires targetEntityId");
						}
						var targetEntity = context.tryFind(new EntityReference(targetId));
						if (targetEntity == null) {
							throw new IllegalArgumentException("Target entity not found: " + targetId);
						}
						boolean shouldDestroy = Boolean.TRUE.equals(input.getDestroy()) || input.getDamage() == null;
						if (shouldDestroy && targetEntity instanceof Actor actor) {
							context.getLogic().markAsDestroyed(actor, null);
							context.getLogic().endOfSequence();
							summary = "Destroyed entity #" + targetId + " (" + actor.getName() + ")";
						} else if (targetEntity instanceof Actor actor && input.getDamage() != null) {
							int dmg = Math.max(0, input.getDamage());
							context.getLogic().damage(context.getPlayer(0), actor, dmg, actor, true);
							context.getLogic().endOfSequence();
							summary = "Dealt " + dmg + " damage to entity #" + targetId + " (" + actor.getName() + ")";
						} else {
							targetEntity.moveOrAddTo(context, Zones.REMOVED_FROM_PLAY);
							context.getLogic().endOfSequence();
							summary = "Removed entity #" + targetId + " from play";
						}
						refreshParkedValidActions();
					} finally {
						stateLock.unlock();
					}
					pushClientStateAndActionsIfParked();
					return toSteerResult(true, summary);
				}

				case SET_PLAYER_RESOURCES -> {
					stateLock.lock();
					try {
						int pid = input.getPlayerIndex() != null ? input.getPlayerIndex() : 0;
						if (pid != 0 && pid != 1) {
							throw new IllegalArgumentException("playerIndex must be 0 or 1");
						}
						var player = context.getPlayer(pid);
						if (input.getMaxMana() != null) {
							player.setMaxMana(Math.max(0, Math.min(10, input.getMaxMana())));
						}
						if (input.getMana() != null) {
							player.setMana(Math.max(0, input.getMana()));
						}
						if (input.getHp() != null) {
							int hp = Math.max(1, input.getHp());
							if (hp > player.getHero().getMaxHp()) {
								player.getHero().setMaxHp(hp);
							}
							player.getHero().setHp(hp);
						}
						if (input.getArmor() != null) {
							player.getHero().getAttributes().put(Attribute.ARMOR, Math.max(0, input.getArmor()));
						}
						context.getLogic().endOfSequence();
						refreshParkedValidActions();
						summary = String.format("Updated Player %d resources (mana=%d/%d, hp=%d, armor=%d)",
								pid, player.getMana(), player.getMaxMana(), player.getHero().getHp(), player.getHero().getArmor());
					} finally {
						stateLock.unlock();
					}
					pushClientStateAndActionsIfParked();
					return toSteerResult(true, summary);
				}

				case SET_OPPONENT_MODE -> {
					var newMode = input.getOpponentMode() != null ? input.getOpponentMode() : AuthoringOpponentMode.AI_AUTO;
					boolean wasPaused = opponentBehaviour.isPausedWaitingForStep();
					boolean willAdvance = wasPaused && (newMode == AuthoringOpponentMode.AI_AUTO
							|| (newMode == AuthoringOpponentMode.FORCE_ACTION_INDEX && input.getForcedActionIndex() != null));
					if (willAdvance) {
						resetQuiescent();
					}
					opponentBehaviour.setMode(newMode, input.getForcedActionIndex());
					if (willAdvance) {
						awaitQuiescent(10_000L);
					}
					summary = "Opponent mode set to " + newMode
							+ (input.getForcedActionIndex() != null ? " (forcedActionIndex=" + input.getForcedActionIndex() + ")" : "");
					return toSteerResult(true, summary);
				}

				case ADVANCE_BOT_STEP -> {
					if (!opponentBehaviour.isPausedWaitingForStep()) {
						return toSteerResult(false, "Opponent is not currently paused waiting for a step");
					}
					resetQuiescent();
					boolean advanced = opponentBehaviour.advanceSingleStep();
					if (advanced) {
						awaitQuiescent(10_000L);
					}
					return toSteerResult(advanced, advanced
							? "Advanced opponent by 1 action (now Turn " + context.getTurn() + ", activePlayer=" + context.getActivePlayerId() + ")"
							: "No pending opponent action");
				}

				default -> throw new IllegalArgumentException("Unsupported steer command: " + input.getCommand());
			}
		}

		private void refreshParkedValidActions() {
			boardEdited = true;
			var refreshed = context.getValidActions();
			for (int i = 0; i < refreshed.size(); i++) {
				refreshed.get(i).setId(i);
			}
			if (context.getActivePlayerId() == 0) {
				player0Behaviour.updatePendingActions(refreshed);
			} else {
				opponentBehaviour.updatePendingActions(refreshed);
			}
		}

		void restorePowerHistory(StoredSnapshot snapshot) {
			var saved = snapshot.gameStateJson().getJsonArray("powerHistory", new JsonArray());
			for (Object encoded : saved) {
				try {
					var event = Spellsource.GameEvent.parseFrom(Base64.getDecoder().decode((String) encoded));
					messages.restore(event);
				} catch (com.google.protobuf.InvalidProtocolBufferException invalid) {
					throw new IllegalArgumentException("Invalid snapshot power history", invalid);
				}
			}
		}

		// Snapshot requests also run on GraphQL threads. Transformed cards resolve their
		// overridden descriptions from the match catalogue through GameContext.current().
		private <T> T withSnapshotContext(java.util.function.Supplier<T> snapshot) {
			stateLock.lock();
			try {
				return ScopedValue.where(GameScope.CURRENT_CONTEXT, context).call(snapshot::get);
			} finally {
				stateLock.unlock();
			}
		}

		StoredSnapshot captureSnapshot(@Nullable String parentSnapshotId, String label) {
			return withSnapshotContext(() -> {
				var snapId = UUID.randomUUID().toString();
				var traceJson = context.getTrace() != null ? context.getTrace().toJson() : new JsonObject();
				var gameStateJson = AuthoringGameStateSerializer.serialize(context);
				var savedHistory = new JsonArray();
				messages.history().forEach(event -> savedHistory.add(Base64.getEncoder().encodeToString(event.toByteArray())));
				gameStateJson.put("powerHistory", savedHistory);
				var manifestJson = serializeCardsManifest(activeDraftCards);
				return new StoredSnapshot(
						snapId,
						projectId,
						parentSnapshotId,
						activeRevisionId,
						ownerSub,
						label,
						manifestJson,
						traceJson,
						gameStateJson,
						scenarioSpecJson,
						context.getTurn(),
						context.getActivePlayerId()
				);
			});
		}

		private record SnapshotGraphQLBundle(GameState gameState, @Nullable GameActions actions, @Nullable GameOver gameOver) {
		}

		private SnapshotGraphQLBundle toGraphQLBundle() {
			return withSnapshotContext(() -> {
				var stateCopy = context.getGameStateCopy();
				var msgBuilder = context.updateAndGetGameOver() ? messages.gameEnd(stateCopy, context.getWinner())
						: context.getActivePlayerId() == 0 && player0Behaviour.isAwaitingAction()
						? messages.actionRequest("", stateCopy, player0Behaviour.getPendingActions())
						: messages.frame(MessageType.ON_UPDATE, stateCopy);
				messages.includeHistory(msgBuilder);
				var gqlMsg = GraphQLGameBridge.toGraphQL(msgBuilder.build());
				return new SnapshotGraphQLBundle(gqlMsg.getGameState(), gqlMsg.getActions(), gqlMsg.getGameOver());
			});
		}

		AuthoringMatchConnection toConnectionPayload() {
			var bundle = toGraphQLBundle();
			return new AuthoringMatchConnection.Builder()
					.setSessionId(sessionId)
					.setGameId(gameId)
					.setPlayerKey(playerKey)
					.setPlayerSecret(playerSecret)
					.setActiveRevisionId(activeRevisionId)
					.setAppliedCompatibilityTier(appliedTier)
					.setBehavioralDiffSummary(behavioralDiffSummary)
					.setTurnNumber(context.getTurn())
					.setActivePlayerId(context.getActivePlayerId())
					.setGameState(bundle.gameState())
					.setActions(bundle.actions())
					.setGameOver(bundle.gameOver())
					.build();
		}

		AuthoringMatchSteerResult toSteerResult(boolean applied, String summary) {
			var bundle = toGraphQLBundle();
			return new AuthoringMatchSteerResult.Builder()
					.setSessionId(sessionId)
					.setGameId(gameId)
					.setApplied(applied)
					.setOpponentMode(opponentBehaviour.getMode())
					.setPendingBotActionsCount(opponentBehaviour.getPendingActionsCount())
					.setTurnNumber(context.getTurn())
					.setActivePlayerId(context.getActivePlayerId())
					.setSummary(summary)
					.setGameState(bundle.gameState())
					.setActions(bundle.actions())
					.setGameOver(bundle.gameOver())
					.build();
		}

		private boolean isSelected() {
			var seat = webglSeat == null ? null : WEBGL_SEATS.get(webglSeat);
			return seat != null && seat.active == this;
		}

		// Recheck selection when the simulation actually emits, including effects that finished after a switch.
		private void publish(Spellsource.ServerToClientMessage frame) {
			if (closed.get()) return;
			if (frame.getMessageType() == MessageType.ON_REQUEST_ACTION) {
				synchronized (seat0ActionLock) {
					pendingReply = frame.getId();
				}
			}
			var seat = webglSeat == null ? null : WEBGL_SEATS.get(webglSeat);
			if (seat != null) {
				synchronized (seat) {
					if (!closed.get() && seat.active == this) {
						seat.writer.write(frame);
					}
				}
			}
			if (!sharedClients.isEmpty()) {
				Spellsource.ServerToClientMessage spectatorFrame = null;
				for (var entry : sharedClients.entrySet()) {
					var subUser = entry.getKey();
					var clientMode = entry.getValue();
					if (subUser.equals(webglSeat)) continue;
					if (clientMode == SeatClientMode.SPECTATOR && frame.getMessageType() == MessageType.ON_REQUEST_ACTION) {
						continue;
					}
					var subSeat = WEBGL_SEATS.get(subUser);
					if (subSeat == null) continue;
					var outgoing = frame;
					if (clientMode == SeatClientMode.SPECTATOR && frame.hasGameState()) {
						if (spectatorFrame == null) {
							var visible = spectatorHandVisibility == SpectatorHandVisibility.BOTH_HANDS
									? buildBothHandsSpectatorFrame(frame) : frame;
							spectatorFrame = visible.toBuilder().setGameState(
									DeckInventory.withoutFaces(visible.getGameState().toBuilder())).build();
						}
						outgoing = spectatorFrame;
					}
					synchronized (subSeat) {
						if (!closed.get() && subSeat.active == this) {
							subSeat.writer.write(outgoing);
						}
					}
				}
			}
		}

		private Spellsource.ServerToClientMessage buildBothHandsSpectatorFrame(Spellsource.ServerToClientMessage baseFrame) {
			var unmaskedState = withSnapshotContext(() -> {
				var copy = GameContext.fromState(context.getGameStateCopy());
				copy.setIgnoreEvents(true);
				return ScopedValue.where(net.demilich.metastone.game.GameScope.CURRENT_CONTEXT, copy)
						.call(() -> ModelConversions.getGameState(copy, copy.getPlayer1(), copy.getPlayer2(), true));
			});
			return baseFrame.toBuilder().setGameState(unmaskedState).build();
		}

		private void scheduleParkedExpiry() {
			// Signed Workshop receipts expire after seven days. A parked simulation has no live player.
			if (vertx != null && parkedExpiry < 0) parkedExpiry = vertx.setTimer(TimeUnit.DAYS.toMillis(7), id -> {
				synchronized (WEBGL_SEATS) {
					if (parkedExpiry == id && !isSelected()) close();
				}
			});
		}

		private void cancelParkedExpiry() {
			if (parkedExpiry >= 0) vertx.cancelTimer(parkedExpiry);
			parkedExpiry = -1;
		}

		private void publishOpponent(Spellsource.ServerToClientMessage frame) {
			var seat = WEBGL_SEATS.get(opponentUser);
			if (seat == null) return;
			synchronized (seat) {
				if (closed.get() || seat.active != this) return;
				if (frame.getMessageType() == MessageType.ON_REQUEST_ACTION) opponentReply = frame.getId();
				seat.writer.write(frame);
			}
		}

		private void handleOpponentMessage(Spellsource.ClientToServerMessage message) {
			switch (message.getMessageType()) {
				case PINGPONG -> publishOpponent(Spellsource.ServerToClientMessage.newBuilder()
						.setMessageType(MessageType.PINGPONG).setLocalPlayerId(1).setId(message.getRepliesTo()).build());
				case UPDATE_ACTION -> {
					var seat = WEBGL_SEATS.get(opponentUser);
					if (seat == null) return;
					synchronized (seat) {
						if (seat.active != this || !message.getRepliesTo().equals(opponentReply)) return;
						if (opponentBehaviour.deliverAction(message.getActionIndex())) {
							opponentReply = null;
							renewChallenge();
						}
					}
				}
				case CONCEDE -> requestConcession(1);
				default -> { }
			}
		}

		private void handleClientMessage(String user, Spellsource.ClientToServerMessage message) {
			if (user.equals(opponentUser)) {
				if (!closed.get()) handleOpponentMessage(message);
				return;
			}
			var sharedMode = sharedClients.get(user);
			boolean isPrimarySeat0 = user.equals(webglSeat);
			if (!isPrimarySeat0 && sharedMode == null) return;
			if (closed.get()) {
				return;
			}
			if (sharedMode == SeatClientMode.SPECTATOR && !isPrimarySeat0) {
				if (message.getMessageType() == MessageType.PINGPONG) {
					var subSeat = WEBGL_SEATS.get(user);
					if (subSeat != null) {
						synchronized (subSeat) {
							if (!closed.get() && subSeat.active == this) {
								subSeat.writer.write(Spellsource.ServerToClientMessage.newBuilder()
										.setMessageType(MessageType.PINGPONG)
										.setLocalPlayerId(0)
										.setId(message.getRepliesTo())
										.build());
							}
						}
					}
				}
				return;
			}
			switch (message.getMessageType()) {
				case PINGPONG -> {
					var subSeat = WEBGL_SEATS.get(user);
					if (subSeat != null) {
						synchronized (subSeat) {
							if (!closed.get() && subSeat.active == this) {
								subSeat.writer.write(Spellsource.ServerToClientMessage.newBuilder()
										.setMessageType(MessageType.PINGPONG)
										.setLocalPlayerId(0)
										.setId(message.getRepliesTo())
										.build());
							}
						}
					}
				}
				case FIRST_MESSAGE -> { /* Authoring connects are routed by the credentialed GraphQL handshake. */ }
				case UPDATE_ACTION -> {
					var subSeat = WEBGL_SEATS.get(user);
					if (subSeat == null || subSeat.active != this) return;
					synchronized (seat0ActionLock) {
						if (closed.get() || pendingReply == null || !message.getRepliesTo().equals(pendingReply)
								|| message.getActionIndex() < 0 || message.getActionIndex() >= player0Behaviour.getPendingActions().size()) return;
						pendingReply = null;
						lastSeat0ActorSub = user;
						resetQuiescent();
						if (player0Behaviour.deliverAction(message.getActionIndex())) renewChallenge();
					}
				}
				case CONCEDE -> {
					if (isPrimarySeat0) requestConcession();
				}
				default -> {
				}
			}
		}

		private void pushClientStateAndActionsIfParked() {
			pushClientStateAndActionsIfParked(false);
		}

		private void pushClientStateAndActionsIfParked(boolean opponentOnly) {
			var guest = opponentMessages;
			if (!isSelected() && guest == null && sharedClients.isEmpty()) return;
			withSnapshotContext(() -> {
				var stateCopy = context.getGameStateCopy();
				if (guest != null) {
					if (context.updateAndGetGameOver()) guest.onGameOver(stateCopy, context.getWinner());
					else {
						guest.onUpdate(stateCopy);
						if (context.getActivePlayerId() == 1 && opponentBehaviour.isPausedWaitingForStep())
							guest.onRequestAction(sessionId + ":" + callbackSeq.getAndIncrement(), stateCopy, opponentBehaviour.getPendingActions());
					}
				}
				if (opponentOnly || (!isSelected() && sharedClients.isEmpty())) return null;
				if (context.updateAndGetGameOver()) {
					messages.onGameOver(stateCopy, context.getWinner());
					return null;
				}
				messages.onUpdate(stateCopy);
				if (context.getActivePlayerId() == 0 && player0Behaviour.isAwaitingAction()) {
					String requestId;
					synchronized (seat0ActionLock) {
						if (pendingReply == null) {
							pendingReply = sessionId + ":" + callbackSeq.getAndIncrement();
						}
						requestId = pendingReply;
					}
					messages.onRequestAction(requestId, stateCopy, player0Behaviour.getPendingActions());
				}
				return null;
			});
		}

		private void releaseOpponent() {
			if (challengeTimer >= 0) vertx.cancelTimer(challengeTimer);
			if (opponentUser != null) {
				var guest = WEBGL_SEATS.get(opponentUser);
				if (guest != null && guest.active == this && WEBGL_SEATS.remove(opponentUser, guest)) guest.close();
			}
		}

		void close() {
			synchronized (WEBGL_SEATS) {
				if (!closed.compareAndSet(false, true)) return;
				SESSIONS_BY_OWNER.remove(ownerSub, this);
				SESSIONS_BY_GAME_ID.remove(gameId, this);
				SESSIONS_BY_ID.remove(sessionId, this);
				if (isSelected()) WEBGL_SEATS.remove(webglSeat).close();
				for (var subUser : List.copyOf(sharedClients.keySet())) {
					sharedClients.remove(subUser);
					var subSeat = WEBGL_SEATS.get(subUser);
					if (subSeat != null && subSeat.active == this && WEBGL_SEATS.remove(subUser, subSeat)) {
						subSeat.close();
					}
				}
				releaseOpponent();
				cancelParkedExpiry();
			}
			player0Behaviour.close();
			opponentBehaviour.close();
			if (gameThread != null && gameThread != Thread.currentThread()) gameThread.interrupt();
		}

	}

	/** One event-bus subscriber per subject regardless of how many parked replies it owns. */
	private static final class WebglSeat {
		private volatile LiveAuthoringSession active;
		private final MessageProducer<Spellsource.ServerToClientMessage> writer;
		private final MessageConsumer<Spellsource.ClientToServerMessage> client;
		private final MessageConsumer<String> inGame;
		private final MessageConsumer<String> concede;

		WebglSeat(Vertx vertx, String user) {
			var bus = vertx.eventBus();
			writer = bus.publisher(Games.getMessagesFromServerAddress(user));
			client = bus.consumer(Games.getMessagesFromClientAddress(user), msg -> {
				var session = active;
				if (session != null) session.handleClientMessage(user, msg.body());
			});
			inGame = bus.consumer(Games.ADDRESS_IS_IN_GAME + user, msg -> {
				var session = active;
				msg.reply(session == null ? null : session.gameId);
			});
			concede = bus.consumer(Games.ADDRESS_CONCEDE_GAME + user, msg -> {
				var session = active;
				if (session == null) { msg.reply(false); return; }
				session.requestConcession(user.equals(session.opponentUser) ? 1 : 0);
				session.gameLoopFinished.whenComplete((v, error) -> {
					if (error != null) msg.fail(500, "Could not record concession");
					else {
						session.close();
						msg.reply(true);
					}
				});
			});
		}

		synchronized void close() {
			active = null;
			client.unregister();
			inGame.unregister();
			concede.unregister();
			writer.close();
		}
	}

	public static Future<Void> requireAvailableWorkshopTransport(@Nullable String user) {
		return requireAvailableWorkshopTransport(user, null);
	}

	static Future<Void> requireAvailableWorkshopTransport(@Nullable String user, @Nullable String ticket) {
		if (user == null) return Future.succeededFuture();
		var seat = WEBGL_SEATS.get(user);
		if (seat != null) {
			var active = seat.active;
			if (active != null && user.equals(active.opponentUser) && !java.util.Objects.equals(active.joinTicket, ticket))
				return Future.failedFuture("Finish the invited match before opening a new playtest.");
			return Future.succeededFuture();
		}
		return Games.getGameId(user).compose(current -> current == null ? Future.succeededFuture()
				: Future.failedFuture("Finish the current constructed match before opening a Workshop match."));
	}

	public static Future<Void> connectSeat(String user, String key, String secret) {
		var id = key.length() >= 36 ? key.substring(key.length() - 36) : "";
		var session = SESSIONS_BY_ID.get(id);
		if (session != null && user.equals(session.opponentUser) && key.equals("authoring-opponent-" + id)
				&& session.opponentSecret.equals(secret)) {
			return Environment.executeBlocking(() -> {
				if (session.closed.get() || session.gameLoopFinished.isDone() || session.opponentMessages == null)
					throw new IllegalStateException("Saved match has ended.");
				session.opponentMessages.onConnectionStarted();
				session.pushClientStateAndActionsIfParked(true);
				return null;
			});
		}
		if (session == null || !user.equals(session.webglSeat) || !session.playerKey.equals(key)
				|| !session.playerSecret.equals(secret)) return Future.failedFuture("Saved match seat is unavailable.");
		return requireAvailableWorkshopTransport(user).compose(ignored -> {
			synchronized (WEBGL_SEATS) {
				if (session.closed.get() || session.concessionRequested || session.gameLoopFinished.isDone()) return Future.failedFuture("Saved match has ended.");
				var seat = WEBGL_SEATS.computeIfAbsent(user, u -> new WebglSeat(session.vertx, u));
				LiveAuthoringSession previous;
				synchronized (seat) {
					previous = seat.active;
					seat.active = session;
				}
				if (previous != null && previous != session) {
					previous.pendingReply = null;
					previous.scheduleParkedExpiry();
				}
				session.cancelParkedExpiry();
				if (user.equals(session.ownerSub)) SESSIONS_BY_OWNER.put(user, session);
			}
			session.messages.onConnectionStarted();
			session.pushClientStateAndActionsIfParked();
			return Future.succeededFuture();
		});
	}

	public static Future<Void> attachSharedSeatClient(String user, String sessionId, SeatClientMode mode) {
		var session = SESSIONS_BY_ID.get(sessionId);
		if (session == null || session.closed.get() || session.concessionRequested || session.gameLoopFinished.isDone()) {
			return Future.failedFuture("Saved match has ended.");
		}
		if (session.vertx == null) {
			return Future.failedFuture("Workshop transport is unavailable.");
		}
		var fga = OPEN_FGA_CLIENT;
		if (fga != null && !user.equals(session.ownerSub)) {
			String requiredRelation = mode == SeatClientMode.DUAL_CONTROLLER ? "can_control_seat0" : "can_spectate";
			if (!fga.check(new OpenFgaClient.TupleKey(OpenFgaClient.user(user), requiredRelation, OpenFgaClient.matchSession(sessionId)))) {
				return Future.failedFuture("FORBIDDEN: OpenFGA denied " + requiredRelation + " on match_session:" + sessionId);
			}
		}
		return requireAvailableWorkshopTransport(user).compose(ignored -> {
			synchronized (WEBGL_SEATS) {
				if (session.closed.get() || session.concessionRequested || session.gameLoopFinished.isDone()) {
					return Future.failedFuture("Saved match has ended.");
				}
				session.sharedClients.put(user, mode);
				var seat = WEBGL_SEATS.computeIfAbsent(user, u -> new WebglSeat(session.vertx, u));
				synchronized (seat) {
					seat.active = session;
				}
			}
			session.pushClientStateAndActionsIfParked();
			return Future.succeededFuture();
		});
	}

	public static Future<Void> detachSharedSeatClient(String user, String sessionId) {
		var session = SESSIONS_BY_ID.get(sessionId);
		if (session != null) {
			session.sharedClients.remove(user);
			synchronized (WEBGL_SEATS) {
				var seat = WEBGL_SEATS.get(user);
				if (seat != null && seat.active == session && !user.equals(session.webglSeat) && WEBGL_SEATS.remove(user, seat)) {
					seat.close();
				}
			}
		}
		return Future.succeededFuture();
	}

	public static Future<Void> setSharedSeatClientMode(String user, String sessionId, SeatClientMode mode) {
		var session = SESSIONS_BY_ID.get(sessionId);
		if (session == null || session.closed.get()) {
			return Future.failedFuture("Saved match has ended.");
		}
		var fga = OPEN_FGA_CLIENT;
		if (fga != null && !user.equals(session.ownerSub)) {
			String requiredRelation = mode == SeatClientMode.DUAL_CONTROLLER ? "can_control_seat0" : "can_spectate";
			if (!fga.check(new OpenFgaClient.TupleKey(OpenFgaClient.user(user), requiredRelation, OpenFgaClient.matchSession(sessionId)))) {
				return Future.failedFuture("FORBIDDEN: OpenFGA denied " + requiredRelation + " on match_session:" + sessionId);
			}
		}
		session.sharedClients.put(user, mode);
		return Future.succeededFuture();
	}

	/**
	 * Seamlessly transfers all connected Spectators and Dual-Controller co-pilots (plus spectator
	 * hand-visibility configuration) when a match is reloaded/transplanted with updated art or cards.
	 */
	public static Future<Void> transferSharedClients(String fromSessionId, String toSessionId) {
		var from = SESSIONS_BY_ID.get(fromSessionId);
		var to = SESSIONS_BY_ID.get(toSessionId);
		if (from == null || to == null || to.closed.get() || to.concessionRequested || to.gameLoopFinished.isDone()) {
			return Future.failedFuture("Target match session is unavailable.");
		}
		if (!Objects.equals(from.ownerSub, to.ownerSub)) {
			return Future.failedFuture("FORBIDDEN: Cannot transfer shared clients across match sessions with different owners.");
		}
		if (to.vertx == null) {
			return Future.failedFuture("Workshop transport is unavailable.");
		}
		to.spectatorHandVisibility = from.spectatorHandVisibility;
		synchronized (WEBGL_SEATS) {
			for (var entry : Map.copyOf(from.sharedClients).entrySet()) {
				var subUser = entry.getKey();
				var mode = entry.getValue();
				from.sharedClients.remove(subUser);
				to.sharedClients.put(subUser, mode);
				var seat = WEBGL_SEATS.computeIfAbsent(subUser, u -> new WebglSeat(to.vertx, u));
				synchronized (seat) {
					seat.active = to;
				}
			}
		}
		to.pushClientStateAndActionsIfParked();
		return Future.succeededFuture();
	}

	public static Future<Void> setSpectatorHandVisibility(String actorSub, String sessionId, SpectatorHandVisibility visibility) {
		var session = SESSIONS_BY_ID.get(sessionId);
		if (session == null || session.closed.get()) {
			return Future.failedFuture("Saved match has ended.");
		}
		var fga = OPEN_FGA_CLIENT;
		boolean canManage = actorSub.equals(session.ownerSub)
				|| (fga != null && fga.check(new OpenFgaClient.TupleKey(OpenFgaClient.user(actorSub), "can_manage_match", OpenFgaClient.matchSession(sessionId))));
		if (!canManage) {
			return Future.failedFuture("FORBIDDEN: Only the match owner can change spectator hand visibility.");
		}
		session.spectatorHandVisibility = visibility;
		if (fga != null) {
			var tuple = new OpenFgaClient.TupleKey(OpenFgaClient.user("*"), "both_hands_viewer", OpenFgaClient.matchSession(sessionId));
			if (visibility == SpectatorHandVisibility.BOTH_HANDS) {
				fga.writeTuples(List.of(tuple), List.of());
			} else {
				fga.writeTuples(List.of(), List.of(tuple));
			}
		}
		session.withSnapshotContext(() -> {
			session.messages.onUpdate(session.context.getGameStateCopy());
			return null;
		});
		return Future.succeededFuture();
	}

	public static SpectatorHandVisibility getSpectatorHandVisibility(String sessionId) {
		var session = SESSIONS_BY_ID.get(sessionId);
		return session == null ? SpectatorHandVisibility.INVITER_HAND_ONLY : session.spectatorHandVisibility;
	}

	public static @Nullable String getLastSeat0ActorSubForTesting(String sessionId) {
		var session = SESSIONS_BY_ID.get(sessionId);
		return session == null ? null : session.lastSeat0ActorSub;
	}

	public static Future<Boolean> retireSeat(String user, String sessionId, String secret) {
		var session = SESSIONS_BY_ID.get(sessionId);
		if (session == null) return Future.succeededFuture(true);
		if (!session.playerSecret.equals(secret) || !user.equals(session.webglSeat))
			return Future.failedFuture("Saved match seat is unavailable.");
		session.requestConcession();
		return Future.fromCompletionStage(session.gameLoopFinished).map(v -> {
			session.close();
			return true;
		});
	}

	private static final class AuthoringPlayer0Behaviour implements Behaviour {
		private final ReentrantLock lock = new ReentrantLock();
		private final Runnable onParkedCallback;
		private volatile List<GameAction> pendingActions = List.of();
		private CompletableFuture<Integer> actionFuture;
		private volatile boolean closed;

		AuthoringPlayer0Behaviour(Runnable onParkedCallback) {
			this.onParkedCallback = onParkedCallback;
		}

		boolean isAwaitingAction() {
			lock.lock();
			try {
				return actionFuture != null && !actionFuture.isDone();
			} finally {
				lock.unlock();
			}
		}

		List<GameAction> getPendingActions() {
			return pendingActions;
		}

		void updatePendingActions(List<GameAction> refreshed) {
			lock.lock();
			try {
				if (actionFuture != null && !actionFuture.isDone()) {
					this.pendingActions = refreshed != null ? List.copyOf(refreshed) : List.of();
				}
			} finally {
				lock.unlock();
			}
		}

		boolean deliverAction(int actionIndex) {
			CompletableFuture<Integer> target = null;
			lock.lock();
			try {
				if (actionFuture != null && !actionFuture.isDone()) {
					if (!pendingActions.isEmpty() && (actionIndex < 0 || actionIndex >= pendingActions.size())) {
						throw new IllegalArgumentException(
								"Invalid actionIndex " + actionIndex + " (valid 0.." + (pendingActions.size() - 1) + ")");
					}
					target = actionFuture;
					actionFuture = null;
				}
			} finally {
				lock.unlock();
			}
			if (target != null) {
				target.complete(actionIndex);
				return true;
			}
			return false;
		}

		void close() {
			CompletableFuture<Integer> target;
			lock.lock();
			try {
				closed = true;
				pendingActions = List.of();
				target = actionFuture;
				actionFuture = null;
			} finally {
				lock.unlock();
			}
			if (target != null) {
				target.cancel(true);
			}
		}

		@Override
		public String getName() {
			return "AuthoringPlayer0Behaviour";
		}

		@Override
		public List<Card> mulligan(GameContext context, Player player, List<Card> cards) {
			return Collections.emptyList();
		}

		@Override
		public @Nullable GameAction requestAction(GameContext context, Player player, List<GameAction> validActions) {
			if (closed) {
				throw new CancellationException("Authoring session closed");
			}
			if (validActions == null || validActions.isEmpty()) {
				return new EndTurnAction(player.getId());
			}
			for (int i = 0; i < validActions.size(); i++) {
				validActions.get(i).setId(i);
			}

			CompletableFuture<Integer> wait;
			lock.lock();
			try {
				if (closed) {
					throw new CancellationException("Authoring session closed");
				}
				this.pendingActions = List.copyOf(validActions);
				this.actionFuture = new CompletableFuture<>();
				wait = this.actionFuture;
			} finally {
				lock.unlock();
			}

			if (onParkedCallback != null) {
				onParkedCallback.run();
			}

			int chosenIdx;
			try {
				chosenIdx = wait.join();
			} catch (Exception e) {
				throw new CancellationException("Authoring Player 0 action cancelled");
			} finally {
				var latest = this.pendingActions;
				this.pendingActions = List.of();
				// Use latest refreshed list if steering mutated board while parked
				validActions = latest.isEmpty() ? context.getValidActions() : latest;
			}

			if (validActions.isEmpty()) {
				return new EndTurnAction(player.getId());
			}
			for (int i = 0; i < validActions.size(); i++) {
				validActions.get(i).setId(i);
			}
			if (chosenIdx < 0 || chosenIdx >= validActions.size()) {
				throw new IllegalArgumentException("Invalid actionIndex " + chosenIdx + " (valid 0.." + (validActions.size() - 1) + ")");
			}
			return validActions.get(chosenIdx);
		}

		@Override
		public boolean isHuman() {
			return true;
		}

		@Override
		public void onGameOver(GameContext context, int playerId, int winningPlayerId) {
		}

		@Override
		public Behaviour clone() {
			return this;
		}
	}

	// ─── Durable sessions and checkpoints ───────────────────────────────────────

	private static Future<Void> persistLiveSessionAsync(LiveAuthoringSession session) {
		if (Vertx.currentContext() == null
				|| IN_MEMORY_PROJECT_OWNER.containsKey(session.projectId)
				|| session.ownerSub.startsWith("ephemeral:")) {
			return Future.succeededFuture();
		}
		var client = Environment.sqlClient();
		if (client == null) {
			return Future.failedFuture("Authoring database unavailable");
		}
		try {
			UUID sessionUuid = UUID.fromString(session.sessionId);
			UUID projectUuid = UUID.fromString(session.projectId);
			UUID revUuid = UUID.fromString(session.activeRevisionId);
			UUID originUuid = session.originSnapshotId != null ? UUID.fromString(session.originSnapshotId) : null;
			String tier = session.appliedTier != null ? session.appliedTier.name() : "FRESH";
			var traceJson = session.context.getTrace() != null ? session.context.getTrace().toJson() : new JsonObject();
			var stateJson = AuthoringGameStateSerializer.serialize(session.context);

			return client.preparedQuery("""
					INSERT INTO spellsource.authoring_live_sessions (
					  id, project_id, origin_snapshot_id, active_revision_id, owner_sub,
					  mode, compatibility_tier, behavioral_diff_summary, status,
					  latest_trace_json, latest_state_json, updated_at
					) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'ACTIVE', $9, $10, clock_timestamp())
					ON CONFLICT (id) DO UPDATE SET
					  latest_trace_json = excluded.latest_trace_json,
					  latest_state_json = excluded.latest_state_json,
					  updated_at = clock_timestamp()
					""")
					.execute(Tuple.from(Arrays.asList(
							sessionUuid, projectUuid, originUuid, revUuid, session.ownerSub,
							session.mode.name(), tier, session.behavioralDiffSummary, traceJson, stateJson
					)))
					.mapEmpty();
		} catch (Exception e) {
			return Future.failedFuture(e);
		}
	}

	private static Future<Void> persistSnapshotAsync(StoredSnapshot snap) {
		if (Vertx.currentContext() == null || IN_MEMORY_PROJECT_OWNER.containsKey(snap.projectId())) {
			return Future.succeededFuture();
		}
		var client = Environment.sqlClient();
		if (client == null) {
			return Future.failedFuture("Authoring database unavailable");
		}
		try {
			UUID snapUuid = UUID.fromString(snap.snapshotId());
			UUID projectUuid = UUID.fromString(snap.projectId());
			UUID parentUuid = snap.parentSnapshotId() != null ? UUID.fromString(snap.parentSnapshotId()) : null;
			UUID revUuid = UUID.fromString(snap.pinnedRevisionId());

			return client.preparedQuery("""
					INSERT INTO spellsource.authoring_game_snapshots (
					  id, project_id, parent_snapshot_id, pinned_revision_id, label,
					  cards_manifest_json, trace_json, game_state_json, scenario_spec_json,
					  turn_number, active_player_id, created_by_sub
					) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
					""")
					.execute(Tuple.from(Arrays.asList(
							snapUuid, projectUuid, parentUuid, revUuid, snap.label(),
							snap.cardsManifestJson(), snap.traceJson(), snap.gameStateJson(),
							snap.scenarioSpecJson(), snap.turnNumber(), snap.activePlayerId(), snap.ownerSub()
					)))
					.mapEmpty();
		} catch (Exception e) {
			return Future.failedFuture(e);
		}
	}
}
