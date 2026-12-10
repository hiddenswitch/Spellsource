package com.hiddenswitch.framework.impl;

import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.cards.AttributeMap;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import net.demilich.metastone.game.cards.catalogues.ListCardCatalogue;
import net.demilich.metastone.game.cards.desc.CardDesc;

import java.util.ArrayList;


public final class PackagedCardCatalogue extends ListCardCatalogue {
	public static JsonObject releasePayload() {
		var packaged = ClasspathCardCatalogue.INSTANCE;
		packaged.loadCardsFromPackage();
		var cards = new JsonArray();
		packaged.getPackagedSources().forEach((id, source) -> {
			var definition = new JsonObject(source).put("id", id);
			var description = packaged.getCards().get(id).getDesc().getDescription();
			if (description != null) definition.put("description", description);
			cards.add(definition);
		});
		return new JsonObject().put("cards", cards)
				.put("draftBans", packaged.getBannedDraftCards().stream().sorted().toList())
				.put("hardRemovals", packaged.getHardRemovalCardIds().stream().sorted().toList());
	}

	PackagedCardCatalogue(JsonObject payload, String owner) {
		var cards = payload.getJsonArray("cards");
		var descriptions = new ArrayList<CardDesc>(cards.size());
		for (int i = 0; i < cards.size(); i++) {
			var desc = cards.getJsonObject(i).mapTo(CardDesc.class);
			if (desc.getAttributes() == null) desc.setAttributes(new AttributeMap());
			desc.getAttributes().put(Attribute.CREATED_BY_USER_ID, owner);
			desc.getAttributes().put(Attribute.PUBLISHED, true);
			descriptions.add(desc);
		}
		payload.getJsonArray("draftBans").forEach(id -> bannedCardIds.add((String) id));
		payload.getJsonArray("hardRemovals").forEach(id -> hardRemovalCardIds.add((String) id));
		loadCards(descriptions);
	}
}
