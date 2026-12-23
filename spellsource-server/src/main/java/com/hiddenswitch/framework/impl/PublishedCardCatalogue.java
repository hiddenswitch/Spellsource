package com.hiddenswitch.framework.impl;

import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.logic.GameLogicPlugin;
import net.demilich.metastone.game.cards.catalogues.ListCardCatalogue;
import net.demilich.metastone.game.scripting.CardScriptRegistry;
import net.demilich.metastone.game.scripting.CompiledScriptArtifact;

import java.util.Set;

/** A sparse publication or draft over a pinned release. Only script execution state is game-local. */
public final class PublishedCardCatalogue extends ListCardCatalogue {
	private final CardScriptRegistry scripts;
	private final GameLogicPlugin[] plugins;

	@Override
	public GameLogicPlugin[] gameLogicPlugins() { return plugins; }
	private static final Set<String> CARD_FIELDS = Set.of("card", "cards", "cardId", "cardIds", "hero", "heroPower");

	PublishedCardCatalogue(ListCardCatalogue base) {
		this(base, base.gameLogicPlugins());
	}

	PublishedCardCatalogue(ListCardCatalogue base, GameLogicPlugin[] plugins) {
		super(new Release(base));
		this.plugins = plugins;
		scripts = base instanceof PublishedCardCatalogue published
				? published.scripts.newMatchRegistry() : CardScriptRegistry.createWithStandardBackends();
	}

	@Override
	public CardScriptRegistry scriptRegistry() {
		return scripts;
	}

	void bind(String cardId, JsonObject desc, JsonObject module, JsonObject cardIds) {
		bind(cardId, desc, module, cardIds, new JsonObject());
	}

	void bind(String cardId, JsonObject desc, JsonObject module, JsonObject cardIds, JsonObject modules) {
		String logicalModule = module == null ? null : module.getString("moduleId");
		if (module != null) {
			scripts.bindStoredArtifact(cardId, () -> CompiledScriptArtifact.fromEnvelope(cardId, module));
			var aliases = new java.util.HashMap<String, String>();
			for (String name : modules.fieldNames()) aliases.put(name, modules.getString(name));
			if (logicalModule != null) aliases.put(logicalModule, cardId);
			scripts.bindModuleAliases(cardId, aliases);
		}
		bindObject(desc, logicalModule, cardId, cardIds, modules);
	}

	private static void bindObject(JsonObject node, String module, String cardId, JsonObject cardIds, JsonObject modules) {
		if ("ScriptSpell".equals(node.getValue("class")) && node.getValue("description") instanceof String uri) {
			int slash = uri.lastIndexOf('/');
			if (slash > 0) {
				String logical = uri.substring(0, slash);
				String resolved = logical.equals(module) ? cardId : modules.getString(logical);
				if (resolved != null) node.put("description", resolved + uri.substring(slash));
			}
		}
		for (String key : node.fieldNames()) {
			Object value = node.getValue(key);
			if (value instanceof JsonObject child) {
				bindObject(child, module, cardId, cardIds, modules);
			} else if (value instanceof JsonArray array) {
				for (int i = 0; i < array.size(); i++) {
					Object item = array.getValue(i);
					if (item instanceof JsonObject child) bindObject(child, module, cardId, cardIds, modules);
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
