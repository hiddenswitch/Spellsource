package com.hiddenswitch.framework.tests;

import com.google.common.hash.Hashing;
import com.hiddenswitch.containers.PostgresContainer;
import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.Games;
import com.hiddenswitch.framework.impl.GraphQLGameBridge;
import com.hiddenswitch.framework.impl.CodecRegistration;
import com.hiddenswitch.spellsource.rpc.Spellsource;
import com.hiddenswitch.framework.graphql.*;
import com.hiddenswitch.framework.impl.ArtBrokerService;
import com.hiddenswitch.framework.impl.AuthoringMatchManager;
import com.hiddenswitch.framework.impl.S3ArtStorage;
import com.hiddenswitch.spellsource.rpc.Spellsource.ActionTypeMessage.ActionType;
import com.hiddenswitch.spellsource.rpc.Spellsource.MessageTypeMessage.MessageType;
import com.hiddenswitch.spellsource.rpc.Spellsource.CardTypeMessage.CardType;
import com.hiddenswitch.spellsource.rpc.Spellsource.RarityMessage.Rarity;
import com.sun.net.httpserver.HttpServer;
import io.vertx.core.Vertx;
import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import io.vertx.ext.web.Router;
import io.vertx.ext.web.client.WebClient;
import net.demilich.metastone.game.actions.GameAction;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.behaviour.PlayRandomBehaviour;
import net.demilich.metastone.game.cards.desc.CardDesc;
import net.demilich.metastone.game.entities.Entity;
import net.demilich.metastone.game.entities.heroes.HeroClass;
import net.demilich.metastone.game.spells.DamageSpell;
import net.demilich.metastone.game.spells.ModifyAttributeSpell;
import net.demilich.metastone.game.spells.desc.SpellArg;
import net.demilich.metastone.game.spells.desc.SpellDesc;
import net.demilich.metastone.game.targeting.EntityReference;
import net.demilich.metastone.game.targeting.TargetSelection;
import net.demilich.metastone.game.cards.Attribute;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import java.math.BigInteger;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.interfaces.RSAPrivateKey;
import java.security.interfaces.RSAPublicKey;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;

public class AuthoringWorkspaceTests {

	private static Vertx vertx;

	@BeforeAll
	static void initVertx() {
		vertx = Vertx.vertx();
	}

	@AfterAll
	static void closeVertx() throws Exception {
		AuthoringMatchManager.clearInMemoryStateForTesting();
		ArtBrokerService.clearStateForTesting();
		Environment.setS3ArtStorageForTesting(null);
		if (vertx != null) {
			vertx.close().toCompletionStage().toCompletableFuture().get(10, TimeUnit.SECONDS);
		}
	}

	// ─── 1. SeaweedFS / S3 Read-Through & SigV4 Art Tests ──────────────────────

	@Test
	void testS3ArtReadThroughSigV4AndLocalFallback() throws Exception {
		var s3Objects = new ConcurrentHashMap<String, byte[]>();
		var rejectWrites = new java.util.concurrent.atomic.AtomicBoolean();
		var failedWrites = new java.util.concurrent.atomic.AtomicInteger();
		var lastAuthHeader = new AtomicReference<String>();

		HttpServer mockS3 = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		mockS3.createContext("/", exchange -> {
			String method = exchange.getRequestMethod();
			String path = exchange.getRequestURI().getPath();
			String auth = exchange.getRequestHeaders().getFirst("Authorization");
			if (auth != null) {
				lastAuthHeader.set(auth);
			}
			if ("PUT".equals(method)) {
				byte[] body = exchange.getRequestBody().readAllBytes();
				if (rejectWrites.get()) {
					failedWrites.incrementAndGet();
					exchange.sendResponseHeaders(503, -1);
				} else {
					s3Objects.put(path, body);
					exchange.sendResponseHeaders(200, -1);
				}
			} else if ("GET".equals(method)) {
				byte[] found = s3Objects.get(path);
				if (found == null) {
					exchange.sendResponseHeaders(404, -1);
				} else {
					exchange.getResponseHeaders().add("Content-Type", "image/png");
					exchange.sendResponseHeaders(200, found.length);
					try (var os = exchange.getResponseBody()) {
						os.write(found);
					}
				}
			} else {
				exchange.sendResponseHeaders(405, -1);
			}
			exchange.close();
		});
		mockS3.start();

		var httpServer = vertx.createHttpServer();
		var router = Router.router(vertx);
		Environment.registerArtRoutes(router);
		httpServer.requestHandler(router);
		int httpPort = httpServer.listen(0).toCompletionStage().toCompletableFuture().get(5, TimeUnit.SECONDS).actualPort();

		try {
			int s3Port = mockS3.getAddress().getPort();
			var s3Config = new S3ArtStorage.Config(
					"http://127.0.0.1:" + s3Port,
					"spellsource-art",
					"us-east-1",
					"test-access-key",
					"test-secret-key-for-mock-sigv4",
					null
			);
			Environment.setS3ArtStorageForTesting(new S3ArtStorage(s3Config));

			byte[] fakePng = new byte[]{
					(byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
					0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08
			};
			String expectedHash = Hashing.sha256().hashBytes(fakePng).toString();

			String registeredHash = vertx.executeBlocking(() -> null)
					.compose(v -> Environment.registerArtDurable("draft_ember_bolt_icon", fakePng))
					.toCompletionStage().toCompletableFuture().get(5, TimeUnit.SECONDS);

			assertEquals(expectedHash, registeredHash);
			assertTrue(s3Objects.containsKey("/spellsource-art/sha256/" + expectedHash + ".png"),
					"Expected durable PUT to /spellsource-art/sha256/<hash>.png");
			assertNotNull(lastAuthHeader.get());
			assertTrue(lastAuthHeader.get().startsWith("AWS4-HMAC-SHA256 "),
					"Expected SigV4 Authorization header, got: " + lastAuthHeader.get());

			// Evict from local memory cache to force S3 read-through on GET /art/:hash.png
			Environment.evictArtFromMemoryCacheForTesting(expectedHash);

			var client = WebClient.create(vertx);
			var getResp = client.get(httpPort, "127.0.0.1", "/art/" + expectedHash + ".png")
					.send().toCompletionStage().toCompletableFuture().get(5, TimeUnit.SECONDS);
			assertEquals(200, getResp.statusCode());
			assertArrayEquals(fakePng, getResp.bodyAsBuffer().getBytes());
			assertEquals("\"" + expectedHash + "\"", getResp.getHeader("ETag"));
			assertTrue(getResp.getHeader("Cache-Control").contains("immutable"));

			// Conditional If-None-Match returns 304
			var cachedResp = client.get(httpPort, "127.0.0.1", "/art/" + expectedHash + ".png")
					.putHeader("If-None-Match", "\"" + expectedHash + "\"")
					.send().toCompletionStage().toCompletableFuture().get(5, TimeUnit.SECONDS);
			assertEquals(304, cachedResp.statusCode());

			// A failed replacement must leave the previously saved sprite available.
			rejectWrites.set(true);
			byte[] replacement = Arrays.copyOf(fakePng, fakePng.length + 1);
			String replacementHash = Hashing.sha256().hashBytes(replacement).toString();
			var revision = Environment.getArtRevision();
			assertThrows(java.util.concurrent.ExecutionException.class, () ->
					Environment.registerArtDurable("draft_ember_bolt_icon", replacement)
							.toCompletionStage().toCompletableFuture().get(5, TimeUnit.SECONDS));
			assertEquals(3, failedWrites.get());
			assertEquals(expectedHash, Environment.getArtHashByName("draft_ember_bolt_icon"));
			assertNull(Environment.getArtBytesByHash(replacementHash));
			assertEquals(revision, Environment.getArtRevision());
			rejectWrites.set(false);
			assertEquals(replacementHash, Environment.registerArtDurable("draft_ember_bolt_icon", replacement)
					.toCompletionStage().toCompletableFuture().get(5, TimeUnit.SECONDS));
			assertEquals(replacementHash, Environment.getArtHashByName("draft_ember_bolt_icon"));

			// Clean fallback when S3 is unconfigured
			Environment.setS3ArtStorageForTesting(null);
			byte[] localOnlyPng = "local-fallback-png-bytes".getBytes(StandardCharsets.UTF_8);
			String localHash = Environment.registerArt("local_only_sprite", localOnlyPng);
			assertArrayEquals(localOnlyPng, Environment.getArtBytesByHash(localHash));
		} finally {
			Environment.setS3ArtStorageForTesting(null);
			httpServer.close().toCompletionStage().toCompletableFuture().get(5, TimeUnit.SECONDS);
			mockS3.stop(0);
		}
	}

	// ─── 2. AuthoringMatchManager 3-Tier Snapshot Compatibility & Steering ────

	@Test
	void liveOpponentGetsOnlyTheSecondSeatOfTheUnpublishedGame() throws Exception {
		var owner = "invite-host";
		var user = "invite-guest";
		var project = "invite-draft";
		String cardId = "spell_only_in_this_revision";
		var spell = buildDamageSpellCard(cardId, "Unpublished spark", 1, 1);
		AuthoringMatchManager.registerRevisionForTesting(project, "revision", owner, Map.of(cardId, spell), null, true);
		var player = new AuthoringPlayerScenarioInput.Builder().setHeroClass(HeroClass.RED)
				.setMana(3).setMaxMana(3).setHandCardIds(List.of(cardId)).setDeckCardIds(List.of(cardId, cardId)).build();
		var input = new StartAuthoringMatchInput.Builder().setProjectId(project).setRevisionId("revision")
				.setMode(AuthoringMatchMode.BOT)
				.setScenario(new ScenarioInput.Builder().setPlayer0(player).setPlayer1(player).setSeed(17L).build()).build();
		var host = runOnVertx(() -> AuthoringMatchManager.startAuthoringMatch(owner, input, null));
		var id = host.getSessionId();
		assertTrue(AuthoringMatchManager.inviteOpponent(user, id).failed());
		var ticket = runOnVertx(() -> AuthoringMatchManager.inviteOpponent(owner, id));
		assertTrue(AuthoringMatchManager.joinOpponent(owner, ticket).failed());
		var guest = runOnVertx(() -> AuthoringMatchManager.joinOpponent(user, ticket));
		assertEquals(host.getGameId(), guest.getGameId());
		assertNotEquals(host.getPlayerSecret(), guest.getPlayerSecret());
		assertNull(guest.getGameState(), "do not return the host view in the join response");
		assertTrue(AuthoringMatchManager.joinOpponent("different-guest", ticket).failed());
		assertTrue(AuthoringMatchManager.connectSeat(user, host.getPlayerKey(), host.getPlayerSecret()).failed());
		assertEquals(guest.getPlayerSecret(), runOnVertx(() -> AuthoringMatchManager.joinOpponent(user,ticket)).getPlayerSecret());
		var frames = new java.util.concurrent.LinkedBlockingQueue<Spellsource.ServerToClientMessage>();
		var stream = runOnVertx(() -> {
			CodecRegistration.register(Spellsource.ClientToServerMessage.getDefaultInstance());
			CodecRegistration.register(Spellsource.ServerToClientMessage.getDefaultInstance());
			var c = vertx.eventBus().<Spellsource.ServerToClientMessage>consumer(Games.getMessagesFromServerAddress(user),
					msg -> { if (msg.body().hasActions()) frames.add(msg.body()); });
			return c.completion().map(c);
		});
		try {
			runOnVertx(() -> AuthoringMatchManager.connectSeat(user, guest.getPlayerKey(), guest.getPlayerSecret()));
			var actions = AuthoringMatchManager.getValidPlayerActions(owner, id);
			var end = actions.stream().filter(a -> a.getActionType() == ActionType.END_TURN).findFirst().orElseThrow();
			AuthoringMatchManager.performPlayerAction(owner, id, actions.indexOf(end));
			var frame = frames.poll(5,TimeUnit.SECONDS);
			assertNotNull(frame);
			assertEquals(1, frame.getLocalPlayerId());
			assertTrue(frame.getGameState().toString().contains(cardId));
			var endTurn = frame.getActions().getAllList().stream().filter(action -> action.getActionType() == ActionType.END_TURN)
					.findFirst().orElseThrow();
			runOnVertx(() -> GraphQLGameBridge.sendClientMessage(user, Spellsource.ClientToServerMessage.newBuilder()
					.setMessageType(Spellsource.MessageTypeMessage.MessageType.UPDATE_ACTION)
					.setActionIndex(endTurn.getAction()).setRepliesTo(frame.getId()).build()));
			long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
			while (AuthoringMatchManager.getValidPlayerActions(owner, id).isEmpty() && System.nanoTime() < deadline)
				Thread.sleep(10);
			assertFalse(AuthoringMatchManager.getValidPlayerActions(owner, id).isEmpty());
		} finally {
			runOnVertx(stream::unregister);
			AuthoringMatchManager.clearInMemoryStateForTesting();
		}
	}

	@Test
	void failedSimulationReleasesSeatWithoutPublishingAParkedTurn() throws Exception {
		var owner = "failed-simulation-owner";
		var project = "failed-simulation-project";
		var spell = buildDamageSpellCard("spell_failure_fixture", "Fixture", 1, 1);
		AuthoringMatchManager.registerRevisionForTesting(project, "revision", owner,
				Map.of("spell_failure_fixture", spell), null, true);
		var player = new AuthoringPlayerScenarioInput.Builder().setHeroClass(HeroClass.RED)
				.setMana(3).setMaxMana(3).setHandCardIds(List.of("spell_failure_fixture")).build();
		var input = new StartAuthoringMatchInput.Builder().setProjectId(project).setRevisionId("revision")
				.setMode(AuthoringMatchMode.BOT)
				.setScenario(new ScenarioInput.Builder().setPlayer0(player).setPlayer1(player).setSeed(17L).build()).build();
		var match = runOnVertx(() -> AuthoringMatchManager.startAuthoringMatch(owner, input, null));
		var id = match.getSessionId();
		var context = AuthoringMatchManager.inspectLiveContextForTesting(id);
		assertNotNull(context);
		var requests = new java.util.concurrent.atomic.AtomicInteger();
		var terminal = new java.util.concurrent.LinkedBlockingQueue<Spellsource.ServerToClientMessage>();
		var stream = runOnVertx(() -> {
			CodecRegistration.register(Spellsource.ServerToClientMessage.getDefaultInstance());
			var consumer = vertx.eventBus().<Spellsource.ServerToClientMessage>consumer(Games.getMessagesFromServerAddress(owner));
			consumer.handler(message -> {
				if (message.body().hasGameOver()) terminal.add(message.body());
			});
			return consumer.completion().map(consumer);
		});
		try {
			context.setBehaviour(1, new PlayRandomBehaviour() {
				@Override
				public GameAction requestAction(GameContext ctx, Player p, List<GameAction> actions) {
					requests.incrementAndGet();
					throw new IllegalStateException("test simulation failure");
				}
			});
			var actions = AuthoringMatchManager.getValidPlayerActions(owner, id);
			var end = actions.stream().filter(a -> a.getActionType() == ActionType.END_TURN).findFirst().orElseThrow();
			var failure = assertThrows(IllegalStateException.class,
					() -> AuthoringMatchManager.performPlayerAction(owner, id, actions.indexOf(end)));
			assertEquals("test simulation failure", failure.getCause().getMessage());
			assertEquals(2, requests.get(), "One original request and one after restoring the trace");
			var endFrame = terminal.poll(5, TimeUnit.SECONDS);
			assertNotNull(endFrame);
			var message = GraphQLGameBridge.toGraphQL(endFrame);
			assertEquals("server-error", message.getId());
			assertNotNull(message.getGameState());
			assertNull(message.getGameOver().getWinningPlayerId());
			assertTrue(terminal.isEmpty());
		} finally {
			runOnVertx(stream::unregister);
		}
		assertNull(runOnVertx(() -> AuthoringMatchManager.getAuthoringMatchState(owner, id, null)));
		assertNull(AuthoringMatchManager.inspectLiveContextForTesting(id));
	}

	@Test
	void scenarioSnapshotResumesAfterAlternatingTurnsWithUpdatedArt() throws Exception {
		var owner = "snapshot-owner";
		var project = "multi-turn-" + UUID.randomUUID();
		var spell = buildDamageSpellCard("spell_snapshot", "Fixture", 2, 1);
		var cards = Map.of("spell_snapshot", spell);
		AuthoringMatchManager.registerRevisionForTesting(project, "before", owner, cards, null, true);
		var player = new AuthoringPlayerScenarioInput.Builder().setHeroClass(HeroClass.RED)
				.setHp(30).setMaxHp(30).setMana(1).setMaxMana(1)
				.setDeckCardIds(java.util.Collections.nCopies(20, "spell_snapshot")).build();
		var input = new StartAuthoringMatchInput.Builder().setProjectId(project).setRevisionId("before")
				.setMode(AuthoringMatchMode.BOT)
				.setScenario(new ScenarioInput.Builder().setPlayer0(player).setPlayer1(player).setSeed(17L).build()).build();
		var match = runOnVertx(() -> AuthoringMatchManager.startAuthoringMatch(owner, input, null));
		var id = match.getSessionId();
		for (int i = 0; i < 8; i++) {
			var actions = AuthoringMatchManager.getValidPlayerActions(owner, id);
			var end = actions.stream().filter(a -> a.getActionType() == ActionType.END_TURN).findFirst().orElseThrow();
			AuthoringMatchManager.performPlayerAction(owner, id, actions.indexOf(end));
		}
		var before = AuthoringMatchManager.inspectLiveContextForTesting(id);
		assertEquals(17, before.getTurn());
		var snap = runOnVertx(() -> AuthoringMatchManager.saveAuthoringSnapshot(owner,
				new SaveAuthoringSnapshotInput.Builder().setProjectId(project).setSessionId(id).setLabel("Turn 17").build()));
		var updated = spell.clone();
		updated.setArt(Spellsource.Art.newBuilder().setSprite(Spellsource.Sprite.newBuilder().setNamed("Cat")).build());
		AuthoringMatchManager.registerRevisionForTesting(project, "after", owner, Map.of("spell_snapshot", updated), null, true);
		for (var tier : List.of(AuthoringSnapshotCompatibilityMode.PINNED, AuthoringSnapshotCompatibilityMode.FAST_FORWARD)) {
			var resumed = runOnVertx(() -> AuthoringMatchManager.startAuthoringMatch(owner,
					new StartAuthoringMatchInput.Builder().setProjectId(project).setFromSnapshotId(snap.getSnapshotId())
							.setCompatibilityMode(tier).setMode(AuthoringMatchMode.BOT).build(), null));
			assertEquals(tier, resumed.getAppliedCompatibilityTier());
			var after = AuthoringMatchManager.inspectLiveContextForTesting(resumed.getSessionId());
			assertEquals(17, after.getTurn());
			assertEquals(before.getActivePlayerId(), after.getActivePlayerId());
			assertEquals(before.getTrace().getActions(), after.getTrace().getActions());
			assertEquals(before.getPlayer1().getHero().getHp(), after.getPlayer1().getHero().getHp());
			assertEquals(before.getPlayer1().getHand().size(), after.getPlayer1().getHand().size());
			if (tier == AuthoringSnapshotCompatibilityMode.FAST_FORWARD) {
				assertEquals("Cat", after.getCardCatalogue().getCardById("spell_snapshot").getDesc().getArt().getSprite().getNamed());
			}
		}
	}

	@Test
	void testAuthoringMatchSteeringRogueEncounterAndThreeTierSnapshotCompatibility() throws Exception {
		AuthoringMatchManager.clearInMemoryStateForTesting();
		String userA = "author-user-a";
		String projectId = "proj-3tier-" + UUID.randomUUID();

		// Revision R1: spell_ember_bolt_draft costs 2 mana and deals 3 damage
		CardDesc boltR1 = buildDamageSpellCard("spell_ember_bolt_draft", "Ember Bolt", 2, 3);
		AuthoringMatchManager.registerRevisionForTesting(
				projectId, "rev-1", userA, Map.of("spell_ember_bolt_draft", boltR1), null, true);

		var p0Scenario = new AuthoringPlayerScenarioInput.Builder()
				.setHeroClass(HeroClass.RED)
				.setHp(30)
				.setMaxHp(30)
				.setMana(2)
				.setMaxMana(2)
				.setHandCardIds(List.of("spell_ember_bolt_draft"))
				.build();
		var p1Scenario = new AuthoringPlayerScenarioInput.Builder()
				.setHeroClass(HeroClass.BLUE)
				.setHp(30)
				.setMaxHp(30)
				.setMana(1)
				.setMaxMana(1)
				.build();

		var startInput = new StartAuthoringMatchInput.Builder()
				.setProjectId(projectId)
				.setRevisionId("rev-1")
				.setMode(AuthoringMatchMode.HOTSEAT_STEERED)
				.setScenario(new ScenarioInput.Builder()
						.setPlayer0(p0Scenario)
						.setPlayer1(p1Scenario)
						.setSeed(12345L)
						.build())
				.build();

		AuthoringMatchConnection matchR1 = runOnVertx(() ->
				AuthoringMatchManager.startAuthoringMatch(userA, startInput, null));
		assertNotNull(matchR1.getSessionId());
		assertEquals("rev-1", matchR1.getActiveRevisionId());

		// Play spell_ember_bolt_draft onto opponent hero (30 -> 27 HP) BEFORE any mid-game steering so trace is pure!
		int boltActionIdx = findPlayCardOnEnemyHeroActionIndex(userA, matchR1.getSessionId(), "spell_ember_bolt_draft");
		assertTrue(boltActionIdx >= 0, "Expected playable spell_ember_bolt_draft action targeting enemy hero");
		AuthoringMatchManager.performPlayerAction(userA, matchR1.getSessionId(), boltActionIdx);

		var liveCtxAfterBolt = AuthoringMatchManager.inspectLiveContextForTesting(matchR1.getSessionId());
		assertNotNull(liveCtxAfterBolt);
		assertEquals(27, liveCtxAfterBolt.getPlayer2().getHero().getHp(), "R1 Ember Bolt should deal 3 damage (30 -> 27)");

		var history = runOnVertx(() -> AuthoringMatchManager.getAuthoringMatchState(userA, matchR1.getSessionId(), null))
				.getGameState().getPowerHistory();
		assertTrue(history.stream().anyMatch(event -> event.getPerformedGameAction() != null
				&& event.getSource() != null && "spell_ember_bolt_draft".equals(event.getSource().getCardId())),
				"Power history must identify the card actually cast");

		// Save Snapshot S1 at rev-1
		AuthoringGameSnapshotPayload snap1 = runOnVertx(() ->
				AuthoringMatchManager.saveAuthoringSnapshot(userA, new SaveAuthoringSnapshotInput.Builder()
						.setProjectId(projectId)
						.setSessionId(matchR1.getSessionId())
						.setLabel("After R1 Ember Bolt")
						.build()));
		assertNotNull(snap1.getSnapshotId());
		assertFalse(((Map<?, ?>) snap1.getTraceJson()).isEmpty());
		assertFalse(((Map<?, ?>) snap1.getGameStateJson()).isEmpty());
		assertFalse(((Map<?, ?>) snap1.getCardsManifestJson()).isEmpty());

		// Also verify live steering commands on the active session (SET_PLAYER_RESOURCES, DRAW_OR_INJECT_CARD, SET_OPPONENT_MODE)
		var steerRes1 = runOnVertx(() -> AuthoringMatchManager.steerAuthoringMatch(userA,
				new SteerAuthoringMatchInput.Builder()
						.setSessionId(matchR1.getSessionId())
						.setCommand(AuthoringSteerCommandType.SET_PLAYER_RESOURCES)
						.setPlayerIndex(0)
						.setMana(8)
						.setMaxMana(8)
						.setArmor(5)
						.build()));
		assertTrue(steerRes1.getApplied());
		assertEquals(5, liveCtxAfterBolt.getPlayer1().getHero().getArmor());
		assertEquals(8, liveCtxAfterBolt.getPlayer1().getMana());

		var steerRes2 = runOnVertx(() -> AuthoringMatchManager.steerAuthoringMatch(userA,
				new SteerAuthoringMatchInput.Builder()
						.setSessionId(matchR1.getSessionId())
						.setCommand(AuthoringSteerCommandType.DRAW_OR_INJECT_CARD)
						.setPlayerIndex(0)
						.setCardId("spell_ember_bolt_draft")
						.setZone(AuthoringSteerZone.HAND)
						.build()));
		assertTrue(steerRes2.getApplied());

		var steerBattlefield = runOnVertx(() -> AuthoringMatchManager.steerAuthoringMatch(userA,
				new SteerAuthoringMatchInput.Builder()
						.setSessionId(matchR1.getSessionId())
						.setCommand(AuthoringSteerCommandType.DRAW_OR_INJECT_CARD)
						.setPlayerIndex(0)
						.setCardId("minion_alien_invader")
						.setZone(AuthoringSteerZone.BATTLEFIELD)
						.build()));
		assertTrue(steerBattlefield.getApplied());
		var summonedMinion = liveCtxAfterBolt.getPlayer1().getMinions().stream()
				.filter(m -> "minion_alien_invader".equals(m.getSourceCard().getCardId()))
				.findFirst()
				.orElseThrow();

		var steerDamage = runOnVertx(() -> AuthoringMatchManager.steerAuthoringMatch(userA,
				new SteerAuthoringMatchInput.Builder()
						.setCommand(AuthoringSteerCommandType.REMOVE_OR_DAMAGE_ENTITY)
						.setTargetEntityId(summonedMinion.getId())
						.setDamage(1)
						.setDestroy(false)
						.build()));
		assertTrue(steerDamage.getApplied(), "Token-only owner session lookup + damage entity must succeed");
		assertEquals(3, summonedMinion.getHp());

		var steerDestroy = runOnVertx(() -> AuthoringMatchManager.steerAuthoringMatch(userA,
				new SteerAuthoringMatchInput.Builder()
						.setCommand(AuthoringSteerCommandType.REMOVE_OR_DAMAGE_ENTITY)
						.setTargetEntityId(summonedMinion.getId())
						.setDestroy(true)
						.build()));
		assertTrue(steerDestroy.getApplied());

		var steerGraveyard = runOnVertx(() -> AuthoringMatchManager.steerAuthoringMatch(userA,
				new SteerAuthoringMatchInput.Builder()
						.setCommand(AuthoringSteerCommandType.DRAW_OR_INJECT_CARD)
						.setPlayerIndex(0)
						.setCardId("spell_ember_bolt_draft")
						.setZone(AuthoringSteerZone.GRAVEYARD)
						.build()));
		assertTrue(steerGraveyard.getApplied());

		var steerRes3 = runOnVertx(() -> AuthoringMatchManager.steerAuthoringMatch(userA,
				new SteerAuthoringMatchInput.Builder()
						.setSessionId(matchR1.getSessionId())
						.setCommand(AuthoringSteerCommandType.SET_OPPONENT_MODE)
						.setOpponentMode(AuthoringOpponentMode.PAUSE_ON_TURN)
						.build()));
		assertEquals(AuthoringOpponentMode.PAUSE_ON_TURN, steerRes3.getOpponentMode());

		// ── Tier 1 (PINNED) & Tier 2 (FAST_FORWARD): Revision R2 changes damage from 3 -> 8 (cost still 2) ──
		CardDesc boltR2 = buildDamageSpellCard("spell_ember_bolt_draft", "Ember Bolt", 2, 8);
		AuthoringMatchManager.registerRevisionForTesting(
				projectId, "rev-2", userA, Map.of("spell_ember_bolt_draft", boltR2), null, true);

		// Reopen S1 in PINNED mode -> replays against frozen R1 manifest (opponent HP == 27)
		AuthoringMatchConnection pinnedConn = runOnVertx(() ->
				AuthoringMatchManager.startAuthoringMatch(userA, new StartAuthoringMatchInput.Builder()
						.setProjectId(projectId)
						.setFromSnapshotId(snap1.getSnapshotId())
						.setCompatibilityMode(AuthoringSnapshotCompatibilityMode.PINNED)
						.build(), null));
		assertEquals(AuthoringSnapshotCompatibilityMode.PINNED, pinnedConn.getAppliedCompatibilityTier());
		var restoredHistory = runOnVertx(() -> AuthoringMatchManager.getAuthoringMatchState(userA, pinnedConn.getSessionId(), null))
				.getGameState().getPowerHistory();
		assertEquals(history.stream().map(GameEvent::getId).toList(), restoredHistory.stream().map(GameEvent::getId).toList());
		var pinnedCtx = AuthoringMatchManager.inspectLiveContextForTesting(pinnedConn.getSessionId());
		assertNotNull(pinnedCtx);
		assertEquals(27, pinnedCtx.getPlayer2().getHero().getHp(), "PINNED tier must preserve frozen R1 3-damage replay");

		// Reopen S1 in FAST_FORWARD mode against HEAD (rev-2) -> replays trace with 8 damage (opponent HP == 22) + behavioral diff!
		AuthoringMatchConnection ffConn = runOnVertx(() ->
				AuthoringMatchManager.startAuthoringMatch(userA, new StartAuthoringMatchInput.Builder()
						.setProjectId(projectId)
						.setFromSnapshotId(snap1.getSnapshotId())
						.setCompatibilityMode(AuthoringSnapshotCompatibilityMode.FAST_FORWARD)
						.build(), null));
		assertEquals(AuthoringSnapshotCompatibilityMode.FAST_FORWARD, ffConn.getAppliedCompatibilityTier());
		var ffCtx = AuthoringMatchManager.inspectLiveContextForTesting(ffConn.getSessionId());
		assertNotNull(ffCtx);
		assertEquals(22, ffCtx.getPlayer2().getHero().getHp(), "FAST_FORWARD tier must replay R2 8-damage logic (30 -> 22)");
		assertNotNull(ffConn.getBehavioralDiffSummary());
		assertTrue(ffConn.getBehavioralDiffSummary().contains("-5"),
				"Expected behavioral diff summary to report -5 HP change, got: " + ffConn.getBehavioralDiffSummary());

		// ── Tier 3 (TRANSPLANT): Revision R3 raises cost from 2 -> 6 (invalidating historical 2-mana play in trace!) ──
		CardDesc boltR3 = buildDamageSpellCard("spell_ember_bolt_draft", "Ember Bolt", 6, 9);
		AuthoringMatchManager.registerRevisionForTesting(
				projectId, "rev-3", userA, Map.of("spell_ember_bolt_draft", boltR3), null, true);

		AuthoringMatchConnection transplantConn = runOnVertx(() ->
				AuthoringMatchManager.startAuthoringMatch(userA, new StartAuthoringMatchInput.Builder()
						.setProjectId(projectId)
						.setFromSnapshotId(snap1.getSnapshotId())
						.setCompatibilityMode(AuthoringSnapshotCompatibilityMode.FAST_FORWARD)
						.build(), null));
		assertEquals(AuthoringSnapshotCompatibilityMode.TRANSPLANT, transplantConn.getAppliedCompatibilityTier(),
				"When R3 cost change invalidates historical trace play action, FAST_FORWARD must fall back to TRANSPLANT");
		var tpCtx = AuthoringMatchManager.inspectLiveContextForTesting(transplantConn.getSessionId());
		assertNotNull(tpCtx);
		assertEquals(27, tpCtx.getPlayer2().getHero().getHp(),
				"TRANSPLANT hydrates the saved mid-game board state (HP 27)");
		assertEquals(6, tpCtx.getCardCatalogue().getCardById("spell_ember_bolt_draft").getBaseManaCost(),
				"TRANSPLANT overlays HEAD (R3) CardDesc onto the hydrated GameContext");

		// Inject R3 Ember Bolt into hand, set mana to 6, play it on enemy hero -> deals R3's 9 damage (27 -> 18)!
		runOnVertx(() -> AuthoringMatchManager.steerAuthoringMatch(userA,
				new SteerAuthoringMatchInput.Builder()
						.setSessionId(transplantConn.getSessionId())
						.setCommand(AuthoringSteerCommandType.DRAW_OR_INJECT_CARD)
						.setPlayerIndex(0)
						.setCardId("spell_ember_bolt_draft")
						.setZone(AuthoringSteerZone.HAND)
						.build()));
		runOnVertx(() -> AuthoringMatchManager.steerAuthoringMatch(userA,
				new SteerAuthoringMatchInput.Builder()
						.setSessionId(transplantConn.getSessionId())
						.setCommand(AuthoringSteerCommandType.SET_PLAYER_RESOURCES)
						.setPlayerIndex(0)
						.setMana(6)
						.setMaxMana(6)
						.build()));
		int r3PlayIdx = findPlayCardOnEnemyHeroActionIndex(userA, transplantConn.getSessionId(), "spell_ember_bolt_draft");
		assertTrue(r3PlayIdx >= 0, "Expected R3 Ember Bolt to be playable at 6 mana on transplanted context");
		AuthoringMatchManager.performPlayerAction(userA, transplantConn.getSessionId(), r3PlayIdx);
		assertEquals(18, tpCtx.getPlayer2().getHero().getHp(), "Playing R3 Ember Bolt on transplanted state must deal 9 damage (27 -> 18)");

		// ── Rogue Encounter Setup Verification (scaling onInitialized enchantment) ──
		var bossScalingEnchantment = new CardDesc();
		bossScalingEnchantment.setId("enchantment_boss_rage_draft");
		bossScalingEnchantment.setName("Boss Rage Scaling");
		bossScalingEnchantment.setType(CardType.ENCHANTMENT);
		bossScalingEnchantment.setHeroClass(HeroClass.ANY);
		bossScalingEnchantment.setRarity(Rarity.FREE);
		bossScalingEnchantment.setSet("CUSTOM");
		bossScalingEnchantment.setCollectible(false);
		var armorBuff = new SpellDesc(ModifyAttributeSpell.class);
		armorBuff.put(SpellArg.TARGET, EntityReference.FRIENDLY_HERO);
		armorBuff.put(SpellArg.ATTRIBUTE, Attribute.ARMOR);
		armorBuff.put(SpellArg.VALUE, 12);
		bossScalingEnchantment.setOnInitialized(armorBuff);

		AuthoringMatchManager.registerRevisionForTesting(
				projectId, "rev-rogue", userA,
				Map.of("enchantment_boss_rage_draft", bossScalingEnchantment), null, true);

		AuthoringMatchConnection rogueConn = runOnVertx(() ->
				AuthoringMatchManager.startAuthoringMatch(userA, new StartAuthoringMatchInput.Builder()
						.setProjectId(projectId)
						.setRevisionId("rev-rogue")
						.setMode(AuthoringMatchMode.ROGUE_ENCOUNTER)
						.setRogueEncounter(new AuthoringRogueEncounterInput.Builder()
								.setBossHeroClass(HeroClass.RED)
								.setScalingEnchantmentCardId("enchantment_boss_rage_draft")
								.setPlayerHeroClass(HeroClass.BLUE)
								.setSeed(777L)
								.build())
						.build(), null));
		var rogueCtx = AuthoringMatchManager.inspectLiveContextForTesting(rogueConn.getSessionId());
		assertNotNull(rogueCtx);
		assertEquals(12, rogueCtx.getPlayer2().getHero().getArmor(),
				"Rogue boss scaling enchantment onInitialized must execute at encounter start");
	}

	// ─── 3. ArtBrokerService Redis Stream XADD, Badges & Guard Tests ──────────

	@Test
	void testArtPromptSubmissionVariationBadgesAndModelGuard() throws Exception {
		ArtBrokerService.clearStateForTesting();
		AuthoringMatchManager.clearInMemoryStateForTesting();

		String userA = "artist-user-a";
		String projectId = "proj-art-" + UUID.randomUUID();
		AuthoringMatchManager.registerRevisionForTesting(projectId, "rev-1", userA, Map.of(), null, true);

		var pushedJobs = new CopyOnWriteArrayList<io.vertx.core.json.JsonObject>();
		ArtBrokerService.setPromptTransportForTesting(payload -> {
			pushedJobs.add(payload);
			return "1700000000000-" + pushedJobs.size();
		});

		var liveUpdates = new CopyOnWriteArrayList<AuthoringArtJobPayload>();
		var subRef = new AtomicReference<org.reactivestreams.Subscription>();
		runOnVertx(() -> {
			var p = ArtBrokerService.artJobUpdatedPublisher(userA, projectId);
			p.subscribe(new org.reactivestreams.Subscriber<>() {
				@Override
				public void onSubscribe(org.reactivestreams.Subscription s) {
					subRef.set(s);
					s.request(Long.MAX_VALUE);
				}

				@Override
				public void onNext(AuthoringArtJobPayload item) {
					liveUpdates.add(item);
				}

				@Override
				public void onError(Throwable t) {
				}

				@Override
				public void onComplete() {
				}
			});
			return io.vertx.core.Future.succeededFuture(true);
		});

		try {
			var batch1 = runOnVertx(() -> ArtBrokerService.requestArtGeneration(userA,
					new RequestAuthoringArtInput.Builder()
							.setProjectId(projectId)
							.setThreadId("thread-1")
							.setCardKey("minion_cinder_imp")
							.setPrompt("This is an RGBA image with transparency. Spellsource pixel art imp. The image has alpha channel and the background is transparent.")
							.setModelUri("models:/flux3-pixel/56")
							.setBatchSize(4)
							.setArtWidth(32)
							.setReferenceArtHash("a".repeat(64))
							.setStyleSheetArtHash("b".repeat(64))
							.setArtHeight(48)
							.setScale(16)
							.setIdempotencyKey("idem-key-1")
							.build()));

			assertEquals(List.of("A1", "A2", "A3", "A4"), batch1.getVariationBadges());
			assertEquals(AuthoringArtJobStatus.QUEUED, batch1.getStatus());
			assertEquals(1, pushedJobs.size());
			var request = pushedJobs.get(0);
			assertEquals(512, request.getInteger("width"));
			assertEquals(768, request.getInteger("height"));
			assertEquals(List.of("sha256/" + "a".repeat(64) + ".png", "sha256/" + "b".repeat(64) + ".png"),
					request.getJsonArray("styleSheetS3Keys").getList());

			// Idempotent retry returns same job without duplicate submission
			var batch1Retry = runOnVertx(() -> ArtBrokerService.requestArtGeneration(userA,
					new RequestAuthoringArtInput.Builder()
							.setProjectId(projectId)
							.setThreadId("thread-1")
							.setPrompt("duplicate request")
							.setIdempotencyKey("idem-key-1")
							.build()));
			assertEquals(batch1.getJobId(), batch1Retry.getJobId());
			assertEquals(1, pushedJobs.size());

			// Second batch on same thread advances badges to B1..B4
			var batch2 = runOnVertx(() -> ArtBrokerService.requestArtGeneration(userA,
					new RequestAuthoringArtInput.Builder()
							.setProjectId(projectId)
							.setThreadId("thread-1")
							.setPrompt("second variation batch")
							.setModelUri("models:/flux3-pixel/56")
							.setBatchSize(4)
							.setArtWidth(64)
							.setArtHeight(64)
							.setScale(8)
							.build()));
			assertEquals(List.of("B1", "B2", "B3", "B4"), batch2.getVariationBadges());
			assertEquals(2, pushedJobs.size());

			// Simulate GPU worker completion event -> updates job state & emits on artJobUpdated subscription
			String fakeArtHash = "a".repeat(64);
			runOnVertx(() -> {
				ArtBrokerService.publishArtEventLocal(new AuthoringArtJobPayload.Builder()
						.setJobId(batch1.getJobId())
						.setStreamEntryId(batch1.getStreamEntryId())
						.setProjectId(projectId)
						.setThreadId("thread-1")
						.setCardKey("minion_cinder_imp")
						.setStatus(AuthoringArtJobStatus.COMPLETED)
						.setModelUri(batch1.getModelUri())
						.setBatchSize(batch1.getBatchSize())
						.setVariationBadges(batch1.getVariationBadges())
						.setArtHashes(List.of(fakeArtHash))
						.build());
				return io.vertx.core.Future.succeededFuture(true);
			});

			for (int wait = 0; wait < 20 && liveUpdates.stream().noneMatch(u -> u.getStatus() == AuthoringArtJobStatus.COMPLETED); wait++) {
				Thread.sleep(25);
			}
			var updated = ArtBrokerService.getJob(batch1.getJobId());
			assertNotNull(updated);
			assertEquals(AuthoringArtJobStatus.COMPLETED, updated.getStatus());
			assertEquals(List.of(fakeArtHash), updated.getArtHashes());
			assertTrue(liveUpdates.stream().anyMatch(u -> u.getStatus() == AuthoringArtJobStatus.COMPLETED));

			// Disabled models (minimax_h3 / hunyuan_image3) must be rejected immediately
			ExecutionErrorGuard.expectFailure(() -> runOnVertx(() -> ArtBrokerService.requestArtGeneration(userA,
					new RequestAuthoringArtInput.Builder()
							.setProjectId(projectId)
							.setPrompt("blocked model test")
							.setModelUri("models:/minimax_h3/1")
							.build())), "minimax_h3");
		} finally {
			if (subRef.get() != null) {
				subRef.get().cancel();
			}
			ArtBrokerService.clearStateForTesting();
		}
	}

	// ─── 4. Flyway V19 + PostgreSQL 18.6 Zero-Trust RS256 JWT & FORCE RLS ─────

	@Test
	void testFlywayV19ZeroTrustJwtAndForceRowLevelSecurityIsolationInPostgres18() throws Exception {
		try (PostgresContainer pg = new PostgresContainer("admin", "password", "spellsource")) {
			pg.start();
			String jdbcUrl = "jdbc:postgresql://" + pg.getHost() + ":" + pg.getMappedPort(PostgresContainer.POSTGRESQL_PORT) + "/spellsource";

			// Bootstrap minimal Keycloak tables referenced by V4..V19 + R__Admin.sql
			try (Connection conn = DriverManager.getConnection(jdbcUrl, "admin", "password");
			     Statement st = conn.createStatement()) {
				st.execute("""
						CREATE SCHEMA IF NOT EXISTS keycloak;
						CREATE TABLE IF NOT EXISTS keycloak.realm (
						  id varchar(36) PRIMARY KEY,
						  name varchar(255)
						);
						CREATE TABLE IF NOT EXISTS keycloak.user_entity (
						  id varchar(36) PRIMARY KEY,
						  username varchar(255),
						  realm_id varchar(36),
						  email varchar(255)
						);
						CREATE TABLE IF NOT EXISTS keycloak.user_attribute (
						  name varchar(255),
						  value text,
						  user_id varchar(36) REFERENCES keycloak.user_entity(id) ON DELETE CASCADE,
						  id varchar(36) PRIMARY KEY
						);
						CREATE TABLE IF NOT EXISTS keycloak.federated_identity (
						  realm_id varchar(36),
						  user_id varchar(36),
						  identity_provider varchar(255),
						  federated_user_id varchar(255)
						);
						INSERT INTO keycloak.realm (id, name) VALUES ('hiddenswitch', 'hiddenswitch') ON CONFLICT DO NOTHING;
						INSERT INTO keycloak.user_entity (id, username, realm_id, email) VALUES
						  ('user-a-uuid-0001', 'alice', 'hiddenswitch', 'alice@example.com'),
						  ('user-b-uuid-0002', 'bob', 'hiddenswitch', 'bob@example.com'),
						  ('guest-v-uuid-0009', 'guest_1798672192421', 'hiddenswitch', '')
						ON CONFLICT DO NOTHING;
						""");
			}

			// Execute ALL SQL Flyway migrations (V2..V19 + R__Admin.sql + R__Postgraphile_Omit.sql)
			var flyway = Flyway.configure()
					.group(true)
					.mixed(true)
					.schemas("hiddenswitch")
					.locations("classpath:db/migration")
					.dataSource(jdbcUrl, "admin", "password")
					.load();
			var migrateRes = flyway.migrate();
			assertTrue(migrateRes.migrationsExecuted > 0, "Expected Flyway SQL migrations including V19 to execute");

			try (var conn = DriverManager.getConnection(jdbcUrl, "admin", "password"); var st = conn.createStatement()) {
				conn.setAutoCommit(false);
				st.execute("""
						insert into spellsource.cards(id, created_by, card_script, is_published)
						values ('history_a','user-a-uuid-0001','{"baseManaCost":2}',true),
						       ('history_b','user-a-uuid-0001','{"baseManaCost":3}',true)
						""");
				conn.commit();
				try (var rs = st.executeQuery("select version from spellsource.content_clock")) {
					assertTrue(rs.next());
					assertEquals(2, rs.getInt(1));
				}
				st.execute("delete from spellsource.published_cards where id='history_a'");
				st.execute("set constraints all immediate");
				conn.rollback();
				st.execute("delete from spellsource.published_cards where id='history_b'");
				conn.commit();
				try (var rs = st.executeQuery("""
						select (select count(*) from spellsource.published_cards_at(2) where card_id like 'history_%'),
						       (select count(*) from spellsource.published_cards_at(3) where card_id like 'history_%'),
						       version from spellsource.content_clock
						""")) {
					assertTrue(rs.next());
					assertEquals(2, rs.getInt(1));
					assertEquals(1, rs.getInt(2));
					assertEquals(3, rs.getInt(3));
				}
			}

			// Both publishers have finished their edits before either transaction commits.
			try (var first = DriverManager.getConnection(jdbcUrl, "admin", "password");
			     var second = DriverManager.getConnection(jdbcUrl, "admin", "password");
			     var a = first.createStatement(); var b = second.createStatement()) {
				first.setAutoCommit(false);
				second.setAutoCommit(false);
				a.execute("insert into spellsource.cards(id,created_by,card_script,is_published) values ('concurrent_a','user-a-uuid-0001','{}',true)");
				b.execute("insert into spellsource.cards(id,created_by,card_script,is_published) values ('concurrent_b','user-b-uuid-0002','{}',true)");
				var otherCommit = new java.util.concurrent.FutureTask<Void>(() -> { second.commit(); return null; });
				new Thread(otherCommit, "second-publisher").start();
				first.commit();
				otherCommit.get(10, TimeUnit.SECONDS);
				try (var versions = a.executeQuery("""
						select version, (select count(*) from spellsource.published_cards_at(h.version)
						    where card_id in ('concurrent_a','concurrent_b'))
						from spellsource.published_card_history h
						where card_id in ('concurrent_a','concurrent_b') order by version
						""")) {
					for (int count = 1; count <= 2; count++) {
						assertTrue(versions.next());
						assertEquals(3 + count, versions.getInt(1));
						assertEquals(count, versions.getInt(2));
					}
					assertFalse(versions.next());
				}
			}

			try (var conn = DriverManager.getConnection(jdbcUrl, "admin", "password");
			     var install = conn.prepareStatement("select spellsource.install_packaged_catalogue(?::jsonb)::text");
			     var st = conn.createStatement()) {
				conn.setAutoCommit(false);
				install.setString(1, "{\"cards\":[{\"id\":\"old\"}]}");
				try (var rs = install.executeQuery()) { assertTrue(rs.next()); assertEquals("1", rs.getString(1)); }
				st.executeUpdate("update spellsource.content_clock set version=18446744073709551616");
				install.setString(1, "{\"cards\":[{\"id\":\"new\"}]}");
				for (int repeat = 0; repeat < 2; repeat++) {
					try (var rs = install.executeQuery()) {
						assertTrue(rs.next());
						assertEquals("18446744073709551617", rs.getString(1));
					}
				}
				try (var rs = st.executeQuery("""
						select catalogue #>> '{cards,0,id}' from spellsource.packaged_catalogues
						join spellsource.packaged_catalogue_versions using (digest)
						where version <= 18446744073709551616 order by version desc limit 1
						""")) {
					assertTrue(rs.next());
					assertEquals("old", rs.getString(1));
				}
				conn.rollback();
			}

			// Verify all 11 authoring_* tables have BOTH relrowsecurity AND relforcerowsecurity enabled!
			try (Connection conn = DriverManager.getConnection(jdbcUrl, "admin", "password");
			     PreparedStatement ps = conn.prepareStatement("""
			             SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
			             FROM pg_class c
			             JOIN pg_namespace n ON n.oid = c.relnamespace
			             WHERE n.nspname = 'spellsource' AND c.relname LIKE 'authoring_%' AND c.relkind = 'r'
			             ORDER BY c.relname
			             """);
			     ResultSet rs = ps.executeQuery()) {
				int tableCount = 0;
				while (rs.next()) {
					tableCount++;
					String tbl = rs.getString(1);
					assertTrue(rs.getBoolean(2), "ENABLE ROW LEVEL SECURITY missing on " + tbl);
					assertTrue(rs.getBoolean(3), "FORCE ROW LEVEL SECURITY missing on " + tbl);
				}
				assertEquals(17, tableCount, "Expected all authoring tables including playable content, optional catalogue releases/formats, and V54 sharing tables");
			}

			// Generate real 2048-bit RSA keypair and sync JWKS into auth.jwt_key
			KeyPairGenerator kpg = KeyPairGenerator.getInstance("RSA");
			kpg.initialize(2048);
			KeyPair kp = kpg.generateKeyPair();
			RSAPublicKey pub = (RSAPublicKey) kp.getPublic();
			RSAPrivateKey priv = (RSAPrivateKey) kp.getPrivate();

			String issuer = "https://auth.spellsource.test/realms/hiddenswitch";
			String kid = "test-rs256-kid-1";
			var jwksJson = new JsonObject()
					.put("keys", new JsonArray().add(new JsonObject()
							.put("kid", kid)
							.put("kty", "RSA")
							.put("alg", "RS256")
							.put("use", "sig")
							.put("n", base64UrlUnsigned(pub.getModulus()))
							.put("e", base64UrlUnsigned(pub.getPublicExponent()))));

			var keys = jwksJson.getJsonArray("keys");
			for (int i = 2; i <= 17; i++) {
				keys.add(keys.getJsonObject(0).copy().put("kid", "test-rs256-kid-" + i));
			}

			try (Connection conn = DriverManager.getConnection(jdbcUrl, "admin", "password");
			     PreparedStatement ps = conn.prepareStatement("SELECT auth.sync_keycloak_jwks(?::jsonb, ?)")) {
				ps.setString(1, jwksJson.encode());
				ps.setString(2, issuer);
				try (ResultSet rs = ps.executeQuery()) {
					assertTrue(rs.next());
					assertEquals(keys.size(), rs.getInt(1));
				}
			}

			long nowSec = Instant.now().getEpochSecond();
			String tokenA = mintRs256Jwt(priv, kid, issuer, "user-a-uuid-0001", nowSec - 10, nowSec + 3600);
			String tokenB = mintRs256Jwt(priv, kid, issuer, "user-b-uuid-0002", nowSec - 10, nowSec + 3600);
			String tokenGuest = mintRs256Jwt(priv, kid, issuer, "guest-v-uuid-0009", nowSec - 10, nowSec + 3600);
			verifyDeckMembershipVisibility(jdbcUrl, tokenA, tokenB);
			String expiredTokenA = mintRs256Jwt(priv, kid, issuer, "user-a-uuid-0001", nowSec - 7200, nowSec - 60);
			String tamperedTokenA = tokenA.substring(0, tokenA.length() - 6) + "XXXXXX";

			// 1. Verify fail-closed zero trust under NOBYPASSRLS role spellsource_authoring_app:
			//    - user.id GUC WITHOUT spellsource.jwt MUST yield auth.subject() == NULL!
			//    - tampered signature and expired JWT MUST yield auth.subject() == NULL!
			try (Connection conn = DriverManager.getConnection(jdbcUrl, "admin", "password")) {
				conn.setAutoCommit(false);
				assertNull(evalSubjectAsAuthoringApp(conn, "", "user-a-uuid-0001"),
						"spellsource_authoring_app must NEVER trust unverified user.id GUC without RS256 spellsource.jwt");
				assertNull(evalSubjectAsAuthoringApp(conn, tamperedTokenA, "user-a-uuid-0001"),
						"Tampered RS256 signature must fail closed");
				assertNull(evalSubjectAsAuthoringApp(conn, expiredTokenA, "user-a-uuid-0001"),
						"Expired RS256 JWT must fail closed");
				assertEquals("user-a-uuid-0001", evalSubjectAsAuthoringApp(conn, tokenA, ""),
						"Valid RS256 JWT must verify in-DB via auth.verify_jwt and return sub");
			}

			// 2. As User A (under SET LOCAL ROLE spellsource_authoring_app + verified tokenA):
			//    Create project, verify non-recursive OWNER membership trigger, commit 3-way auto-merged & conflicting patches,
			//    run bulk recode apply + bit-exact revert, and stream chat chunks.
			UUID threadId = UUID.randomUUID();
			UUID projectAId;
			UUID rev1Id;
			UUID rev2Id;
			try (Connection conn = DriverManager.getConnection(jdbcUrl, "admin", "password")) {
				conn.setAutoCommit(false);
				enterAuthoringAppTx(conn, tokenA);

				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT id, head_revision_id FROM spellsource.create_authoring_project('Ember Expansion', 'HERO_CLASS_OR_SET', 'ember-exp')")) {
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						projectAId = (UUID) rs.getObject(1);
						rev1Id = (UUID) rs.getObject(2);
					}
				}
				assertNotNull(projectAId);
				assertNotNull(rev1Id);

				// A PNG can appear in multiple project galleries. Repeated assignments preserve its first metadata.
				var artHash = "a".repeat(64);
				var art = new JsonObject().put("sha256", artHash).put("width", 48).put("height", 32)
						.put("scale", 8).put("modelUri", "test-model");
				var isolatedGallery = conn.setSavepoint();
				try (var second = conn.createStatement();
				     var secondProject = second.executeQuery("SELECT id FROM spellsource.create_authoring_project('Gallery', 'HERO_CLASS_OR_SET', 'gallery')");
				     var register = conn.prepareStatement("SELECT art_w, art_h, scale, project_id FROM spellsource.register_project_art_asset(?, ?::jsonb)")) {
					assertTrue(secondProject.next());
					var firstRegistration = true;
					for (var id : List.of(projectAId, projectAId, secondProject.getObject(1, UUID.class))) {
						register.setObject(1, id);
						register.setString(2, art.copy().put("width", id.equals(projectAId) && !firstRegistration ? 24 : 48).encode());
						firstRegistration = false;
						try (var asset = register.executeQuery()) {
							assertTrue(asset.next());
							assertEquals(48, asset.getInt(1));
							assertEquals(32, asset.getInt(2));
							assertEquals(8, asset.getInt(3));
							assertEquals(id, asset.getObject(4, UUID.class));
						}
					}
				}
				conn.rollback(isolatedGallery);

				// Exercise the same operations as the offline client through the actual commit transaction.
				var beforePatches = conn.setSavepoint();
				try (var stream = getClass().getResourceAsStream("/workshop-patch.json");
				     var commit = conn.prepareStatement("""
						 SELECT new_revision_id, auto_merged FROM spellsource.commit_project_patch(
						   ?, ?, ?::jsonb, NULL, NULL, 'shared patch fixture', ?)
						 """);
				     var read = conn.prepareStatement("""
						 SELECT jsonb_build_object('cardsMap', cards_map, 'testsMap', tests_map,
						    'encounterSpec', encounter_spec) FROM spellsource.authoring_revisions WHERE id=?
						 """)) {
					assertNotNull(stream);
					var fixture = new JsonObject(new String(stream.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8));
					commit.setObject(1, projectAId);
					UUID head = rev1Id, seed = null;
					for (String step : List.of("seed", "edits", "concurrent", "restore")) {
						boolean concurrent = step.equals("concurrent");
						commit.setObject(2, concurrent ? seed : head);
						commit.setString(3, fixture.getJsonArray(step).encode());
						commit.setString(4, step.equals("restore") ? "REVERT" : "USER_EDIT");
						try (var rows = commit.executeQuery()) {
							assertTrue(rows.next());
							assertEquals(concurrent, rows.getBoolean(2));
							head = rows.getObject(1, UUID.class);
							assertNotNull(head);
						}
						if (step.equals("seed")) seed = head;
						if (concurrent || step.equals("restore")) {
							read.setObject(1, head);
							try (var rows = read.executeQuery()) {
								assertTrue(rows.next());
								assertEquals(fixture.getJsonObject(concurrent ? "expected" : "restored"), new JsonObject(rows.getString(1)));
							}
						}
						if (concurrent) {
							commit.setObject(2, head);
							for (var invalid : fixture.getJsonArray("invalid")) {
								var point = conn.setSavepoint();
								commit.setString(3, new JsonArray().add(invalid).encode());
								assertThrows(SQLException.class, commit::executeQuery, invalid.toString());
								conn.rollback(point);
							}
						}
					}
				}
				conn.rollback(beforePatches);

				// Commit base card on rev1 -> rev2
				JsonObject commit2 = callCommitPatch(conn, projectAId, rev1Id, new JsonObject()
						.put("minion_pyro_adept", new JsonObject()
								.put("cardDesc", new JsonObject()
										.put("name", "Pyro Adept")
										.put("type", "MINION")
										.put("baseManaCost", 3)
										.put("baseAttack", 2)
										.put("baseHp", 4)
										.put("description", "Vanilla."))));
				assertTrue(commit2.getBoolean("applied"));
				assertFalse(commit2.getBoolean("auto_merged"));
				rev2Id = UUID.fromString(commit2.getString("new_revision_id"));
				try (var restore = conn.prepareStatement("""
						SELECT applied, head_revision_id FROM spellsource.commit_project_patch(
						  ?, ?, '[{"op":"replace","path":"/cards_map","value":{}}]'::jsonb,
						  NULL, NULL, 'stale restore', 'REVERT')
						""")) {
					restore.setObject(1, projectAId);
					restore.setObject(2, rev1Id);
					try (var result = restore.executeQuery()) {
						assertTrue(result.next());
						assertFalse(result.getBoolean(1));
						assertEquals(rev2Id, result.getObject(2, UUID.class));
					}
				}
				try (var publish = conn.prepareStatement("select spellsource.publish_authoring_revision(?,?,array['minion_pyro_adept'],?)")) {
					publish.setObject(1, projectAId);
					publish.setObject(2, rev2Id);
					publish.setObject(3, UUID.randomUUID());
					String first;
					try (var rs = publish.executeQuery()) {
						assertTrue(rs.next());
						first = rs.getString(1);
						assertNotNull(new JsonObject(first).getString("contentVersion"));
					}
					try (var rs = publish.executeQuery()) {
						assertTrue(rs.next());
						assertEquals(first, rs.getString(1));
					}
				}


				var beforeDependencies = conn.setSavepoint();
				var references = new JsonObject().put("source", new JsonObject().put("cardDesc", new JsonObject()
						.put("spell", new JsonObject().put("cards", new JsonArray().add("token")))))
						.put("token", new JsonObject().put("cardDesc", new JsonObject().put("card", "source")
								.put("spell", new JsonObject().put("class", "ScriptSpell").put("description", "effects.fire/onCast"))))
						.put("implementation", new JsonObject().put("cardDesc", new JsonObject())
								.put("scriptModule", new JsonObject().put("moduleId","effects.fire")));
				var dependencyRevision = callCommitPatch(conn, projectAId, rev2Id, references);
				try (var publish = conn.prepareStatement("select spellsource.publish_authoring_revision(?,?,array['source'],?)")) {
					publish.setObject(1, projectAId);
					publish.setObject(2, UUID.fromString(dependencyRevision.getString("new_revision_id")));
					publish.setObject(3, UUID.randomUUID());
					try (var rs = publish.executeQuery()) {
						assertTrue(rs.next());
						var receipt = new JsonObject(rs.getString(1));
						assertEquals(Set.of("source","token","implementation"), receipt.getJsonObject("cardIds").fieldNames());
						assertEquals(receipt.getJsonObject("cardIds").getString("implementation"),
								receipt.getJsonObject("moduleIds").getString("effects.fire"));
					}
				}
				conn.rollback(beforeDependencies);

				// First concurrent edit off rev2: changes baseAttack -> 5 (advances HEAD to rev3)
				JsonObject commit3 = callCommitPatch(conn, projectAId, rev2Id, new JsonObject()
						.put("minion_pyro_adept", new JsonObject()
								.put("cardDesc", new JsonObject()
										.put("name", "Pyro Adept")
										.put("type", "MINION")
										.put("baseManaCost", 3)
										.put("baseAttack", 5)
										.put("baseHp", 4)
										.put("description", "Vanilla."))));
				assertTrue(commit3.getBoolean("applied"));

				// Second concurrent edit STILL referencing stale base rev2, modifying disjoint field `description` -> MUST 3-way auto-merge!
				JsonObject commit4 = callCommitPatch(conn, projectAId, rev2Id, new JsonObject()
						.put("minion_pyro_adept", new JsonObject()
								.put("cardDesc", new JsonObject()
										.put("name", "Pyro Adept")
										.put("type", "MINION")
										.put("baseManaCost", 3)
										.put("baseAttack", 2)
										.put("baseHp", 4)
										.put("description", "Opener: Deal 2 damage."))));
				assertTrue(commit4.getBoolean("applied"));
				assertTrue(commit4.getBoolean("auto_merged"), "Disjoint field edits must 3-way auto-merge");
				UUID rev4Id = UUID.fromString(commit4.getString("new_revision_id"));

				// Verify rev4 contains BOTH baseAttack == 5 AND description == "Opener: Deal 2 damage."
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT cards_map->'minion_pyro_adept'->'cardDesc' FROM spellsource.authoring_revisions WHERE id = ?")) {
					ps.setObject(1, rev4Id);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						var mergedCard = new JsonObject(rs.getString(1));
						assertEquals(5, mergedCard.getInteger("baseAttack"));
						assertEquals("Opener: Deal 2 damage.", mergedCard.getString("description"));
					}
				}

				// A later write to baseAttack wins, preserving the independently edited description.
				JsonObject lastWrite = callCommitPatch(conn, projectAId, rev2Id, new JsonObject()
						.put("minion_pyro_adept", new JsonObject()
								.put("cardDesc", new JsonObject()
										.put("name", "Pyro Adept")
										.put("type", "MINION")
										.put("baseManaCost", 3)
										.put("baseAttack", 9)
										.put("baseHp", 4)
										.put("description", "Vanilla."))));
				assertTrue(lastWrite.getBoolean("applied"));
				rev4Id = UUID.fromString(lastWrite.getString("new_revision_id"));
				try (var ps = conn.prepareStatement("select cards_map->'minion_pyro_adept'->'cardDesc' from spellsource.authoring_revisions where id=?")) {
					ps.setObject(1, rev4Id);
					try (var rs = ps.executeQuery()) {
						assertTrue(rs.next());
						var card = new JsonObject(rs.getString(1));
						assertEquals(9, card.getInteger("baseAttack"));
						assertEquals("Opener: Deal 2 damage.", card.getString("description"));
					}
				}

				// Bulk Recode Batch: create -> apply -> revert (bit-exact restoration!)
				UUID batchId;
				var batchItems = new JsonArray().add(new JsonObject()
						.put("cardKey", "minion_pyro_adept")
						.put("approved", true)
						.put("proposedCardDesc", new JsonObject()
								.put("name", "Pyro Master")
								.put("type", "MINION")
								.put("baseManaCost", 4)
								.put("baseAttack", 6)
								.put("baseHp", 6)
								.put("description", "Recoded.")));
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT id FROM spellsource.create_bulk_recode_batch(?, ?, ?::jsonb)")) {
					ps.setObject(1, projectAId);
					ps.setObject(2, rev4Id);
					ps.setString(3, batchItems.encode());
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						batchId = (UUID) rs.getObject(1);
					}
				}

				try (PreparedStatement ps = conn.prepareStatement("SELECT status FROM spellsource.apply_bulk_recode_batch(?)")) {
					ps.setObject(1, batchId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertEquals("APPLIED", rs.getString(1));
					}
				}

				try (PreparedStatement ps = conn.prepareStatement("SELECT status FROM spellsource.revert_bulk_recode_batch(?)")) {
					ps.setObject(1, batchId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertEquals("REVERTED", rs.getString(1));
					}
				}

				// Verify HEAD revision cards_map after revert is bit-identical to rev4!
				try (PreparedStatement ps = conn.prepareStatement("""
						SELECT (SELECT cards_map FROM spellsource.authoring_revisions WHERE id = p.head_revision_id) =
						       (SELECT cards_map FROM spellsource.authoring_revisions WHERE id = ?)
						FROM spellsource.authoring_projects p WHERE p.id = ?
						""")) {
					ps.setObject(1, rev4Id);
					ps.setObject(2, projectAId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertTrue(rs.getBoolean(1), "revert_bulk_recode_batch must restore pre-batch cards_map bit-exactly");
					}
				}

				// Chat thread + streaming message append + NUL strip finalize
				try (PreparedStatement ps = conn.prepareStatement(
						"INSERT INTO spellsource.authoring_chat_threads (id, project_id, created_by_sub, title) VALUES (?, ?, 'user-a-uuid-0001', 'Design Chat')")) {
					ps.setObject(1, threadId);
					ps.setObject(2, projectAId);
					assertEquals(1, ps.executeUpdate());
				}
				UUID msgId;
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT id FROM spellsource.append_authoring_chat_message(?, 'ASSISTANT', '[{\"type\":\"text\",\"text\":\"Drafting...\"}]'::jsonb, 'STREAMING')")) {
					ps.setObject(1, threadId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						msgId = (UUID) rs.getObject(1);
					}
				}
				try (PreparedStatement ps = conn.prepareStatement(
						"INSERT INTO spellsource.authoring_stream_events (thread_id, project_id, message_id, seq, chunk_json) VALUES (?, ?, ?, 1, '{\"delta\":\"Hello\"}'::jsonb)")) {
					ps.setObject(1, threadId);
					ps.setObject(2, projectAId);
					ps.setObject(3, msgId);
					assertEquals(1, ps.executeUpdate());
				}
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT parts_json::text, status FROM spellsource.finalize_authoring_chat_message(?, '[{\"type\":\"text\",\"text\":\"Finalized card design!\"}]'::jsonb, 'COMPLETE')")) {
					ps.setObject(1, msgId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertTrue(rs.getString(1).contains("Finalized card design!"));
						assertEquals("COMPLETE", rs.getString(2));
					}
				}

				conn.commit();
			}

			// Both connections append to the same thread while the first holds its row lock.
			try (var conn = DriverManager.getConnection(jdbcUrl, "admin", "password")) {
				conn.setAutoCommit(false);
				var snapshot = UUID.randomUUID();
				try (var st = conn.prepareStatement("""
						with cutoff as (update spellsource.content_clock set version=version+1 returning version),
						release as (insert into spellsource.authoring_playable_content
						  (version,project_id,revision_id,collection_version,entries)
						  select version,?,?,version-1,'{}' from cutoff returning version)
						insert into spellsource.authoring_game_snapshots
						  (id,project_id,pinned_revision_id,created_by_sub,trace_json)
						  select ?,?,?,'user-a-uuid-0001',jsonb_build_object('contentVersion',version::text) from release
						""")) {
					st.setObject(1, projectAId); st.setObject(2, rev2Id);
					st.setObject(3, snapshot); st.setObject(4, projectAId); st.setObject(5, rev2Id);
					st.executeUpdate();
				}
				conn.commit();
				try (var link = conn.prepareStatement("select spellsource.set_snapshot_play_link(?,?) ->> 'token'")) {
					link.setObject(1, snapshot);
					link.setBoolean(2, true);
					enterAuthoringAppTx(conn, tokenB);
					assertThrows(SQLException.class, link::executeQuery);
					conn.rollback();
					enterAuthoringAppTx(conn, tokenA);
					String original;
					try (var rs = link.executeQuery()) { assertTrue(rs.next()); original = rs.getString(1); }
					assertNotNull(original);
					try (var rs = link.executeQuery()) { assertTrue(rs.next()); assertEquals(original, rs.getString(1)); }
					link.setBoolean(2, false);
					try (var rs = link.executeQuery()) { assertTrue(rs.next()); assertNull(rs.getString(1)); }
					link.setBoolean(2, true);
					try (var rs = link.executeQuery()) { assertTrue(rs.next()); assertNotEquals(original, rs.getString(1)); }
					conn.rollback();
				}
			}

			try (var first = DriverManager.getConnection(jdbcUrl, "admin", "password");
			     var second = DriverManager.getConnection(jdbcUrl, "admin", "password")) {
				first.setAutoCommit(false);
				second.setAutoCommit(false);
				enterAuthoringAppTx(first, tokenA);
				enterAuthoringAppTx(second, tokenA);
				var firstSeries = appendArtSeries(first, threadId, "a".repeat(64));
				assertEquals("A", firstSeries.getString("seriesPrefix"));
				var next = new java.util.concurrent.FutureTask<>(() -> appendArtSeries(second, threadId, "b".repeat(64)));
				new Thread(next).start();
				first.commit();
				var secondSeries = next.get(10, TimeUnit.SECONDS);
				assertEquals("B", secondSeries.getString("seriesPrefix"));
				var badges = secondSeries.getJsonObject("nextContext").getJsonObject("badges");
				assertEquals("a".repeat(64), badges.getJsonObject("A1").getString("sha256"));
				assertEquals("b".repeat(64), badges.getJsonObject("B1").getString("sha256"));
				try (var assets = second.createStatement(); var rows = assets.executeQuery(
						"select count(*) from spellsource.authoring_art_assets where sha256 in (repeat('a',64),repeat('b',64))")) {
					assertTrue(rows.next());
					assertEquals(0, rows.getInt(1), "A generated conversation proposal must not be saved to the library");
				}
				var privateName = "b".repeat(64) + "-chosen.png";
				try (var save = second.prepareStatement("select s3_key_1x,s3_key_preview_8x from spellsource.register_project_art_asset(?,?::jsonb)")) {
					save.setObject(1, projectAId);
					save.setString(2, badges.getJsonObject("B1").copy().put("privateUploadName", privateName).encode());
					try (var asset = save.executeQuery()) {
						assertTrue(asset.next());
						assertEquals("users/" + evalCurrentSubject(second) + "/uploads/" + privateName, asset.getString(1));
						assertNull(asset.getString(2));
					}
				}
				second.commit();
			}

			// 3. Cross-Tenant Isolation Gate: Connect as User B (tokenB) under spellsource_authoring_app (FORCE RLS)!
			//    User B MUST see 0 rows across all of User A's tables and MUST NOT be able to mutate or spoof membership!
			try (Connection conn = DriverManager.getConnection(jdbcUrl, "admin", "password")) {
				conn.setAutoCommit(false);
				enterAuthoringAppTx(conn, tokenB);
				assertEquals("user-b-uuid-0002", evalCurrentSubject(conn));

				for (String tbl : List.of(
						"authoring_projects",
						"authoring_project_members",
						"authoring_revisions",
						"authoring_bulk_batches",
						"authoring_game_snapshots",
						"authoring_live_sessions",
						"authoring_chat_threads",
						"authoring_chat_messages",
						"authoring_stream_events",
						"authoring_art_assets",
						"authoring_usage_ledger"
				)) {
					try (Statement st = conn.createStatement();
					     ResultSet rs = st.executeQuery("SELECT count(*) FROM spellsource." + tbl)) {
						assertTrue(rs.next());
						assertEquals(0, rs.getInt(1), "Cross-tenant leak: User B saw rows in spellsource." + tbl);
					}
				}

				var beforeArtRegistration = conn.setSavepoint();
				try (var register = conn.prepareStatement("SELECT * FROM spellsource.register_project_art_asset(?, ?::jsonb)")) {
					register.setObject(1, projectAId);
					register.setString(2, new JsonObject().put("sha256", "b".repeat(64)).put("width", 32)
							.put("height", 32).put("scale", 1).put("modelUri", "pixel-canvas-editor").encode());
					assertEquals("42501", assertThrows(SQLException.class, register::executeQuery).getSQLState());
				}
				conn.rollback(beforeArtRegistration);

				// User B attempting UPDATE / DELETE on User A's project affects 0 rows
				try (PreparedStatement ps = conn.prepareStatement(
						"UPDATE spellsource.authoring_projects SET title = 'Hacked' WHERE id = ?")) {
					ps.setObject(1, projectAId);
					assertEquals(0, ps.executeUpdate());
				}
				try (PreparedStatement ps = conn.prepareStatement(
						"DELETE FROM spellsource.authoring_projects WHERE id = ?")) {
					ps.setObject(1, projectAId);
					assertEquals(0, ps.executeUpdate());
				}

				// User B attempting commit_project_patch on User A's project MUST throw SQL exception
				assertThrows(SQLException.class, () -> callCommitPatch(conn, projectAId, rev2Id, new JsonObject()));
				conn.rollback();

				// User B attempting to self-insert into authoring_project_members spoofing project_owner_sub MUST fail RLS/trigger!
				enterAuthoringAppTx(conn, tokenB);
				assertThrows(SQLException.class, () -> {
					try (PreparedStatement ps = conn.prepareStatement("""
							INSERT INTO spellsource.authoring_project_members (project_id, user_sub, project_owner_sub, role)
							VALUES (?, 'user-b-uuid-0002', 'user-b-uuid-0002', 'OWNER')
							""")) {
						ps.setObject(1, projectAId);
						ps.executeUpdate();
					}
				});
				conn.rollback();

				// Submission uses the saved revision before sharing or starting a run.
				enterAuthoringAppTx(conn, tokenA);
				String submitTreasure = "SELECT id, review_status, card_desc->>'description' FROM spellsource.submit_rogue_treasure(?, 'minion_pyro_adept')";
				UUID submissionId;
				try (var submit = conn.prepareStatement(submitTreasure)) {
					submit.setObject(1, rev2Id);
					try (var row = submit.executeQuery()) {
						assertTrue(row.next());
						submissionId = row.getObject(1, UUID.class);
						assertEquals("PENDING", row.getString(2));
						assertEquals("Vanilla.", row.getString(3));
					}
					try (var retry = submit.executeQuery()) {
						assertTrue(retry.next());
						assertEquals(submissionId, retry.getObject(1, UUID.class));
					}
				}
				conn.commit();
				enterAuthoringAppTx(conn, tokenB);
				try (var query = conn.prepareStatement("SELECT id FROM spellsource.rogue_treasure_submissions WHERE id = ?")) {
					query.setObject(1, submissionId);
					assertFalse(query.executeQuery().next());
				}
				try (var submit = conn.prepareStatement(submitTreasure)) {
					submit.setObject(1, rev2Id);
					assertEquals("42501", assertThrows(SQLException.class, submit::executeQuery).getSQLState());
				}
				conn.rollback();

				// ── V21 Shared Card Previews & Permissions (#1960) ──
				// 1. While private (is_shared = false), anonymous and User B get NULL from get_shared_authoring_card
				enterAuthoringAppTx(conn, "");
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT (spellsource.get_shared_authoring_card(?, NULL)).project_id")) {
					ps.setObject(1, projectAId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertNull(rs.getObject(1), "Anonymous caller must not see private project via get_shared_authoring_card");
					}
				}
				conn.rollback();

				enterAuthoringAppTx(conn, tokenB);
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT (spellsource.get_shared_authoring_card(?, NULL)).project_id")) {
					ps.setObject(1, projectAId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertNull(rs.getObject(1), "Non-owner User B must not see private project via get_shared_authoring_card");
					}
				}
				assertThrows(SQLException.class, () -> {
					try (PreparedStatement ps = conn.prepareStatement(
							"SELECT spellsource.set_authoring_project_sharing(?, true, NULL)")) {
						ps.setObject(1, projectAId);
						ps.executeQuery().close();
					}
				});
				assertThrows(SQLException.class, () -> {
					try (PreparedStatement ps = conn.prepareStatement(
							"SELECT spellsource.fork_shared_authoring_project(?, NULL, 'Illegal Private Fork')")) {
						ps.setObject(1, projectAId);
						ps.executeQuery().close();
					}
				});
				conn.rollback();

				// 2. Owner (User A) shares projectAId; now anonymous & User B can view preview, only User A has can_edit_project=true
				enterAuthoringAppTx(conn, tokenA);
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT (spellsource.set_authoring_project_sharing(?, true, 'minion_pyro_adept')).is_shared")) {
					ps.setObject(1, projectAId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertTrue(rs.getBoolean(1));
					}
				}
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT p.can_edit_project, p.is_shared, p.card_key FROM spellsource.get_shared_authoring_card(?, NULL) p")) {
					ps.setObject(1, projectAId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertTrue(rs.getBoolean(1), "Owner must have can_edit_project = true");
						assertTrue(rs.getBoolean(2));
						assertEquals("minion_pyro_adept", rs.getString(3));
					}
				}
				conn.commit();

				// Anonymous sees shared preview with can_edit_project = false and viewer_authenticated = false
				enterAuthoringAppTx(conn, "");
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT p.project_id, p.can_edit_project, p.viewer_authenticated FROM spellsource.get_shared_authoring_card(?, NULL) p")) {
					ps.setObject(1, projectAId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertEquals(projectAId, rs.getObject(1, UUID.class));
						assertFalse(rs.getBoolean(2));
						assertFalse(rs.getBoolean(3));
					}
				}
				conn.rollback();

				// User B sees shared preview with can_edit_project = false, CANNOT overwrite User A's project, CAN fork their own copy!
				enterAuthoringAppTx(conn, tokenB);
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT p.project_id, p.can_edit_project, p.viewer_authenticated FROM spellsource.get_shared_authoring_card(?, NULL) p")) {
					ps.setObject(1, projectAId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertEquals(projectAId, rs.getObject(1, UUID.class));
						assertFalse(rs.getBoolean(2), "Non-owner User B must have can_edit_project = false");
						assertTrue(rs.getBoolean(3));
					}
				}
				assertThrows(SQLException.class, () -> callCommitPatch(conn, projectAId, rev2Id, new JsonObject()));
				conn.rollback();

				enterAuthoringAppTx(conn, tokenB);
				UUID forkedProjectId;
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT f.id, f.owner_sub, f.forked_from_project_id, f.is_shared FROM spellsource.fork_shared_authoring_project(?, 'minion_pyro_adept', 'User B Fork') f")) {
					ps.setObject(1, projectAId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						forkedProjectId = rs.getObject(1, UUID.class);
						assertNotNull(forkedProjectId);
						assertEquals("user-b-uuid-0002", rs.getString(2));
						assertEquals(projectAId, rs.getObject(3, UUID.class));
						assertFalse(rs.getBoolean(4), "Forked project starts private by default");
					}
				}
				conn.commit();

				// ── V54 Conversation & Artifact Sharing, FORCE RLS, and Atomic Delete/Rewind ──
				UUID thread2Id = UUID.randomUUID();
				UUID thread1OwnerMsgId = UUID.randomUUID();
				UUID thread2OwnerMsgId = UUID.randomUUID();
				enterAuthoringAppTx(conn, tokenA);
				try (PreparedStatement ps = conn.prepareStatement(
						"INSERT INTO spellsource.authoring_chat_threads (id, project_id, created_by_sub, title) VALUES (?, ?, 'user-a-uuid-0001', 'Private Thread 2')")) {
					ps.setObject(1, thread2Id);
					ps.setObject(2, projectAId);
					assertEquals(1, ps.executeUpdate());
				}
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_chat_messages (id, thread_id, project_id, author_sub, role, parts_json, status)
						VALUES (?, ?, ?, 'user-a-uuid-0001', 'user', '[{"type":"text","text":"Owner thread 1 msg"}]'::jsonb, 'COMPLETE'),
						       (?, ?, ?, 'user-a-uuid-0001', 'user', '[{"type":"text","text":"Owner secret thread 2 msg"}]'::jsonb, 'COMPLETE')
						""")) {
					ps.setObject(1, thread1OwnerMsgId);
					ps.setObject(2, threadId);
					ps.setObject(3, projectAId);
					ps.setObject(4, thread2OwnerMsgId);
					ps.setObject(5, thread2Id);
					ps.setObject(6, projectAId);
					assertEquals(2, ps.executeUpdate());
				}
				conn.commit();

				// User B initially sees 0 rows in V54 tables and cannot self-insert into authoring_thread_members
				enterAuthoringAppTx(conn, tokenB);
				for (String tbl : List.of("authoring_thread_members", "authoring_share_links")) {
					try (Statement st = conn.createStatement();
					     ResultSet rs = st.executeQuery("SELECT count(*) FROM spellsource." + tbl)) {
						assertTrue(rs.next());
						assertEquals(0, rs.getInt(1), "User B should see 0 rows in " + tbl);
					}
				}
				var beforeSpoof = conn.setSavepoint();
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_thread_members (thread_id, project_id, user_sub, project_owner_sub, role, invited_by_sub)
						VALUES (?, ?, 'user-b-uuid-0002', 'user-a-uuid-0001', 'EDITOR', 'user-b-uuid-0002')
						""")) {
					ps.setObject(1, threadId);
					ps.setObject(2, projectAId);
					assertEquals("42501", assertThrows(SQLException.class, ps::executeUpdate).getSQLState());
				}
				conn.rollback(beforeSpoof);
				conn.rollback();

				// Owner grants User B VIEWER on threadId only (NOT thread2Id)
				enterAuthoringAppTx(conn, tokenA);
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_thread_members (thread_id, project_id, user_sub, project_owner_sub, role, invited_by_sub)
						VALUES (?, ?, 'user-b-uuid-0002', 'user-a-uuid-0001', 'VIEWER', 'user-a-uuid-0001')
						""")) {
					ps.setObject(1, threadId);
					ps.setObject(2, projectAId);
					assertEquals(1, ps.executeUpdate());
				}
				conn.commit();

				// As VIEWER: User B can read threadId & its messages, sees 0 rows on thread2Id, and cannot write to threadId
				enterAuthoringAppTx(conn, tokenB);
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT count(*) FROM spellsource.authoring_chat_threads WHERE id = ?")) {
					ps.setObject(1, threadId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertEquals(1, rs.getInt(1), "VIEWER must see shared thread");
					}
					ps.setObject(1, thread2Id);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertEquals(0, rs.getInt(1), "VIEWER must NOT see unshared thread2Id");
					}
				}
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT count(*) FROM spellsource.authoring_chat_messages WHERE thread_id = ?")) {
					ps.setObject(1, threadId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertTrue(rs.getInt(1) >= 1, "VIEWER must read messages in shared thread");
					}
					ps.setObject(1, thread2Id);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertEquals(0, rs.getInt(1), "VIEWER must NOT read messages in unshared thread2Id");
					}
				}
				var beforeViewerInsert = conn.setSavepoint();
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_chat_messages (id, thread_id, project_id, author_sub, role, parts_json, status)
						VALUES (?, ?, ?, 'user-b-uuid-0002', 'user', '[{"type":"text","text":"Blocked viewer write"}]'::jsonb, 'COMPLETE')
						""")) {
					ps.setObject(1, UUID.randomUUID());
					ps.setObject(2, threadId);
					ps.setObject(3, projectAId);
					assertEquals("42501", assertThrows(SQLException.class, ps::executeUpdate).getSQLState(),
							"VIEWER must be blocked by FORCE RLS from inserting messages");
				}
				conn.rollback(beforeViewerInsert);
				try (PreparedStatement ps = conn.prepareStatement(
						"UPDATE spellsource.authoring_chat_threads SET title = 'Viewer Hijack' WHERE id = ?")) {
					ps.setObject(1, threadId);
					assertEquals(0, ps.executeUpdate(), "VIEWER must not update shared thread");
				}
				conn.rollback();

				// Owner upgrades User B to EDITOR on threadId
				enterAuthoringAppTx(conn, tokenA);
				try (PreparedStatement ps = conn.prepareStatement(
						"UPDATE spellsource.authoring_thread_members SET role = 'EDITOR' WHERE thread_id = ? AND user_sub = 'user-b-uuid-0002'")) {
					ps.setObject(1, threadId);
					assertEquals(1, ps.executeUpdate());
				}
				conn.commit();

				// As EDITOR: User B can insert into threadId, still cannot see thread2Id, can delete own message,
				// but CANNOT delete Owner's message or rewind the thread
				UUID editorMsgId = UUID.randomUUID();
				enterAuthoringAppTx(conn, tokenB);
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_chat_messages (id, thread_id, project_id, author_sub, role, parts_json, status)
						VALUES (?, ?, ?, 'user-b-uuid-0002', 'user', '[{"type":"text","text":"Editor B message"}]'::jsonb, 'COMPLETE')
						""")) {
					ps.setObject(1, editorMsgId);
					ps.setObject(2, threadId);
					ps.setObject(3, projectAId);
					assertEquals(1, ps.executeUpdate(), "EDITOR must be allowed to insert messages into shared thread");
				}
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT count(*) FROM spellsource.authoring_chat_threads WHERE id = ?")) {
					ps.setObject(1, thread2Id);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertEquals(0, rs.getInt(1), "EDITOR on thread1 must still see 0 rows for thread2Id");
					}
				}
				var beforeForbiddenDelete = conn.setSavepoint();
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT spellsource.delete_or_rewind_authoring_messages(?, ?, false)")) {
					ps.setObject(1, threadId);
					ps.setObject(2, thread1OwnerMsgId);
					SQLException ex = assertThrows(SQLException.class, ps::executeQuery);
					assertTrue(ex.getMessage().contains("FORBIDDEN"), "EDITOR must not delete Owner's message: " + ex.getMessage());
				}
				conn.rollback(beforeForbiddenDelete);
				var beforeForbiddenRewind = conn.setSavepoint();
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT spellsource.delete_or_rewind_authoring_messages(?, ?, true)")) {
					ps.setObject(1, threadId);
					ps.setObject(2, editorMsgId);
					SQLException ex = assertThrows(SQLException.class, ps::executeQuery);
					assertTrue(ex.getMessage().contains("FORBIDDEN"), "EDITOR must not rewind thread: " + ex.getMessage());
				}
				conn.rollback(beforeForbiddenRewind);
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT spellsource.delete_or_rewind_authoring_messages(?, ?, false)")) {
					ps.setObject(1, threadId);
					ps.setObject(2, editorMsgId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						UUID[] deleted = (UUID[]) rs.getArray(1).getArray();
						assertEquals(1, deleted.length);
						assertEquals(editorMsgId, deleted[0]);
					}
				}
				conn.commit();

				// Owner appends two messages and rewinds from the first of them (atomic multi-message delete)
				UUID rewindTargetId = UUID.randomUUID();
				UUID rewindTrailingId = UUID.randomUUID();
				enterAuthoringAppTx(conn, tokenA);
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_chat_messages (id, thread_id, project_id, author_sub, role, parts_json, status, created_at)
						VALUES (?, ?, ?, 'user-a-uuid-0001', 'user', '[{"type":"text","text":"Rewind start"}]'::jsonb, 'COMPLETE', clock_timestamp() + interval '1 second'),
						       (?, ?, ?, 'user-a-uuid-0001', 'assistant', '[{"type":"text","text":"Rewind tail"}]'::jsonb, 'COMPLETE', clock_timestamp() + interval '2 seconds')
						""")) {
					ps.setObject(1, rewindTargetId);
					ps.setObject(2, threadId);
					ps.setObject(3, projectAId);
					ps.setObject(4, rewindTrailingId);
					ps.setObject(5, threadId);
					ps.setObject(6, projectAId);
					assertEquals(2, ps.executeUpdate());
				}
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT spellsource.delete_or_rewind_authoring_messages(?, ?, true)")) {
					ps.setObject(1, threadId);
					ps.setObject(2, rewindTargetId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						Set<UUID> deleted = Set.of((UUID[]) rs.getArray(1).getArray());
						assertTrue(deleted.contains(rewindTargetId));
						assertTrue(deleted.contains(rewindTrailingId));
						assertFalse(deleted.contains(thread1OwnerMsgId));
					}
				}

				// ── V56 Single-Issuer Keycloak + OpenFGA Invite UUIDs, Guest RLS Isolation & Cascade Revocation ──
				// Verify ad-hoc token columns/tables/bundle functions were removed by V56
				try (Statement st = conn.createStatement()) {
					try (ResultSet rs = st.executeQuery("SELECT to_regclass('spellsource.snapshot_play_links')")) {
						assertTrue(rs.next());
						assertNull(rs.getString(1), "V56 must drop legacy snapshot_play_links table");
					}
					try (ResultSet rs = st.executeQuery("""
							SELECT count(*) FROM information_schema.columns
							WHERE table_schema = 'spellsource' AND table_name = 'authoring_share_links' AND column_name = 'token'
							""")) {
						assertTrue(rs.next());
						assertEquals(0, rs.getInt(1), "V56 must drop ad-hoc token column from authoring_share_links");
					}
				}

				// authoring_share_links: CHECK constraint rejects anonymous EDITOR link
				var beforeBadLink = conn.setSavepoint();
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_share_links (scope, project_id, thread_id, role, requires_auth, created_by_sub)
						VALUES ('THREAD', ?, ?, 'EDITOR', false, 'user-a-uuid-0001')
						""")) {
					ps.setObject(1, projectAId);
					ps.setObject(2, threadId);
					assertEquals("23514", assertThrows(SQLException.class, ps::executeUpdate).getSQLState(),
							"Anonymous EDITOR link must be rejected by CHECK constraint");
				}
				conn.rollback(beforeBadLink);

				// lookup_authoring_collaborator resolves User B by sub
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT user_sub FROM spellsource.lookup_authoring_collaborator('user-b-uuid-0002')")) {
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertEquals("user-b-uuid-0002", rs.getString(1));
					}
				}

				// Verify is_guest_subject identifies Guest_* accounts and never flags regular users
				try (PreparedStatement ps = conn.prepareStatement("SELECT spellsource.is_guest_subject(?)")) {
					ps.setString(1, "guest-v-uuid-0009");
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next() && rs.getBoolean(1));
					}
					ps.setString(1, "user-b-uuid-0002");
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next() && !rs.getBoolean(1));
					}
				}

				// Direct INSERT of Guest_* with EDITOR role into authoring_thread_members MUST fail with 42501
				var beforeGuestEditor = conn.setSavepoint();
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_thread_members (thread_id, project_id, user_sub, project_owner_sub, role, invited_by_sub)
						VALUES (?, ?, 'guest-v-uuid-0009', 'user-a-uuid-0001', 'EDITOR', 'user-a-uuid-0001')
						""")) {
					ps.setObject(1, threadId);
					ps.setObject(2, projectAId);
					assertEquals("42501", assertThrows(SQLException.class, ps::executeUpdate).getSQLState(),
							"Guest account must be statically blocked from holding EDITOR thread role");
				}
				conn.rollback(beforeGuestEditor);

				// Seed stream events on thread 1 (shared) vs thread 2 (unshared) + project art asset for V57 RLS verification
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_stream_events (thread_id, project_id, message_id, seq, chunk_json)
						VALUES (?, ?, ?, 1, '{"delta":"shared-stream-1"}'::jsonb)
						""")) {
					ps.setObject(1, threadId);
					ps.setObject(2, projectAId);
					ps.setObject(3, thread1OwnerMsgId);
					assertEquals(1, ps.executeUpdate());
				}
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_stream_events (thread_id, project_id, message_id, seq, chunk_json)
						SELECT thread_id, project_id, id, 1, '{"delta":"secret-stream-2"}'::jsonb
						FROM spellsource.authoring_chat_messages WHERE thread_id = ? LIMIT 1
						""")) {
					ps.setObject(1, thread2Id);
					assertEquals(1, ps.executeUpdate());
				}
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_art_assets (
						  sha256, project_id, owner_sub, s3_key_1x, art_w, art_h, scale
						) VALUES (repeat('c', 64), ?, 'user-a-uuid-0001', 'sha256/' || repeat('c', 64) || '.png', 32, 32, 1)
						ON CONFLICT DO NOTHING
						""")) {
					ps.setObject(1, projectAId);
					ps.executeUpdate();
				}

				// Create active VIEWER invite, active EDITOR invite, and expired ARTIFACT invite (UUID ids only!)
				UUID publicInviteId = UUID.randomUUID();
				UUID editorInviteId = UUID.randomUUID();
				UUID expiredInviteId = UUID.randomUUID();
				try (PreparedStatement ps = conn.prepareStatement("DELETE FROM spellsource.authoring_thread_members WHERE thread_id = ?")) {
					ps.setObject(1, threadId);
					ps.executeUpdate();
				}
				// Directly invite User B as VIEWER (via_invite_id IS NULL) to verify direct collaborators survive link revocation
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_thread_members (thread_id, project_id, user_sub, project_owner_sub, role, invited_by_sub, via_invite_id)
						VALUES (?, ?, 'user-b-uuid-0002', 'user-a-uuid-0001', 'VIEWER', 'user-a-uuid-0001', NULL)
						""")) {
					ps.setObject(1, threadId);
					ps.setObject(2, projectAId);
					assertEquals(1, ps.executeUpdate());
				}
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_share_links (id, scope, project_id, thread_id, title, role, requires_auth, created_by_sub)
						VALUES (?, 'THREAD', ?, ?, 'Shared Clockwork Workshop', 'VIEWER', false, 'user-a-uuid-0001'),
						       (?, 'THREAD', ?, ?, 'Collaborative Clockwork Workshop', 'EDITOR', true, 'user-a-uuid-0001')
						""")) {
					ps.setObject(1, publicInviteId);
					ps.setObject(2, projectAId);
					ps.setObject(3, threadId);
					ps.setObject(4, editorInviteId);
					ps.setObject(5, projectAId);
					ps.setObject(6, threadId);
					assertEquals(2, ps.executeUpdate());
				}
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_share_links (id, scope, project_id, artifact_key, artifact_kind, title, role, requires_auth, created_by_sub, expires_at)
						VALUES (?, 'ARTIFACT', ?, 'minion_pyro_adept', 'CARD', 'Pyro Adept', 'VIEWER', false, 'user-a-uuid-0001', clock_timestamp() - interval '1 minute')
						""")) {
					ps.setObject(1, expiredInviteId);
					ps.setObject(2, projectAId);
					assertEquals(1, ps.executeUpdate());
				}
				conn.commit();

				// Crawler / anonymous SSR checks get_authoring_invite_landing: gets header metadata ONLY (never messages/cardsMap),
				// and gets NULL for expired invite + 0 rows on direct authoring_share_links SELECT.
				enterAuthoringAppTx(conn, "");
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT spellsource.get_authoring_invite_landing(?)::text")) {
					ps.setObject(1, publicInviteId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						String landingJson = rs.getString(1);
						assertNotNull(landingJson);
						assertTrue(landingJson.contains("Shared Clockwork Workshop"));
						assertFalse(landingJson.contains("Owner thread 1 msg"),
								"Landing metadata RPC must NEVER return conversation messages anonymously");
						assertFalse(landingJson.contains("cardsMap"),
								"Landing metadata RPC must NEVER return revision cardsMap anonymously");
					}
					ps.setObject(1, expiredInviteId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertNull(rs.getString(1), "Expired invite must return NULL");
					}
				}
				try (Statement st = conn.createStatement();
				     ResultSet rs = st.executeQuery("SELECT count(*) FROM spellsource.authoring_share_links")) {
					assertTrue(rs.next());
					assertEquals(0, rs.getInt(1), "Anonymous must see 0 rows on direct authoring_share_links SELECT");
				}
				conn.rollback();

				// Keycloak Guest RS256 JWT (tokenGuest):
				// 1. Before redeeming invite, sees 0 messages under FORCE RLS
				// 2. Rejected with 42501 when attempting to redeem EDITOR invite
				// 3. Redeems VIEWER invite -> reads shared thread messages via standard FORCE RLS (0 sibling thread2 messages!)
				// 4. Rejected under FORCE RLS when attempting INSERT into authoring_chat_messages
				enterAuthoringAppTx(conn, tokenGuest);
				try (Statement st = conn.createStatement();
				     ResultSet rs = st.executeQuery("SELECT count(*) FROM spellsource.authoring_chat_messages")) {
					assertTrue(rs.next());
					assertEquals(0, rs.getInt(1), "Unredeemed guest JWT must see 0 messages under FORCE RLS");
				}
				var beforeGuestRedeemEditor = conn.setSavepoint();
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT spellsource.redeem_authoring_invite_row(?)::text")) {
					ps.setObject(1, editorInviteId);
					assertEquals("42501", assertThrows(SQLException.class, ps::executeQuery).getSQLState(),
							"Keycloak Guest JWT must be rejected when redeeming an EDITOR invite");
				}
				conn.rollback(beforeGuestRedeemEditor);

				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT spellsource.redeem_authoring_invite_row(?)::text")) {
					ps.setObject(1, publicInviteId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						String redeemedJson = rs.getString(1);
						assertTrue(redeemedJson.contains("\"role\": \"VIEWER\"") || redeemedJson.contains("\"role\":\"VIEWER\""));
						assertTrue(redeemedJson.contains("\"isGuest\": true") || redeemedJson.contains("\"isGuest\":true"));
					}
				}
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT parts_json::text FROM spellsource.authoring_chat_messages ORDER BY created_at ASC")) {
					try (ResultSet rs = ps.executeQuery()) {
						StringBuilder all = new StringBuilder();
						int count = 0;
						while (rs.next()) {
							count++;
							all.append(rs.getString(1));
						}
						assertTrue(count >= 1, "Redeemed Keycloak Guest JWT must read shared thread messages via FORCE RLS");
						assertTrue(all.toString().contains("Owner thread 1 msg"));
						assertFalse(all.toString().contains("Owner secret thread 2 msg"),
								"FORCE RLS must isolate sibling thread2 messages from redeemed guest");
					}
				}
				// V57: Redeemed Guest viewer reads project art assets and ONLY shared thread1 stream events (0 secret thread2 stream events)
				try (Statement st = conn.createStatement();
				     ResultSet rs = st.executeQuery("SELECT count(*) FROM spellsource.authoring_art_assets WHERE project_id = '" + projectAId + "'")) {
					assertTrue(rs.next());
					assertTrue(rs.getInt(1) >= 1, "Redeemed guest viewer must read shared project art assets via V57 FORCE RLS");
				}
				try (Statement st = conn.createStatement();
				     ResultSet rs = st.executeQuery("SELECT count(*) FROM spellsource.authoring_art_assets WHERE project_id <> '" + projectAId + "'")) {
					assertTrue(rs.next());
					assertEquals(0, rs.getInt(1), "Redeemed guest viewer must see 0 art assets from unshared projects");
				}
				try (Statement st = conn.createStatement();
				     ResultSet rs = st.executeQuery("SELECT chunk_json::text FROM spellsource.authoring_stream_events")) {
					int evCount = 0;
					StringBuilder evPayload = new StringBuilder();
					while (rs.next()) {
						evCount++;
						evPayload.append(rs.getString(1));
					}
					assertTrue(evCount >= 1, "Redeemed guest viewer must see shared thread stream events and 0 sibling thread stream events");
					assertTrue(evPayload.toString().contains("shared-stream-1"));
					assertFalse(evPayload.toString().contains("secret-stream-2"));
				}
				var beforeGuestWriteMsg = conn.setSavepoint();
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_chat_messages (id, thread_id, project_id, author_sub, role, parts_json, status)
						VALUES (?, ?, ?, 'guest-v-uuid-0009', 'user', '[{"type":"text","text":"spoof"}]'::jsonb, 'COMPLETE')
						""")) {
					ps.setObject(1, UUID.randomUUID());
					ps.setObject(2, threadId);
					ps.setObject(3, projectAId);
					assertThrows(SQLException.class, ps::executeUpdate,
							"Guest JWT must be blocked by FORCE RLS from inserting chat messages");
				}
				conn.rollback(beforeGuestWriteMsg);
				conn.commit();

				// Owner revokes publicInviteId -> trg_cascade_revoked_authoring_invite immediately deletes
				// Guest's via_invite_id membership while preserving User B's direct membership (via_invite_id IS NULL)!
				enterAuthoringAppTx(conn, tokenA);
				try (PreparedStatement ps = conn.prepareStatement(
						"UPDATE spellsource.authoring_share_links SET revoked_at = clock_timestamp() WHERE id = ?")) {
					ps.setObject(1, publicInviteId);
					assertEquals(1, ps.executeUpdate());
				}
				conn.commit();

				enterAuthoringAppTx(conn, tokenGuest);
				try (Statement st = conn.createStatement();
				     ResultSet rs = st.executeQuery("SELECT count(*) FROM spellsource.authoring_chat_messages")) {
					assertTrue(rs.next());
					assertEquals(0, rs.getInt(1),
							"Revoking invite must immediately cut off Guest's FORCE RLS read access");
				}
				conn.rollback();

				// Direct collaborator User B still reads shared thread AND can upgrade to EDITOR via editorInviteId
				// without setting via_invite_id (preserving immunity to future link revocations!)
				enterAuthoringAppTx(conn, tokenB);
				try (Statement st = conn.createStatement();
				     ResultSet rs = st.executeQuery("SELECT count(*) FROM spellsource.authoring_chat_messages WHERE thread_id = '" + threadId + "'")) {
					assertTrue(rs.next());
					assertTrue(rs.getInt(1) >= 1, "Directly invited collaborator User B must retain access after link revocation");
				}
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT spellsource.redeem_authoring_invite_row(?)::text")) {
					ps.setObject(1, editorInviteId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						assertTrue(rs.getString(1).contains("EDITOR"));
					}
				}
				// V57: Thread-level EDITOR (User B) can write stream events on the shared thread under FORCE RLS
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_stream_events (thread_id, project_id, message_id, seq, chunk_json)
						VALUES (?, ?, ?, 99, '{"delta":"collab-editor-stream"}'::jsonb)
						""")) {
					ps.setObject(1, threadId);
					ps.setObject(2, projectAId);
					ps.setObject(3, thread1OwnerMsgId);
					assertEquals(1, ps.executeUpdate());
				}
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT spellsource.get_authoring_thread_participants(?)::text")) {
					ps.setObject(1, threadId);
					try (ResultSet rs = ps.executeQuery()) {
						assertTrue(rs.next());
						String participantsJson = rs.getString(1);
						assertNotNull(participantsJson);
						assertTrue(participantsJson.contains("user-a-uuid-0001"));
						assertTrue(participantsJson.contains("user-b-uuid-0002"));
						assertFalse(participantsJson.contains("guest-v-uuid-0009"));
					}
				}

				// ── V58 Zero-Trust Hardening Assertions ─────────────────────────────────────
				// 1. Thread EDITOR (User B) cannot steal project ownership (`owner_sub`) or archive owner's project
				var beforeOwnerTheft = conn.setSavepoint();
				try (PreparedStatement ps = conn.prepareStatement(
						"UPDATE spellsource.authoring_projects SET owner_sub = 'user-b-uuid-0002' WHERE id = ?")) {
					ps.setObject(1, projectAId);
					assertEquals("42501", assertThrows(SQLException.class, ps::executeUpdate).getSQLState(),
							"Thread EDITOR must be blocked from mutating project owner_sub");
				}
				conn.rollback(beforeOwnerTheft);

				var beforeEditorArchive = conn.setSavepoint();
				try (PreparedStatement ps = conn.prepareStatement(
						"UPDATE spellsource.authoring_projects SET is_archived = true WHERE id = ?")) {
					ps.setObject(1, projectAId);
					assertEquals("42501", assertThrows(SQLException.class, ps::executeUpdate).getSQLState(),
							"Thread EDITOR must be blocked from archiving owner's project");
				}
				conn.rollback(beforeEditorArchive);

				// 2. Non-owner (User B) cannot forge a THREAD/PROJECT share link on Owner A's project
				var beforeForgedLink = conn.setSavepoint();
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_share_links (scope, project_id, thread_id, role, requires_auth, created_by_sub)
						VALUES ('THREAD', ?, ?, 'EDITOR', true, 'user-b-uuid-0002')
						""")) {
					ps.setObject(1, projectAId);
					ps.setObject(2, threadId);
					assertThrows(SQLException.class, ps::executeUpdate,
							"Non-owner must be blocked by FORCE RLS from creating share links on another user's project");
				}
				conn.rollback(beforeForgedLink);

				// 3. Thread EDITOR (User B) cannot spoof `author_sub` as Owner A on `authoring_chat_messages`
				var beforeSpoofAuthor = conn.setSavepoint();
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_chat_messages (id, thread_id, project_id, author_sub, role, parts_json, status)
						VALUES (?, ?, ?, 'user-a-uuid-0001', 'user', '[{"type":"text","text":"spoofed"}]'::jsonb, 'COMPLETE')
						""")) {
					ps.setObject(1, UUID.randomUUID());
					ps.setObject(2, threadId);
					ps.setObject(3, projectAId);
					assertEquals("42501", assertThrows(SQLException.class, ps::executeUpdate).getSQLState(),
							"Collaborator must not be able to spoof another user's author_sub");
				}
				conn.rollback(beforeSpoofAuthor);

				// 4. Cross-project `(thread_id, project_id)` binding on `authoring_thread_members` is blocked by composite FK
				UUID projectBId = UUID.randomUUID();
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_projects (id, owner_sub, slug, title, scope)
						VALUES (?, 'user-b-uuid-0002', ?, 'Attacker Project', 'SINGLE_CARD')
						""")) {
					ps.setObject(1, projectBId);
					ps.setString(2, "attacker-proj-" + projectBId);
					assertEquals(1, ps.executeUpdate());
				}
				var beforeCrossProjectBind = conn.setSavepoint();
				try (PreparedStatement ps = conn.prepareStatement("""
						INSERT INTO spellsource.authoring_thread_members (thread_id, project_id, user_sub, project_owner_sub, role)
						VALUES (?, ?, 'user-b-uuid-0002', 'user-b-uuid-0002', 'EDITOR')
						""")) {
					ps.setObject(1, threadId);
					ps.setObject(2, projectBId);
					assertThrows(SQLException.class, ps::executeUpdate,
							"Composite FK must reject binding victim threadId to attacker projectId");
				}
				conn.rollback(beforeCrossProjectBind);
				conn.commit();

				// 5. Anonymous caller cannot delete rows from `spellsource.published_cards` (`starts_with(id, '')` closed)
				enterAuthoringAppTx(conn, "");
				var beforeAnonLookup = conn.setSavepoint();
				try (PreparedStatement ps = conn.prepareStatement(
						"SELECT user_sub FROM spellsource.lookup_authoring_collaborator('user-a-uuid-0001')")) {
					assertEquals("42501", assertThrows(SQLException.class, ps::executeQuery).getSQLState(),
							"Anonymous caller must be blocked from enumerating collaborators");
				}
				conn.rollback(beforeAnonLookup);
				try (Statement st = conn.createStatement()) {
					assertEquals(0, st.executeUpdate("DELETE FROM spellsource.published_cards WHERE id = '__nonexistent_or_any__'"));
				}
				conn.rollback();

				// 6. DescDeserializer blocks arbitrary non-component JVM class loading / constructor invocation
				assertThrows(Exception.class, () ->
						io.vertx.core.json.Json.decodeValue("""
								{"name":"Gadget Probe","type":"SPELL","heroClass":"ANY","rarity":"COMMON","baseManaCost":1,"description":"x","targetSelection":"NONE","spell":{"class":"DamageSpell","value":{"class":"java.util.ArrayList"}},"collectible":true,"set":"CUSTOM","fileFormatVersion":1}
								""", CardDesc.class),
						"DescDeserializer must reject arbitrary JVM classes outside game component hierarchy");

				// 7. VirtualThreadRoutingContextHandler never leaks WebSocket userOverride into subsequent HTTP/anonymous tasks
				var vtFuture = new java.util.concurrent.CompletableFuture<Void>();
				Thread.ofVirtual().start(() -> {
					try {
						com.hiddenswitch.framework.virtual.VirtualThreadRoutingContextHandler.setUser(
								io.vertx.ext.auth.User.fromName("ws-user-1"));
						assertNotNull(com.hiddenswitch.framework.virtual.VirtualThreadRoutingContextHandler.user());
						com.hiddenswitch.framework.virtual.VirtualThreadRoutingContextHandler.create(rc -> {
							assertNull(com.hiddenswitch.framework.virtual.VirtualThreadRoutingContextHandler.user(),
									"HTTP entry must clear any prior WebSocket userOverride on the virtual thread");
						}).handle(null);
						vtFuture.complete(null);
					} catch (Throwable err) {
						vtFuture.completeExceptionally(err);
					}
				});
				vtFuture.get(5, TimeUnit.SECONDS);
			}
		}
	}

	@Test
	void testSharedCardPlayableDraftMatchAndPermissionChecks() throws Exception {
		AuthoringMatchManager.clearInMemoryStateForTesting();
		String ownerA = "owner-user-1960";
		String viewerB = "viewer-user-1960";
		String projectId = "proj-shared-1960-" + UUID.randomUUID();
		var sharedSpell = buildDamageSpellCard("spell_shared_meteor_1960", "Shared Meteor", 3, 6);
		AuthoringMatchManager.registerRevisionForTesting(
				projectId, "rev-1", ownerA, Map.of("spell_shared_meteor_1960", sharedSpell), null, true);

		// 1. Private project: guest and viewerB are rejected; ownerA succeeds
		ExecutionErrorGuard.expectFailure(
				() -> runOnVertx(() -> AuthoringMatchManager.startSharedAuthoringMatch(null, projectId, "spell_shared_meteor_1960", null)),
				"private");
		ExecutionErrorGuard.expectFailure(
				() -> runOnVertx(() -> AuthoringMatchManager.startSharedAuthoringMatch(viewerB, projectId, "spell_shared_meteor_1960", null)),
				"private");

		// 2. Owner shares project: guest can launch playable match and cast Shared Meteor on enemy hero!
		AuthoringMatchManager.setProjectSharedForTesting(projectId, true);
		AuthoringMatchConnection guestConn = runOnVertx(() ->
				AuthoringMatchManager.startSharedAuthoringMatch(null, projectId, "spell_shared_meteor_1960", null));
		assertNotNull(guestConn.getGameState());
		assertNotNull(guestConn.getActions());
		assertFalse(guestConn.getActions().getAll().isEmpty());

		var liveCtx = AuthoringMatchManager.inspectLiveContextForTesting(guestConn.getSessionId());
		assertInstanceOf(com.hiddenswitch.framework.impl.ServerGameContext.class, liveCtx);
		assertEquals(guestConn.getGameId(), liveCtx.getGameId());
		assertTrue(liveCtx.getPlayer1().getHand().stream().anyMatch(c -> "spell_shared_meteor_1960".equals(c.getCardId())),
				"Shared custom card must be equipped in Player 0's starting hand");

		// The Unity viewer receives the shared game on its own transport.
		var viewerConnection = runOnVertx(() -> AuthoringMatchManager.startSharedAuthoringMatch(
				viewerB, projectId, "spell_shared_meteor_1960", null));
		var activeGame = runOnVertx(() -> vertx.eventBus().<String>request(
				com.hiddenswitch.framework.Games.ADDRESS_IS_IN_GAME + viewerB, ""));
		assertTrue(AuthoringMatchManager.isSeatActive(viewerB, viewerConnection.getSessionId(), viewerConnection.getGameId()));
		assertFalse(AuthoringMatchManager.isSeatActive(ownerA, viewerConnection.getSessionId(), viewerConnection.getGameId()));
		assertFalse(AuthoringMatchManager.isSeatActive(viewerB, viewerConnection.getSessionId(), "wrong-game"));
		assertEquals(viewerConnection.getGameId(), activeGame.body());
		// A transformed card resolves its description through GameContext.current(). Both the
		// GraphQL read and subsequent reconnects run on threads outside the simulation.
		var parked = AuthoringMatchManager.inspectLiveContextForTesting(viewerConnection.getSessionId());
		var transformed = parked.getPlayer1().getHand().get(0);
		var copied = parked.getGameStateCopy().clone();
		assertSame(parked.getCardCatalogue(), net.demilich.metastone.game.GameContext.fromState(copied).getCardCatalogue());
		transformed.setAttribute(Attribute.CARD_ID, transformed.getCardId());
		assertNotNull(runOnVertx(() -> AuthoringMatchManager.getAuthoringMatchState(viewerB, viewerConnection.getSessionId(), null)));
		assertNull(runOnVertx(() -> AuthoringMatchManager.getAuthoringMatchState(ownerA, viewerConnection.getSessionId(), null)));

		// Starting more replies must leave the selected game and its transport undisturbed.
		var launches = runOnVertx(() -> {
			var requests = java.util.stream.IntStream.range(0, 8)
					.mapToObj(i -> AuthoringMatchManager.startSharedAuthoringMatch(
							viewerB, projectId, "spell_shared_meteor_1960", null))
					.toList();
			return io.vertx.core.Future.all(requests).map(result -> requests.stream()
					.map(request -> request.result().getGameId()).toList());
		});
		var address = com.hiddenswitch.framework.Games.ADDRESS_IS_IN_GAME + viewerB;
		String currentGame = runOnVertx(() -> vertx.eventBus().<String>request(address, "")).body();
		assertEquals(viewerConnection.getGameId(), currentGame);
		assertEquals(8, new java.util.HashSet<>(launches).size());
		for (int i = 0; i < launches.size() * 2; i++) {
			assertEquals(currentGame, runOnVertx(() -> vertx.eventBus().<String>request(address, "")).body());
		}

		var conceded = runOnVertx(() -> AuthoringMatchManager.startSharedAuthoringMatch(
				viewerB, projectId, "spell_shared_meteor_1960", null));
		var events = new java.util.concurrent.ConcurrentLinkedQueue<Spellsource.ServerToClientMessage>();
		var requests = new java.util.concurrent.LinkedBlockingQueue<Spellsource.ServerToClientMessage>();
		var streams = runOnVertx(() -> {
			CodecRegistration.register(Spellsource.ClientToServerMessage.getDefaultInstance());
			CodecRegistration.register(Spellsource.ServerToClientMessage.getDefaultInstance());
			var c = vertx.eventBus().<Spellsource.ServerToClientMessage>consumer(Games.getMessagesFromServerAddress(viewerB),
					msg -> {
						if (msg.body().hasEvent()) events.add(msg.body());
						if (msg.body().hasActions()) requests.add(msg.body());
					});
			return c.completion().map(c);
		});
		try {
			runOnVertx(() -> AuthoringMatchManager.connectSeat(viewerB, viewerConnection.getPlayerKey(), viewerConnection.getPlayerSecret()));
			var first = requests.poll(5, TimeUnit.SECONDS);
			assertNotNull(first);
			runOnVertx(() -> AuthoringMatchManager.connectSeat(viewerB, conceded.getPlayerKey(), conceded.getPlayerSecret()));
			var second = requests.poll(5, TimeUnit.SECONDS);
			assertNotNull(second);
			assertNotEquals(first.getId(), second.getId());
			ExecutionErrorGuard.expectFailure(() -> runOnVertx(() -> AuthoringMatchManager.connectSeat(
					ownerA, conceded.getPlayerKey(), conceded.getPlayerSecret())), "unavailable");
			ExecutionErrorGuard.expectFailure(() -> runOnVertx(() -> AuthoringMatchManager.connectSeat(
					viewerB, conceded.getPlayerKey(), viewerConnection.getPlayerSecret())), "unavailable");
			// A deferred click originating on A cannot operate B even when the action index exists on both.
			runOnVertx(() -> GraphQLGameBridge.sendClientMessage(viewerB, Spellsource.ClientToServerMessage.newBuilder()
					.setMessageType(Spellsource.MessageTypeMessage.MessageType.UPDATE_ACTION)
					.setActionIndex(0).setRepliesTo(first.getId()).build()));
			assertNull(requests.poll(250, TimeUnit.MILLISECONDS));
			events.clear();
			var endTurn = second.getActions().getAllList().stream().filter(action -> action.getActionType() == ActionType.END_TURN)
					.findFirst().orElseThrow();
			runOnVertx(() -> GraphQLGameBridge.sendClientMessage(viewerB, Spellsource.ClientToServerMessage.newBuilder()
					.setMessageType(Spellsource.MessageTypeMessage.MessageType.UPDATE_ACTION)
					.setActionIndex(endTurn.getAction()).setRepliesTo(second.getId()).build()));
			var progressed = requests.poll(5, TimeUnit.SECONDS);
			assertNotNull(progressed);
			var actions = events.stream().filter(frame -> frame.getEvent().hasPerformedGameAction()).toList();
			assertTrue(actions.size() >= 2, "Both players must animate their actions before control returns");
			assertTrue(actions.getFirst().getEvent().getIsSourcePlayerLocal());
			assertFalse(actions.getLast().getEvent().getIsSourcePlayerLocal());
			assertEquals(ActionType.END_TURN, actions.getLast().getEvent().getPerformedGameAction().getActionType());
			assertTrue(events.stream().allMatch(frame -> frame.hasGameState() && frame.hasChanges()
					&& frame.getMessageType() == Spellsource.MessageTypeMessage.MessageType.ON_GAME_EVENT));
			assertTrue(actions.getLast().getGameState().getTurnNumber() > actions.getFirst().getGameState().getTurnNumber());
			events.clear();
			assertTrue(progressed.getGameState().getTurnNumber() > second.getGameState().getTurnNumber());
			runOnVertx(() -> AuthoringMatchManager.connectSeat(viewerB, viewerConnection.getPlayerKey(), viewerConnection.getPlayerSecret()));
			var restored = requests.poll(5, TimeUnit.SECONDS);
			assertNotNull(restored);
			assertEquals(first.getGameState().toBuilder().clearTimestamp().build(),
					restored.getGameState().toBuilder().clearTimestamp().build());
			assertEquals(viewerConnection.getGameId(), runOnVertx(() -> vertx.eventBus().<String>request(address, "")).body());
			runOnVertx(() -> AuthoringMatchManager.connectSeat(viewerB, conceded.getPlayerKey(), conceded.getPlayerSecret()));
			var restoredSecond = requests.poll(5, TimeUnit.SECONDS);
			assertNotNull(restoredSecond);
			assertTrue(events.isEmpty(), "Resuming a seat must not replay transient animations");
			assertEquals(progressed.getGameState().toBuilder().clearTimestamp().build(),
					restoredSecond.getGameState().toBuilder().clearTimestamp().build());
		} finally { runOnVertx(streams::unregister); }
		assertNotNull(runOnVertx(() -> AuthoringMatchManager.getAuthoringMatchState(viewerB,
				viewerConnection.getSessionId(), viewerConnection.getGameId())));
		assertNull(runOnVertx(() -> AuthoringMatchManager.getAuthoringMatchState(viewerB,
				viewerConnection.getSessionId(), conceded.getGameId())));
		ExecutionErrorGuard.expectFailure(() -> runOnVertx(() -> AuthoringMatchManager.retireSeat(
				ownerA, viewerConnection.getSessionId(), viewerConnection.getPlayerSecret())), "unavailable");
		assertTrue(runOnVertx(() -> AuthoringMatchManager.retireSeat(
				viewerB, viewerConnection.getSessionId(), viewerConnection.getPlayerSecret())));
		assertNull(runOnVertx(() -> AuthoringMatchManager.getAuthoringMatchState(viewerB, viewerConnection.getSessionId(), null)));
		assertEquals(conceded.getGameId(), runOnVertx(() -> vertx.eventBus().<String>request(address, "")).body());
		var concededContext = AuthoringMatchManager.inspectLiveContextForTesting(conceded.getSessionId());
		var finalMessage = new java.util.concurrent.CompletableFuture<Spellsource.ServerToClientMessage>();
		var updates = runOnVertx(() -> {
			CodecRegistration.register(Spellsource.ServerToClientMessage.getDefaultInstance());
			var consumer = vertx.eventBus().<Spellsource.ServerToClientMessage>consumer(Games.getMessagesFromServerAddress(viewerB));
			consumer.handler(message -> {
				if (message.body().hasGameOver()) finalMessage.complete(message.body());
			});
			return consumer.completion().map(consumer);
		});
		try {
			runOnVertx(() -> vertx.eventBus().request(Games.ADDRESS_CONCEDE_GAME + viewerB, ""));
			var gameOver = finalMessage.get(5, TimeUnit.SECONDS);
			assertTrue(gameOver.hasGameState());
			assertFalse(gameOver.getGameOver().getLocalPlayerWon());
			assertEquals(1, gameOver.getGameOver().getWinningPlayerId());
		} finally {
			runOnVertx(updates::unregister);
		}
		assertTrue(concededContext.getPlayer(0).hasAttribute(Attribute.CONCEDED));
		assertTrue(concededContext.updateAndGetGameOver());
		assertEquals(1, concededContext.getWinner().getId());

		// Wrong secret is rejected
		ExecutionErrorGuard.expectFailure(
				() -> runOnVertx(() -> AuthoringMatchManager.playAuthoringMatchAction(null, guestConn.getSessionId(), "wrong-secret", 0)),
				"not authorized");

		// Find action targeting enemy hero with Shared Meteor and play it via playAuthoringMatchAction!
		int enemyHeroId = liveCtx.getPlayer2().getHero().getId();
		int meteorActionIdx = -1;
		for (var sa : guestConn.getActions().getAll()) {
			if (sa.getTargetKeyToActions() != null) {
				for (var pair : sa.getTargetKeyToActions()) {
					if (pair.getTarget() == enemyHeroId) {
						var srcEntity = guestConn.getGameState().getEntities().stream()
								.filter(e -> e.getId() == sa.getSourceId())
								.findFirst()
								.orElse(null);
						if (srcEntity != null && "spell_shared_meteor_1960".equals(srcEntity.getCardId())) {
							meteorActionIdx = pair.getAction();
							break;
						}
					}
				}
			}
		}
		assertTrue(meteorActionIdx >= 0, "Expected playable Shared Meteor action targeting enemy hero");
		int finalIdx = meteorActionIdx;
		AuthoringMatchSteerResult afterCast = runOnVertx(() ->
				AuthoringMatchManager.playAuthoringMatchAction(null, guestConn.getSessionId(), guestConn.getPlayerSecret(), finalIdx));
		assertTrue(afterCast.getApplied());
		assertEquals(24, liveCtx.getPlayer2().getHero().getHp(), "Casting Shared Meteor must deal 6 damage to enemy hero (30 -> 24)");
	}

	// ─── Helpers ───────────────────────────────────────────────────────────────

	private <T> T runOnVertx(java.util.function.Supplier<io.vertx.core.Future<T>> action) throws Exception {
		var promise = io.vertx.core.Promise.<T>promise();
		vertx.runOnContext(v -> action.get().onComplete(promise));
		return promise.future().toCompletionStage().toCompletableFuture().get(15, TimeUnit.SECONDS);
	}

	private static CardDesc buildDamageSpellCard(String id, String name, int cost, int damage) {
		var desc = new CardDesc();
		desc.setId(id);
		desc.setName(name);
		desc.setType(CardType.SPELL);
		desc.setHeroClass(HeroClass.RED);
		desc.setRarity(Rarity.COMMON);
		desc.setBaseManaCost(cost);
		desc.setDescription("Deal $" + damage + " damage.");
		desc.setTargetSelection(TargetSelection.ANY);
		var spell = new SpellDesc(DamageSpell.class);
		spell.put(SpellArg.VALUE, damage);
		desc.setSpell(spell);
		desc.setCollectible(true);
		desc.setSet("CUSTOM");
		desc.setFileFormatVersion(1);
		return desc;
	}

	private static int findPlayCardOnEnemyHeroActionIndex(String userId, String sessionId, String expectedCardId) {
		List<GameAction> actions = AuthoringMatchManager.getValidPlayerActions(userId, sessionId);
		var ctx = AuthoringMatchManager.inspectLiveContextForTesting(sessionId);
		assertNotNull(ctx);
		int enemyHeroId = ctx.getPlayer2().getHero().getId();
		for (int i = 0; i < actions.size(); i++) {
			GameAction ga = actions.get(i);
			if (ga.getActionType() == ActionType.SPELL || ga.getActionType() == ActionType.SUMMON) {
				Entity src = ga.getSource(ctx);
				if (src != null && expectedCardId.equals(src.getSourceCard().getCardId())) {
					if (ga.getTargetReference() == null || ga.getTargetReference().getId() == enemyHeroId) {
						return i;
					}
				}
			}
		}
		return -1;
	}

	private static String base64UrlUnsigned(BigInteger value) {
		byte[] bytes = value.toByteArray();
		if (bytes.length > 1 && bytes[0] == 0) {
			bytes = Arrays.copyOfRange(bytes, 1, bytes.length);
		}
		return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
	}

	private static String mintRs256Jwt(
			RSAPrivateKey privateKey,
			String kid,
			String issuer,
			String subject,
			long iatEpochSec,
			long expEpochSec
	) throws Exception {
		String header = Base64.getUrlEncoder().withoutPadding().encodeToString(
				new JsonObject().put("alg", "RS256").put("typ", "JWT").put("kid", kid).encode().getBytes(StandardCharsets.UTF_8));
		String payload = Base64.getUrlEncoder().withoutPadding().encodeToString(
				new JsonObject()
						.put("iss", issuer)
						.put("sub", subject)
						.put("aud", "spellsource")
						.put("iat", iatEpochSec)
						.put("exp", expEpochSec)
						.encode().getBytes(StandardCharsets.UTF_8));
		String signingInput = header + "." + payload;
		Signature sig = Signature.getInstance("SHA256withRSA");
		sig.initSign(privateKey);
		sig.update(signingInput.getBytes(StandardCharsets.US_ASCII));
		String sigB64 = Base64.getUrlEncoder().withoutPadding().encodeToString(sig.sign());
		return signingInput + "." + sigB64;
	}

	private static void verifyDeckMembershipVisibility(String jdbcUrl, String tokenA, String tokenB) throws SQLException {
		try (var conn = DriverManager.getConnection(jdbcUrl, "admin", "password"); var sql = conn.createStatement()) {
			conn.setAutoCommit(false);
			sql.execute("""
				insert into spellsource.decks(id, created_by, last_edited_by, deck_type, is_premade)
				select id, owner, owner, 1, id='qa_public' from (values
				  ('qa_public','user-a-uuid-0001'), ('qa_private_a','user-a-uuid-0001'),
				  ('qa_shared','user-a-uuid-0001'), ('qa_revoked','user-a-uuid-0001'),
				  ('qa_private_b','user-b-uuid-0002')) fixtures(id, owner);
				insert into spellsource.cards_in_deck(deck_id, card_id)
				select id, 'minion_beruel' from spellsource.decks where id like 'qa_%';
				insert into spellsource.deck_shares(deck_id, share_recipient_id, trashed_by_recipient)
				values ('qa_shared','user-b-uuid-0002',false),('qa_revoked','user-b-uuid-0002',true)
				""");
			for (String role : java.util.List.of("website", "spellsource_authoring_app")) {
				sql.execute("set local role " + role);
				for (var scenario : java.util.Map.of("", "qa_public", tokenA, "qa_private_a,qa_public,qa_revoked,qa_shared",
						tokenB, "qa_private_b,qa_public,qa_shared").entrySet()) {
					try (var identity = conn.prepareStatement("select set_config('spellsource.jwt', ?, true)")) {
						identity.setString(1, scenario.getKey());
						identity.execute();
					}
					try (var rows = sql.executeQuery("""
						select string_agg(deck_id, ',' order by deck_id) from spellsource.cards_in_deck where deck_id like 'qa_%'
						""")) {
						assertTrue(rows.next());
						assertEquals(scenario.getValue(), rows.getString(1), role);
					}
				}
				sql.execute("reset role");
			}
			conn.rollback();
		}
	}

	@Test
	void testSharedUnitySeatSpectatorHandVisibilityAndDualControllerFirstActionWins() throws Exception {
		AuthoringMatchManager.clearInMemoryStateForTesting();
		String ownerA = "owner-coop-1";
		String editorB = "editor-coop-2";
		String spectatorC = "spectator-coop-3";
		String projectId = "proj-coop-" + UUID.randomUUID();
		var sharedSpell = buildDamageSpellCard("spell_coop_spark", "Co-op Spark", 1, 3);
		AuthoringMatchManager.registerRevisionForTesting(
				projectId, "rev-coop-1", ownerA, Map.of("spell_coop_spark", sharedSpell), null, true);
		AuthoringMatchManager.setProjectSharedForTesting(projectId, true);

		var conn = runOnVertx(() ->
				AuthoringMatchManager.startSharedAuthoringMatch(ownerA, projectId, "spell_coop_spark", null));
		String sessionId = conn.getSessionId();

		// Default spectator visibility is INVITER_HAND_ONLY (never hides both hands)
		assertEquals(
				AuthoringMatchManager.SpectatorHandVisibility.INVITER_HAND_ONLY,
				AuthoringMatchManager.getSpectatorHandVisibility(sessionId));

		var ownerActions = new java.util.concurrent.LinkedBlockingQueue<Spellsource.ServerToClientMessage>();
		var editorActions = new java.util.concurrent.LinkedBlockingQueue<Spellsource.ServerToClientMessage>();
		var editorUpdates = new java.util.concurrent.LinkedBlockingQueue<Spellsource.ServerToClientMessage>();
		var spectatorFrames = new java.util.concurrent.LinkedBlockingQueue<Spellsource.ServerToClientMessage>();
		var spectatorActions = new java.util.concurrent.ConcurrentLinkedQueue<Spellsource.ServerToClientMessage>();

		var consumers = runOnVertx(() -> {
			CodecRegistration.register(Spellsource.ClientToServerMessage.getDefaultInstance());
			CodecRegistration.register(Spellsource.ServerToClientMessage.getDefaultInstance());
			var cOwner = vertx.eventBus().<Spellsource.ServerToClientMessage>consumer(
					Games.getMessagesFromServerAddress(ownerA),
					msg -> { if (msg.body().hasActions()) ownerActions.add(msg.body()); });
			var cEditor = vertx.eventBus().<Spellsource.ServerToClientMessage>consumer(
					Games.getMessagesFromServerAddress(editorB),
					msg -> {
						if (msg.body().hasActions()) editorActions.add(msg.body());
						if (msg.body().hasEvent()) {
							editorUpdates.add(msg.body());
						}
					});
			var cSpec = vertx.eventBus().<Spellsource.ServerToClientMessage>consumer(
					Games.getMessagesFromServerAddress(spectatorC),
					msg -> {
						spectatorFrames.add(msg.body());
						if (msg.body().hasActions()) spectatorActions.add(msg.body());
					});
			return io.vertx.core.Future.all(cOwner.completion(), cEditor.completion(), cSpec.completion())
					.map(ignored -> List.of(cOwner, cEditor, cSpec));
		});

		try {
			// Connect Owner A (primary Seat 0), Editor B (DUAL_CONTROLLER Seat 0), and Spectator C (SPECTATOR)
			runOnVertx(() -> AuthoringMatchManager.connectSeat(ownerA, conn.getPlayerKey(), conn.getPlayerSecret()));
			runOnVertx(() -> AuthoringMatchManager.attachSharedSeatClient(
					editorB, sessionId, AuthoringMatchManager.SeatClientMode.DUAL_CONTROLLER));
			runOnVertx(() -> AuthoringMatchManager.attachSharedSeatClient(
					spectatorC, sessionId, AuthoringMatchManager.SeatClientMode.SPECTATOR));

			assertTrue(AuthoringMatchManager.isSeatActive(editorB, sessionId, conn.getGameId()));
			assertTrue(AuthoringMatchManager.isSeatActive(spectatorC, sessionId, conn.getGameId()));

			// Both Owner A and Dual-Controller Editor B receive the exact same ON_REQUEST_ACTION id
			var ownerReq = ownerActions.poll(5, TimeUnit.SECONDS);
			var editorReq = editorActions.poll(5, TimeUnit.SECONDS);
			assertNotNull(ownerReq, "Primary seat must receive action request");
			assertNotNull(editorReq, "Dual-controller co-pilot must receive identical action request");
			assertEquals(ownerReq.getId(), editorReq.getId());

			// Spectator C receives state updates, NEVER receives ON_REQUEST_ACTION, and under default INVITER_HAND_ONLY
			// sees Seat 0's hand cards (non-empty cardId) while Seat 1's hand cards are censored (empty cardId)
			var specFrame = spectatorFrames.poll(5, TimeUnit.SECONDS);
			assertNotNull(specFrame, "Spectator must receive live game state updates");
			assertTrue(spectatorActions.isEmpty(), "Spectator must never receive interactive action prompts");
			assertTrue(specFrame.getGameState().getEntitiesList().stream()
					.anyMatch(e -> e.getOwner() == 0
							&& e.getLocation().getZone() == Spellsource.ZonesMessage.Zones.HAND
							&& !e.getCardId().isEmpty()),
					"INVITER_HAND_ONLY must reveal Seat 0 (inviter) hand cards");
			assertTrue(specFrame.getGameState().getEntitiesList().stream()
					.filter(e -> e.getOwner() == 1 && e.getLocation().getZone() == Spellsource.ZonesMessage.Zones.HAND)
					.allMatch(e -> e.getCardId().isEmpty()),
					"INVITER_HAND_ONLY must censor Seat 1 (opponent) hand cards");

			// Spectator C attempting to submit UPDATE_ACTION is ignored (pending action remains live)
			vertx.eventBus().send(Games.getMessagesFromClientAddress(spectatorC),
					Spellsource.ClientToServerMessage.newBuilder()
							.setMessageType(MessageType.UPDATE_ACTION)
							.setRepliesTo(ownerReq.getId())
							.setActionIndex(0)
							.build());
			Thread.sleep(150);
			assertNull(AuthoringMatchManager.getLastSeat0ActorSubForTesting(sessionId),
					"Spectator action submission must be strictly ignored");

			// Non-owner Editor B cannot change spectator hand visibility; Owner A can switch to BOTH_HANDS
			ExecutionErrorGuard.expectFailure(
					() -> runOnVertx(() -> AuthoringMatchManager.setSpectatorHandVisibility(
							editorB, sessionId, AuthoringMatchManager.SpectatorHandVisibility.BOTH_HANDS)),
					"forbidden");
			spectatorFrames.clear();
			runOnVertx(() -> AuthoringMatchManager.setSpectatorHandVisibility(
					ownerA, sessionId, AuthoringMatchManager.SpectatorHandVisibility.BOTH_HANDS));
			assertEquals(
					AuthoringMatchManager.SpectatorHandVisibility.BOTH_HANDS,
					AuthoringMatchManager.getSpectatorHandVisibility(sessionId));
			var bothHandsFrame = spectatorFrames.poll(5, TimeUnit.SECONDS);
			assertNotNull(bothHandsFrame, "Spectator must receive refreshed state when switched to BOTH_HANDS");
			assertTrue(bothHandsFrame.getGameState().getEntitiesList().stream()
					.anyMatch(e -> e.getOwner() == 0
							&& e.getLocation().getZone() == Spellsource.ZonesMessage.Zones.HAND
							&& !e.getCardId().isEmpty()),
					"BOTH_HANDS must reveal Seat 0 hand cards");
			assertTrue(bothHandsFrame.getGameState().getEntitiesList().stream()
					.anyMatch(e -> e.getOwner() == 1
							&& e.getLocation().getZone() == Spellsource.ZonesMessage.Zones.HAND
							&& !e.getCardId().isEmpty()),
					"BOTH_HANDS must reveal Seat 1 hand cards");

			// Dual-Controller First-Valid-Action-Wins: Editor B submits first, Owner A submits stale action immediately after
			ownerActions.clear();
			editorActions.clear();
			vertx.eventBus().send(Games.getMessagesFromClientAddress(editorB),
					Spellsource.ClientToServerMessage.newBuilder()
							.setMessageType(MessageType.UPDATE_ACTION)
							.setRepliesTo(editorReq.getId())
							.setActionIndex(0)
							.build());
			vertx.eventBus().send(Games.getMessagesFromClientAddress(ownerA),
					Spellsource.ClientToServerMessage.newBuilder()
							.setMessageType(MessageType.UPDATE_ACTION)
							.setRepliesTo(ownerReq.getId())
							.setActionIndex(0)
							.build());

			// Next action request arrives cleanly (single execution, no double-action error)
			var nextOwnerReq = ownerActions.poll(5, TimeUnit.SECONDS);
			var nextEditorReq = editorActions.poll(5, TimeUnit.SECONDS);
			assertNotNull(nextOwnerReq, "Match must advance cleanly after first valid action wins");
			assertNotNull(nextEditorReq, "Co-pilot must stay in sync after winning action");
			assertNotEquals(ownerReq.getId(), nextOwnerReq.getId());
			assertNotNull(AuthoringMatchManager.getLastSeat0ActorSubForTesting(sessionId));

			// Live role demotion (Scenario 18): demoting Editor B -> SPECTATOR blocks further actions
			runOnVertx(() -> AuthoringMatchManager.setSharedSeatClientMode(
					editorB, sessionId, AuthoringMatchManager.SeatClientMode.SPECTATOR));
			String prevActor = AuthoringMatchManager.getLastSeat0ActorSubForTesting(sessionId);
			vertx.eventBus().send(Games.getMessagesFromClientAddress(editorB),
					Spellsource.ClientToServerMessage.newBuilder()
							.setMessageType(MessageType.UPDATE_ACTION)
							.setRepliesTo(nextOwnerReq.getId())
							.setActionIndex(0)
							.build());
			Thread.sleep(150);
			assertEquals(prevActor, AuthoringMatchManager.getLastSeat0ActorSubForTesting(sessionId),
					"Demoted spectator must not be able to execute actions");

			// Scenario 17: Mid-match art/card hot-reload (transplant) seamlessly transfers Spectator (preserving BOTH_HANDS)
			// and Dual-Controller co-pilot to the new match session without freezing their Unity seats
			runOnVertx(() -> AuthoringMatchManager.setSharedSeatClientMode(
					editorB, sessionId, AuthoringMatchManager.SeatClientMode.DUAL_CONTROLLER));
			var reloadedConn = runOnVertx(() ->
					AuthoringMatchManager.startSharedAuthoringMatch(ownerA, projectId, "spell_coop_spark", null));
			String newSessionId = reloadedConn.getSessionId();
			spectatorFrames.clear();
			editorActions.clear();

			runOnVertx(() -> AuthoringMatchManager.transferSharedClients(sessionId, newSessionId));
			assertTrue(AuthoringMatchManager.isSeatActive(editorB, newSessionId, reloadedConn.getGameId()),
					"Dual-controller co-pilot must be active on transplanted session");
			assertTrue(AuthoringMatchManager.isSeatActive(spectatorC, newSessionId, reloadedConn.getGameId()),
					"Spectator must be active on transplanted session");
			assertEquals(
					AuthoringMatchManager.SpectatorHandVisibility.BOTH_HANDS,
					AuthoringMatchManager.getSpectatorHandVisibility(newSessionId),
					"Transplanted session must preserve BOTH_HANDS spectator visibility");
			var transplantedSpecFrame = spectatorFrames.poll(5, TimeUnit.SECONDS);
			var transplantedEditorReq = editorActions.poll(5, TimeUnit.SECONDS);
			assertNotNull(transplantedSpecFrame, "Spectator must immediately receive transplanted board state");
			assertNotNull(transplantedEditorReq, "Dual-controller must immediately receive transplanted action prompt");
		} finally {
			runOnVertx(() -> AuthoringMatchManager.detachSharedSeatClient(editorB, sessionId));
			runOnVertx(() -> AuthoringMatchManager.detachSharedSeatClient(spectatorC, sessionId));
			for (var c : consumers) {
				runOnVertx(c::unregister);
			}
		}
	}

	@Test
	void testOpenFgaUnifiedMatchSessionAuthorizationAndHttpParity() throws Exception {
		AuthoringMatchManager.clearInMemoryStateForTesting();
		var fga = com.hiddenswitch.framework.impl.OpenFgaClient.inMemory();

		// 1. Verify Java HTTP OpenFgaClient wire contract against a local OpenFGA HTTP server
		HttpServer mockFga = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		mockFga.createContext("/", exchange -> {
			String bodyStr = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
			JsonObject body = bodyStr.isBlank() ? new JsonObject() : new JsonObject(bodyStr);
			String path = exchange.getRequestURI().getPath();
			JsonObject resp = new JsonObject();
			if (path.endsWith("/write")) {
				List<com.hiddenswitch.framework.impl.OpenFgaClient.TupleKey> writes = new ArrayList<>();
				List<com.hiddenswitch.framework.impl.OpenFgaClient.TupleKey> deletes = new ArrayList<>();
				if (body.containsKey("writes")) {
					for (Object o : body.getJsonObject("writes").getJsonArray("tuple_keys")) {
						JsonObject j = (JsonObject) o;
						writes.add(new com.hiddenswitch.framework.impl.OpenFgaClient.TupleKey(
								j.getString("user"), j.getString("relation"), j.getString("object")));
					}
				}
				if (body.containsKey("deletes")) {
					for (Object o : body.getJsonObject("deletes").getJsonArray("tuple_keys")) {
						JsonObject j = (JsonObject) o;
						deletes.add(new com.hiddenswitch.framework.impl.OpenFgaClient.TupleKey(
								j.getString("user"), j.getString("relation"), j.getString("object")));
					}
				}
				fga.writeTuples(writes, deletes);
			} else if (path.endsWith("/check")) {
				JsonObject tk = body.getJsonObject("tuple_key");
				boolean allowed = fga.check(new com.hiddenswitch.framework.impl.OpenFgaClient.TupleKey(
						tk.getString("user"), tk.getString("relation"), tk.getString("object")));
				resp.put("allowed", allowed);
			}
			byte[] out = resp.encode().getBytes(StandardCharsets.UTF_8);
			exchange.getResponseHeaders().add("Content-Type", "application/json");
			exchange.sendResponseHeaders(200, out.length);
			try (var os = exchange.getResponseBody()) { os.write(out); }
			exchange.close();
		});
		mockFga.start();

		try {
			var httpFga = com.hiddenswitch.framework.impl.OpenFgaClient.http(
					"http://127.0.0.1:" + mockFga.getAddress().getPort(), "store-test-1", "model-test-1");
			AuthoringMatchManager.setOpenFgaClientForTesting(httpFga);

			String ownerA = "fga-owner-a";
			String editorB = "fga-editor-b";
			String viewerC = "fga-viewer-c";
			String strangerD = "fga-stranger-d";
			String projectId = "proj-fga-" + UUID.randomUUID();
			String threadId = "thread-fga-" + UUID.randomUUID();
			var spell = buildDamageSpellCard("spell_fga_bolt", "FGA Bolt", 1, 2);
			AuthoringMatchManager.registerRevisionForTesting(
					projectId, "rev-fga-1", ownerA, Map.of("spell_fga_bolt", spell), null, true);
			AuthoringMatchManager.setProjectSharedForTesting(projectId, true);

			var conn = runOnVertx(() ->
					AuthoringMatchManager.startSharedAuthoringMatch(ownerA, projectId, "spell_fga_bolt", null));
			String sessionId = conn.getSessionId();

			// Wire unified OpenFGA v2 tuples: project -> thread -> match_session
			httpFga.writeTuples(List.of(
					new com.hiddenswitch.framework.impl.OpenFgaClient.TupleKey(
							com.hiddenswitch.framework.impl.OpenFgaClient.user(ownerA), "owner",
							com.hiddenswitch.framework.impl.OpenFgaClient.project(projectId)),
					new com.hiddenswitch.framework.impl.OpenFgaClient.TupleKey(
							com.hiddenswitch.framework.impl.OpenFgaClient.project(projectId), "project",
							com.hiddenswitch.framework.impl.OpenFgaClient.thread(threadId)),
					new com.hiddenswitch.framework.impl.OpenFgaClient.TupleKey(
							com.hiddenswitch.framework.impl.OpenFgaClient.project(projectId), "project",
							com.hiddenswitch.framework.impl.OpenFgaClient.matchSession(sessionId)),
					new com.hiddenswitch.framework.impl.OpenFgaClient.TupleKey(
							com.hiddenswitch.framework.impl.OpenFgaClient.thread(threadId), "thread",
							com.hiddenswitch.framework.impl.OpenFgaClient.matchSession(sessionId)),
					new com.hiddenswitch.framework.impl.OpenFgaClient.TupleKey(
							com.hiddenswitch.framework.impl.OpenFgaClient.user(editorB), "editor",
							com.hiddenswitch.framework.impl.OpenFgaClient.thread(threadId)),
					new com.hiddenswitch.framework.impl.OpenFgaClient.TupleKey(
							com.hiddenswitch.framework.impl.OpenFgaClient.user(viewerC), "viewer",
							com.hiddenswitch.framework.impl.OpenFgaClient.thread(threadId))
			), List.of());

			// Stranger D is rejected for both SPECTATOR and DUAL_CONTROLLER by OpenFGA
			ExecutionErrorGuard.expectFailure(
					() -> runOnVertx(() -> AuthoringMatchManager.attachSharedSeatClient(
							strangerD, sessionId, AuthoringMatchManager.SeatClientMode.SPECTATOR)),
					"forbidden");
			ExecutionErrorGuard.expectFailure(
					() -> runOnVertx(() -> AuthoringMatchManager.attachSharedSeatClient(
							strangerD, sessionId, AuthoringMatchManager.SeatClientMode.DUAL_CONTROLLER)),
					"forbidden");

			// Viewer C can attach as SPECTATOR, CANNOT attach as DUAL_CONTROLLER
			runOnVertx(() -> AuthoringMatchManager.attachSharedSeatClient(
					viewerC, sessionId, AuthoringMatchManager.SeatClientMode.SPECTATOR));
			ExecutionErrorGuard.expectFailure(
					() -> runOnVertx(() -> AuthoringMatchManager.attachSharedSeatClient(
							viewerC, sessionId, AuthoringMatchManager.SeatClientMode.DUAL_CONTROLLER)),
					"forbidden");

			// Editor B automatically inherits can_control_seat0 from thread:editor and attaches as DUAL_CONTROLLER
			runOnVertx(() -> AuthoringMatchManager.attachSharedSeatClient(
					editorB, sessionId, AuthoringMatchManager.SeatClientMode.DUAL_CONTROLLER));

			// Switching to BOTH_HANDS writes the unified OpenFGA tuple so Carol gets can_view_both_hands=true
			assertFalse(httpFga.check(new com.hiddenswitch.framework.impl.OpenFgaClient.TupleKey(
					com.hiddenswitch.framework.impl.OpenFgaClient.user(viewerC), "can_view_both_hands",
					com.hiddenswitch.framework.impl.OpenFgaClient.matchSession(sessionId))));
			runOnVertx(() -> AuthoringMatchManager.setSpectatorHandVisibility(
					ownerA, sessionId, AuthoringMatchManager.SpectatorHandVisibility.BOTH_HANDS));
			assertTrue(httpFga.check(new com.hiddenswitch.framework.impl.OpenFgaClient.TupleKey(
					com.hiddenswitch.framework.impl.OpenFgaClient.user(viewerC), "can_view_both_hands",
					com.hiddenswitch.framework.impl.OpenFgaClient.matchSession(sessionId))));

			runOnVertx(() -> AuthoringMatchManager.detachSharedSeatClient(editorB, sessionId));
			runOnVertx(() -> AuthoringMatchManager.detachSharedSeatClient(viewerC, sessionId));
		} finally {
			AuthoringMatchManager.setOpenFgaClientForTesting(null);
			mockFga.stop(0);
		}
	}

	private static String evalSubjectAsAuthoringApp(Connection conn, String jwt, String legacyUserId) throws SQLException {
		conn.rollback();
		try (Statement st = conn.createStatement()) {
			st.execute("SET LOCAL ROLE spellsource_authoring_app");
		}
		try (PreparedStatement ps = conn.prepareStatement(
				"SELECT set_config('spellsource.jwt', ?, true), set_config('user.id', ?, true), auth.subject()")) {
			ps.setString(1, jwt);
			ps.setString(2, legacyUserId);
			try (ResultSet rs = ps.executeQuery()) {
				assertTrue(rs.next());
				return rs.getString(3);
			}
		} finally {
			conn.rollback();
		}
	}

	private static JsonObject appendArtSeries(Connection conn, UUID threadId, String hash) throws SQLException {
		try (var ps = conn.prepareStatement("SELECT spellsource.append_art_series(?, ?::jsonb)")) {
			ps.setObject(1, threadId);
			var item = new JsonObject().put("sha256", hash).put("width", 32).put("height", 48).put("scale", 8);
			ps.setString(2, new JsonArray().add(item).encode());
			try (var result = ps.executeQuery()) {
				assertTrue(result.next());
				return new JsonObject(result.getString(1));
			}
		}
	}

	private static void enterAuthoringAppTx(Connection conn, String jwt) throws SQLException {
		try (Statement st = conn.createStatement()) {
			st.execute("SET LOCAL ROLE spellsource_authoring_app");
		}
		try (PreparedStatement ps = conn.prepareStatement(
				"SELECT set_config('spellsource.jwt', ?, true), set_config('user.id', '', true)")) {
			ps.setString(1, jwt);
			ps.executeQuery().close();
		}
	}

	private static String evalCurrentSubject(Connection conn) throws SQLException {
		try (Statement st = conn.createStatement();
		     ResultSet rs = st.executeQuery("SELECT auth.subject()")) {
			assertTrue(rs.next());
			return rs.getString(1);
		}
	}

	private static JsonObject callCommitPatch(Connection conn, UUID projectId, UUID baseRevId, JsonObject cardsPatch) throws SQLException {
		try (PreparedStatement ps = conn.prepareStatement(
				"SELECT row_to_json(spellsource.commit_project_patch(?, ?, ?::jsonb, NULL, NULL, 'test patch', 'USER_EDIT'))")) {
			ps.setObject(1, projectId);
			ps.setObject(2, baseRevId);
			ps.setString(3, cardsPatch.encode());
			try (ResultSet rs = ps.executeQuery()) {
				assertTrue(rs.next());
				return new JsonObject(rs.getString(1));
			}
		}
	}

	private static final class ExecutionErrorGuard {
		static void expectFailure(ThrowingRunnable runnable, String expectedSubstring) {
			try {
				runnable.run();
				fail("Expected failure containing: " + expectedSubstring);
			} catch (Throwable t) {
				String msg = t.getMessage() != null ? t.getMessage() : t.toString();
				if (t.getCause() != null && t.getCause().getMessage() != null) {
					msg += " | " + t.getCause().getMessage();
				}
				assertTrue(msg.toLowerCase(Locale.ROOT).contains(expectedSubstring.toLowerCase(Locale.ROOT)),
						"Expected error containing '" + expectedSubstring + "', got: " + msg);
			}
		}

		@FunctionalInterface
		interface ThrowingRunnable {
			void run() throws Exception;
		}
	}
}
