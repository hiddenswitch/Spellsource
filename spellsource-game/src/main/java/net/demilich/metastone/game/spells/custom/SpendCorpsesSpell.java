package net.demilich.metastone.game.spells.custom;

import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.entities.Entity;
import net.demilich.metastone.game.events.AttributeAppliedEvent;
import net.demilich.metastone.game.spells.Spell;
import net.demilich.metastone.game.spells.SpellUtils;
import net.demilich.metastone.game.spells.desc.SpellArg;
import net.demilich.metastone.game.spells.desc.SpellDesc;

import java.util.List;
import java.util.stream.Collectors;

/**
 * Spends up to VALUE corpses (default 1) from the player's spendable {@link Attribute#CORPSES} counter
 * (falling back to graveyard entities with {@link Attribute#DIED_ON_TURN} when no corpse plugin is active).
 * <p>
 * Decrements {@link Attribute#CORPSES}, increments {@link Attribute#CORPSES_SPENT}, fires an
 * {@link AttributeAppliedEvent} for {@link Attribute#CORPSES_SPENT} per corpse spent (for quests/triggers),
 * and clears {@link Attribute#DIED_ON_TURN} on spent graveyard entries for legacy compatibility.
 * <p>
 * If {@link SpellArg#SPELL} is provided, it is cast once for each corpse actually spent (or once if
 * {@link SpellArg#EXCLUSIVE} is true and at least {@code VALUE} corpses were spent).
 */
public class SpendCorpsesSpell extends Spell {

	@Override
	protected void onCast(GameContext context, Player player, SpellDesc desc, Entity source, Entity target) {
		int maxToSpend = desc.getValue(SpellArg.VALUE, context, player, target, source, 1);
		if (maxToSpend <= 0) {
			return;
		}

		// Collect graveyard corpses for legacy compatibility
		List<Entity> graveyardCorpses = player.getGraveyard().stream()
				.filter(e -> e.hasAttribute(Attribute.DIED_ON_TURN))
				.collect(Collectors.toList());

		int available;
		boolean hasCounter = player.hasAttribute(Attribute.CORPSES);
		if (hasCounter) {
			available = Math.max(0, player.getAttributeValue(Attribute.CORPSES));
		} else {
			available = graveyardCorpses.size();
		}

		boolean requireExact = desc.getBool(SpellArg.EXCLUSIVE);
		if (requireExact && available < maxToSpend) {
			SpellDesc fallback = (SpellDesc) desc.get(SpellArg.SPELL1);
			if (fallback != null) {
				SpellUtils.castChildSpell(context, player, fallback, source, target);
			}
			return;
		}

		int toSpend = Math.min(maxToSpend, available);
		if (toSpend <= 0) {
			return;
		}

		if (hasCounter) {
			player.setAttribute(Attribute.CORPSES, Math.max(0, available - toSpend));
		}
		player.modifyAttribute(Attribute.CORPSES_SPENT, toSpend);

		// Also clear DIED_ON_TURN on up to toSpend graveyard entries for legacy compatibility
		int gyToClear = Math.min(toSpend, graveyardCorpses.size());
		for (int i = 0; i < gyToClear; i++) {
			graveyardCorpses.get(i).getAttributes().remove(Attribute.DIED_ON_TURN);
		}

		// Notify listeners (e.g. Reanimate the Terror quest) per corpse spent
		for (int i = 0; i < toSpend; i++) {
			context.getLogic().fireGameEvent(new AttributeAppliedEvent(context, player.getId(), player, source, Attribute.CORPSES_SPENT));
		}

		SpellDesc subSpell = (SpellDesc) desc.get(SpellArg.SPELL);
		if (subSpell != null) {
			if (requireExact) {
				SpellUtils.castChildSpell(context, player, subSpell, source, target);
			} else {
				for (int i = 0; i < toSpend; i++) {
					SpellUtils.castChildSpell(context, player, subSpell, source, target);
				}
			}
		}
	}
}
