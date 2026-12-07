package net.demilich.metastone.game.spells;

import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.cards.Card;
import net.demilich.metastone.game.entities.Entity;
import net.demilich.metastone.game.spells.desc.SpellArg;
import net.demilich.metastone.game.spells.desc.SpellDesc;
import net.demilich.metastone.game.spells.desc.condition.ComparisonCondition;
import net.demilich.metastone.game.spells.desc.condition.ConditionArg;
import net.demilich.metastone.game.spells.desc.condition.ConditionDesc;
import net.demilich.metastone.game.spells.desc.filter.ComparisonOperation;
import net.demilich.metastone.game.spells.desc.trigger.EventTriggerArg;
import net.demilich.metastone.game.spells.desc.valueprovider.CurrentTurnValueProvider;
import net.demilich.metastone.game.spells.desc.valueprovider.ValueProviderDesc;
import net.demilich.metastone.game.spells.trigger.Enchantment;
import net.demilich.metastone.game.spells.trigger.EventTrigger;
import net.demilich.metastone.game.spells.trigger.TurnEndTrigger;
import net.demilich.metastone.game.targeting.EntityReference;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.Map;
import java.util.Objects;

/**
 * Adds the specified {@link SpellArg#ATTRIBUTE} ({@link Attribute}) to the {@code target}.
 * <p>
 * If a {@link SpellArg#REVERT_TRIGGER} is specified, calls the {@link RemoveAttributeSpell} on the target when the
 * trigger fires.
 * <p>
 * For example, to give all friendly minions stealth until the start of the player's next turn:
 * <pre>
 * {
 *  "class": "AddAttributeSpell",
 *  "target": "FRIENDLY_MINIONS",
 *  "attribute": "STEALTH",
 *    "filter": {
 *      "class": "AttributeFilter",
 *      "attribute": "STEALTH",
 *      "invert": true,
 *      "operation": "HAS"
 *    },
 *    "revertTrigger": {
 *    "class": "TurnStartTrigger",
 *    "targetPlayer": "SELF"
 *  }
 * }
 * </pre>
 *
 * @see ModifyAttributeSpell for the spell appropriate for an integer-valued attribute.
 */
public class AddAttributeSpell extends Spell {

	private static Logger LOGGER = LoggerFactory.getLogger(AddAttributeSpell.class);

	/**
	 * Creates an instance of this spell without a target specified.
	 *
	 * @param tag The {@link Attribute} to set.
	 * @return A spell instance
	 */
	public static SpellDesc create(Attribute tag) {
		return create(tag, null);
	}

	/**
	 * Creates an instance of this spell with the specified attribute and a revert trigger
	 *
	 * @param tag           The attribute
	 * @param revertTrigger The trigger that, when fired, will revert this attribute
	 * @return A spell instance
	 */
	public static SpellDesc create(Attribute tag, EventTrigger revertTrigger) {
		return create(null, tag, revertTrigger);
	}

	/**
	 * Creates an instance of this spell targeting the specified {@code target}
	 *
	 * @param target The target
	 * @param tag    The attribute
	 * @return A spell instance
	 */
	public static SpellDesc create(EntityReference target, Attribute tag) {
		return create(target, tag, null);
	}

	/**
	 * Creates an instance of this spell with the specified target, attribute and revert trigger
	 *
	 * @param target        The target
	 * @param tag           The attribute to add to the target
	 * @param revertTrigger The trigger that, when fired, will revert this attribute
	 * @return A spell instance
	 */
	public static SpellDesc create(EntityReference target, Attribute tag, EventTrigger revertTrigger) {
		Map<SpellArg, Object> arguments = new SpellDesc(AddAttributeSpell.class);
		arguments.put(SpellArg.ATTRIBUTE, tag);
		if (revertTrigger != null) {
			arguments.put(SpellArg.REVERT_TRIGGER, revertTrigger);
		}
		if (target != null) {
			arguments.put(SpellArg.TARGET, target);
		}
		return new SpellDesc(arguments);
	}

	protected void onCast(GameContext context, Player player, SpellDesc desc, Entity source, Entity target, Attribute attribute, Integer value) {
		Objects.requireNonNull(target, source.getSourceCard().getCardId());
		if (value != null) {
			LOGGER.error("onCast {} {}: Cannot use an integer value in an AddAttributeSpell. Use ModifyAttributeSpell instead.", context.getGameId(), source);
			throw new IllegalArgumentException("VALUE");
		}
		boolean alreadyHad = target.hasAttribute(attribute);
		context.getLogic().applyAttribute(target, attribute, source);
		if (attribute == Attribute.STEALTH && !(target instanceof Card)
				&& player.hasAttribute(Attribute.HIDDEN_DURATION)
				&& !desc.containsKey(SpellArg.SECOND_REVERT_TRIGGER)) {
			desc = withHiddenExpiry(context, player, desc);
		}
		Enchantment.attachAddAttributeEnchantment(context, player, desc, source, target, attribute, alreadyHad);
	}

	public static SpellDesc withHiddenExpiry(GameContext context, Player player, SpellDesc desc) {
		var condition = new ConditionDesc(ComparisonCondition.class);
		condition.put(ConditionArg.VALUE1, new ValueProviderDesc(CurrentTurnValueProvider.class).create());
		condition.put(ConditionArg.OPERATION, ComparisonOperation.GREATER_OR_EQUAL);
		condition.put(ConditionArg.VALUE2, context.getTurn() + player.getAttributeValue(Attribute.HIDDEN_DURATION) - 1);
		var trigger = TurnEndTrigger.create(TargetPlayer.BOTH);
		trigger.put(EventTriggerArg.QUEUE_CONDITION, condition.create());
		var timed = desc.cloneAndUnfreeze();
		var expiry = desc.containsKey(SpellArg.REVERT_TRIGGER) ? SpellArg.SECOND_REVERT_TRIGGER : SpellArg.REVERT_TRIGGER;
		timed.put(expiry, trigger);
		return timed;
	}
}
