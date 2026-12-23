package com.hiddenswitch.framework.impl;

import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.Set;

/** Build an immutable release from a trusted provider in a dedicated, offline JVM. */
public final class CatalogueExporter {
    public static void main(String[] args) throws Exception {
        var spec = new JsonObject(Files.readString(Path.of(args[0])));
        var payload = PackagedCardCatalogue.releasePayload();
        var formats = spec.getJsonObject("formats");
        if (formats.isEmpty()) throw new IllegalArgumentException("Specify playable formats");
        var cards = payload.getJsonArray("cards");
        for (int i = 0; i < cards.size(); i++) {
            var card = cards.getJsonObject(i);
            if ("FORMAT".equals(card.getString("type")) && formats.getValue(card.getString("name")) instanceof JsonArray sets)
                card.put("sets", sets);
        }
        var base = new PackagedCardCatalogue(new JsonObject(payload.encode()), "export");
        Set<String> tested = new HashSet<>();
        for (var example : spec.getJsonArray("scenarios")) {
            var scenario = (JsonObject) example;
            var format = scenario.getString("formatName");
            var context = AuthoringMatchManager.buildScenarioContext("verify", scenario, new PublishedCardCatalogue(base));
            if (!format.equals(context.getDeckFormat().getName())) throw new IllegalStateException("Incorrect format");
            tested.add(format);
        }
        if (!tested.equals(formats.fieldNames())) throw new IllegalArgumentException("Exercise every selected format");
        Files.writeString(Path.of(args[1]), new JsonObject().put("catalogueKey",spec.getString("catalogueKey"))
            .put("formats",new JsonArray(formats.fieldNames().stream().sorted().toList())).put("payload",payload).encode());
        System.out.println("Validated " + cards.size() + " cards in " + tested.size() + " playable formats.");
    }
}
