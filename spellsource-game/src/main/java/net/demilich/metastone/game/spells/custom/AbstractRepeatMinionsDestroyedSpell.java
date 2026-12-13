package net.demilich.metastone.game.spells.custom;

import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.entities.Entity;
import net.demilich.metastone.game.entities.minions.Minion;
import net.demilich.metastone.game.spells.RecastWhileSpell;
import net.demilich.metastone.game.spells.desc.condition.Condition;

/**
 * A base class for spells that have to repeat recasts based on whether or not minions have been destroyed.
 */
public abstract class AbstractRepeatMinionsDestroyedSpell extends RecastWhileSpell {
	@Override
	protected final boolean finishIteration(GameContext context, Player player, Entity source, Entity target, Condition condition) {
		// Cleanup removes the victims and can itself trigger another cast of this same cached spell.
		// Keep the result on this invocation's stack, even across concurrent games.
		boolean destroyed = context.getPlayers().stream()
				.flatMap(p -> p.getMinions().stream())
				.anyMatch(Minion::isDestroyed);
		context.getLogic().endOfSequence();
		return shouldRepeat(destroyed);
	}

	protected abstract boolean shouldRepeat(boolean destroyed);
}
