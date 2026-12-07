package net.demilich.metastone.game.spells.desc.source;

import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.cards.CardArrayList;
import net.demilich.metastone.game.cards.CardList;
import net.demilich.metastone.game.entities.Entity;

/** One copy per recorded play, independent of the original card's current zone. */
public final class PlayedCardsSource extends CardSource {

	public PlayedCardsSource(CardSourceDesc desc) {
		super(desc);
	}

	@Override
	protected CardList match(GameContext context, Entity source, Player player) {
		CardList cards = new CardArrayList();
		player.getStatistics().getCardsPlayed().forEach((cardId, playsByTurn) -> {
			int plays = playsByTurn.values().stream().mapToInt(Integer::intValue).sum();
			for (int i = 0; i < plays; i++) {
				cards.add(context.getCardById(cardId));
			}
		});
		return cards;
	}
}
