package com.hiddenswitch.framework.impl;

import com.hiddenswitch.spellsource.rpc.Spellsource.CardTypeMessage.CardType;
import com.hiddenswitch.spellsource.rpc.Spellsource.ZonesMessage.Zones;
import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.behaviour.ChooseLastBehaviour;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.cards.AttributeMap;
import net.demilich.metastone.game.cards.Card;
import net.demilich.metastone.game.cards.CardCatalogue;
import net.demilich.metastone.game.cards.desc.compiler.GameStateArena;
import net.demilich.metastone.game.decks.DeckFormat;
import net.demilich.metastone.game.entities.Actor;
import net.demilich.metastone.game.entities.Entity;
import net.demilich.metastone.game.entities.heroes.Hero;
import net.demilich.metastone.game.entities.heroes.HeroClass;
import net.demilich.metastone.game.entities.minions.Minion;
import net.demilich.metastone.game.entities.weapons.Weapon;
import net.demilich.metastone.game.logic.GameLogic;
import net.demilich.metastone.game.logic.GameStatus;
import net.demilich.metastone.game.logic.TurnState;
import net.demilich.metastone.game.spells.desc.SpellDesc;
import net.demilich.metastone.game.spells.trigger.Aftermath;
import net.demilich.metastone.game.spells.trigger.Enchantment;
import net.demilich.metastone.game.spells.trigger.Trigger;
import net.demilich.metastone.game.spells.trigger.secrets.Quest;
import net.demilich.metastone.game.spells.trigger.secrets.Secret;
import net.demilich.metastone.game.targeting.EntityReference;
import net.demilich.metastone.game.targeting.IdFactoryImpl;
import net.demilich.metastone.game.targeting.TargetSelection;
import org.jetbrains.annotations.NotNull;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Serializes a live {@link GameContext} into a durable JSON snapshot ({@code game_state_json})
 * and hydrates a fresh playable {@link GameContext} overlaid with a target {@link CardCatalogue}
 * for Tier 3 ({@code TRANSPLANT}) snapshot compatibility when historical trace indices diverge.
 */
public final class AuthoringGameStateSerializer {
	private static final Logger LOGGER = LoggerFactory.getLogger(AuthoringGameStateSerializer.class);

	private static final Set<Attribute> SKIPPED_SNAPSHOT_ATTRIBUTES = EnumSet.of(
			Attribute.INDEX,
			Attribute.LAST_HIT,
			Attribute.COPIED_FROM,
			Attribute.TRANSFORM_REFERENCE
	);

	private AuthoringGameStateSerializer() {
	}

	public static @NotNull JsonObject serialize(@NotNull GameContext context) {
		var root = new JsonObject();
		root.put("schemaVersion", 1);
		root.put("turnNumber", context.getTurn());
		root.put("activePlayerId", context.getActivePlayerId());
		root.put("turnState", context.getTurnState() != null ? context.getTurnState().name() : TurnState.TURN_IN_PROGRESS.name());
		root.put("actionsThisTurn", context.getActionsThisTurn());
		root.put("currentId", Math.max(context.getLogic().getInternalId(), 100));
		root.put("seed", context.getLogic().getSeed());
		root.put("randomState", context.getLogic().getRandom().getState());

		var format = context.getDeckFormat();
		if (format != null) {
			root.put("deckFormatName", format.getName());
			root.put("deckFormatSets", new JsonArray(new ArrayList<>(format.getSets())));
			root.put("ruleCards", new JsonArray(Arrays.asList(format.getRuleCards())));
			root.put("secondPlayerBonusCards", new JsonArray(Arrays.asList(format.getSecondPlayerBonusCards())));
		}

		var vars = new JsonObject();
		if (context.getVariables() != null) {
			for (var entry : context.getVariables().entrySet()) {
				vars.put(entry.getKey(), entry.getValue().get());
			}
		}
		root.put("variables", vars);

		var playersArr = new JsonArray();
		for (int pid = 0; pid < 2; pid++) {
			playersArr.add(serializePlayer(context, context.getPlayer(pid)));
		}
		root.put("players", playersArr);

		return root;
	}

	private static JsonObject serializePlayer(GameContext context, Player player) {
		var p = new JsonObject();
		p.put("id", player.getId());
		p.put("userId", player.getUserId());
		p.put("name", player.getName());
		p.put("heroClass", player.getHero() != null ? player.getHero().getHeroClass() : HeroClass.ANY);
		p.put("mana", player.getMana());
		p.put("maxMana", player.getMaxMana());
		p.put("lockedMana", player.getLockedMana());
		p.put("attributes", serializeAttributes(player.getAttributes()));

		if (player.getHero() != null) {
			var hero = player.getHero();
			var h = new JsonObject();
			h.put("cardId", hero.getSourceCard().getCardId());
			h.put("hp", hero.getHp());
			h.put("maxHp", hero.getMaxHp());
			h.put("baseHp", hero.getBaseHp());
			h.put("attack", hero.getAttack());
			h.put("baseAttack", hero.getBaseAttack());
			h.put("armor", hero.getArmor());
			h.put("attributes", serializeAttributes(hero.getAttributes()));
			p.put("hero", h);
		}

		if (!player.getHeroPowerZone().isEmpty()) {
			var hpCard = player.getHeroPowerZone().get(0);
			p.put("heroPowerCardId", hpCard.getCardId());
			p.put("heroPowerUsed", hpCard.hasBeenUsed());
		}

		if (!player.getWeaponZone().isEmpty()) {
			var weapon = player.getWeaponZone().get(0);
			var w = new JsonObject();
			w.put("cardId", weapon.getSourceCard().getCardId());
			w.put("attack", weapon.getAttack());
			w.put("baseAttack", weapon.getBaseAttack());
			w.put("durability", weapon.getDurability());
			w.put("maxHp", weapon.getMaxHp());
			w.put("active", weapon.isActive());
			w.put("attributes", serializeAttributes(weapon.getAttributes()));
			p.put("weapon", w);
		}

		var handArr = new JsonArray();
		for (var card : player.getHand()) {
			var c = new JsonObject();
			c.put("cardId", card.getCardId());
			c.put("attributes", serializeAttributes(card.getAttributes()));
			handArr.add(c);
		}
		p.put("hand", handArr);

		var deckArr = new JsonArray();
		for (var card : player.getDeck()) {
			deckArr.add(card.getCardId());
		}
		p.put("deck", deckArr);
		var publicDeck = new JsonObject();
		GameStateArena.getContextArena(context).publicDeckCopies(player.getId()).forEach(publicDeck::put);
		if (!publicDeck.isEmpty()) p.put("publicDeckCopies", publicDeck);

		var boardArr = new JsonArray();
		for (var minion : player.getMinions()) {
			var m = new JsonObject();
			m.put("cardId", minion.getSourceCard().getCardId());
			m.put("attack", minion.getAttack());
			m.put("baseAttack", minion.getBaseAttack());
			m.put("hp", minion.getHp());
			m.put("maxHp", minion.getMaxHp());
			m.put("baseHp", minion.getBaseHp());
			m.put("attributes", serializeAttributes(minion.getAttributes()));
			boardArr.add(m);
		}
		p.put("battlefield", boardArr);

		var graveyardArr = new JsonArray();
		for (var entity : player.getGraveyard()) {
			if (entity.getSourceCard() != null) {
				graveyardArr.add(new JsonObject()
						.put("cardId", entity.getSourceCard().getCardId())
						.put("entityType", entity.getEntityType().name()));
			}
		}
		p.put("graveyard", graveyardArr);

		var secretsArr = new JsonArray();
		for (var secret : player.getSecrets()) {
			if (secret.getSourceCard() != null) {
				secretsArr.add(secret.getSourceCard().getCardId());
			}
		}
		p.put("secrets", secretsArr);

		// Capture active player/hero-level non-rule enchantments (e.g. Rogue equipment_* or level_*)
		var ruleCards = new HashSet<>(Arrays.asList(CardCatalogue.DEFAULT_RULE_CARDS));
		if (context.getDeckFormat() != null) {
			ruleCards.addAll(context.getDeckFormat().getRuleCardsList());
		}
		var playerEnchantments = new JsonArray();
		for (Trigger trigger : context.getTriggers()) {
			if (trigger instanceof Enchantment ench
					&& !ench.isExpired()
					&& !(ench instanceof Secret)
					&& !(ench instanceof Quest)
					&& !(ench instanceof Aftermath)
					&& ench.getOwner() == player.getId()
					&& ench.getSourceCard() != null) {
				var cid = ench.getSourceCard().getCardId();
				if (cid != null && !cid.contains("__ench_") && !ruleCards.contains(cid)
						&& ench.getSourceCard().getCardType() == CardType.ENCHANTMENT) {
					playerEnchantments.add(cid);
				}
			}
		}
		p.put("enchantments", playerEnchantments);

		return p;
	}

	private static JsonObject serializeAttributes(AttributeMap attributes) {
		var out = new JsonObject();
		if (attributes == null) {
			return out;
		}
		for (var entry : attributes.entrySet()) {
			var key = entry.getKey();
			var val = entry.getValue();
			if (key == null || val == null || SKIPPED_SNAPSHOT_ATTRIBUTES.contains(key)) {
				continue;
			}
			if (val instanceof Boolean || val instanceof Number || val instanceof String) {
				out.put(key.name(), val);
			} else if (val instanceof Enum<?> e) {
				out.put(key.name(), e.name());
			}
		}
		return out;
	}

	private static void applySavedAttributes(AttributeMap target, JsonObject saved, boolean skipBaseStats) {
		if (saved == null) {
			return;
		}
		for (var field : saved.fieldNames()) {
			try {
				var attr = Attribute.valueOf(field);
				if (SKIPPED_SNAPSHOT_ATTRIBUTES.contains(attr)) {
					continue;
				}
				if (skipBaseStats && (attr == Attribute.BASE_MANA_COST
						|| attr == Attribute.BASE_ATTACK
						|| attr == Attribute.BASE_HP
						|| attr == Attribute.ATTACK
						|| attr == Attribute.HP
						|| attr == Attribute.MAX_HP)) {
					continue;
				}
				target.put(attr, saved.getValue(field));
			} catch (IllegalArgumentException ignored) {
			}
		}
	}

	/**
	 * Hydrates a playable {@link GameContext} directly from {@code gameStateJson} overlaid with
	 * {@code targetCatalogue} (Tier 3 {@code TRANSPLANT}). Every card/entity picks up the latest
	 * {@link net.demilich.metastone.game.cards.desc.CardDesc} rules from {@code targetCatalogue}
	 * while preserving the mid-game turn, mana, HP, armor, board minions, hand, and deck.
	 */
	public static @NotNull GameContext transplant(
			@NotNull JsonObject gameStateJson,
			@NotNull CardCatalogue targetCatalogue
	) {
		DeckFormat format = targetCatalogue.spellsource();
		var formatName = gameStateJson.getString("deckFormatName");
		if (formatName != null && targetCatalogue.getFormat(formatName) != null) {
			format = targetCatalogue.getFormat(formatName);
		}
		var customFormat = new DeckFormat()
				.withName(format != null ? format.getName() : "Spellsource")
				.withCardSets(format != null ? format.getSets() : targetCatalogue.all().getSets())
				.setRuleCards(format != null ? format.getRuleCards() : CardCatalogue.DEFAULT_RULE_CARDS);

		var context = new GameContext(targetCatalogue, customFormat);
		long seed = gameStateJson.getLong("seed", System.nanoTime());
		var logic = new GameLogic(new IdFactoryImpl(), seed);
		logic.setContext(context);
		context.setLogic(logic);

		var playersArr = gameStateJson.getJsonArray("players", new JsonArray());
		for (int pid = 0; pid < 2; pid++) {
			var pJson = pid < playersArr.size() ? playersArr.getJsonObject(pid) : new JsonObject();
			var heroClass = pJson.getString("heroClass", HeroClass.BROWN);
			Player player;
			try {
				player = new Player(heroClass, targetCatalogue);
			} catch (Exception e) {
				player = new Player(HeroClass.BROWN, targetCatalogue);
			}
			player.setId(pid);
			player.setName(pJson.getString("name", "Player " + pid));
			if (pJson.getString("userId") != null) {
				player.getAttributes().put(Attribute.USER_ID, pJson.getString("userId"));
			}
			context.setPlayer(pid, player);
		}

		// Initialize GameStateArena, heroes, hero powers, and base rule enchantments natively, then clear dealt cards
		context.setBehaviour(0, new ChooseLastBehaviour());
		context.setBehaviour(1, new ChooseLastBehaviour());
		context.init();
		context.startTurn(gameStateJson.getInteger("activePlayerId", 0));

		// Now populate each player's exact mid-game zones using targetCatalogue CardDescs
		for (int pid = 0; pid < 2; pid++) {
			var p = context.getPlayer(pid);
			p.getHand().clear();
			p.getDeck().clear();
			p.getSetAsideZone().clear();
			var pJson = pid < playersArr.size() ? playersArr.getJsonObject(pid) : new JsonObject();
			hydratePlayerZones(context, pid, pJson, targetCatalogue);
		}

		var vars = gameStateJson.getJsonObject("variables");
		if (vars != null) {
			for (var key : vars.fieldNames()) {
				context.getVariables().put(key, new AtomicInteger(vars.getInteger(key, 0)));
			}
		}

		Long randomState = gameStateJson.getLong("randomState");
		if (randomState != null && randomState != 0L) {
			logic.getRandom().setState(randomState);
		}

		context.setTurn(Math.max(1, gameStateJson.getInteger("turnNumber", 1)));
		context.setActivePlayerId(gameStateJson.getInteger("activePlayerId", 0));
		context.setActionsThisTurn(gameStateJson.getInteger("actionsThisTurn", 0));
		context.setTurnState(TurnState.TURN_IN_PROGRESS);
		context.setStatus(GameStatus.RUNNING);
		context.getLogic().endOfSequence();

		// Seed a fresh root Trace starting from this transplanted state
		var rootTrace = context.getTrace();
		rootTrace.setSeed(seed);
		rootTrace.setStartState(context.getGameStateCopy());
		rootTrace.setMulligans(List.of());
		rootTrace.setActions(new ArrayList<>());

		return context;
	}

	private static void hydratePlayerZones(
			GameContext context,
			int pid,
			JsonObject pJson,
			CardCatalogue catalogue
	) {
		var logic = context.getLogic();
		var player = context.getPlayer(pid);
		applySavedAttributes(player.getAttributes(), pJson.getJsonObject("attributes"), false);

		// Hero & Hero Power
		var heroJson = pJson.getJsonObject("hero");
		if (heroJson != null) {
			var heroCardId = heroJson.getString("cardId");
			if (heroCardId != null && hasCard(catalogue, heroCardId)) {
				var heroCard = catalogue.getCardById(heroCardId);
				if (heroCard.getCardType() == CardType.HERO) {
					Hero customHero = heroCard.hero();
					customHero.setId(player.getHero().getId());
					customHero.setOwner(pid);
					player.setHero(customHero);
					player.updateLookup(customHero);
				}
			}
			var hero = player.getHero();
			applySavedAttributes(hero.getAttributes(), heroJson.getJsonObject("attributes"), true);
			int maxHp = heroJson.getInteger("maxHp", hero.getMaxHp());
			int hp = heroJson.getInteger("hp", maxHp);
			hero.setMaxHp(maxHp);
			hero.setHp(hp);
			hero.getAttributes().put(Attribute.ARMOR, heroJson.getInteger("armor", 0));
		}

		var hpCardId = pJson.getString("heroPowerCardId");
		if (hpCardId != null && hasCard(catalogue, hpCardId)) {
			var hpCard = catalogue.getCardById(hpCardId);
			hpCard.setId(logic.generateId());
			hpCard.setOwner(pid);
			player.getHeroPowerZone().clear();
			hpCard.moveOrAddTo(context, Zones.HERO_POWER);
			Object usedVal = pJson.getValue("heroPowerUsed");
			if (Boolean.TRUE.equals(usedVal) || (usedVal instanceof Number n && n.intValue() > 0)) {
				hpCard.markUsed();
			}
		}

		// Deck (preserve exact order)
		player.getDeck().clear();
		var deckArr = pJson.getJsonArray("deck", new JsonArray());
		var publicDeck = pJson.getJsonObject("publicDeckCopies", new JsonObject()).copy();
		for (int i = 0; i < deckArr.size(); i++) {
			var cardId = deckArr.getString(i);
			if (cardId != null && hasCard(catalogue, cardId)) {
				var card = catalogue.getCardById(cardId);
				card.setId(logic.generateId());
				card.setOwner(pid);
				card.moveOrAddTo(context, Zones.DECK);
				int remaining = publicDeck.getInteger(cardId, 0);
				if (remaining > 0) {
					GameStateArena.getContextArena(context).observeDeckCard(card, true);
					publicDeck.put(cardId, remaining - 1);
				}
			}
		}

		// Hand (preserve exact order; pick up HEAD CardDesc baseManaCost & text!)
		player.getHand().clear();
		var handArr = pJson.getJsonArray("hand", new JsonArray());
		for (int i = 0; i < handArr.size(); i++) {
			var item = handArr.getValue(i);
			String cardId = item instanceof String s ? s : ((JsonObject) item).getString("cardId");
			if (cardId != null && hasCard(catalogue, cardId)) {
				var card = catalogue.getCardById(cardId);
				logic.receiveCard(pid, card);
				if (item instanceof JsonObject cObj) {
					applySavedAttributes(card.getAttributes(), cObj.getJsonObject("attributes"), true);
				}
			}
		}

		// Weapon
		var weaponJson = pJson.getJsonObject("weapon");
		if (weaponJson != null) {
			var wCardId = weaponJson.getString("cardId");
			if (wCardId != null && hasCard(catalogue, wCardId)) {
				var wCard = catalogue.getCardById(wCardId);
				if (wCard.getCardType() == CardType.WEAPON) {
					Weapon weapon = wCard.weapon();
					logic.equipWeapon(pid, weapon, wCard, false);
					weapon.setAttack(weaponJson.getInteger("attack", weapon.getAttack()));
					weapon.setHp(weaponJson.getInteger("durability", weapon.getDurability()));
					weapon.setActive(weaponJson.getBoolean("active", pid == context.getActivePlayerId()));
				}
			}
		}

		// Battlefield minions (re-summoned from HEAD CardDesc so new triggers/auras/deathrattles register!)
		var boardArr = pJson.getJsonArray("battlefield", new JsonArray());
		for (int i = 0; i < boardArr.size(); i++) {
			var mJson = boardArr.getJsonObject(i);
			var cardId = mJson.getString("cardId");
			if (cardId == null || !hasCard(catalogue, cardId)) {
				continue;
			}
			var card = catalogue.getCardById(cardId);
			if (card.getCardType() != CardType.MINION) {
				continue;
			}
			card.setOwner(pid);
			card.setId(logic.generateId());
			Minion minion = card.minion();
			boolean summoned = logic.summon(pid, minion, card, -1, false);
			if (summoned) {
				var savedAttrs = mJson.getJsonObject("attributes");
				applySavedAttributes(minion.getAttributes(), savedAttrs, true);
				if (savedAttrs != null && !savedAttrs.containsKey(Attribute.SUMMONING_SICKNESS.name())) {
					minion.getAttributes().remove(Attribute.SUMMONING_SICKNESS);
				}
				int savedBaseHp = mJson.getInteger("baseHp", minion.getBaseHp());
				int savedMaxHp = mJson.getInteger("maxHp", minion.getMaxHp());
				int savedHp = mJson.getInteger("hp", minion.getHp());
				int damageTaken = Math.max(0, savedMaxHp - savedHp);
				int headMaxHp = minion.getMaxHp() + Math.max(0, savedMaxHp - savedBaseHp);
				minion.setMaxHp(headMaxHp);
				minion.setHp(Math.max(1, headMaxHp - damageTaken));

				int savedBaseAtk = mJson.getInteger("baseAttack", minion.getBaseAttack());
				int savedAtk = mJson.getInteger("attack", minion.getAttack());
				int atkBuff = savedAtk - savedBaseAtk;
				if (atkBuff != 0) {
					minion.setAttack(Math.max(0, minion.getBaseAttack() + atkBuff));
				}
			}
		}

		// Secrets
		var secretsArr = pJson.getJsonArray("secrets", new JsonArray());
		for (int i = 0; i < secretsArr.size(); i++) {
			var sCardId = secretsArr.getString(i);
			if (sCardId != null && hasCard(catalogue, sCardId)) {
				var sCard = catalogue.getCardById(sCardId);
				SpellDesc secretSpell = sCard.getSpell();
				if (sCard.getDesc().getSecret() != null) {
					Secret secret = new Secret(sCard.getDesc().getSecret().create(), secretSpell, sCard);
					logic.playSecret(player, secret, false);
				}
			}
		}

		// Player-level enchantments (equipment_* / level_*)
		var enchArr = pJson.getJsonArray("enchantments", new JsonArray());
		for (int i = 0; i < enchArr.size(); i++) {
			var eCardId = enchArr.getString(i);
			if (eCardId != null && hasCard(catalogue, eCardId)) {
				var eCard = catalogue.getCardById(eCardId);
				if (eCard.getDesc().getOnInitialized() != null) {
					context.setIgnoreEvents(true);
					logic.castSpell(pid, eCard.getDesc().getOnInitialized(), player.getReference(),
							EntityReference.NONE, TargetSelection.NONE, false, null);
					context.setIgnoreEvents(false);
				}
			}
		}

		// Graveyard cards
		var graveArr = pJson.getJsonArray("graveyard", new JsonArray());
		for (int i = 0; i < graveArr.size(); i++) {
			var gObj = graveArr.getJsonObject(i);
			var gCardId = gObj.getString("cardId");
			if (gCardId != null && hasCard(catalogue, gCardId)) {
				var gCard = catalogue.getCardById(gCardId);
				Entity graveEntity;
				if ("MINION".equals(gObj.getString("entityType")) && gCard.getCardType() == CardType.MINION) {
					Actor m = gCard.minion();
					m.setId(logic.generateId());
					m.setOwner(pid);
					graveEntity = m;
				} else {
					gCard.setId(logic.generateId());
					gCard.setOwner(pid);
					graveEntity = gCard;
				}
				graveEntity.moveOrAddTo(context, Zones.GRAVEYARD);
			}
		}

		// Resources (set last so summons/equips don't overwrite exact mid-turn mana)
		player.setMaxMana(pJson.getInteger("maxMana", 1));
		player.setMana(pJson.getInteger("mana", 1));
		player.setLockedMana(pJson.getInteger("lockedMana", 0));
	}

	private static boolean hasCard(CardCatalogue catalogue, String cardId) {
		try {
			return catalogue.getCardById(cardId) != null;
		} catch (Exception e) {
			LOGGER.warn("Card {} missing in target catalogue during transplant", cardId);
			return false;
		}
	}
}
