package com.hiddenswitch.framework.impl;

import com.hiddenswitch.spellsource.rpc.Spellsource.Entity;
import com.hiddenswitch.spellsource.rpc.Spellsource.EntityLocation;
import com.hiddenswitch.spellsource.rpc.Spellsource.EntityTypeMessage.EntityType;
import com.hiddenswitch.spellsource.rpc.Spellsource.GameState;
import com.hiddenswitch.spellsource.rpc.Spellsource.ZonesMessage.Zones;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.cards.Card;
import net.demilich.metastone.game.cards.desc.compiler.GameStateArena;

import java.util.Comparator;
import java.util.List;
import java.util.stream.IntStream;

/**
 * Viewer-specific deck projection shared by protobuf, GraphQL, and Workshop snapshots.
 * DECK contains anonymous count tokens. The separate NONE rows (CARD, id <= -1000000)
 * are printed faces for the browser, never gameplay objects or change-set targets.
 * Both ID ranges are indexed by seat and display ordinal only, never by an engine ID.
 */
final class DeckInventory {
	private static final int FIRST_COUNT = -900_000;
	private static final int FIRST_FACE = -1_000_000;

	private DeckInventory() {}

	static IntStream countIds(Player owner) {
		return IntStream.range(0, owner.getDeck().size()).map(i -> FIRST_COUNT - 2 * i - owner.getId());
	}

	static void append(List<Entity> entities, GameContext context, Player owner, int viewer) {
		var location = EntityLocation.newBuilder().setPlayer(owner.getId()).setIndex(-1);
		var token = Entity.newBuilder().setOwner(owner.getId()).setEntityType(EntityType.CARD)
				.setLocation(location.setZone(Zones.DECK));
		countIds(owner).forEach(id -> entities.add(token.setId(id).build()));

		if (viewer < 0) return;
		boolean own = owner.getId() == viewer;
		var arena = GameStateArena.getContextArena(context);
		var known = arena.publicDeckCopies(owner.getId());
		if (!own && known.isEmpty()) return;

		// Use the read-only arena view so a preview does not clone every live card.
		// Group by printed identity, with no dependency on original order even across frames.
		int slot = GameStateArena.slot(owner.getId(), Zones.DECK);
		var cards = IntStream.range(0, owner.getDeck().size()).mapToObj(i -> (Card) arena.zoneGetReadOnly(slot, i))
				.filter(card -> !card.hasAttribute(Attribute.HIDDEN))
				.filter(card -> own || known.containsKey(card.getCardId()) && !card.isSecret())
				.sorted(Comparator.comparing(Card::getCardId)).toList();
		int ordinal = 0;
		for (int i = 0; i < cards.size();) {
			var card = cards.get(i);
			int end = i + 1;
			while (end < cards.size() && card.getCardId().equals(cards.get(end).getCardId())) end++;
			int copies = own ? end - i : Math.min(end - i, known.get(card.getCardId()));
			var face = printedFace(context, card, viewer)
					.setOwner(owner.getId()).setLocation(location.setZone(Zones.NONE));
			// The card browser needs the face, never a full particle or Luau program per copy per frame.
			if (face.hasArt()) {
				face.getArtBuilder().clearParticleHierarchyJson().clearVfxProgramJson().clearStatusVisualJson()
						.clearSkinOverridesJson().clearBattlefieldSprite();
			}
			for (int copy = 0; copy < copies; copy++) {
				entities.add(face.setId(FIRST_FACE - 2 * ordinal++ - owner.getId()).build());
			}
			i = end;
		}
	}

	/** Public reveals identify a printing without identifying the live copy or its draw position. */
	static Entity.Builder printedFace(GameContext context, Card card, int viewer) {
		return ModelConversions.getEntity(context, card.getDesc().create(), viewer)
				.setOwner(card.getOwner()).setId(-1).setBoardPosition(-1).clearLocation();
	}

	static GameState.Builder withoutFaces(GameState.Builder state) {
		for (int i = state.getEntitiesCount() - 1; i >= 0; i--) {
			var entity = state.getEntities(i);
			if (entity.getId() <= FIRST_FACE && entity.getLocation().getZone() == Zones.NONE
					&& entity.getEntityType() == EntityType.CARD) {
				state.removeEntities(i);
			}
		}
		return state;
	}
}
