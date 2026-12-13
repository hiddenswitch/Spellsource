package net.demilich.metastone.game.spells.custom;

/**
 * Recasts until at least one minion is destroyed.
 */
public final class RecastUntilMinionsDestroyedSpell extends AbstractRepeatMinionsDestroyedSpell {
	@Override
	protected boolean shouldRepeat(boolean destroyed) {
		return !destroyed;
	}
}
