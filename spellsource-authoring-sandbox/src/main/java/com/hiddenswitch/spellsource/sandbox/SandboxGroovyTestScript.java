package com.hiddenswitch.spellsource.sandbox;

import groovy.lang.Closure;
import groovy.lang.Script;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.cards.Card;
import net.demilich.metastone.game.entities.Actor;
import net.demilich.metastone.game.entities.Entity;
import net.demilich.metastone.game.entities.minions.Minion;
import net.demilich.metastone.game.targeting.EntityReference;
import net.demilich.metastone.tests.util.DebugContext;
import net.demilich.metastone.tests.util.TestBase;

import java.util.List;

/**
 * Groovy {@link Script} base class exposing all {@link SandboxTestBase} / {@link TestBase}
 * helpers directly to concise conversational Groovy test scripts (e.g.
 * {@code runGym { ctx, p, opp -> playCard(ctx, p, 'spell_ember_bolt', opp.hero); assert opp.hero.hp == 27 }}).
 */
public abstract class SandboxGroovyTestScript extends Script {

	private static final class Bridge extends SandboxTestBase {
		static void invokePlayCard(GameContext ctx, Player p, String cardId) {
			playCard(ctx, p, cardId);
		}

		static void invokePlayCard(GameContext ctx, Player p, Card card) {
			playCard(ctx, p, card);
		}

		static void invokePlayCard(GameContext ctx, Player p, String cardId, Entity target) {
			playCard(ctx, p, cardId, target);
		}

		static void invokePlayCard(GameContext ctx, Player p, Card card, Entity target) {
			playCard(ctx, p, card, target);
		}

		static Minion invokePlayMinionCard(GameContext ctx, Player p, String cardId) {
			return playMinionCard(ctx, p, cardId);
		}

		static Minion invokePlayMinionCard(GameContext ctx, Player p, Card card) {
			return playMinionCard(ctx, p, card);
		}

		static Minion invokePlayMinionCard(GameContext ctx, Player p, String cardId, Entity target) {
			return playMinionCard(ctx, p, cardId, target);
		}

		static Minion invokePlayMinionCard(GameContext ctx, Player p, int attack, int hp) {
			return playMinionCard(ctx, p, attack, hp);
		}

		static void invokeAttack(GameContext ctx, Player p, Entity attacker, Entity target) {
			attack(ctx, p, attacker, target);
		}

		static void invokeUseHeroPower(GameContext ctx, Player p) {
			useHeroPower(ctx, p);
		}

		static void invokeUseHeroPower(GameContext ctx, Player p, EntityReference target) {
			useHeroPower(ctx, p, target);
		}

		static void invokeDestroy(GameContext ctx, Actor target) {
			destroy(ctx, target);
		}

		static <T extends Card> T invokePutOnTopOfDeck(GameContext ctx, Player p, String cardId) {
			return putOnTopOfDeck(ctx, p, cardId);
		}

		static void invokeOverrideDiscover(GameContext ctx, Player p, String cardId) {
			overrideDiscover(ctx, p, cardId);
		}

		static Entity invokeFind(GameContext ctx, String cardId) {
			return find(ctx, cardId);
		}

		static Actor invokeGetSingleMinion(List<Minion> minions) {
			return getSingleMinion(minions);
		}
	}

	private final Bridge bridge = new Bridge();

	public void runGym(Closure<?> closure) {
		bridge.runGym((context, player, opponent) -> closure.call(context, player, opponent));
	}

	public void runGym(Closure<?> closure, String heroClass1, String heroClass2) {
		bridge.runGym((context, player, opponent) -> closure.call(context, player, opponent), heroClass1, heroClass2);
	}

	public DebugContext createContext(String hero1, String hero2) {
		return bridge.createContext(hero1, hero2);
	}

	public void playCard(GameContext context, Player player, String cardId) {
		Bridge.invokePlayCard(context, player, cardId);
	}

	public void playCard(GameContext context, Player player, Card card) {
		Bridge.invokePlayCard(context, player, card);
	}

	public void playCard(GameContext context, Player player, String cardId, Entity target) {
		Bridge.invokePlayCard(context, player, cardId, target);
	}

	public void playCard(GameContext context, Player player, Card card, Entity target) {
		Bridge.invokePlayCard(context, player, card, target);
	}

	public Minion playMinionCard(GameContext context, Player player, String minionCardId) {
		return Bridge.invokePlayMinionCard(context, player, minionCardId);
	}

	public Minion playMinionCard(GameContext context, Player player, Card card) {
		return Bridge.invokePlayMinionCard(context, player, card);
	}

	public Minion playMinionCard(GameContext context, Player player, String cardId, Entity target) {
		return Bridge.invokePlayMinionCard(context, player, cardId, target);
	}

	public Minion playMinionCard(GameContext context, Player player, int attack, int hp) {
		return Bridge.invokePlayMinionCard(context, player, attack, hp);
	}

	public <T extends Card> T receiveCard(GameContext context, Player player, String cardId) {
		return TestBase.receiveCard(context, player, cardId);
	}

	public <T extends Card> T shuffleToDeck(GameContext context, Player player, String cardId) {
		return TestBase.shuffleToDeck(context, player, cardId);
	}

	public <T extends Card> T putOnTopOfDeck(GameContext context, Player player, String cardId) {
		return Bridge.invokePutOnTopOfDeck(context, player, cardId);
	}

	public Card receive(GameContext context, Player player, int attack, int hp, int manaCost, Attribute... attributes) {
		return TestBase.receive(context, player, attack, hp, manaCost, attributes);
	}

	public int costOf(GameContext context, Player player, Card card) {
		return TestBase.costOf(context, player, card);
	}

	public void attack(GameContext context, Player player, Entity attacker, Entity target) {
		Bridge.invokeAttack(context, player, attacker, target);
	}

	public void useHeroPower(GameContext context, Player player) {
		Bridge.invokeUseHeroPower(context, player);
	}

	public void useHeroPower(GameContext context, Player player, EntityReference target) {
		Bridge.invokeUseHeroPower(context, player, target);
	}

	public void destroy(GameContext context, Actor target) {
		Bridge.invokeDestroy(context, target);
	}

	public void overrideDiscover(GameContext context, Player player, String cardId) {
		Bridge.invokeOverrideDiscover(context, player, cardId);
	}

	public Entity find(GameContext context, String cardId) {
		return Bridge.invokeFind(context, cardId);
	}

	public Actor getSingleMinion(List<Minion> minions) {
		return Bridge.invokeGetSingleMinion(minions);
	}
}
