package net.demilich.metastone.game.spells;

import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.cards.Card;
import net.demilich.metastone.game.entities.Entity;

/**
 * Shuffles a card directly into the deck, not its copy.
 */
public final class ShuffleOriginalToDeckSpell extends ShuffleToDeckSpell {

	@Override
	protected Card shuffle(GameContext context, Player player, Entity source, Entity targetEntity, Card targetCard,
			boolean extraCopy, int sourcePlayerId, boolean publicInsertion) {
		context.getLogic().shuffleToDeck(player, null, targetCard, extraCopy, false, sourcePlayerId, publicInsertion);
		return targetCard;
	}
}
