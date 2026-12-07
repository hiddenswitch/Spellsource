package com.hiddenswitch.spellsource.tests.cards;

import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import net.demilich.metastone.game.decks.DeckCreateRequest;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class GameDeckTests extends TestBase {
	@Test
	void explicitDeckHeroMustBeAHero() {
		var catalogue = ClasspathCardCatalogue.INSTANCE;
		catalogue.loadCardsFromPackage();
		var request = new DeckCreateRequest().withHeroClass("TWILIGHT").withHeroCardId("hero_jian_shin");
		var deck = request.toGameDeck();
		assertEquals("hero_jian_shin", deck.getHeroCard(catalogue).getCardId());

		request.setHeroCardId("minion_neutral_test");
		assertThrows(IllegalArgumentException.class, request::toGameDeck);
		assertThrows(IllegalArgumentException.class, () -> deck.setHeroCard(catalogue.getCardById("spell_high_note")));
		assertEquals("hero_jian_shin", deck.getHeroCard(catalogue).getCardId());

		deck.setHeroCard(null);
		assertEquals(catalogue.getHeroCard("TWILIGHT").getCardId(), deck.getHeroCard(catalogue).getCardId());
	}
}
