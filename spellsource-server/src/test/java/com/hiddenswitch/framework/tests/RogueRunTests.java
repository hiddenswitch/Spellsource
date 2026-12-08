package com.hiddenswitch.framework.tests;

import com.hiddenswitch.framework.Client;
import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.Legacy;
import com.hiddenswitch.framework.Matchmaking;
import com.hiddenswitch.framework.impl.ClusteredGames;
import com.hiddenswitch.framework.impl.RogueManager;
import com.hiddenswitch.framework.schema.spellsource.Routines;
import com.hiddenswitch.framework.schema.spellsource.enums.RogueRunState;
import com.hiddenswitch.framework.schema.spellsource.tables.mappers.RowMappers;
import com.hiddenswitch.framework.schema.spellsource.tables.pojos.RogueRun;
import com.hiddenswitch.framework.tests.impl.FrameworkTestBase;
import com.hiddenswitch.spellsource.rpc.Spellsource;
import io.vertx.core.*;
import io.vertx.junit5.Timeout;
import io.vertx.junit5.VertxTestContext;
import net.demilich.metastone.game.entities.heroes.HeroClass;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.TimeUnit;

import static com.hiddenswitch.framework.schema.spellsource.Tables.ROGUE_RUN;
import static io.vertx.await.Async.await;
import static org.junit.jupiter.api.Assertions.*;

public class RogueRunTests extends FrameworkTestBase {


	@Test
	public void reviewedCommunityTreasuresCountOffersAndPicks(Vertx vertx, VertxTestContext ctx) {
		testVirtual(vertx, ctx, () -> {
			RogueManager.initCardCatalogue();
			await(startGateway(vertx));
			var author = new Client(vertx);
			var player = new Client(vertx);
			await(author.createAndLogin());
			await(player.createAndLogin());
			var authorId = author.getUserEntity().getId();
			var db = Environment.sqlClient();
			var ids = await(db.preparedQuery("""
				with project as (
				  insert into spellsource.authoring_projects(owner_sub,slug,title) values ($1,'treasures','Treasures') returning id
				), revision as (
				  insert into spellsource.authoring_revisions(project_id,author_sub,revision_number)
				  select id,$1,1 from project returning id
				)
				insert into spellsource.rogue_treasure_submissions(revision_id,submitted_by,card_key,card_desc)
				select revision.id,$1,'card' || n,jsonb_build_object('name','Treasure ' || n,'type','MINION',
				  'baseAttack',2,'baseHp',3,'baseManaCost',1,'rarity','COMMON')
				from revision, generate_series(1,4) n returning reward_card_id
				""").execute(io.vertx.sqlclient.Tuple.of(authorId)));
			var approved = new ArrayList<String>();
			for (var row : ids) approved.add(row.getString(0));
			var pending = approved.remove(3);
			await(db.preparedQuery("update spellsource.rogue_treasure_submissions set review_status='APPROVED' where reward_card_id=any($1)")
				.execute(io.vertx.sqlclient.Tuple.of((Object)approved.toArray(String[]::new))));
			try {
				var own = await(startRogueRun(authorId));
				assertTrue(Arrays.stream(await(RogueManager.currentRogueChoice(own.getId())).getCards()).noneMatch(approved::contains));
				var run = await(startRogueRun(player.getUserEntity().getId()));
				var choice = await(RogueManager.currentRogueChoice(run.getId()));
				assertEquals(approved.stream().sorted().toList(), Arrays.stream(choice.getCards()).sorted().toList());
				assertArrayEquals(choice.getCards(), await(RogueManager.currentRogueChoice(run.getId())).getCards());
				String picked = choice.getCards()[1];
				await(RogueManager.makeRogueChoice(choice.getId(), List.of(1)));
				assertTrue(await(Environment.callRoutine(Routines.getCardsInDeck(run.getDeck())).execute(row -> row.getString(0))).contains(picked));
				var stats = await(db.preparedQuery("select reward_card_id, offers, picks from spellsource.rogue_treasure_submissions where submitted_by=$1")
					.execute(io.vertx.sqlclient.Tuple.of(authorId)));
				for (var row : stats) {
					assertEquals(pending.equals(row.getString(0)) ? 0L : 1L, row.getLong("offers"));
					assertEquals(picked.equals(row.getString(0)) ? 1L : 0L, row.getLong("picks"));
				}

				// Replay a small rerollable offer against a fixed history and seed.
				var nextRun = await(startRogueRun(player.getUserEntity().getId()));
				var nextChoice = await(RogueManager.currentRogueChoice(nextRun.getId()));
				await(db.preparedQuery("update spellsource.rogue_treasure_submissions set offers=1000, picks=case when reward_card_id=$1 then 1000 else 0 end where submitted_by=$2")
					.execute(io.vertx.sqlclient.Tuple.of(picked, authorId)));
				await(db.preparedQuery("update spellsource.rogue_choice set cards=cards[1:1], can_reroll=true where id=$1")
					.execute(io.vertx.sqlclient.Tuple.of(nextChoice.getId())));
				await(RogueManager.updateRogueRun(nextRun.getId(), r -> r.set(ROGUE_RUN.GOLD, 32)));
				int popularOffers = 0;
				for (int draw = 0; draw < 32; draw++) {
					await(RogueManager.reroll(nextChoice.getId()));
					if (picked.equals(await(RogueManager.currentRogueChoice(nextRun.getId())).getCards()[0])) popularOffers++;
				}
				assertTrue(popularOffers > 16, "The frequently picked treasure should win most of the seeded draws: " + popularOffers);

			} finally {
				await(db.preparedQuery("update spellsource.rogue_treasure_submissions set review_status='REJECTED' where submitted_by=$1")
					.execute(io.vertx.sqlclient.Tuple.of(authorId)));
			}
		});
	}

	private static List<String> bossNames(long runId, String viewer) {
		var names = org.jooq.impl.DSL.field("(select spellsource.rogue_run_boss_names(r) from spellsource.rogue_run r where id = {0})",
			String[].class, org.jooq.impl.DSL.val(runId));
		return Arrays.asList(await(Environment.callRoutine(names).withUserId(viewer).execute(row -> row.getArrayOfStrings(0))));
	}

	@Test
	public void bossPreviewBecomesThePlayedDeckAndHistorySurvivesRetries(Vertx vertx, VertxTestContext ctx) {
		testVirtual(vertx, ctx, () -> {
			RogueManager.initCardCatalogue();
			var client = new Client(vertx);
			await(startGateway(vertx));
			await(client.createAndLogin());
			var owner = client.getUserEntity().getId();
			var runId = await(RogueManager.startRogueRun(HeroClass.TEST, 77L, owner));
			var run = await(RogueManager.getRogueRun(runId));
			var opening = bossNames(run.getId(), owner);
			assertEquals(2, opening.size(), "Only the current and next boss are revealed at the start");
			assertTrue(opening.stream().noneMatch(String::isBlank));
			assertTrue(bossNames(run.getId(), java.util.UUID.randomUUID().toString()).isEmpty());
			run = await(RogueManager.makeAnyChoices(run.getId()));
			run = await(RogueManager.progressRun(run, true));
			var advanced = bossNames(run.getId(), owner);
			assertEquals(3, advanced.size());
			assertEquals(opening, advanced.subList(0, 2), "The preview becomes the actual second boss");
			var expected = Legacy.getPremadeDecks().stream().filter(deck -> opening.get(1).equals(deck.getName())).findFirst().orElseThrow();
			var cards = await(Environment.callRoutine(Routines.getCardsInDeck(run.getOpponentDeck())).execute(row -> row.getString(0)));
			var expectedCards = new ArrayList<>(expected.getCardIds());
			expectedCards.add("level_2");
			assertEquals(expectedCards.stream().sorted().toList(), cards.stream().sorted().toList());
			run = await(RogueManager.progressRun(run, false));
			assertEquals(advanced, bossNames(run.getId(), owner));
			// Reproduce an active run immediately after migration: only its current deck was recoverable.
			await(Environment.sqlClient().preparedQuery("delete from spellsource.rogue_boss_encounter where run_id = $1 and level <> 2")
				.execute(io.vertx.sqlclient.Tuple.of(run.getId())));
			RogueManager.fillMissingBossPreviews();
			var recovered = bossNames(run.getId(), owner);
			assertNull(recovered.get(0));
			assertEquals(advanced.get(1), recovered.get(1));
			assertNotNull(recovered.get(2));
			RogueManager.fillMissingBossPreviews();
			assertEquals(recovered, bossNames(run.getId(), owner));
		});
	}

	@Test
	public void testStartRogueRun(Vertx vertx, VertxTestContext vertxTestContext) {
		testVirtual(vertx, vertxTestContext, () -> {
			RogueManager.initCardCatalogue();

			var client = new Client(vertx);
			await(startGateway(vertx));
			await(client.createAndLogin());
			var userId = client.getUserEntity().getId();

			var rogueRun = await(startRogueRun(userId));

			assertEquals(0L, (long) rogueRun.getSeed(), "Seed should be 0");
			assertEquals(userId, rogueRun.getPlayer(), "UserId should match");

			var cardsInDeck =
				await(Environment.callRoutine(Routines.getCardsInDeck(rogueRun.getDeck())).execute(row -> row.getString(0)));

			assertFalse(cardsInDeck.isEmpty(), "Deck should have cards");


			rogueRun = await(RogueManager.makeAnyChoices(rogueRun.getId()));

			assertEquals(RogueRunState.PRE_MATCH, rogueRun.getState(), "Should have pre match state");
		});
	}

	@Test
	public void testRogueRunChoice(Vertx vertx, VertxTestContext vertxTestContext) {
		testVirtual(vertx, vertxTestContext, () -> {
			RogueManager.initCardCatalogue();

			var client = new Client(vertx);
			await(startGateway(vertx));
			await(client.createAndLogin());
			var userId = client.getUserEntity().getId();

			var rogueRun = await(startRogueRun(userId));

			var cardsBefore =
				await(Environment.callRoutine(Routines.getCardsInDeck(rogueRun.getDeck())).execute(row -> row.getString(0)));

			var rogueChoice = await(RogueManager.addNewRogueChoice(rogueRun.getId(), new String[]{"rogue_chosen_test"}, -1,
				1));

			assertNotEquals(null, rogueChoice.getCards(), "rogue choice should have cards");

			await(RogueManager.updateRogueRun(rogueRun.getId(), r -> r.set(ROGUE_RUN.STATE, RogueRunState.CHOICE)));

			await(RogueManager.makeRogueChoice(rogueChoice.getId(), List.of(0)));

			var cardsAfter =
				await(Environment.callRoutine(Routines.getCardsInDeck(rogueRun.getDeck())).execute(row -> row.getString(0)));
			var deckAfter = await(Legacy.getDeck(RogueManager.cardCatalogue, rogueRun.getDeck(), rogueRun.getPlayer()));

			assertEquals(cardsBefore.size() + 2, cardsAfter.size(), "Expected 2 new cards to be added");
			assertFalse(cardsAfter.stream().anyMatch("rogue_chosen_test"::equals));
			assertEquals(cardsAfter.size(), deckAfter.getCollection().getInventoryCount(), "legacy getdeck gets all cards");


			var anotherChoice = await(RogueManager.addNewRogueChoice(rogueRun.getId(), new String[]{
				"rogue_another_choice_test"}, -1, 1));

			await(RogueManager.updateRogueRun(rogueRun.getId(), r -> r.set(ROGUE_RUN.STATE, RogueRunState.CHOICE)));
			await(RogueManager.makeRogueChoice(anotherChoice.getId(), List.of(0)));

			var cardsAfterAgain =
				await(Environment.callRoutine(Routines.getCardsInDeck(rogueRun.getDeck())).execute(row -> row.getString(0)));

			assertEquals(cardsAfter.size(), cardsAfterAgain.size(), "Same amount of cards");

			var newChoice =
				await(Environment.callRoutine(Routines.currentRogueChoice(rogueRun.getId())).execute(RogueManager.rogueChoiceMapper()));

			assertArrayEquals(new String[]{"minion_test_1_3", "spell_test_1_aoe", "weapon_test_1_1"}, newChoice.getCards());
			await(RogueManager.makeRogueChoice(newChoice.getId(), List.of(0)));

			var cardsAfterAgain2 =
				await(Environment.callRoutine(Routines.getCardsInDeck(rogueRun.getDeck())).execute(row -> row.getString(0)));

			assertEquals(cardsAfterAgain.size() + 1, cardsAfterAgain2.size(), "Now added another card");

			assertTrue(cardsAfterAgain2.stream().anyMatch("minion_test_1_3"::equals));
		});
	}

	@Test
	@Timeout(value = 30, timeUnit = TimeUnit.SECONDS)
	public void testRogueRunMatch(Vertx vertx, VertxTestContext vertxTestContext) {
		testVirtual(vertx, vertxTestContext, () -> {
			RogueManager.initCardCatalogue();

			var client = new Client(vertx);
			await(startGateway(vertx));
			await(startMatchmakingServices(vertx));
			await(client.createAndLogin());
			var userId = client.getUserEntity().getId();

			var rogueRun = await(startRogueRun(userId));

			await(RogueManager.makeAnyChoices(rogueRun.getId()));

			assertEquals(RogueRunState.PRE_MATCH, await(RogueManager.getRogueRun(rogueRun.getId())).getState(), "Rogue run " +
				"should be in in pre game state");

			var stream =
				await(client.matchmaking().enqueue(matchmaking -> matchmaking.write(Spellsource.MatchmakingQueuePutRequest.newBuilder().setQueueId("rogueRun").setDeckId(rogueRun.getDeck()).setBotDeckId(rogueRun.getOpponentDeck()).build())));

			var responded = Promise.<Spellsource.MatchmakingQueuePutResponse>promise();
			stream.handler(responded::complete);
			await(responded.future());

			await(Environment.sleep(200));

			assertEquals(RogueRunState.IN_MATCH, await(RogueManager.getRogueRun(rogueRun.getId())).getState(),
				"Rogue run should now be in in game state");

			await(client.playUntilGameOver());

			await(Environment.sleep(200));

			assertNotEquals(RogueRunState.IN_MATCH, await(RogueManager.getRogueRun(rogueRun.getId())).getState(), "Rogue run" +
				" should now be in post game state");
		});
	}

	@Test
	public void testTrashCard(Vertx vertx, VertxTestContext vertxTestContext) {
		testVirtual(vertx, vertxTestContext, () -> {
			RogueManager.initCardCatalogue();

			var client = new Client(vertx);
			await(startGateway(vertx));
			await(client.createAndLogin());
			var userId = client.getUserEntity().getId();

			var rogueRun = await(startRogueRun(userId));

			var cardsInDeck =
				await(Environment.callRoutine(Routines.getCardsInDeck(rogueRun.getDeck())).execute(row -> row.getString(0)));

			var lengthBefore = cardsInDeck.size();
			var firstCard = cardsInDeck.getFirst();

			await(RogueManager.trashCard(rogueRun.getId(), firstCard));

			var newCardsInDeck =
				await(Environment.callRoutine(Routines.getCardsInDeck(rogueRun.getDeck())).execute(row -> row.getString(0)));

			assertEquals(lengthBefore - 1, newCardsInDeck.size());
		});
	}

	@Test
	public void testAfterMatchChoices(Vertx vertx, VertxTestContext vertxTestContext) {
		testVirtual(vertx, vertxTestContext, () -> {
			RogueManager.initCardCatalogue();

			var client = new Client(vertx);
			await(startGateway(vertx));
			await(startMatchmakingServices(vertx));
			await(client.createAndLogin());
			var userId = client.getUserEntity().getId();

			var rogueRun = await(startRogueRun(userId));

			// Finish the starting equipment choice before entering the boss match.
			var startingEquipment = await(RogueManager.currentRogueChoice(rogueRun.getId()));
			await(RogueManager.makeRogueChoice(startingEquipment.getId(), List.of()));
			assertEquals(RogueRunState.PRE_MATCH, await(RogueManager.getRogueRun(rogueRun.getId())).getState());

			// No cards to ensure opponent will lose
			await(Environment.callRoutine(Routines.setCardsInDeck(rogueRun.getOpponentDeck(), new String[0])).execute(RowMappers.getCardsInDeckMapper()));

			var stream =
				await(client.matchmaking().enqueue(matchmaking -> matchmaking.write(Spellsource.MatchmakingQueuePutRequest.newBuilder().setQueueId("rogueRun").setDeckId(rogueRun.getDeck()).setBotDeckId(rogueRun.getOpponentDeck()).build())));

			var responded = Promise.<Spellsource.MatchmakingQueuePutResponse>promise();
			stream.handler(responded::complete);
			await(responded.future());

			await(client.playUntilGameOver());
			await(Environment.sleep(200));

			var treasure = await(RogueManager.currentRogueChoice(rogueRun.getId()));
			assertEquals(1, treasure.getPackSize());
			await(RogueManager.makeRogueChoice(treasure.getId(), List.of(0)));

			var reward = await(RogueManager.currentRogueChoice(rogueRun.getId()));
			int packSize = reward.getPackSize();
			assertTrue(packSize >= 3 && packSize <= 5);
			assertEquals(3 * packSize, reward.getCards().length);
			assertEquals(1, reward.getCanPick());
			var expectedCards = new ArrayList<>(await(Environment.callRoutine(Routines.getCardsInDeck(rogueRun.getDeck()))
				.execute(row -> row.getString(0))));
			expectedCards.addAll(Arrays.asList(reward.getCards()).subList(packSize, 2 * packSize));

			// Selecting any card in the middle pack awards exactly that pack.
			await(RogueManager.makeRogueChoice(reward.getId(), List.of(packSize + 1)));
			var actualCards = await(Environment.callRoutine(Routines.getCardsInDeck(rogueRun.getDeck()))
				.execute(row -> row.getString(0)));
			assertEquals(expectedCards.stream().sorted().toList(), actualCards.stream().sorted().toList());
			assertEquals(RogueRunState.PRE_MATCH, await(RogueManager.getRogueRun(rogueRun.getId())).getState());
		});
	}


	private Future<RogueRun> startRogueRun(String userId) {
		var rogueId = await(RogueManager.startRogueRun(HeroClass.TEST, 0L, userId));

		return RogueManager.getRogueRun(rogueId);
	}

	protected Future<Void> startMatchmakingServices(Vertx vertx) {
		await(vertx.deployVerticle(new Matchmaking(),
			new DeploymentOptions().setThreadingModel(ThreadingModel.VIRTUAL_THREAD)));
		await(vertx.deployVerticle(new ClusteredGames(),
			new DeploymentOptions().setThreadingModel(ThreadingModel.VIRTUAL_THREAD)));

		return Future.succeededFuture();
	}

	@Test
	public void testRoutineCallerFromEventLoopAndUpgradeAndProgressIsolation(Vertx vertx, VertxTestContext vertxTestContext) {
		testVirtual(vertx, vertxTestContext, () -> {
			RogueManager.initCardCatalogue();

			var client = new Client(vertx);
			await(startGateway(vertx));
			await(client.createAndLogin());
			var userId = client.getUserEntity().getId();

			// 1. Calling RoutineCaller with userId from a real EventLoop context must not crash with "Cannot be called on a Vert.x event-loop thread"
			var eventLoopDone = Promise.<RogueRun>promise();
			var eventLoopCtx = ((io.vertx.core.internal.VertxInternal) vertx).createEventLoopContext();
			eventLoopCtx.runOnContext(_ -> {
				Environment.callRoutine(Routines.startRogueRun(HeroClass.TEST, 0L))
						.withUserId(userId)
						.execute(RowMappers.getRogueRunMapper())
						.onComplete(eventLoopDone);
			});
			var elRun = await(eventLoopDone.future());
			assertNotNull(elRun.getId(), "RoutineCaller with userId must succeed from EventLoop context");

			// Verify RoutineCaller rolls back cleanly when SET LOCAL role fails inside transaction
			var rollbackFuture = Environment.callRoutine(Routines.startRogueRun(HeroClass.TEST, 0L))
					.withRole("nonexistent_role_for_rollback_test")
					.execute(RowMappers.getRogueRunMapper());
			assertThrows(Exception.class, () -> await(rollbackFuture));

			// 2. Two Rogue runs must have isolated level_X cards when one progresses
			var client2 = new Client(vertx);
			await(client2.createAndLogin());
			var userId2 = client2.getUserEntity().getId();

			var run1 = await(startRogueRun(userId));
			var run2 = await(startRogueRun(userId2));

			await(RogueManager.skipBoss(run1.getId()));

			var run1Cards = await(Environment.callRoutine(Routines.getCardsInDeck(run1.getDeck())).execute(row -> row.getString(0)));
			var run2Cards = await(Environment.callRoutine(Routines.getCardsInDeck(run2.getDeck())).execute(row -> row.getString(0)));
			assertTrue(run1Cards.contains("level_2"), "Run 1 should advance to level_2");
			var opponentCards = await(Environment.callRoutine(Routines.getCardsInDeck(run1.getOpponentDeck())).execute(row -> row.getString(0)));
			assertEquals(List.of("level_2"), opponentCards.stream().filter(card -> card.startsWith("level_")).toList(),
					"The next boss should play at the new encounter level");
			assertTrue(run2Cards.contains("level_1"), "Run 2 must still have level_1 (not overwritten by Run 1's progressRun)");
			assertFalse(run2Cards.contains("level_2"), "Run 2 must not be corrupted with level_2");

			// 3. upgradeCard must actually replace the card in run1's deck and invalidate the Legacy deck cache
			var upgradableCard = RogueManager.cardCatalogue.getAll().stream()
					.filter(c -> c.hasAttribute(net.demilich.metastone.game.cards.Attribute.UPGRADE))
					.findFirst()
					.orElseThrow();
			var upgradedCardId = (String) upgradableCard.getAttribute(net.demilich.metastone.game.cards.Attribute.UPGRADE);
			await(Environment.callRoutine(Routines.setCardsInDeck(run1.getDeck(), new String[]{upgradableCard.getCardId(), "level_2"}))
					.execute(RowMappers.getCardsInDeckMapper()));
			await(RogueManager.updateRogueRun(run1.getId(), r -> r.set(ROGUE_RUN.GOLD, 20)));
			// Warm Legacy deck cache before upgrading
			await(Legacy.getDeck(RogueManager.cardCatalogue, run1.getDeck(), run1.getPlayer()));

			await(RogueManager.upgradeCard(run1.getId(), upgradableCard.getCardId()));

			var cardsAfterUpgrade = await(Environment.callRoutine(Routines.getCardsInDeck(run1.getDeck())).execute(row -> row.getString(0)));
			assertTrue(cardsAfterUpgrade.contains(upgradedCardId), "Deck must contain the upgraded card ID");
			assertFalse(cardsAfterUpgrade.contains(upgradableCard.getCardId()), "Original un-upgraded card should be replaced");
			var cachedDeckAfterUpgrade = await(Legacy.getDeck(RogueManager.cardCatalogue, run1.getDeck(), run1.getPlayer()));
			assertTrue(cachedDeckAfterUpgrade.getCollection().getInventoryList().stream().anyMatch(c -> upgradedCardId.equals(c.getEntity().getCardId())),
					"Legacy deck cache must be invalidated on upgradeCard");
		});
	}

	@Test
	public void testRogueRunLifecycleAndDeckIsolation(Vertx vertx, VertxTestContext vertxTestContext) {
		testVirtual(vertx, vertxTestContext, () -> {
			RogueManager.initCardCatalogue();

			var client1 = new Client(vertx);
			var client2 = new Client(vertx);
			await(startGateway(vertx));
			await(client1.createAndLogin());
			await(client2.createAndLogin());
			var userId1 = client1.getUserEntity().getId();
			var userId2 = client2.getUserEntity().getId();

			var run1 = await(startRogueRun(userId1));

			// 1. Rogue Run deck must NOT pollute Constructed deck lists (Legacy.getAllValidDeckIds)
			var validDecks1 = await(Legacy.getAllValidDeckIds(userId1));
			assertFalse(validDecks1.contains(run1.getDeck()),
					"Rogue Run deck must not be returned by Legacy.getAllValidDeckIds (Constructed deck list)");
			// Yet Legacy.getDeck by ID must still succeed for the owner
			var fetchedRogueDeck = await(Legacy.getDeck(RogueManager.cardCatalogue, run1.getDeck(), userId1));
			assertEquals(run1.getDeck(), fetchedRogueDeck.getCollection().getId());

			// 2. Another user (userId2) must NOT be able to end userId1's Rogue Run via end_rogue_run
			await(Environment.callRoutine(Routines.endRogueRun(run1.getId()))
					.withUserId(userId2)
					.execute(RowMappers.getRogueRunMapper()));
			var run1AfterUnauthorizedEnd = await(RogueManager.getRogueRun(run1.getId()));
			assertNotEquals(RogueRunState.FINISHED, run1AfterUnauthorizedEnd.getState(),
					"Another user must not be able to end userId1's Rogue Run");

			// 3. When userId1 ends run1 and starts run2, current_rogue_run() must return run2 (not finished run1)
			var endedRun1 = await(Environment.callRoutine(Routines.endRogueRun(run1.getId()))
					.withUserId(userId1)
					.execute(RowMappers.getRogueRunMapper()));
			assertEquals(RogueRunState.FINISHED, endedRun1.getState());
			assertNotNull(endedRun1.getEndedAt(), "Ended run must have endedAt set");

			var run2Id = await(RogueManager.startRogueRun(HeroClass.TEST, 77L, userId1));
			var run2 = await(RogueManager.getRogueRun(run2Id));
			var currentRun = await(Environment.callRoutine(Routines.currentRogueRun())
					.withUserId(userId1)
					.execute(RowMappers.getRogueRunMapper()));
			assertNotNull(currentRun, "current_rogue_run must return active run");
			assertEquals(run2.getId(), currentRun.getId(),
					"current_rogue_run must return the active run2, not the finished run1");

			// 4. trashCard / upgradeCard must reject FINISHED runs
			var run1Cards = await(Environment.callRoutine(Routines.getCardsInDeck(run1.getDeck())).execute(row -> row.getString(0)));
			assertThrows(Exception.class, () -> await(RogueManager.trashCard(run1.getId(), run1Cards.getFirst())),
					"trashCard must not allow mutating a FINISHED run");

			// 5. check_rogue_game_end with a NULL winning_user (draw/aborted game) must NOT count as defeating the boss
			var gameId = await(Environment.withExecutor(executor -> executor.findOneRow(dsl -> dsl
					.insertInto(com.hiddenswitch.framework.schema.spellsource.Tables.GAMES)
					.defaultValues()
					.returningResult(com.hiddenswitch.framework.schema.spellsource.Tables.GAMES.ID)))).getLong(0);
			await(RogueManager.handleGameStart(run2.getDeck(), gameId));
			var run2InMatch = await(RogueManager.getRogueRun(run2.getId()));
			assertEquals(RogueRunState.IN_MATCH, run2InMatch.getState());
			var livesBefore = run2InMatch.getLives();
			var bossesBefore = run2InMatch.getBossesDefeated();
			var opponentCards = Routines.getCardsInDeck(run2InMatch.getOpponentDeck());
			var cardsBefore = await(Environment.callRoutine(opponentCards).execute(row -> row.getString(0)));

			await(RogueManager.handleGameEnd(gameId, null));
			var run2AfterDraw = await(RogueManager.getRogueRun(run2.getId()));
			assertEquals(bossesBefore, run2AfterDraw.getBossesDefeated(),
					"A draw/aborted game (winningUser == null) must NOT increment bossesDefeated");
			assertEquals(livesBefore - 1, run2AfterDraw.getLives(),
					"A non-win (winningUser == null) must decrement lives");

			assertEquals(RogueRunState.PRE_MATCH, run2AfterDraw.getState());
			await(RogueManager.handleGameEnd(gameId, null));
			assertEquals(run2AfterDraw.getLives(), await(RogueManager.getRogueRun(run2.getId())).getLives(),
					"A duplicate draw must not consume another life");
			assertEquals(run2InMatch.getSeedState(), run2AfterDraw.getSeedState(), "Retrying a boss must preserve the encounter seed");
			var cardsAfter = await(Environment.callRoutine(Routines.getCardsInDeck(run2AfterDraw.getOpponentDeck())).execute(row -> row.getString(0)));
			assertEquals(cardsBefore.stream().sorted().toList(), cardsAfter.stream().sorted().toList());

			// Finish the last boss through the game-end handler, then repeat its delivery.
			await(RogueManager.updateRogueRun(run2.getId(), r -> r.set(ROGUE_RUN.BOSSES_DEFEATED, RogueManager.WIN_COUNT - 1)));
			await(RogueManager.handleGameStart(run2.getDeck(), gameId));
			var victory = await(RogueManager.handleGameEnd(gameId, run2.getPlayer()));
			assertEquals(run2.getId(), victory.getId());
			assertEquals(RogueRunState.FINISHED, victory.getState());
			assertEquals(RogueManager.WIN_COUNT, victory.getBossesDefeated());
			assertNotNull(victory.getEndedAt());
			// Delayed start and loss callbacks must not reopen or damage a completed run.
			await(RogueManager.handleGameStart(run2.getDeck(), gameId));
			await(RogueManager.handleGameEnd(gameId, null));
			var stillFinished = await(RogueManager.getRogueRun(run2.getId()));
			assertEquals(RogueRunState.FINISHED, stillFinished.getState());
			assertEquals(victory.getLives(), stillFinished.getLives());
			var repeated = await(RogueManager.handleGameEnd(gameId, run2.getPlayer()));
			assertEquals(victory.getBossesDefeated(), repeated.getBossesDefeated());
			assertEquals(victory.getEndedAt(), repeated.getEndedAt());
		});
	}

	@Test
	@Timeout(value = 30, timeUnit = TimeUnit.SECONDS)
	public void testAuthorRogueChoiceCardPersistenceIsolationAndMatch(Vertx vertx, VertxTestContext vertxTestContext) {
		testVirtual(vertx, vertxTestContext, () -> {
			RogueManager.initCardCatalogue();

			var client1 = new Client(vertx);
			var client2 = new Client(vertx);
			await(startGateway(vertx));
			await(startMatchmakingServices(vertx));
			await(client1.createAndLogin());
			await(client2.createAndLogin());
			var userId1 = client1.getUserEntity().getId();
			var userId2 = client2.getUserEntity().getId();

			var rogueRun = await(startRogueRun(userId1));
			var currentChoice = await(RogueManager.currentRogueChoice(rogueRun.getId()));
			assertNotNull(currentChoice, "New run should start with an active choice");

			// Cross-user isolation: userId2 must be rejected when attempting to author onto userId1's choice
			var unauthorizedInput = new com.hiddenswitch.framework.graphql.AuthorRogueChoiceCardInput(
					currentChoice.getId(),
					"Hijacked Treasure",
					"MINION",
					2,
					2,
					2,
					"Guard.",
					null);
			assertThrows(Exception.class,
					() -> await(RogueManager.authorRogueChoiceCard(userId2, unauthorizedInput, null)),
					"Another user must not be able to author a card into userId1's Rogue Run");

			var deckBefore = await(Environment.callRoutine(Routines.getCardsInDeck(rogueRun.getDeck()))
					.execute(row -> row.getString(0)));

			var validInput = new com.hiddenswitch.framework.graphql.AuthorRogueChoiceCardInput(
					currentChoice.getId(),
					"Runeforged Guardian",
					"MINION",
					3,
					4,
					5,
					"Guard. Opener: Gain 5 Armor.",
					null);
			var payload = await(RogueManager.authorRogueChoiceCard(userId1, validInput, null));
			assertNotNull(payload);
			assertTrue(payload.getCardId().startsWith(userId1 + "_rogue_"));

			var deckAfter = await(Environment.callRoutine(Routines.getCardsInDeck(rogueRun.getDeck()))
					.execute(row -> row.getString(0)));
			assertEquals(deckBefore.size() + 1, deckAfter.size(), "Authored card should be added to run deck");
			assertTrue(deckAfter.contains(payload.getCardId()), "Run deck should contain the authored card ID");

			var runAfterChoice = await(RogueManager.getRogueRun(rogueRun.getId()));
			assertEquals(RogueRunState.PRE_MATCH, runAfterChoice.getState(),
					"Authoring the treasure card should advance run state to PRE_MATCH");

			// Queue into and play a real Rogue Run boss match with the authored card in the deck
			await(Environment.callRoutine(Routines.setCardsInDeck(runAfterChoice.getOpponentDeck(), new String[0]))
					.execute(RowMappers.getCardsInDeckMapper()));
			var stream = await(client1.matchmaking().enqueue(matchmaking ->
					matchmaking.write(Spellsource.MatchmakingQueuePutRequest.newBuilder()
							.setQueueId("rogueRun")
							.setDeckId(runAfterChoice.getDeck())
							.setBotDeckId(runAfterChoice.getOpponentDeck())
							.build())));
			var responded = Promise.<Spellsource.MatchmakingQueuePutResponse>promise();
			stream.handler(responded::complete);
			await(responded.future());
			await(client1.playUntilGameOver());
			await(Environment.sleep(200));

			assertEquals(RogueRunState.CHOICE, await(RogueManager.getRogueRun(rogueRun.getId())).getState(),
					"Winning the match with the authored card in deck should advance to post-boss reward CHOICE");

			// Post-boss index 0 is EQUIPMENT treasure (allows authoring); index 1 is STANDARD pack (must reject authoring)
			var postBossTreasure = await(RogueManager.currentRogueChoice(rogueRun.getId()));
			await(RogueManager.makeRogueChoice(postBossTreasure.getId(), List.of(0)));
			var postBossPacks = await(RogueManager.currentRogueChoice(rogueRun.getId()));
			var disallowedPackAuthorInput = new com.hiddenswitch.framework.graphql.AuthorRogueChoiceCardInput(
					postBossPacks.getId(),
					"Disallowed Pack Card",
					"MINION",
					2,
					2,
					2,
					"Guard.",
					null);
			assertThrows(Exception.class,
					() -> await(RogueManager.authorRogueChoiceCard(userId1, disallowedPackAuthorInput, null)),
					"authorRogueChoiceCard must reject STANDARD card-pack choices");
		});
	}

}
