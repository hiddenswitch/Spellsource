package net.demilich.metastone.game.spells.desc.condition;

import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.entities.Entity;

/**
 * {@code true} if the {@code target} {@link Entity#isDestroyed()}.
 */
public class IsDeadCondition extends Condition {

	public IsDeadCondition(ConditionDesc desc) {
		super(desc);
	}

	@Override
	public boolean isFulfilled(GameContext context, Player player, Entity source, Entity target) {
		return isDead(target);
	}

	/** A non-targeted action cannot have killed its target. Shared by compiled and interpreted rules. */
	public static boolean isDead(Entity target) {
		return target != null && target.isDestroyed();
	}

	@Override
	protected boolean singleTargetOnly() {
		return true;
	}
}
