package com.hiddenswitch.framework.impl;

import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.cards.catalogues.ListCardCatalogue;
import net.demilich.metastone.game.scripting.CardScriptRegistry;
import net.demilich.metastone.game.scripting.CompiledScriptArtifact;

import java.util.Set;

/** A match owns this catalogue and its code bindings for its entire lifetime. */
public final class PublishedCardCatalogue extends ListCardCatalogue {
	private final CardScriptRegistry scripts = CardScriptRegistry.createWithStandardBackends();
	private static final Set<String> CARD_FIELDS = Set.of("card", "cards", "cardId", "cardIds");

	PublishedCardCatalogue(ListCardCatalogue base) {
		super(base);
	}

	@Override
	public CardScriptRegistry scriptRegistry() {
		return scripts;
	}

	void bind(String cardId, JsonObject desc, JsonObject module, JsonObject cardIds) {
		String logicalModule = module == null ? null : module.getString("moduleId");
		if (module != null) {
			scripts.bindStoredArtifact(cardId, () -> CompiledScriptArtifact.fromEnvelope(cardId, module));
		}
		bindObject(desc, logicalModule, cardId, cardIds);
	}

	private static void bindObject(JsonObject node, String module, String cardId, JsonObject cardIds) {
		if ("ScriptSpell".equals(node.getValue("class")) && module != null) {
			var uri = node.getString("description", "");
			if (!uri.startsWith(module + "/")) {
				throw new IllegalArgumentException("Unknown script binding on " + cardId + ": " + uri);
			}
			node.put("description", cardId + uri.substring(module.length()));
		}
		for (String key : node.fieldNames()) {
			Object value = node.getValue(key);
			if (value instanceof JsonObject child) {
				bindObject(child, module, cardId, cardIds);
			} else if (value instanceof JsonArray array) {
				for (int i = 0; i < array.size(); i++) {
					Object item = array.getValue(i);
					if (item instanceof JsonObject child) bindObject(child, module, cardId, cardIds);
					else if (item instanceof String name && CARD_FIELDS.contains(key) && cardIds.containsKey(name)) {
						array.set(i, cardIds.getString(name));
					}
				}
			} else if (value instanceof String name && CARD_FIELDS.contains(key) && cardIds.containsKey(name)) {
				node.put(key, cardIds.getString(name));
			}
		}
	}
}
