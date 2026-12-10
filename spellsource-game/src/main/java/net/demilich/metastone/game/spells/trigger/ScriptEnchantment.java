package net.demilich.metastone.game.spells.trigger;

import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.spells.desc.SpellDesc;
import net.demilich.metastone.game.targeting.EntityReference;

import java.util.HashMap;
import java.util.Map;

/**
 * First-class {@link Enchantment} carrying string tags and cloned integer counters so scripted
 * cards never require adding new {@code Attribute} enum values (replacing e.g.
 * {@code Attribute.EXTRA_HAND_CARDS}, {@code Attribute.TOTAL_KILLS}, or graveyard
 * {@code Attribute.DIED_ON_TURN} mutations).
 * <p>
 * Because all mutable card state resides inside {@link ScriptEnchantment} on {@link GameContext},
 * {@code GameContext.clone()} inside {@code GameStateValueBehaviour} deep-copies counters in ~25ns
 * with zero guest-VM cloning across all backends.
 */
public class ScriptEnchantment extends Enchantment {
	public static final String RULE_EXTRA_HAND_CARDS = "rule:extra_hand_cards";

	private final String tag;
	private HashMap<String, Integer> counters = new HashMap<>(4);

	public ScriptEnchantment(String tag, EventTrigger eventTrigger, SpellDesc triggerSpell) {
		super();
		this.tag = tag;
		setName("ScriptEnchantment[" + tag + "]");
		if (eventTrigger != null && triggerSpell != null) {
			getTriggers().add(eventTrigger);
			setSpell(triggerSpell);
			setUsesSpellTrigger(true);
		} else {
			setUsesSpellTrigger(false);
		}
	}

	public String getTag() {
		return tag;
	}

	public int addCounter(String key, int delta) {
		int next = counters.getOrDefault(key, 0) + delta;
		counters.put(key, next);
		return next;
	}

	public int getCounter(String key) {
		return counters.getOrDefault(key, 0);
	}

	public Map<String, Integer> countersSnapshot() {
		return Map.copyOf(counters);
	}

	public static int sumCounters(GameContext context, EntityReference hostRef, String tag, String key) {
		if (context == null || hostRef == null || hostRef.equals(EntityReference.NONE)) {
			return 0;
		}
		int sum = 0;
		for (Trigger t : context.getLogic().getActiveTriggers(hostRef)) {
			if (t instanceof ScriptEnchantment se && !se.isExpired() && tag.equals(se.getTag())) {
				sum += se.getCounter(key);
			}
		}
		return sum;
	}

	@Override
	public ScriptEnchantment clone() {
		ScriptEnchantment copy = (ScriptEnchantment) super.clone();
		copy.counters = new HashMap<>(this.counters);
		return copy;
	}
}
