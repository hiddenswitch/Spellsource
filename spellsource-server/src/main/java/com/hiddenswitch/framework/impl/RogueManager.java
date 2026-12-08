package com.hiddenswitch.framework.impl;

import com.google.common.collect.LinkedHashMultiset;
import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.Legacy;
import com.hiddenswitch.framework.schema.spellsource.Routines;
import com.hiddenswitch.framework.schema.spellsource.enums.RogueChoiceType;
import com.hiddenswitch.framework.schema.spellsource.enums.RogueRunState;
import com.hiddenswitch.framework.schema.spellsource.tables.mappers.RowMappers;
import com.hiddenswitch.framework.schema.spellsource.tables.pojos.RogueChoice;
import com.hiddenswitch.framework.schema.spellsource.tables.pojos.RogueRun;
import com.hiddenswitch.framework.schema.spellsource.tables.records.RogueChoiceRecord;
import com.hiddenswitch.framework.schema.spellsource.tables.records.RogueRunRecord;
import com.hiddenswitch.spellsource.rpc.Spellsource.CardTypeMessage.CardType;
import com.hiddenswitch.spellsource.rpc.Spellsource;
import io.vertx.core.Future;
import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import io.vertx.sqlclient.Row;
import io.vertx.sqlclient.Tuple;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.cards.Card;
import net.demilich.metastone.game.cards.CardArrayList;
import net.demilich.metastone.game.cards.CardList;
import net.demilich.metastone.game.decks.DeckCreateRequest;
import net.demilich.metastone.game.entities.heroes.HeroClass;
import net.demilich.metastone.game.events.RogueChoiceEvent;
import net.demilich.metastone.game.logic.XORShiftRandom;
import net.demilich.metastone.game.targeting.TargetSelection;
import org.jooq.DSLContext;
import org.jooq.ResultQuery;
import org.jooq.UpdateSetFirstStep;
import org.jooq.UpdateSetMoreStep;

import javax.annotation.Nullable;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.function.Function;

import static com.hiddenswitch.framework.schema.spellsource.Tables.*;
import static io.vertx.await.Async.await;
import static net.demilich.metastone.game.GameContext.PLAYER_1;

public class RogueManager {

	public static final int WIN_COUNT = 8;
	private static final int REWARD_PACK_COUNT = 3;

	public static final SqlCachedCardCatalogue cardCatalogue = new SqlCachedCardCatalogue();

	public static void initCardCatalogue() {
		cardCatalogue.subscribe();
		cardCatalogue.invalidateAllAndRefresh();
	}

	/** Populate previews for active runs created before encounters were retained. */
	public static void fillMissingBossPreviews() {
		var db = Environment.sqlClient();
		var missing = await(db.query("""
			select r.id, r.bosses_defeated + 2 as level, r.seed_state
			from spellsource.rogue_run r
			where r.ended_at is null and r.bosses_defeated < 7
			  and exists (select 1 from spellsource.rogue_boss_encounter e where e.run_id = r.id and e.level = r.bosses_defeated + 1)
			  and not exists (select 1 from spellsource.rogue_boss_encounter e where e.run_id = r.id and e.level = r.bosses_defeated + 2)
			""").execute());
		if (missing.size() == 0) return;
		var decks = Legacy.getPremadeDecks();
		for (var row : missing) {
			var random = new XORShiftRandom(row.getLong("seed_state"));
			var deck = decks.get(random.nextInt(decks.size()));
			await(db.preparedQuery("""
				insert into spellsource.rogue_boss_encounter(run_id, level, name, hero_class, cards)
				values ($1, $2, $3, $4, $5)
				on conflict (run_id, level) do nothing
				""").execute(Tuple.of(row.getLong("id"), row.getInteger("level"), deck.getName(),
				deck.getHeroClass(), deck.getCardIds().toArray(String[]::new))));
		}
	}

	public static Future<Long> startRogueRun(String heroClass, Long seed, String userId) {
		var rogueRun =
			await(Environment.callRoutine(Routines.startRogueRun(heroClass, seed)).withUserId(userId).execute(RowMappers.getRogueRunMapper()));

		seed = rogueRun.getSeed();

		var random = new XORShiftRandom(seed);

		var deckCards = starterDeck(rogueRun.getHeroClass());
		var deck = new CardArrayList(deckCards.stream().map(cardCatalogue::getCardById).toList());

		await(Environment.callRoutine(Routines.setCardsInDeck(rogueRun.getDeck(), deckCards.toArray(String[]::new))).execute(RowMappers.getCardsInDeckMapper()));

		await(updateOpponentDeck(rogueRun, random));

		var equipment = getCardChoices(random, rogueRun, RogueChoiceType.EQUIPMENT, 3, deck);
		if (!equipment.isEmpty()) {
			await(addNewRogueChoice(r -> r.setType(RogueChoiceType.EQUIPMENT).setRogueRun(rogueRun.getId()).setIndex(0).setCards(equipment.toArray(String[]::new)).setCanPick(1)));
		}

		await(updateRogueRun(rogueRun.getId(), r -> r.set(ROGUE_RUN.STATE, RogueRunState.CHOICE).set(ROGUE_RUN.SEED_STATE,
			random.getState())));

		return Future.succeededFuture(rogueRun.getId());
	}

	public static Future<com.hiddenswitch.framework.graphql.AuthorRogueChoiceCardPayload> authorRogueChoiceCard(
			String userId,
			com.hiddenswitch.framework.graphql.AuthorRogueChoiceCardInput input,
			@Nullable SqlCachedCardCatalogue resolverCatalogue) {
		if (userId == null || userId.isBlank()) {
			return Future.failedFuture("must be authenticated");
		}
		if (input == null || input.getChoiceId() == null) {
			return Future.failedFuture("Choice not found");
		}

		var choiceId = input.getChoiceId();
		var choice = await(getRogueChoice(choiceId));
		if (choice == null) {
			return Future.failedFuture("Choice not found");
		}
		if (choice.getType() != RogueChoiceType.EQUIPMENT) {
			return Future.failedFuture("Card authoring is only available on equipment or treasure rewards");
		}
		if (choice.getCanPick() == null || choice.getCanPick() < 1) {
			return Future.failedFuture("Invalid number of choices");
		}

		var rogueRun = await(getRogueRun(choice.getRogueRun()));
		if (rogueRun == null || !userId.equals(rogueRun.getPlayer())) {
			return Future.failedFuture("not authorized to modify this rogue run");
		}
		if (rogueRun.getState() != RogueRunState.CHOICE) {
			return Future.failedFuture("Cannot make choice in current state");
		}

		var cardId = userId + "_rogue_" + java.util.UUID.randomUUID();
		RogueCardAuthoringCompiler.CompiledRogueCard compiled;
		try {
			compiled = RogueCardAuthoringCompiler.compile(cardId, rogueRun.getHeroClass(), input);
		} catch (Exception e) {
			return Future.failedFuture("Failed to compile authored card: " + e.getMessage());
		}

		var cardScript = compiled.cardScript();
		var inserted = await(Environment.withDslContext(dsl -> dsl
				.insertInto(CARDS,
						CARDS.ID,
						CARDS.CREATED_BY,
						CARDS.URI,
						CARDS.CARD_SCRIPT,
						CARDS.IS_PUBLISHED,
						CARDS.IS_ARCHIVED)
				.values(
						cardId,
						userId,
						"https://www.getspellsource.com/rogue/author",
						cardScript,
						true,
						false)));
		if (inserted < 1) {
			return Future.failedFuture("Failed to persist authored card");
		}

		cardCatalogue.registerPublishedCard(cardId, userId, cardScript);
		if (resolverCatalogue != null && resolverCatalogue != cardCatalogue) {
			resolverCatalogue.registerPublishedCard(cardId, userId, cardScript);
		}
		if (io.vertx.core.Vertx.currentContext() != null) {
			var vertxCatalogue = SqlCachedCardCatalogue.forVertx();
			if (vertxCatalogue != cardCatalogue && vertxCatalogue != resolverCatalogue) {
				vertxCatalogue.registerPublishedCard(cardId, userId, cardScript);
			}
			var serializedForClient = cardScript.copy().put("id", cardId).encode();
			io.vertx.core.Vertx.currentContext().owner().eventBus().publish(
					"card.edit." + userId,
					io.vertx.core.json.JsonObject.mapFrom(
							new com.hiddenswitch.framework.graphql.EditableCard(cardId, userId, serializedForClient)));
		}

		var seedState = rogueRun.getSeedState();
		var deckId = rogueRun.getDeck();
		var deck = await(getDeck(deckId));

		var context = new RogueChoiceGameContext(cardCatalogue, rogueRun.getHeroClass(), deck, userId, deckId,
				rogueRun.getSeed());
		context.init();
		var player = context.getPlayer1();
		context.setActivePlayerId(player.getId());
		context.getLogic().getRandom().setState(seedState);

		var card = cardCatalogue.getCardById(cardId);
		card.setId(context.getLogic().generateId());
		card.setOwner(PLAYER_1);
		card.moveOrAddTo(context, player.getDiscoverZone().getZone());

		if (card.getCardType() != CardType.ROGUE_CHOICE) {
			context.getLogic().shuffleToDeck(player, card);
		}
		context.getLogic().fireGameEvent(new RogueChoiceEvent(context, player, card));
		seedState = context.getLogic().getRandom().getState();

		var newDeck = context.getPlayer1().getDeck().stream().map(Card::getCardId).toArray(String[]::new);
		deck = new CardArrayList(Arrays.stream(newDeck).map(cardCatalogue::getCardById).toList());
		await(Environment.callRoutine(Routines.setCardsInDeck(deckId, newDeck)).execute(RowMappers.getCardsInDeckMapper()));
		Legacy.invalidateDeck(deckId);

		if (!Boolean.TRUE.equals(choice.getRepopulate()) || choice.getCanPick() <= 1) {
			await(Environment.withDslContext(dsl -> dsl.deleteFrom(ROGUE_CHOICE).where(ROGUE_CHOICE.ID.eq(choiceId))));
		} else {
			await(updateRogueChoice(choiceId, c -> c.set(ROGUE_CHOICE.CAN_PICK, choice.getCanPick() - 1)));
		}

		var nextChoice = await(Environment.callRoutine(Routines.currentRogueChoice(rogueRun.getId()))
				.execute(RowMappers.getRogueChoiceMapper()));
		var finalSeedState = seedState;
		await(updateRogueRun(rogueRun.getId(), r -> r.set(
				ROGUE_RUN.STATE,
				(nextChoice == null || nextChoice.getId() == null) ? RogueRunState.PRE_MATCH : RogueRunState.CHOICE)
				.set(ROGUE_RUN.SEED_STATE, finalSeedState)));

		var clientCardJson = cardScript.copy().put("id", cardId).encode();
		return Future.succeededFuture(new com.hiddenswitch.framework.graphql.AuthorRogueChoiceCardPayload(
				new com.hiddenswitch.framework.graphql.RogueRun(rogueRun.getId()),
				cardId,
				clientCardJson));
	}

	public static Future<Long> makeRogueChoice(long choiceId, List<Integer> choices) {
		if (choices.stream().anyMatch(i -> i < 0)) {
			return Future.failedFuture("Choice index invalid");
		}

		var choice = await(getRogueChoice(choiceId));

		if (choice == null) {
			return Future.failedFuture("Choice not found");
		}

		if (choices.size() > choice.getCanPick()) {
			return Future.failedFuture("Invalid number of choices");
		}

		if (choices.stream().anyMatch(i -> i >= choice.getCards().length)) {
			return Future.failedFuture("Choice index invalid");
		}

		var rogueRun = await(getRogueRun(choice.getRogueRun()));

		if (rogueRun.getState() != RogueRunState.CHOICE) {
			return Future.failedFuture("Cannot make choice in current state");
		}

		var seedState = rogueRun.getSeedState();

		var deck = await(getDeck(rogueRun.getDeck()));

		if (!choices.isEmpty()) {
			var userId = rogueRun.getPlayer();
			var deckId = rogueRun.getDeck();
			var context = new RogueChoiceGameContext(cardCatalogue, rogueRun.getHeroClass(), deck, userId, deckId,
				rogueRun.getSeed());
			context.init(); // TODO add info for rogue run id ?
			var player = context.getPlayer1();

			context.setActivePlayerId(player.getId());
			context.getLogic().getRandom().setState(seedState);

			for (String cardId : selectedRewardCards(choice, choices)) {
				var card = cardCatalogue.getCardById(cardId);
				card.setId(context.getLogic().generateId());
				card.setOwner(PLAYER_1);
				card.moveOrAddTo(context, player.getDiscoverZone().getZone());

				if (card.getCardType() != CardType.ROGUE_CHOICE) {
					context.getLogic().shuffleToDeck(player, card);
				}

				if (card.getDesc().getRogueInfo() != null && card.getDesc().getRogueInfo().getChosenSpell() != null) {
					context.getLogic().castSpell(PLAYER_1, card.getDesc().getRogueInfo().getChosenSpell(), card.getReference(),
						null, TargetSelection.NONE, false, null);
				}

				context.getLogic().fireGameEvent(new RogueChoiceEvent(context, player, card));
			}

			seedState = context.getLogic().getRandom().getState();

			var newDeck = context.getPlayer1().getDeck().stream().map(Card::getCardId).toArray(String[]::new);
			deck = new CardArrayList(Arrays.stream(newDeck).map(cardCatalogue::getCardById).toList());

			await(Environment.callRoutine(Routines.setCardsInDeck(deckId, newDeck)).execute(RowMappers.getCardsInDeckMapper()));
		}

		Legacy.invalidateDeck(rogueRun.getDeck());

		if (!choice.getRepopulate() || choices.size() >= choice.getCanPick() || choices.isEmpty()) {
			if (choice.getType() == RogueChoiceType.EQUIPMENT && !choices.isEmpty()) {
				// Consume the offer and count its actual selection in the same statement.
				await(Environment.sqlClient().preparedQuery("""
					with consumed as (
					  delete from spellsource.rogue_choice where id = $1 and cards = $2 returning cards
					)
					update spellsource.rogue_treasure_submissions s set picks = picks + 1
					from consumed where s.reward_card_id = any($3::text[]) and s.reward_card_id = any(consumed.cards)
					""").execute(Tuple.of(choiceId, choice.getCards(), selectedRewardCards(choice, choices).toArray(String[]::new))));
			} else {
				await(Environment.withDslContext(dsl -> dsl.deleteFrom(ROGUE_CHOICE).where(ROGUE_CHOICE.ID.eq(choiceId))));
			}
		} else {
			var random = new XORShiftRandom(seedState);
			var newCards = getCardChoices(random, rogueRun, choice.getType(),
				choices.size(), deck);
			seedState = random.getState();

			var newChoices = choice.getCards();
			for (int i = 0; i < choices.size(); i++) {
				newChoices[choices.get(i)] = newCards.get(i);
			}

			await(updateRogueChoice(choiceId, c -> c.set(ROGUE_CHOICE.CARDS, newChoices).set(ROGUE_CHOICE.CAN_PICK,
				choice.getCanPick() - choices.size())));
		}

		var newChoice =
			await(Environment.callRoutine(Routines.currentRogueChoice(rogueRun.getId())).execute(RowMappers.getRogueChoiceMapper()));

		var finalSeedState = seedState;
		await(updateRogueRun(rogueRun.getId(), r -> r.set(ROGUE_RUN.STATE,
			(newChoice == null || newChoice.getId() == null) ? RogueRunState.PRE_MATCH : RogueRunState.CHOICE).set(ROGUE_RUN.SEED_STATE, finalSeedState)));

		return Future.succeededFuture(rogueRun.getId());
	}

	private static List<String> selectedRewardCards(RogueChoice choice, List<Integer> selections) {
		var cards = Arrays.asList(choice.getCards());
		var result = new ArrayList<String>();
		int packSize = choice.getPackSize();
		for (int index : selections) {
			int start = index - index % packSize;
			result.addAll(cards.subList(start, start + packSize));
		}
		return result;
	}

	public static Future<RogueChoice> currentRogueChoice(long rogueId) {
		return Environment.callRoutine(Routines.currentRogueChoice(rogueId)).execute(RogueManager.rogueChoiceMapper());
	}

	public static Future<RogueRun> makeAnyChoices(long rogueId) {
		while (true) {
			var choice = await(currentRogueChoice(rogueId));

			if (choice == null || choice.getId() == null || choice.getId() == 0) {
				break;
			}

			await(RogueManager.makeRogueChoice(choice.getId(), List.of()));
		}

		return getRogueRun(rogueId);
	}

	public static Future<RogueChoice> addNewRogueChoice(long rogueId, String[] cards, int index, int canPick) {
		return returningRogueChoice(dsl -> dsl.insertInto(ROGUE_CHOICE).set(ROGUE_CHOICE.newRecord().setRogueRun(rogueId).setCards(cards).setIndex(index).setCanPick(canPick)).returning());
	}

	public static Future<RogueChoice> addNewRogueChoice(Function<RogueChoiceRecord, RogueChoiceRecord> handler) {
		return returningRogueChoice(dsl -> dsl.insertInto(ROGUE_CHOICE).set(handler.apply(ROGUE_CHOICE.newRecord())).returning());
	}

	public static Future<CardArrayList> getDeck(String deckId) {
		var deckCards = await(Environment.callRoutine(Routines.getCardsInDeck(deckId)).execute(row -> row.getString(0)));

		return Future.succeededFuture(new CardArrayList(deckCards.stream().map(cardCatalogue::getCardById).toList()));
	}

	public static Future<Long> reroll(long choiceId) {
		var choice = await(getRogueChoice(choiceId));

		if (!choice.getCanReroll()) {
			return Future.failedFuture("Can't reroll this choice");
		}

		var rogueRun = await(getRogueRun(choice.getRogueRun()));

		var cost = await(rerollCost(rogueRun));

		if (rogueRun.getGold() < cost) {
			return Future.failedFuture("Not enough gold to reroll");
		}

		var random = new XORShiftRandom(rogueRun.getSeedState());

		var deck = await(getDeck(rogueRun.getDeck()));

		var newChoices =
			getCardChoices(random, rogueRun, choice.getType(), choice.getCards().length, deck).toArray(String[]::new);

		if (choice.getPackSize() > 1 && newChoices.length != choice.getCards().length) {
			return Future.failedFuture("The available cards cannot fill these reward packs");
		}
		await(updateRogueChoice(choiceId, c -> c.set(ROGUE_CHOICE.CARDS, newChoices)));
		await(updateRogueRun(rogueRun.getId(),
			r -> r.set(ROGUE_RUN.GOLD, rogueRun.getGold() - cost).set(ROGUE_RUN.SEED_STATE, random.getState())));

		return Future.succeededFuture(rogueRun.getId());
	}

	public static Future<Integer> rerollCost(RogueRun rogueRun) {
		return Future.succeededFuture(1);
	}

	public static Future<Integer> rerollCost(long rogueId) {
		var rogueRun = await(getRogueRun(rogueId));

		return rerollCost(rogueRun);
	}

	public static Future<Long> trashCard(Long rogueId, String cardId) {
		if (cardId.startsWith("level_") || cardId.startsWith("equipment_")) {
			return Future.failedFuture("Can't trash that card");
		}

		var rogueRun = await(getRogueRun(rogueId));
		if (rogueRun == null || (rogueRun.getState() != RogueRunState.CHOICE && rogueRun.getState() != RogueRunState.PRE_MATCH)) {
			return Future.failedFuture("Rogue run is not in a modifiable state");
		}

		var count =
			await(Environment.withDslContext(dsl -> dsl.deleteFrom(CARDS_IN_DECK).where(CARDS_IN_DECK.DECK_ID.eq(rogueRun.getDeck()).and(CARDS_IN_DECK.CARD_ID.eq(cardId))).limit(1)));

		if (count < 1) {
			return Future.failedFuture("Card did not exist within deck to trash");
		}

		Legacy.invalidateDeck(rogueRun.getDeck());
		return Future.succeededFuture(rogueRun.getId());
	}

	public static Future<RogueRun> handleGameStart(String deckId, long gameId) {
		return Environment.callRoutine(Routines.checkRogueGameStart(deckId, gameId)).execute(RowMappers.getRogueRunMapper());
	}

	public static Future<RogueRun> handleGameEnd(long gameId, String winnerUserId) {
		var result =
			await(Environment.callRoutine(Routines.checkRogueGameEnd(gameId, winnerUserId)).execute(RowMappers.getRogueRunMapper()));

		if (result == null || result.getId() == null) {
			return Future.succeededFuture(null);
		}

		// The database commits a loss and its state transition under the same row lock.
		return result.getPlayer().equals(winnerUserId) ? progressRun(result, true) : Future.succeededFuture(result);
	}

	public static Future<RogueRun> progressRun(RogueRun rogueRun, boolean bossDefeated) {
		if (rogueRun.getState() == RogueRunState.FINISHED) {
			return Future.succeededFuture(rogueRun);
		}

		if (!bossDefeated) {
			return updateRogueRun(rogueRun.getId(), r -> r.set(ROGUE_RUN.STATE, RogueRunState.PRE_MATCH));
		}

		var newBossesDefeated = rogueRun.getBossesDefeated() + 1;
		if (newBossesDefeated >= WIN_COUNT) {
			return updateRogueRun(rogueRun.getId(), r -> r
					.set(ROGUE_RUN.BOSSES_DEFEATED, WIN_COUNT)
					.set(ROGUE_RUN.STATE, RogueRunState.FINISHED)
					.set(ROGUE_RUN.ENDED_AT, org.jooq.impl.DSL.currentOffsetDateTime()));
		}

		var random = new XORShiftRandom(rogueRun.getSeedState());
		var deck = await(getDeck(rogueRun.getDeck()));

		var newGold = rogueRun.getGold() + newBossesDefeated;

		var equipment = getCardChoices(random, rogueRun, RogueChoiceType.EQUIPMENT, 3, deck);

		if (!equipment.isEmpty()) {
			await(addNewRogueChoice(r -> r.setType(RogueChoiceType.EQUIPMENT).setRogueRun(rogueRun.getId()).setIndex(0).setCards(equipment.toArray(String[]::new)).setCanPick(1)));
		}

		int desiredPackSize = 3 + random.nextInt(3);
		var cards = getCardChoices(random, rogueRun, RogueChoiceType.STANDARD,
			REWARD_PACK_COUNT * desiredPackSize, deck);
		int packSize = cards.size() / REWARD_PACK_COUNT;
		if (packSize >= 3) {
			var offered = cards.subList(0, REWARD_PACK_COUNT * packSize).toArray(String[]::new);
			await(addNewRogueChoice(r -> r.setType(RogueChoiceType.STANDARD).setRogueRun(rogueRun.getId())
				.setIndex(1).setCards(offered).setPackSize(packSize).setCanPick(1).setCanReroll(true)));
		} else if (!cards.isEmpty()) {
			// Restricted formats with fewer than nine eligible cards still offer individual rewards.
			var offered = cards.stream().limit(3).toArray(String[]::new);
			await(addNewRogueChoice(r -> r.setType(RogueChoiceType.STANDARD).setRogueRun(rogueRun.getId())
				.setIndex(1).setCards(offered).setCanPick(offered.length).setRepopulate(true).setCanReroll(true)));
		}

		await(Environment.withDslContext(dsl -> dsl.update(CARDS_IN_DECK).set(CARDS_IN_DECK.CARD_ID,
			"level_" + (newBossesDefeated + 1)).where(CARDS_IN_DECK.DECK_ID.eq(rogueRun.getDeck()).and(CARDS_IN_DECK.CARD_ID.startsWith("level_")))));
		Legacy.invalidateDeck(rogueRun.getDeck());

		await(updateOpponentDeck(rogueRun, newBossesDefeated + 1, random));

		var result = await(updateRogueRun(rogueRun.getId(), r -> r.set(ROGUE_RUN.GOLD, newGold).set(ROGUE_RUN.SEED_STATE,
			random.getState()).set(ROGUE_RUN.STATE, RogueRunState.CHOICE).set(ROGUE_RUN.BOSSES_DEFEATED, newBossesDefeated)));

		return Future.succeededFuture(result);
	}

	public static Future<RogueRun> skipBoss(Long rogueId) {
		var rogueRun = await(getRogueRun(rogueId));

		return RogueManager.progressRun(rogueRun, true);
	}

	public static Future<Void> updateOpponentDeck(RogueRun rogueRun, XORShiftRandom random) {

		return updateOpponentDeck(rogueRun, rogueRun.getBossesDefeated() + 1, random);
	}

	private static Future<Void> updateOpponentDeck(RogueRun run, int level, XORShiftRandom random) {
		var premadeDecks = Legacy.getPremadeDecks();
		var candidate = premadeDecks.get(random.nextInt(premadeDecks.size()));
		// Drawing the preview must not advance reward generation or reroll an existing preview.
		var previewRandom = new XORShiftRandom(random.getState());
		var preview = premadeDecks.get(previewRandom.nextInt(premadeDecks.size()));
		await(Environment.sqlClient().preparedQuery("select spellsource.prepare_rogue_boss($1, $2, $3::jsonb, $4::jsonb)")
			.execute(Tuple.of(run.getId(), level, encounter(candidate), encounter(preview))));
		Legacy.invalidateDeck(run.getOpponentDeck());
		return Future.succeededFuture();
	}

	private static JsonObject encounter(DeckCreateRequest deck) {
		return new JsonObject().put("name", deck.getName()).put("heroClass", deck.getHeroClass())
			.put("cards", new JsonArray(deck.getCardIds()));
	}

	public static Future<Integer> upgradeCardCost(RogueRun rogueRun, String cardId) {
		var card = cardCatalogue.getCardById(cardId);
		if (!card.hasAttribute(Attribute.UPGRADE)) {
			return Future.succeededFuture(-1);
		}

		return Future.succeededFuture(switch (card.getRarity()) {
			case LEGENDARY -> 8;
			case EPIC -> 4;
			case RARE -> 2;
			case COMMON -> 1;
			default -> 0;
		});
	}

	public static Future<Integer> upgradeCardCost(long rogueId, String cardId) {
		var rogueRun = await(getRogueRun(rogueId));
		return upgradeCardCost(rogueRun, cardId);
	}

	public static Future<Long> upgradeCard(Long rogueId, String cardId) {
		var rogueRun = await(getRogueRun(rogueId));
		if (rogueRun == null || (rogueRun.getState() != RogueRunState.CHOICE && rogueRun.getState() != RogueRunState.PRE_MATCH)) {
			return Future.failedFuture("Rogue run is not in a modifiable state");
		}

		var card = cardCatalogue.getCardById(cardId);

		if (!card.hasAttribute(Attribute.UPGRADE)) {
			return Future.failedFuture("That card can't be upgraded");
		}
		var upgradeCard = (String) card.getAttribute(Attribute.UPGRADE);

		var cost = await(upgradeCardCost(rogueRun, cardId));

		if (rogueRun.getGold() < cost) {
			return Future.failedFuture("Not enough gold to upgrade card");
		}

		var count = await(Environment.withDslContext(dsl -> dsl.update(CARDS_IN_DECK).set(CARDS_IN_DECK.CARD_ID,
			upgradeCard).where(CARDS_IN_DECK.DECK_ID.eq(rogueRun.getDeck()).and(CARDS_IN_DECK.CARD_ID.eq(cardId))).limit(1)));
		if (count < 1) {
			return Future.failedFuture("Card did not exist within deck to upgrade");
		}

		Legacy.invalidateDeck(rogueRun.getDeck());
		await(updateRogueRun(rogueRun.getId(), r -> r.set(ROGUE_RUN.GOLD, rogueRun.getGold() - cost)));

		return Future.succeededFuture(rogueId);
	}

	public static Future<Void> verifyRogueRunOwner(Long rogueId, @Nullable String userId) {
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		var run = await(getRogueRun(rogueId));
		if (run == null || !userId.equals(run.getPlayer())) {
			return Future.failedFuture("not authorized to modify this rogue run");
		}
		return Future.succeededFuture();
	}

	public static Future<Void> verifyRogueChoiceOwner(Long choiceId, @Nullable String userId) {
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		var choice = await(getRogueChoice(choiceId));
		if (choice == null) {
			return Future.failedFuture("rogue choice not found");
		}
		return verifyRogueRunOwner(choice.getRogueRun(), userId);
	}

	public static Future<RogueRun> returningRogueRun(Function<DSLContext, ResultQuery<RogueRunRecord>> handler) {
		return Environment.withExecutor(executor -> executor.findOneRow(handler).map(row -> row == null ? null :
			RowMappers.getRogueRunMapper().apply(row)));
	}

	public static Future<RogueChoice> returningRogueChoice(Function<DSLContext, ResultQuery<RogueChoiceRecord>> handler) {
		return Environment.withExecutor(executor -> executor.findOneRow(handler).map(row -> row == null ? null :
			rogueChoiceMapper().apply(row)));
	}

	public static Future<RogueRun> getRogueRun(long rogueId) {
		return returningRogueRun(dsl -> dsl.selectFrom(ROGUE_RUN).where(ROGUE_RUN.ID.eq(rogueId)));
	}

	public static Future<RogueRun> getRogueRun(String deckId) {
		return returningRogueRun(dsl -> dsl.selectFrom(ROGUE_RUN).where(ROGUE_RUN.DECK.eq(deckId)));
	}

	public static Future<RogueChoice> getRogueChoice(long choiceId) {
		return returningRogueChoice(dsl -> dsl.selectFrom(ROGUE_CHOICE).where(ROGUE_CHOICE.ID.eq(choiceId)));
	}

	public static Future<RogueRun> updateRogueRun(long rogueId, Function<UpdateSetFirstStep<RogueRunRecord>,
		UpdateSetMoreStep<RogueRunRecord>> handler) {
		return returningRogueRun(dsl -> handler.apply(dsl.update(ROGUE_RUN)).where(ROGUE_RUN.ID.eq(rogueId)).returning());
	}

	public static Future<RogueChoice> updateRogueChoice(long choiceId, Function<UpdateSetFirstStep<RogueChoiceRecord>,
		UpdateSetMoreStep<RogueChoiceRecord>> handler) {
		return returningRogueChoice(dsl -> handler.apply(dsl.update(ROGUE_CHOICE)).where(ROGUE_CHOICE.ID.eq(choiceId)).returning());
	}

	public static Function<Row, RogueChoice> rogueChoiceMapper() {
		return row -> row == null ? null : RowMappers.getRogueChoiceMapper().apply(row).setCards(row.getArrayOfStrings(
			"cards"));
	}

	public static boolean filterCard(RogueChoiceType choiceType, Card card, @Nullable CardList deck) {
		if (deck != null && (card.getRarity() == Spellsource.RarityMessage.Rarity.LEGENDARY || card.hasAttribute(Attribute.EQUIPMENT)) && deck.stream().anyMatch(c -> c.getCardId().equals(card.getCardId()))) {
			return false;
		}

		return switch (choiceType) {
			case STANDARD -> card.isCollectible();
			case EQUIPMENT -> card.hasAttribute(Attribute.EQUIPMENT) && !card.getCardId().startsWith("community_treasure_");
		};
	}

	public static List<String> starterDeck(String heroClass) {
		var pool = rogueCardPool(heroClass, RogueChoiceType.STANDARD, null);
		var ordered = pool.stream().sorted(Comparator.comparing(Card::getCardId)).toList();
		var cards = drawChoices(new XORShiftRandom(heroClass.hashCode()), heroClass, RogueChoiceType.STANDARD, 15, ordered);
		cards.add("level_1");
		return cards;
	}

	private static List<String> getCardChoices(XORShiftRandom random, RogueRun run, RogueChoiceType type,
			int count, CardList deck) {
		if (type != RogueChoiceType.EQUIPMENT) {
			return getCardChoices(random, run.getHeroClass(), type, count, deck);
		}
		var candidates = await(Environment.sqlClient().preparedQuery("""
			select s.reward_card_id, s.submitted_by, c.card_script,
			       (1 + floor(8 * (s.picks + 1.0) / (s.offers + 2.0)))::integer as weight
			from spellsource.rogue_treasure_submissions s
			join spellsource.published_cards p on p.id = s.reward_card_id
			join spellsource.cards c on c.succession = p.succession
			where s.review_status = 'APPROVED' and s.submitted_by <> $1
			order by s.reward_card_id
			""").execute(Tuple.of(run.getPlayer())));
		var weighted = new ArrayList<String>();
		for (var row : candidates) {
			var id = row.getString("reward_card_id");
			if (!cardCatalogue.getCards().containsKey(id)) {
				cardCatalogue.registerPublishedCard(id, row.getString("submitted_by"), row.getJsonObject("card_script"));
			}
			var card = cardCatalogue.getCardById(id);
			if ((!card.hasHeroClass(run.getHeroClass()) && !card.hasHeroClass(HeroClass.ANY))
					|| deck.stream().anyMatch(existing -> existing.getCardId().equals(id))) continue;
			weighted.addAll(java.util.Collections.nCopies(row.getInteger("weight"), id));
		}
		// Zero is an absorbing state for xorshift. Preserve deterministic draws for seed-zero runs.
		if (!weighted.isEmpty() && random.getState() == 0L) random.setState(0x9e3779b97f4a7c15L);
		var result = new ArrayList<String>();
		while (result.size() < count && !weighted.isEmpty()) {
			var chosen = weighted.get(random.nextInt(weighted.size()));
			result.add(chosen);
			weighted.removeIf(chosen::equals);
		}
		if (result.size() < count) {
			result.addAll(getCardChoices(random, run.getHeroClass(), type, count - result.size(), deck));
		}
		return result;
	}

	public static List<String> getCardChoices(XORShiftRandom random, String heroClass, RogueChoiceType choiceType,
																						int howMany, @Nullable CardList deck) {
		return drawChoices(random, heroClass, choiceType, howMany, rogueCardPool(heroClass, choiceType, deck));
	}

	private static CardList rogueCardPool(String heroClass, RogueChoiceType choiceType, @Nullable CardList deck) {
		return cardCatalogue.query(cardCatalogue.getFormat("Rogue"),
			card -> (card.hasHeroClass(heroClass) || card.hasHeroClass(HeroClass.ANY)) && filterCard(choiceType, card, deck));
	}

	private static List<String> drawChoices(XORShiftRandom random, String heroClass, RogueChoiceType choiceType, int howMany, Iterable<Card> cards) {
		var weightedOptions = LinkedHashMultiset.<Card>create();
		cards.forEach(card -> {
			var weight = 1;
			if (Arrays.stream(card.getHeroClasses()).anyMatch(heroClass::equals)) {
				weight *= 2;
			}
			if (card.getCardType() != CardType.MINION) {
				weight *= 2;
			}

			if (choiceType == RogueChoiceType.EQUIPMENT) {
				weight *= switch (card.getRarity()) {
					case LEGENDARY -> 8;
					case EPIC -> 4;
					case RARE -> 2;
					default -> 1;
				};
			}

			weightedOptions.add(card, weight);
		});

		var results = new ArrayList<String>();
		var weightedList = new ArrayList<>(weightedOptions.stream().toList());

		while (results.size() < howMany && !weightedList.isEmpty()) {
			var index = random.nextInt(weightedList.size());
			var card = weightedList.get(index);

			results.add(card.getCardId());
			weightedList.removeIf(c -> c.getCardId().equals(card.getCardId()));
		}

		return results;
	}

}
