package net.demilich.metastone.game.spells.custom;

import net.demilich.metastone.game.spells.desc.SpellArg;

/**
 * Recasts the {@link SpellArg#SPELL} if any minions were destroyed.
 */
public final class RecastIfMinionsDestroyedSpell extends AbstractRepeatMinionsDestroyedSpell {
	@Override
	protected boolean shouldRepeat(boolean destroyed) {
		return destroyed;
	}
}
