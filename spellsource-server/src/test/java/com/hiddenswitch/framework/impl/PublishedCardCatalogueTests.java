package com.hiddenswitch.framework.impl;

import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.cards.catalogues.ListCardCatalogue;
import net.demilich.metastone.game.scripting.CompiledScriptArtifact;
import net.demilich.metastone.game.scripting.SpellBudget;
import net.demilich.metastone.game.scripting.SpellHost;
import org.junit.jupiter.api.Test;

import java.util.Base64;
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
}
