package com.hiddenswitch.framework.impl;

import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;

import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/** Resolve older Workshop revisions without changing their stored content or the packaged catalogue. */
final class AuthoringClassIds {
	private static final Set<String> SPECIAL = Set.of("ANY", "SELF", "OPPONENT", "INHERIT");
	private static final Set<String> FIELDS = Set.of("heroClass", "heroClasses", "playerHeroClass", "bossHeroClass");
	private final Map<String, String> aliases = new HashMap<>();

	void register(String project, String key, JsonObject desc) {
		if (!"CLASS".equals(desc.getString("type"))) return;
		var alias = desc.getString("heroClass", "").toUpperCase(Locale.ROOT);
		if (alias.isBlank() || SPECIAL.contains(alias)) return;
		// Same UTF-8 name and UUID v3 representation as Workshop's class-ids.ts.
		var name = project.toLowerCase(Locale.ROOT) + "/" + key;
		var id = UUID.nameUUIDFromBytes(name.getBytes(StandardCharsets.UTF_8)).toString().toUpperCase(Locale.ROOT);
		aliases.putIfAbsent(alias, id);
	}

	static AuthoringClassIds resolveDraft(String project, JsonObject entries) {
		var ids = new AuthoringClassIds();
		for (var key : entries.fieldNames()) {
			var entry = entries.getJsonObject(key);
			ids.register(project, key, entry.getJsonObject("cardDesc", entry));
		}
		for (var key : entries.fieldNames()) {
			var entry = entries.getJsonObject(key);
			ids.resolve(entry.getJsonObject("cardDesc", entry));
		}
		return ids;
	}

	void resolve(JsonObject object) {
		if (object == null || aliases.isEmpty()) return;
		for (var key : object.fieldNames()) {
			var value = object.getValue(key);
			if (value instanceof String text && FIELDS.contains(key)) {
				object.put(key, aliases.getOrDefault(text.toUpperCase(Locale.ROOT), text));
			} else if (value instanceof JsonObject child) {
				resolve(child);
			} else if (value instanceof JsonArray array) {
				for (int i = 0; i < array.size(); i++) {
					var item = array.getValue(i);
					if (item instanceof JsonObject child) resolve(child);
					else if (item instanceof String text && key.equals("heroClasses")) {
						array.set(i, aliases.getOrDefault(text.toUpperCase(Locale.ROOT), text));
					}
				}
			}
		}
	}
}
