package com.hiddenswitch.framework.impl;

import com.google.protobuf.InvalidProtocolBufferException;
import com.google.protobuf.util.JsonFormat;
import com.hiddenswitch.framework.Games;
import com.hiddenswitch.spellsource.rpc.Spellsource;
import com.hiddenswitch.spellsource.rpc.Spellsource.CardTypeMessage.CardType;
import com.hiddenswitch.spellsource.rpc.Spellsource.ServerToClientMessage;
import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.GameScope;
import net.demilich.metastone.game.actions.PhysicalAttackAction;
import net.demilich.metastone.game.behaviour.ChooseLastBehaviour;
import net.demilich.metastone.game.cards.Card;
import net.demilich.metastone.game.cards.CardCatalogue;
import net.demilich.metastone.game.logic.GameLogic;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.FutureTask;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** Resolve one legal attack in a fresh, non-deployed game and record both Unity message streams. */
public final class AuthoringCombatPreview {
	private static final int MAX_BOARD = 7;
	private static final Set<CardType> PLAYABLE = Set.of(CardType.HERO, CardType.MINION, CardType.SPELL,
			CardType.WEAPON, CardType.CHOOSE_ONE);
	private static final Semaphore CAPACITY = new Semaphore(4);

	private AuthoringCombatPreview() {}

	/** Call from a worker. A timed-out script retains its slot until it actually stops. */
	public static JsonObject resolve(JsonObject input, CardCatalogue catalogue) {
		if (input == null || catalogue == null) throw new IllegalArgumentException("Supply an attack scenario and catalogue.");
		if (!CAPACITY.tryAcquire()) throw new IllegalStateException("Combat previews are busy. Try again shortly.");
		var task = new FutureTask<>(() -> simulate(input, catalogue));
		Thread.ofVirtual().name("authoring-combat-preview").start(() -> {
			try {
				task.run();
			} finally {
				CAPACITY.release();
			}
		});
		try {
			return task.get(8, TimeUnit.SECONDS);
		} catch (TimeoutException timeout) {
			task.cancel(true);
			throw new IllegalArgumentException("The attack exceeded the preview time limit.", timeout);
		} catch (InterruptedException interrupted) {
			task.cancel(true);
			Thread.currentThread().interrupt();
			throw new IllegalStateException("Combat preview interrupted.", interrupted);
		} catch (ExecutionException failure) {
			if (failure.getCause() instanceof RuntimeException cause) throw cause;
			throw new IllegalStateException("Cannot resolve combat.", failure.getCause());
		}
	}

	private static JsonObject simulate(JsonObject input, CardCatalogue catalogue) {
		allow(input, Set.of("attackerIndex", "target", "player0", "player1", "turn", "seed"));
		int attacker = number(input, "attackerIndex", 0, MAX_BOARD - 1);
		var target = object(input.getValue("target"), "target");
		allow(target, Set.of("player", "index"));
		int defender = number(target, "player", 0, 1);
		int index = number(target, "index", -1, MAX_BOARD - 1);
		var scenario = new JsonObject();
		if (input.containsKey("seed")) scenario.put("seed", number(input, "seed", Integer.MIN_VALUE, Integer.MAX_VALUE));
		int turn = input.containsKey("turn") ? number(input, "turn", 1, 1000) : 1;
		var cards = catalogue.getCards();
		for (String side : List.of("player0", "player1")) {
			scenario.put(side, player(object(input.getValue(side), side), catalogue, cards));
		}
		var deal = AuthoringMatchManager.buildScenarioContext("preview", scenario, catalogue);
		deal.setTurn(turn);
		for (int seat = 0; seat < 2; seat++) {
			var spec = scenario.getJsonObject("player" + seat);
			var units = spec.getJsonArray("boardMinions");
			var board = deal.getPlayer(seat).getMinions();
			if (units.size() != board.size()) throw new IllegalArgumentException("Setup changed the requested board.");
			for (int i = 0; i < units.size(); i++) {
				var unit = units.getJsonObject(i);
				var actor = board.get(i);
				if (!unit.getString("cardId").equals(actor.getSourceCard().getCardId())) {
					throw new IllegalArgumentException("Setup changed the order of the requested units.");
				}
				if (unit.containsKey("currentHp")) actor.setHp(unit.getInteger("currentHp"));
			}
		}
		var friend = new Recording();
		var opponent = new Recording();
		var game = Games.createGame("combat-preview", deal, friend::capture);
		try {
			game.getClients().add(new UnityClientBehaviour(game, "preview-opponent", 1, opponent::capture));
			game.setBehaviour(0, new ChooseLastBehaviour());
			game.setBehaviour(1, new ChooseLastBehaviour());
			return ScopedValue.where(GameScope.CURRENT_CONTEXT, game).call(() -> {
				var sourceBoard = game.getPlayer1().getMinions();
				var destination = game.getPlayer(defender);
				if (attacker >= sourceBoard.size() || index >= destination.getMinions().size()) {
					throw new IllegalArgumentException("The selected attacker or target is missing.");
				}
				int sourceId = sourceBoard.get(attacker).getId();
				int targetId = index == -1 ? destination.getHero().getId() : destination.getMinions().get(index).getId();
				var attack = game.getValidActions().stream().filter(PhysicalAttackAction.class::isInstance)
						.map(PhysicalAttackAction.class::cast)
						.filter(action -> action.getAttackerReference().getId() == sourceId
								&& action.getTargetReference().getId() == targetId)
						.findFirst().orElseThrow(() -> new IllegalArgumentException("This attack is not legal on the specified board."));
				for (var client : game.getClients()) client.onUpdate(game.getGameStateCopy());
				game.performAction(0, attack);
				for (var client : game.getClients()) client.onUpdate(game.getGameStateCopy());
				return new JsonObject().put("version", 1).put("sourceId", sourceId).put("targetId", targetId)
						.put("friend", friend.json()).put("opponent", opponent.json());
			});
		} finally {
			game.close();
		}
	}

	private static JsonObject player(JsonObject input, CardCatalogue catalogue, Map<String, Card> cards) {
		allow(input, Set.of("heroClass", "heroCardId", "heroPowerCardId", "hp", "maxHp", "heroHp", "heroMaxHp",
				"armor", "mana", "maxMana", "boardMinions", "deckCardIds", "handCardIds", "graveyardCardIds"));
		var result = new JsonObject();
		if (input.containsKey("heroCardId")) {
			var hero = requireCard(input.getValue("heroCardId"), Set.of(CardType.HERO), cards);
			result.put("heroCardId", hero.getCardId());
			if (hero.getHeroClasses() != null && hero.getHeroClasses().length > 0) result.put("heroClass", hero.getHeroClasses()[0]);
		}
		if (input.containsKey("heroPowerCardId")) {
			result.put("heroPowerCardId", requireCard(input.getValue("heroPowerCardId"), Set.of(CardType.HERO_POWER), cards).getCardId());
		}
		if (input.containsKey("heroClass")) {
			if (!(input.getValue("heroClass") instanceof String name) || !catalogue.getBaseClasses(catalogue.all()).contains(name)) {
				throw new IllegalArgumentException("Specify a valid heroClass.");
			}
			result.put("heroClass", name);
		}
		for (var key : List.of("hp", "maxHp", "heroHp", "heroMaxHp", "armor", "mana", "maxMana")) {
			if (!input.containsKey(key)) continue;
			String field = switch (key) {
				case "heroHp" -> "hp";
				case "heroMaxHp" -> "maxHp";
				default -> key;
			};
			if (result.containsKey(field)) throw new IllegalArgumentException("Supply " + field + " only once.");
			boolean mana = field.equals("mana") || field.equals("maxMana");
			result.put(field, number(input, key, mana || field.equals("armor") ? 0 : 1, mana ? 100 : 9999));
		}
		if (result.getInteger("mana", 0) > result.getInteger("maxMana", 100)
				|| result.getInteger("hp", 1) > result.getInteger("maxHp", 9999)) {
			throw new IllegalArgumentException("Current resources cannot exceed their maxima.");
		}
		for (var zone : List.of("handCardIds", "deckCardIds", "graveyardCardIds")) {
			var ids = array(input, zone, zone.equals("handCardIds") ? 10 : GameLogic.MAX_DECK_SIZE);
			var validated = new JsonArray();
			for (var id : ids) validated.add(requireCard(id, PLAYABLE, cards).getCardId());
			result.put(zone, validated);
		}
		var board = new JsonArray();
		for (var item : array(input, "boardMinions", MAX_BOARD)) {
			var unit = object(item, "boardMinions entry");
			allow(unit, Set.of("cardId", "attack", "hp", "maxHp"));
			var card = requireCard(unit.getValue("cardId"), Set.of(CardType.MINION), cards);
			var minion = new JsonObject().put("cardId", card.getCardId());
			if (unit.containsKey("attack")) minion.put("attack", number(unit, "attack", 0, 9999));
			if (unit.containsKey("maxHp")) minion.put("hp", number(unit, "maxHp", 1, 9999));
			if (unit.containsKey("hp")) {
				int hp = number(unit, "hp", 1, 9999);
				if (hp > minion.getInteger("hp", 9999)) throw new IllegalArgumentException("Unit hp exceeds maxHp.");
				if (!unit.containsKey("maxHp") && hp > card.getBaseHp()) minion.put("hp", hp);
				minion.put("currentHp", hp);
			}
			board.add(minion);
		}
		return result.put("boardMinions", board);
	}

	private static Card requireCard(Object id, Set<CardType> types, Map<String, Card> cards) {
		if (id instanceof String key && !key.isBlank() && key.length() <= 256) {
			var card = cards.get(key);
			if (card != null && types.contains(card.getCardType())) return card;
		}
		throw new IllegalArgumentException("Unknown or incompatible card for this zone.");
	}

	private static void allow(JsonObject input, Set<String> keys) {
		if (!keys.containsAll(input.fieldNames())) throw new IllegalArgumentException("Unsupported field in combat preview.");
	}

	private static JsonObject object(Object value, String field) {
		if (value instanceof JsonObject object) return object;
		throw new IllegalArgumentException("Supply an object for " + field + ".");
	}

	private static JsonArray array(JsonObject input, String field, int limit) {
		if (!input.containsKey(field)) return new JsonArray();
		if (input.getValue(field) instanceof JsonArray values && values.size() <= limit) return values;
		throw new IllegalArgumentException("Supply at most " + limit + " entries for " + field + ".");
	}

	private static int number(JsonObject input, String field, int min, int max) {
		if (input.getValue(field) instanceof Number value && value.doubleValue() == value.intValue()
				&& value.intValue() >= min && value.intValue() <= max) return value.intValue();
		throw new IllegalArgumentException("Supply an integer between " + min + " and " + max + " for " + field + ".");
	}

	private static final class Recording {
		private static final JsonFormat.Printer PRINTER = JsonFormat.printer().omittingInsignificantWhitespace()
				.includingDefaultValueFields(Set.of(
						ServerToClientMessage.getDescriptor().findFieldByName("localPlayerId"),
						Spellsource.GameState.getDescriptor().findFieldByName("isLocalPlayerTurn"),
						Spellsource.GameEvent.getDescriptor().findFieldByName("isSourcePlayerLocal"),
						Spellsource.GameEvent.getDescriptor().findFieldByName("isTargetPlayerLocal"),
						Spellsource.GameEvent.DamageMessage.getDescriptor().findFieldByName("damageType"),
						Spellsource.Entity.getDescriptor().findFieldByName("id"),
						Spellsource.Entity.getDescriptor().findFieldByName("owner"),
						Spellsource.Entity.getDescriptor().findFieldByName("cardType"),
						Spellsource.EntityLocation.getDescriptor().findFieldByName("player"),
						Spellsource.EntityLocation.getDescriptor().findFieldByName("index"),
						Spellsource.EntityLocation.getDescriptor().findFieldByName("zone")));
		private JsonObject initial;
		private final JsonArray frames = new JsonArray();
		private int size;

		private void capture(ServerToClientMessage.Builder builder) {
			if (Thread.currentThread().isInterrupted() || frames.size() >= 128) {
				throw new IllegalArgumentException("The attack generated too many events.");
			}
			try {
				var frame = builder.build();
				if (frame.getSerializedSize() > 4_000_000) throw new IllegalArgumentException("Preview frame too large.");
				var text = PRINTER.print(frame);
				size += text.length();
				if (size > 8_000_000) throw new IllegalArgumentException("Combat preview too large.");
				var message = new JsonObject(text);
				if (initial == null) initial = message;
				else frames.add(message);
			} catch (InvalidProtocolBufferException failure) {
				throw new IllegalStateException("Unable to encode combat frame.", failure);
			}
		}

		private JsonObject json() {
			return new JsonObject().put("initial", initial).put("frames", frames);
		}
	}
}
