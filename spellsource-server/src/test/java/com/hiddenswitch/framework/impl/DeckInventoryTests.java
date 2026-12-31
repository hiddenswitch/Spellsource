package com.hiddenswitch.framework.impl;

import com.hiddenswitch.spellsource.rpc.Spellsource;
import com.hiddenswitch.spellsource.rpc.Spellsource.Entity;
import com.hiddenswitch.spellsource.rpc.Spellsource.EntityTypeMessage.EntityType;
import com.hiddenswitch.spellsource.rpc.Spellsource.GameState;
import com.hiddenswitch.spellsource.rpc.Spellsource.ZonesMessage.Zones;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.events.CardRevealedEvent;
import net.demilich.metastone.game.events.DrawCardEvent;
import net.demilich.metastone.game.events.JoustEvent;
import net.demilich.metastone.game.spells.SetCardSpell;
import net.demilich.metastone.game.spells.ShuffleMinionToDeckSpell;
import net.demilich.metastone.game.spells.ShuffleToDeckSpell;
import net.demilich.metastone.game.spells.SpellUtils;
import net.demilich.metastone.game.spells.desc.SpellArg;
import net.demilich.metastone.game.spells.desc.SpellDesc;
import net.demilich.metastone.tests.util.TestBase;
import org.junit.jupiter.api.Test;

import java.util.Comparator;
import java.util.List;
import java.util.Random;

import static org.junit.jupiter.api.Assertions.*;

class DeckInventoryTests extends TestBase {
	private static final String MINION = "minion_neutral_test";
	private static final String SPELL = "spell_lunstone";
	private static final String SECRET = "secret_desperation";

	private static GameState view(GameContext context, Player viewer) {
		return UnityClientBehaviour.getClientGameState(viewer.getId(), context.getGameStateCopy()).build();
	}

	private static List<Entity> faces(GameState state, Player owner) {
		return state.getEntitiesList().stream().filter(e -> e.getOwner() == owner.getId() && e.getId() <= -1_000_000)
				.peek(e -> {
					assertEquals(EntityType.CARD, e.getEntityType());
					assertEquals(Zones.NONE, e.getLocation().getZone());
					assertEquals(owner.getId(), e.getLocation().getPlayer());
					assertEquals(-1, e.getLocation().getIndex());
					assertFalse(e.getPlayable());
				}).toList();
	}

	private static List<String> ids(GameState state, Player owner) {
		return faces(state, owner).stream().map(Entity::getCardId).sorted().toList();
	}

	private static List<Entity> tokens(GameState state, Player owner) {
		return state.getEntitiesList().stream().filter(e -> e.getOwner() == owner.getId() && e.getLocation().getZone() == Zones.DECK)
				.peek(e -> {
					assertTrue(e.getCardId().isEmpty());
					assertTrue(e.getName().isEmpty());
					assertFalse(e.hasArt());
					assertEquals(-1, e.getLocation().getIndex());
					assertTrue(e.getId() < 0 && e.getId() > -1_000_000);
				}).toList();
	}

	@Test
	void printedCopiesHaveNoLinkToDeckOrderOrLiveIdsInEitherTransport() {
		runGym((ctx, player, opponent) -> {
			var buffed = putOnTopOfDeck(ctx, player, MINION);
			buffed.setAttribute(Attribute.ATTACK_BONUS, 300);
			putOnTopOfDeck(ctx, player, SPELL);
			putOnTopOfDeck(ctx, player, MINION);
			putOnTopOfDeck(ctx, opponent, SECRET);
			var before = view(ctx, player);
			assertEquals(List.of(MINION, MINION, SPELL), ids(before, player));
			assertEquals(List.of(), ids(before, opponent));
			assertEquals(List.of(SECRET), ids(view(ctx, opponent), opponent));
			assertEquals(List.of(), ids(view(ctx, opponent), player));
			assertEquals(3, tokens(before, player).size());
			assertEquals(1, tokens(before, opponent).size());
			assertEquals(before.getEntitiesCount(), before.getEntitiesList().stream().map(Entity::getId).distinct().count());
			for (var face : faces(before, player)) {
				assertEquals(face.getBaseAttack(), face.getAttack());
				assertFalse(face.getName().isBlank());
				assertTrue(face.getArt().getVfxProgramJson().isEmpty());
			}
			var changes = ModelConversions.visibleEntities(ctx.getGameStateCopy());
			for (var owner : ctx.getPlayers()) {
				for (var card : owner.getDeck()) {
					assertFalse(changes.getIdsList().contains(card.getId()));
					assertFalse(before.getEntitiesList().stream().anyMatch(e -> e.getId() == card.getId()));
				}
				for (var token : tokens(before, owner)) assertTrue(changes.getIdsList().contains(token.getId()));
			}
			player.getDeck().sort(Comparator.comparing(net.demilich.metastone.game.cards.Card::getCardId).reversed());
			var after = view(ctx, player);
			assertEquals(faces(before, player), faces(after, player));
			assertEquals(tokens(before, player), tokens(after, player));
			assertEquals(changes, ModelConversions.visibleEntities(ctx.getGameStateCopy()));
			var gql = GraphQLGameBridge.toGraphQL(Spellsource.ServerToClientMessage.newBuilder().setGameState(after).build());
			var entries = gql.getGameState().getEntities().stream().filter(e -> e.getId() <= -1_000_000).toList();
			assertEquals(3, entries.size());
			assertTrue(entries.stream().allMatch(e -> e.getLocation().getZone() == com.hiddenswitch.framework.graphql.Zone.NONE
					&& e.getLocation().getIndex() == -1 && e.getLocation().getPlayer() == player.getId()));
		});
	}

	@Test
	void investShowsTheFivePrintedCoinsAndOneHiddenChangeLowersTheGuarantee() {
		runGym((ctx, player, opponent) -> {
			var anonymous = putOnTopOfDeck(ctx, player, MINION);
			player.setMana(10);
			playCard(ctx, player, "spell_invest");
			assertEquals(java.util.Collections.nCopies(5, "spell_gold_coin"), ids(view(ctx, opponent), player));
			SpellUtils.castChildSpell(ctx, player, SetCardSpell.create(SPELL, false), player.getHero(), anonymous);
			assertEquals(java.util.Collections.nCopies(4, "spell_gold_coin"), ids(view(ctx, opponent), player));
		});
	}

	@Test
	void publicShuffleAndHiddenDrawLookTheSameWhicheverCopyWasDrawn() {
		runGym((ctx, player, opponent) -> {
			putOnTopOfDeck(ctx, opponent, SPELL);
			var shuffle = ShuffleToDeckSpell.create(MINION);
			shuffle.put(SpellArg.HOW_MANY, 2);
			SpellUtils.castChildSpell(ctx, opponent, shuffle, opponent.getHero(), null);
			assertEquals(List.of(MINION, MINION), ids(view(ctx, player), opponent));
			opponent.getDeck().shuffleInternal(new Random(7));
			for (var chosen : List.of(SPELL, MINION)) {
				var branch = ctx.clone();
				var actual = branch.getPlayer(opponent.getId());
				var card = actual.getDeck().stream().filter(c -> c.getCardId().equals(chosen)).findFirst().orElseThrow();
				branch.getLogic().drawCard(actual.getId(), card, null);
				var opponentView = view(branch, player);
				assertEquals(List.of(MINION), ids(opponentView, actual));
				assertEquals(2, tokens(opponentView, actual).size());
				var draw = new DrawCardEvent(branch, actual.getId(), card, true);
				var cue = ModelConversions.getClientEvent(branch, draw, player.getId());
				assertFalse(cue.hasCardEvent());
				assertFalse(cue.hasTarget());
				assertEquals(0, cue.getTargetsCount());
				assertEquals(chosen, ModelConversions.getClientEvent(branch, draw, actual.getId()).getCardEvent().getCard().getCardId());
				actual.getDeck().removeFirst();
				assertTrue(ids(view(branch, player), actual).isEmpty());
			}
			assertEquals(List.of(MINION, MINION), ids(view(ctx, player), opponent), "Snapshots must not mutate the original");
		});
	}

	@Test
	void repeatedPublicRevealsNeverCountTheSameCardTwiceOrExposeSecrets() {
		runGym((ctx, player, opponent) -> {
			var first = putOnTopOfDeck(ctx, opponent, MINION);
			putOnTopOfDeck(ctx, opponent, MINION);
			var secret = putOnTopOfDeck(ctx, opponent, SECRET);
			var hidden = putOnTopOfDeck(ctx, opponent, SPELL);
			hidden.setAttribute(Attribute.HIDDEN);
			for (var card : List.of(first, first, secret, hidden)) ctx.getLogic().revealCard(opponent, card);
			assertEquals(List.of(MINION), ids(view(ctx, player), opponent));
			var reveal = ModelConversions.getClientEvent(ctx, new CardRevealedEvent(ctx, opponent.getId(), first), player.getId());
			for (var face : List.of(reveal.getTarget(), reveal.getCardEvent().getCard())) {
				assertEquals(MINION, face.getCardId());
				assertEquals(-1, face.getId());
				assertFalse(face.hasLocation());
			}
			var joust = ModelConversions.getClientEvent(ctx, new JoustEvent(ctx, player.getId(), false, null, first), player.getId());
			assertEquals(MINION, joust.getJoust().getOpponentCard().getCardId());
			assertFalse(joust.getJoust().getOpponentCard().hasLocation());
			opponent.getDeck().clear();
			putOnTopOfDeck(ctx, opponent, MINION);
			assertEquals(List.of(), ids(view(ctx, player), opponent));
		});
	}

	@Test
	void privateSourcesAndRandomSelectionsStayUnknownButPublicMinionsAreRecognized() {
		runGym((ctx, player, opponent) -> {
			var hand = receiveCard(ctx, opponent, SPELL);
			SpellUtils.castChildSpell(ctx, opponent, ShuffleToDeckSpell.create(MINION), hand, null);
			var pool = new SpellDesc(ShuffleToDeckSpell.class);
			pool.put(SpellArg.CARDS, new String[]{MINION, SPELL});
			SpellUtils.castChildSpell(ctx, opponent, pool, opponent.getHero(), null);
			assertTrue(ids(view(ctx, player), opponent).isEmpty());
			var minion = playMinionCard(ctx, opponent, MINION);
			SpellUtils.castChildSpell(ctx, opponent, new SpellDesc(ShuffleMinionToDeckSpell.class), opponent.getHero(), minion);
			assertEquals(List.of(MINION), ids(view(ctx, player), opponent));
			assertEquals(3, tokens(view(ctx, player), opponent).size());
		});
	}

	@Test
	void sharedAndBothHandsViewsDropPrivateDecksAndKeepCounts() {
		runGym((ctx, player, opponent) -> {
			putOnTopOfDeck(ctx, player, MINION);
			putOnTopOfDeck(ctx, opponent, SPELL);
			var hand = receiveCard(ctx, opponent, MINION);
			var live = view(ctx, player);
			var shared = DeckInventory.withoutFaces(live.toBuilder()).build();
			var both = ModelConversions.getGameState(ctx, player, opponent, true).build();
			for (var spectator : List.of(shared, both)) {
				for (var owner : ctx.getPlayers()) {
					assertTrue(faces(spectator, owner).isEmpty());
					assertEquals(1, tokens(spectator, owner).size());
				}
			}
			assertEquals(List.of(MINION), ids(live, player));
			assertTrue(both.getEntitiesList().stream().anyMatch(e -> e.getId() == hand.getId() && e.getCardId().equals(MINION)));
		});
	}

	@Test
	void workshopSnapshotKeepsOnlyProvenPublicCopiesAndLegacySnapshotsDefaultToUnknown() {
		runGym((ctx, player, opponent) -> {
			putOnTopOfDeck(ctx, opponent, MINION);
			ctx.getLogic().revealCard(opponent, putOnTopOfDeck(ctx, opponent, SPELL));
			var saved = AuthoringGameStateSerializer.serialize(ctx);
			var restored = AuthoringGameStateSerializer.transplant(saved, ctx.getCardCatalogue());
			assertEquals(List.of(SPELL), ids(view(restored, player), opponent));
			saved.getJsonArray("players").getJsonObject(opponent.getId()).remove("publicDeckCopies");
			var legacy = AuthoringGameStateSerializer.transplant(saved, ctx.getCardCatalogue());
			assertTrue(ids(view(legacy, player), opponent).isEmpty());
		});
	}
}
