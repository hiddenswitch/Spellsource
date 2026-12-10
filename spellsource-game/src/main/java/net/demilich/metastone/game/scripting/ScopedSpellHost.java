package net.demilich.metastone.game.scripting;

import com.hiddenswitch.spellsource.rpc.Spellsource.DamageTypeMessage.DamageType;
import com.hiddenswitch.spellsource.rpc.Spellsource.ZonesMessage.Zones;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.cards.Card;
import net.demilich.metastone.game.entities.Actor;
import net.demilich.metastone.game.entities.Entity;
import net.demilich.metastone.game.entities.minions.Minion;
import net.demilich.metastone.game.spells.DamageSpell;
import net.demilich.metastone.game.spells.ScriptSpell;
import net.demilich.metastone.game.spells.SpellUtils;
import net.demilich.metastone.game.spells.TargetPlayer;
import net.demilich.metastone.game.spells.desc.SpellDesc;
import net.demilich.metastone.game.spells.desc.trigger.EventTriggerDesc;
import net.demilich.metastone.game.spells.trigger.AfterSpellCastedTrigger;
import net.demilich.metastone.game.spells.trigger.EventTrigger;
import net.demilich.metastone.game.spells.trigger.MinionDeathTrigger;
import net.demilich.metastone.game.spells.trigger.ScriptEnchantment;
import net.demilich.metastone.game.spells.trigger.Trigger;
import net.demilich.metastone.game.spells.trigger.TurnEndTrigger;
import net.demilich.metastone.game.spells.trigger.TurnStartTrigger;
import net.demilich.metastone.game.targeting.EntityReference;
import net.demilich.metastone.game.targeting.TargetType;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Hardened capability membrane wrapping {@link GameContext} and {@code GameLogic} behind opaque,
 * frame-relative integer handles (Soroban {@code RelativeObjectConversion} pattern).
 * <ul>
 *   <li><b>No raw {@code Entity.getId()} exposure</b>: Guests only receive capability handles
 *       ({@code 1..N}) minted during the active invocation for entities explicitly passed to or
 *       queried by the script. Forged handles ({@code 9999}, {@code -1}, {@code 0}) cannot probe
 *       or mutate arbitrary engine entities.</li>
 *   <li><b>Snapshot &amp; Liveness Re-Validation</b>: Zone queries return defensive snapshots, and
 *       mutators re-validate current zone &amp; liveness before invoking {@code GameLogic},
 *       preventing re-entrancy / use-after-destroy exploits analogous to browser DOM UAFs.</li>
 *   <li><b>CAP-0046-10 Host Cost Accounting</b>: Every host method deducts a deterministic linear
 *       or constant cost from {@link SpellBudget} before touching {@code GameLogic}.</li>
 * </ul>
 */
public final class ScopedSpellHost implements SpellHost {
	private static final EnumSet<DamageType> MAGICAL_DAMAGE = EnumSet.of(DamageType.MAGICAL);
	private static final int MAX_HANDLES_PER_FRAME = 4096;
	private static final int MAX_DRAW_PER_CALL = 32;
	private static final int MAX_TAG_LENGTH = 128;

	private final GameContext context;
	private final SpellBudget budget;
	private final String defaultModuleId;
	private int[] handleToEntityId = new int[32];
	private final Map<Integer, Integer> entityIdToHandle = new HashMap<>(32);
	private int nextHandle = 1;

	public ScopedSpellHost(GameContext context, SpellBudget budget, String defaultModuleId) {
		this.context = context;
		this.budget = budget;
		this.defaultModuleId = defaultModuleId;
	}

	public int mintHandle(Entity entity) {
		if (entity == null) {
			return 0;
		}
		return mintHandleForId(entity.getId());
	}

	public int mintHandleForId(int rawEntityId) {
		if (rawEntityId < 0) {
			return 0;
		}
		Integer existing = entityIdToHandle.get(rawEntityId);
		if (existing != null) {
			return existing;
		}
		if (nextHandle >= MAX_HANDLES_PER_FRAME) {
			throw new SpellTrapError(
					SpellTrapError.Kind.MEMORY_BUDGET_EXHAUSTED,
					"Capability handle table exceeded " + MAX_HANDLES_PER_FRAME + " handles");
		}
		int h = nextHandle++;
		if (h >= handleToEntityId.length) {
			handleToEntityId = Arrays.copyOf(handleToEntityId, handleToEntityId.length * 2);
		}
		handleToEntityId[h] = rawEntityId;
		entityIdToHandle.put(rawEntityId, h);
		return h;
	}

	private Entity resolveHandle(int handle) {
		if (handle <= 0 || handle >= nextHandle) {
			return null;
		}
		int rawId = handleToEntityId[handle];
		return findByRawId(rawId);
	}

	private Entity findByRawId(int entityId) {
		if (entityId < 0) {
			return null;
		}
		if (entityId == context.getPlayer1().getId()) {
			return context.getPlayer1();
		}
		if (entityId == context.getPlayer2().getId()) {
			return context.getPlayer2();
		}
		Entity found = context.tryFind(new EntityReference(entityId));
		if (found != null) {
			return found;
		}
		for (Trigger t : context.getTriggers()) {
			if (t instanceof Entity te && te.getId() == entityId) {
				return te;
			}
		}
		return null;
	}

	private Player validPlayer(int playerId) {
		if (playerId != GameContext.PLAYER_1 && playerId != GameContext.PLAYER_2) {
			throw new SpellTrapError(SpellTrapError.Kind.SECURITY_VIOLATION, "Invalid playerId: " + playerId);
		}
		return context.getPlayer(playerId);
	}

	private static String sanitizeIdentifier(String value, String label) {
		if (value == null) {
			return "";
		}
		if (value.length() > MAX_TAG_LENGTH) {
			throw new SpellTrapError(
					SpellTrapError.Kind.SECURITY_VIOLATION,
					label + " exceeds max length of " + MAX_TAG_LENGTH);
		}
		return value;
	}

	@Override
	public int playerEntity(int playerId) {
		budget.chargeHostCpu(10);
		return mintHandle(validPlayer(playerId));
	}

	@Override
	public int enemyHero(int playerId) {
		budget.chargeHostCpu(10);
		Player p = validPlayer(playerId);
		Player opp = context.getOpponent(p);
		return opp != null ? mintHandle(opp.getHero()) : 0;
	}

	@Override
	public int ownerOf(int entityHandle) {
		budget.chargeHostCpu(8);
		Entity e = resolveHandle(entityHandle);
		return e == null ? -1 : e.getOwner();
	}

	@Override
	public int hp(int entityHandle) {
		budget.chargeHostCpu(8);
		Entity e = resolveHandle(entityHandle);
		return e instanceof Actor actor ? actor.getHp() : 0;
	}

	@Override
	public int attack(int entityHandle) {
		budget.chargeHostCpu(8);
		Entity e = resolveHandle(entityHandle);
		return e instanceof Actor actor ? actor.getAttack() : 0;
	}

	@Override
	public boolean isDestroyed(int entityHandle) {
		budget.chargeHostCpu(8);
		Entity e = resolveHandle(entityHandle);
		return e == null || e.isDestroyed() || e.getZone() == Zones.GRAVEYARD || e.getZone() == Zones.REMOVED_FROM_PLAY;
	}

	@Override
	public String sourceCardId(int entityHandle) {
		budget.chargeHostCpu(15);
		Entity e = resolveHandle(entityHandle);
		if (e == null) {
			return "";
		}
		Card src = e instanceof Card c ? c : e.getSourceCard();
		return src == null || src.getCardId() == null ? "" : src.getCardId();
	}

	@Override
	public int[] battlefieldMinions(int playerId) {
		Player p = validPlayer(playerId);
		List<Minion> minions = p.getMinions();
		int n = minions.size();
		budget.chargeHostCpu(20L + n * 5L);
		int[] snapshotIds = new int[n];
		for (int i = 0; i < n; i++) {
			snapshotIds[i] = minions.get(i).getId();
		}
		int[] handles = new int[n];
		for (int i = 0; i < n; i++) {
			handles[i] = mintHandleForId(snapshotIds[i]);
		}
		return handles;
	}

	@Override
	public int[] handCards(int playerId) {
		Player p = validPlayer(playerId);
		var hand = p.getHand();
		int n = hand.getCount();
		budget.chargeHostCpu(20L + n * 5L);
		int[] snapshotIds = new int[n];
		for (int i = 0; i < n; i++) {
			snapshotIds[i] = hand.get(i).getId();
		}
		int[] handles = new int[n];
		for (int i = 0; i < n; i++) {
			handles[i] = mintHandleForId(snapshotIds[i]);
		}
		return handles;
	}

	@Override
	public int[] deckCards(int playerId) {
		Player p = validPlayer(playerId);
		var deck = p.getDeck();
		int n = deck.getCount();
		budget.chargeHostCpu(25L + n * 5L);
		int[] snapshotIds = new int[n];
		for (int i = 0; i < n; i++) {
			snapshotIds[i] = deck.get(i).getId();
		}
		int[] handles = new int[n];
		for (int i = 0; i < n; i++) {
			handles[i] = mintHandleForId(snapshotIds[i]);
		}
		return handles;
	}

	@Override
	public int[] aliveAdjacentMinions(int actorHandle) {
		budget.chargeHostCpu(25);
		Entity e = resolveHandle(actorHandle);
		if (!(e instanceof Actor) || e.getZone() != Zones.BATTLEFIELD) {
			return new int[0];
		}
		List<Actor> adj = context.getAdjacentMinions(e.getReference());
		List<Integer> aliveRawIds = new ArrayList<>(2);
		for (Actor a : adj) {
			if (a != null && !a.isDestroyed() && a.getZone() == Zones.BATTLEFIELD) {
				aliveRawIds.add(a.getId());
			}
		}
		int[] handles = new int[aliveRawIds.size()];
		for (int i = 0; i < aliveRawIds.size(); i++) {
			handles[i] = mintHandleForId(aliveRawIds.get(i));
		}
		return handles;
	}

	@Override
	public int computeSpellDamage(int playerId, int sourceHandle, int baseDamage) {
		budget.chargeHostCpu(25);
		Player player = validPlayer(playerId);
		Entity source = resolveEffectiveGameSource(player, sourceHandle);
		return context.getLogic().applySpellpower(player, source, Math.max(0, baseDamage));
	}

	@Override
	public void dealMagicalDamage(int playerId, int targetHandle, int amount, int sourceHandle) {
		budget.chargeHostCpu(120);
		if (amount <= 0) {
			return;
		}
		Player player = validPlayer(playerId);
		Entity target = resolveHandle(targetHandle);
		if (!(target instanceof Actor actor) || actor.isDestroyed() || !isValidDamageZone(actor.getZone())) {
			return;
		}
		Entity source = resolveEffectiveGameSource(player, sourceHandle);
		context.getLogic().damage(player, actor, amount, source, true, MAGICAL_DAMAGE);
	}

	private static boolean isValidDamageZone(Zones zone) {
		return zone == Zones.BATTLEFIELD || zone == Zones.HERO;
	}

	@Override
	public void markAsDestroyed(int actorHandle, int sourceHandle) {
		budget.chargeHostCpu(80);
		Entity target = resolveHandle(actorHandle);
		if (!(target instanceof Actor actor) || actor.isDestroyed() || !isValidDamageZone(actor.getZone())) {
			return;
		}
		Entity source = resolveHandle(sourceHandle);
		if (source instanceof ScriptEnchantment se && se.getHostReference() != null) {
			source = context.tryFind(se.getHostReference());
		}
		context.getLogic().markAsDestroyed(actor, source);
	}

	@Override
	public void removeCard(int cardHandle) {
		budget.chargeHostCpu(60);
		Entity e = resolveHandle(cardHandle);
		if (!(e instanceof Card card)) {
			return;
		}
		Zones zone = card.getZone();
		if (zone != Zones.HAND && zone != Zones.DECK && zone != Zones.SET_ASIDE_ZONE && zone != Zones.DISCOVER) {
			return;
		}
		context.getLogic().removeCard(card);
	}

	@Override
	public void drawCards(int playerId, int count) {
		int clamped = Math.max(0, Math.min(count, MAX_DRAW_PER_CALL));
		budget.chargeHostCpu(30L + clamped * 90L);
		Player player = validPlayer(playerId);
		for (int i = 0; i < clamped; i++) {
			context.getLogic().drawCard(player.getId(), player);
		}
	}

	@Override
	public void castChildDamageSpell(int playerId, int sourceHandle, int targetHandle, int damage) {
		budget.chargeHostCpu(150);
		if (damage <= 0) {
			return;
		}
		Player player = validPlayer(playerId);
		Entity target = resolveHandle(targetHandle);
		if (!(target instanceof Actor actor) || actor.isDestroyed() || !isValidDamageZone(actor.getZone())) {
			return;
		}
		Entity source = resolveEffectiveGameSource(player, sourceHandle);
		SpellDesc child = DamageSpell.create(actor.getReference(), damage);
		SpellUtils.castChildSpell(context, player, child, source, actor);
	}

	private Entity resolveEffectiveGameSource(Player fallbackPlayer, int sourceHandle) {
		Entity source = resolveHandle(sourceHandle);
		if (source instanceof ScriptEnchantment se && se.getHostReference() != null) {
			Entity host = context.tryFind(se.getHostReference());
			if (host != null) {
				return host;
			}
		}
		return source != null ? source : fallbackPlayer;
	}

	@Override
	public int randomInt(int bound) {
		budget.chargeHostCpu(10);
		if (bound <= 1) {
			return 0;
		}
		return context.getLogic().getRandom().nextInt(bound);
	}

	@Override
	public int ensureEnchantment(int playerId, int hostHandle, String tag, String eventType, String scriptUri) {
		budget.chargeHostCpu(100);
		String cleanTag = sanitizeIdentifier(tag, "enchantment tag");
		if (cleanTag.isEmpty()) {
			throw new SpellTrapError(SpellTrapError.Kind.SECURITY_VIOLATION, "Enchantment tag must not be empty");
		}
		String cleanEvent = sanitizeIdentifier(eventType, "eventType");
		String cleanUri = sanitizeIdentifier(scriptUri, "scriptUri");

		Player owner = validPlayer(playerId);
		Entity host = resolveHandle(hostHandle);
		if (host == null || host instanceof ScriptEnchantment) {
			host = owner;
		}
		Zones hz = host.getZone();
		if (hz == Zones.GRAVEYARD || hz == Zones.REMOVED_FROM_PLAY) {
			return 0;
		}

		for (Trigger t : context.getLogic().getActiveTriggers(host.getReference())) {
			if (t instanceof ScriptEnchantment existing && !existing.isExpired() && cleanTag.equals(existing.getTag())) {
				return mintHandle(existing);
			}
		}

		int newId = context.getLogic().generateId();
		EventTrigger trigger = null;
		SpellDesc spellDesc = null;
		if (!cleanEvent.isEmpty() && !cleanUri.isEmpty()) {
			String qualifiedUri = qualifyScriptUri(cleanUri);
			trigger = switch (cleanEvent) {
				case "MINION_DEATH" -> MinionDeathTrigger.create(TargetType.IGNORE_AS_TARGET).create();
				case "AFTER_SPELL_CASTED" -> new AfterSpellCastedTrigger(new EventTriggerDesc(AfterSpellCastedTrigger.class));
				case "TURN_END" -> TurnEndTrigger.create(TargetPlayer.SELF).create();
				case "TURN_START" -> TurnStartTrigger.create(TargetPlayer.SELF).create();
				default -> throw new SpellTrapError(
						SpellTrapError.Kind.SECURITY_VIOLATION,
						"Unsupported trigger eventType: " + cleanEvent);
			};
			spellDesc = ScriptSpell.createTriggerDispatch(qualifiedUri, newId);
		}

		ScriptEnchantment created = new ScriptEnchantment(cleanTag, trigger, spellDesc);
		created.setId(newId);
		context.getLogic().addEnchantment(owner, created, owner, host);
		budget.chargeHostMemory(128);
		return mintHandle(created);
	}

	private String qualifyScriptUri(String uri) {
		if (defaultModuleId == null || defaultModuleId.isEmpty()) {
			return uri;
		}
		return context.getCardCatalogue().scriptRegistry().resolveCallback(defaultModuleId, uri);
	}

	@Override
	public int addEnchantmentCounter(int enchantmentOrHostHandle, String key, int delta) {
		budget.chargeHostCpu(20);
		String cleanKey = sanitizeIdentifier(key, "counter key");
		if (cleanKey.isEmpty()) {
			return 0;
		}
		Entity e = resolveHandle(enchantmentOrHostHandle);
		if (e instanceof ScriptEnchantment se && !se.isExpired()) {
			boolean isNewKey = !se.countersSnapshot().containsKey(cleanKey);
			if (isNewKey) {
				budget.chargeHostMemory(48);
			}
			return se.addCounter(cleanKey, delta);
		}
		return 0;
	}

	@Override
	public int getEnchantmentCounter(int hostHandle, String tag, String key) {
		budget.chargeHostCpu(20);
		String cleanTag = sanitizeIdentifier(tag, "enchantment tag");
		String cleanKey = sanitizeIdentifier(key, "counter key");
		Entity host = resolveHandle(hostHandle);
		if (host == null) {
			return 0;
		}
		if (host instanceof ScriptEnchantment se) {
			return !se.isExpired() && (cleanTag.isEmpty() || cleanTag.equals(se.getTag()))
					? se.getCounter(cleanKey)
					: 0;
		}
		return ScriptEnchantment.sumCounters(context, host.getReference(), cleanTag, cleanKey);
	}
}
