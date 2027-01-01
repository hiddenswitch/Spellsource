package com.hiddenswitch.framework.impl;

import io.vertx.core.json.Json;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.cards.desc.CardDesc;

/** Read saved Workshop cards the same way in draft matches and published catalogues. */
final class AuthoringCardArt {
	private AuthoringCardArt() {}

	static CardDesc decode(JsonObject desc) {
		return Json.decodeValue(normalize(desc).encode(), CardDesc.class);
	}

	// Workshop 0.10.205 duplicated the minion pedestal alongside the layout Unity
	// reads. Only drop an identical copy. Keep conflicting or unsupported fields
	// subject to strict protobuf validation, and leave stored revisions untouched.
	static JsonObject normalize(JsonObject desc) {
		if (desc.getValue("art") instanceof JsonObject art
				&& art.getValue("battlefieldCardSprite") instanceof JsonObject sprite
				&& sprite.size() == 1 && sprite.getValue("named") instanceof String name && !name.isBlank()
				&& art.getValue("cardLayoutJson") instanceof String layout
				&& name.equals(new JsonObject(layout).getValue("baseCardSprite"))) {
			var copy = desc.copy();
			copy.getJsonObject("art").remove("battlefieldCardSprite");
			return copy;
		}
		return desc;
	}
}
