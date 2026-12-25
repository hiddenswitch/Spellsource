package com.hiddenswitch.framework.impl;

import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.cards.catalogues.ListCardCatalogue;
import net.demilich.metastone.game.scripting.CompiledScriptArtifact;
import net.demilich.metastone.game.scripting.SpellBudget;
import net.demilich.metastone.game.scripting.SpellHost;
import org.junit.jupiter.api.Test;

import java.util.Base64;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class PublishedCardCatalogueTests {
	public static final class First {
		public static void onCast(SpellHost host, int player, int source, int target, int value) {
			host.drawCards(player, 1);
		}
	}

	public static final class Second {
		public static void onCast(SpellHost host, int player, int source, int target, int value) {
			host.drawCards(player, 2);
		}
	}

	private JsonObject envelope(Class<?> guest) throws Exception {
		try (var stream = guest.getResourceAsStream("/" + guest.getName().replace('.', '/') + ".class")) {
			var bytes = stream.readAllBytes();
			var artifact = CompiledScriptArtifact.ofJvmBytecode("work.fire", guest.getName(), bytes, Map.of(), "java");
			return new JsonObject().put("moduleId", artifact.moduleId()).put("artifactKind", artifact.kind().name())
					.put("base64Payload", Base64.getEncoder().encodeToString(bytes)).put("language", "java")
					.put("primaryClassName", guest.getName()).put("sha256", artifact.sha256());
		}
	}

	@Test
	void packagedCatalogueSurvivesSerializedReleaseBoundary() {
		var archived = PackagedCardCatalogue.releasePayload().encode();
		var restored = new PackagedCardCatalogue(new JsonObject(archived), "cards-owner");
		var original = net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue.INSTANCE;
		assertFalse(original.getCards().isEmpty());
		assertEquals(original.getCards().keySet(), restored.getCards().keySet());
		assertEquals(30, restored.getCardById("hero_abraham").hero().getBaseHp());
		assertEquals(original.getBannedDraftCards(), restored.getBannedDraftCards());
		assertEquals(original.getHardRemovalCardIds(), restored.getHardRemovalCardIds());
		assertEquals(original.formats().keySet(), restored.formats().keySet());
	}

	@Test
	void draftSharesUnchangedDefinitionsAndReplacesOnlyItsOwnIds() {
		var base = new PackagedCardCatalogue(PackagedCardCatalogue.releasePayload(), "cards-owner");
		var release = new PublishedCardCatalogue(base);
		var change = base.getCardDescription("minion_abholos").clone();
		change.setName("Published version");
		release.loadCards(List.of(change));
		var a = new PublishedCardCatalogue(release);
		var b = new PublishedCardCatalogue(release);
		var draft = change.clone();
		draft.setName("Private revision");
		a.loadCards(List.of(draft));

		assertSame(base.getCardDescription("hero_abraham"), a.getCardDescription("hero_abraham"));
		assertSame(release.getCardDescription(change.getId()), b.getCardDescription(change.getId()));
		assertNotSame(a.getCardById(change.getId()), a.getCardById(change.getId()));
		assertEquals("Private revision", a.getCardById(change.getId()).getName());
		assertEquals("Published version", b.getCardById(change.getId()).getName());
		assertNull(a.getCardByName("Published version"));
		assertNull(b.getCardByName("Private revision"));
		assertEquals(change.getId(), a.getCardByName("Private revision").getCardId());
		assertEquals(List.copyOf(base.getCards().keySet()), List.copyOf(a.getCards().keySet()));
		assertEquals(1, a.stream().filter(card -> change.getId().equals(card.getCardId())).count());
		assertThrows(UnsupportedOperationException.class, () -> a.getCards().clear());
	}

	@Test
	void scriptBindingsAreSharedButExecutionStateIsLocal() throws Exception {
		var release = new PublishedCardCatalogue(new ListCardCatalogue());
		release.bind("published_fire", new JsonObject(), envelope(First.class), new JsonObject());
		var a = new PublishedCardCatalogue(release).scriptRegistry();
		var b = new PublishedCardCatalogue(release).scriptRegistry();
		assertEquals("published_fire/onCast", a.resolveCallback("published_fire", "work.fire/onCast"));
		assertNotSame(a.requireModule("published_fire"), b.requireModule("published_fire"));
		a.recordInvocation("published_fire");
		assertEquals(1, a.resetAndReadInvocations("published_fire"));
		assertEquals(0, b.resetAndReadInvocations("published_fire"));
	}

	@Test
	void publishedClassesCanReplaceEveryPackagedClassInOneRelease() {
		var payload = PackagedCardCatalogue.releasePayload();
		var base = new PackagedCardCatalogue(payload, "cards-owner");
		var overlay = new PublishedCardCatalogue(base);
		var classes = base.getCards().values().stream()
				.filter(card -> card.getCardType().name().equals("CLASS"))
				.map(card -> card.getDesc().clone()).toList();
		assertFalse(classes.isEmpty());
		assertDoesNotThrow(() -> overlay.loadCards(classes));
	}

	@Test
	void publishedClassCollisionKeepsDefaultUntilDraftOverridesIt() {
		var base = new PackagedCardCatalogue(PackagedCardCatalogue.releasePayload(), "cards-owner");
		var catalogue = new PublishedCardCatalogue(base);
		var overlord = base.getCardById("class_crimson").getDesc().clone();
		var web = overlord.clone();
		web.setId("caa04b47-e091-4dd1-bf6b-c441f0f7ee7c_e64728eb-bf80-4ef9-aee2-b70f483dcd9b_class_webslinger");
		web.setName("Webslinger");
		var hero = base.getHeroCard("CRIMSON").getDesc().clone();
		hero.setId("hero_webslinger");
		web.setHero(hero.getId());

		catalogue.loadCards(List.of(web, overlord, hero));
		assertEquals("Webslinger", catalogue.getCardById(web.getId()).getName());
		assertEquals(overlord.getHero(), catalogue.getHeroCard("CRIMSON").getCardId());

		var draft = web.clone();
		draft.setId("class_webslinger");
		catalogue.loadCards(List.of(draft));
		assertEquals(hero.getId(), catalogue.getHeroCard("CRIMSON").getCardId());
		assertEquals(List.of(draft.getId()), catalogue.getClassCards(catalogue.all()).stream()
				.filter(card -> "CRIMSON".equals(card.getDesc().getHeroClass()))
				.map(card -> card.getCardId()).toList());
		assertEquals(overlord.getHero(), base.getHeroCard("CRIMSON").getCardId());
	}

	@Test
	void webslingerUsesTheSameProjectClassIdInDraftAndPublication() {
		var project = "e64728eb-bf80-4ef9-aee2-b70f483dcd9b";
		var expected = "8EA11EDD-EF9D-34E4-A5BA-BCF6B87EB0CC";
		var entries = new JsonObject("""
				{
				  "class_webslinger":{"cardDesc":{"type":"CLASS","heroClass":"CRIMSON","hero":"hero_web"}},
				  "hero_web":{"cardDesc":{"type":"HERO","heroClass":"CRIMSON","heroPower":"power_web"}},
				  "power_web":{"cardDesc":{"type":"HERO_POWER","heroClass":"CRIMSON"}},
				  "spell_web":{"cardDesc":{"heroClasses":["CRIMSON","BLUE"],"description":"CRIMSON",
				    "spell":{"cardFilter":{"heroClass":"CRIMSON"}}}}
				}
				""");
		var published = entries.copy();
		AuthoringClassIds.resolveDraft(project, entries);
		var spell = entries.getJsonObject("spell_web").getJsonObject("cardDesc");
		assertEquals(expected, spell.getJsonArray("heroClasses").getString(0));
		assertEquals("BLUE", spell.getJsonArray("heroClasses").getString(1));
		assertEquals("CRIMSON", spell.getString("description"));
		assertEquals(expected, spell.getJsonObject("spell").getJsonObject("cardFilter").getString("heroClass"));

		var ids = new AuthoringClassIds();
		ids.register(project, "class_webslinger", published.getJsonObject("class_webslinger").getJsonObject("cardDesc"));
		var base = new PackagedCardCatalogue(PackagedCardCatalogue.releasePayload(), "cards-owner");
		var catalogue = new PublishedCardCatalogue(base);
		var local = new JsonObject().put("hero_web", "published_hero").put("power_web", "published_power");
		var cards = new java.util.ArrayList<net.demilich.metastone.game.cards.desc.CardDesc>();
		for (var key : List.of("class_webslinger", "hero_web", "power_web")) {
			var desc = published.getJsonObject(key).getJsonObject("cardDesc");
			ids.resolve(desc);
			assertEquals(entries.getJsonObject(key).getJsonObject("cardDesc"), desc);
			var id = local.getString(key, "published_class");
			catalogue.bind(id, desc, null, local);
			cards.add(desc.put("id", id).put("name", key).put("set", "CUSTOM")
					.mapTo(net.demilich.metastone.game.cards.desc.CardDesc.class));
		}
		catalogue.loadCards(cards);
		assertEquals("published_hero", catalogue.getHeroCard(expected).getCardId());
		assertEquals("published_power", catalogue.getHeroCard(expected).getDesc().getHeroPower());
		assertEquals("hero_wraith_mandron", catalogue.getHeroCard("CRIMSON").getCardId());
	}

	@Test
	void simultaneousVersionsResolveTheirOwnExecutableAndCardReferences() throws Exception {
		var first = new PublishedCardCatalogue(new ListCardCatalogue());
		var second = new PublishedCardCatalogue(new ListCardCatalogue());
		var ids = new JsonObject().put("token", "published_token");
		var card = new JsonObject().put("spell", new JsonObject().put("class","ScriptSpell")
				.put("description","work.fire/onCast")).put("card", "token");
		var updated = card.copy();
		first.bind("published_fire", card, envelope(First.class), ids);
		second.bind("published_fire", updated, envelope(Second.class), ids);
		assertEquals("published_fire/onCast", card.getJsonObject("spell").getString("description"));
		assertEquals("published_token", card.getString("card"));
		var host = mock(SpellHost.class);
		var budget = SpellBudget.createDefault();
		SpellBudget.setCurrent(budget);
		try {
			second.scriptRegistry().requireModule("published_fire").invoke(host, budget, "onCast", 0, 0, 0, 0);
			first.scriptRegistry().requireModule("published_fire").invoke(host, budget, "onCast", 0, 0, 0, 0);
		} finally {
			SpellBudget.setCurrent(null);
		}
		verify(host).drawCards(0, 2);
		verify(host).drawCards(0, 1);
		var bad = envelope(First.class).put("sha256", "different");
		first.bind("broken", new JsonObject(), bad, ids);
		assertThrows(IllegalArgumentException.class, () -> first.scriptRegistry().requireModule("broken"));
	}

	public static final class TurnStartBurnHook {
		public static void onTurnStart(SpellHost host, int player, int source, int target, int turn) {
			int enemyHero = host.enemyHero(player);
			if (enemyHero > 0) {
				host.dealMagicalDamage(player, enemyHero, 2, source);
			}
		}

		public static void handleSummon(SpellHost host, int player, int source, int target, int resolveOpener) {
			host.drawCards(player, 1);
		}
	}

	@Test
	void projectScopedGameLogicPluginsAreIsolatedPerPublicationAndMatch() throws Exception {
		var base = new PackagedCardCatalogue(PackagedCardCatalogue.releasePayload(), "cards-owner");
		int basePluginCount = base.gameLogicPlugins().length;

		var projectARelease = new PublishedCardCatalogue(base);
		var projectBRelease = new PublishedCardCatalogue(base);

		var hookEnvelope = envelope(TurnStartBurnHook.class)
				.put("lifecycleHooks", new io.vertx.core.json.JsonObject()
						.put("onTurnStart", "onTurnStart")
						.put("onMinionSummoned", "handleSummon"));
		projectARelease.bind("project_a_mechanic", new JsonObject(), hookEnvelope, new JsonObject());

		// Base and Project B are completely unaffected
		assertEquals(basePluginCount, base.gameLogicPlugins().length);
		assertEquals(basePluginCount, projectBRelease.gameLogicPlugins().length);
		assertEquals(basePluginCount + 1, projectARelease.gameLogicPlugins().length);

		// Child match catalogue inherits release's lifecycle plugin with match-local script state
		var matchACatalogue = new PublishedCardCatalogue(projectARelease);
		var matchBCatalogue = new PublishedCardCatalogue(projectBRelease);
		assertEquals(basePluginCount + 1, matchACatalogue.gameLogicPlugins().length);
		assertEquals(basePluginCount, matchBCatalogue.gameLogicPlugins().length);

		// Execute a real turn start in a GameContext using matchACatalogue vs matchBCatalogue
		var format = matchACatalogue.spellsource() != null ? matchACatalogue.spellsource() : matchACatalogue.all();
		var deckA0 = new net.demilich.metastone.game.decks.GameDeck(matchACatalogue, "BLUE", List.of());
		deckA0.setFormat(format);
		var deckA1 = new net.demilich.metastone.game.decks.GameDeck(matchACatalogue, "RED", List.of());
		deckA1.setFormat(format);
		var ctxA = new net.demilich.metastone.game.GameContext(matchACatalogue, format);
		ctxA.setPlayer(0, new net.demilich.metastone.game.Player(deckA0, "P0", matchACatalogue));
		ctxA.setPlayer(1, new net.demilich.metastone.game.Player(deckA1, "P1", matchACatalogue));
		var logicA = new net.demilich.metastone.game.logic.GameLogic(new net.demilich.metastone.game.targeting.IdFactoryImpl(), 7L);
		logicA.setContext(ctxA);
		ctxA.setLogic(logicA);
		ctxA.init();

		int enemyHpBeforeA = ctxA.getPlayer2().getHero().getHp();
		ctxA.startTurn(0);
		assertEquals(enemyHpBeforeA - 2, ctxA.getPlayer2().getHero().getHp(),
				"Project A's onTurnStart lifecycle plugin should deal 2 damage to enemy hero");
		assertEquals(1, matchACatalogue.scriptRegistry().resetAndReadInvocations("project_a_mechanic"));

		// Verify Project B's match does NOT fire Project A's plugin
		var ctxB = new net.demilich.metastone.game.GameContext(matchBCatalogue, format);
		ctxB.setPlayer(0, new net.demilich.metastone.game.Player(deckA0, "P0", matchBCatalogue));
		ctxB.setPlayer(1, new net.demilich.metastone.game.Player(deckA1, "P1", matchBCatalogue));
		var logicB = new net.demilich.metastone.game.logic.GameLogic(new net.demilich.metastone.game.targeting.IdFactoryImpl(), 7L);
		logicB.setContext(ctxB);
		ctxB.setLogic(logicB);
		ctxB.init();

		int enemyHpBeforeB = ctxB.getPlayer2().getHero().getHp();
		ctxB.startTurn(0);
		assertEquals(enemyHpBeforeB, ctxB.getPlayer2().getHero().getHp(),
				"Project B must not execute Project A's lifecycle plugin");
	}
}
