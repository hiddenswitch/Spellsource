package com.hiddenswitch.framework.impl;

import com.github.benmanes.caffeine.cache.Caffeine;
import com.github.benmanes.caffeine.cache.Cache;
import com.hiddenswitch.framework.Environment;
import io.vertx.await.Async;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.logic.GameLogicPlugin;
import io.vertx.sqlclient.Tuple;
import net.demilich.metastone.game.cards.CardCatalogue;
import net.demilich.metastone.game.decks.DeckFormat;
import java.util.*;

final class AuthoringCatalogues {
    // Only the immutable base is shared. Each game owns its own draft and script registry.
    private static final Cache<UUID, PackagedCardCatalogue> bases = Caffeine.newBuilder().maximumSize(2).build();

    // A deployment may supply trusted mechanics separately from its data. SQL cannot load code.
    private static final class OptionalHooks {
        static final GameLogicPlugin[] plugins = load();

        private static GameLogicPlugin[] load() {
            var hooks = new ArrayList<>(List.of(GameLogicPlugin.PLUGINS));
            var loader = AuthoringCatalogues.class.getClassLoader();
            try {
                for (var resource : Collections.list(loader.getResources("META-INF/services/optional-game-logic"))) {
                    try (var input = resource.openStream()) {
                        for (var line : new String(input.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8).lines().toList()) {
                            var name = line.split("#", 2)[0].trim();
                            if (!name.isEmpty()) hooks.add(loader.loadClass(name).asSubclass(GameLogicPlugin.class).getConstructor().newInstance());
                        }
                    }
                }
            } catch (ReflectiveOperationException | java.io.IOException e) {
                throw new IllegalStateException("Cannot load optional rules", e);
            }
            return hooks.toArray(GameLogicPlugin[]::new);
        }
    }

    static UUID resolve(JsonObject scenario) {
        if (scenario == null) return null;
        String key = scenario.getString("catalogueKey");
        String format = scenario.getString("formatName");
        if (key == null && format == null) return null;
        if (key == null || format == null) throw new IllegalArgumentException("Specify a catalogue and a format together.");
        var rows = Async.await(Environment.sqlClient().preparedQuery("""
            select release_id from spellsource.authoring_catalogue_formats where catalogue=$1 and format=$2
            """).execute(Tuple.of(key, format)));
        if (rows.size() != 1) throw new IllegalArgumentException("This catalogue and format are unavailable.");
        return rows.iterator().next().getUUID(0);
    }

    static PublishedCardCatalogue open(String publicVersion, UUID release) {
        if (release == null) return SqlCachedCardCatalogue.atContentVersion(publicVersion);
        return new PublishedCardCatalogue(bases.get(release, id -> {
            var rows = Async.await(Environment.sqlClient().preparedQuery(
                "select payload from spellsource.authoring_catalogue_releases where id=$1").execute(Tuple.of(id)));
            if (rows.size() != 1) throw new IllegalStateException("Missing catalogue release");
            return new PackagedCardCatalogue(rows.iterator().next().getJsonObject(0), Environment.getSpellsourceUserId());
        }), OptionalHooks.plugins);
    }

    static DeckFormat select(CardCatalogue catalogue, String name) {
        var format = catalogue.getFormat(name);
        if (format == null || format == catalogue.all()) throw new IllegalArgumentException("Unknown play format.");
        return format;
    }

    static List<Object> search(String key, String formatName, String query, int limit) {
        var release = resolve(new JsonObject().put("catalogueKey",key).put("formatName",formatName));
        var catalogue = open(null, Objects.requireNonNull(release));
        var format = select(catalogue, formatName);
        String term = query == null ? "" : query.trim().toLowerCase(Locale.ROOT);
        return catalogue.getCards().values().stream()
            .filter(card -> format.isInFormat(card))
            .filter(card -> card.getCardId().toLowerCase(Locale.ROOT).contains(term) ||
                Objects.toString(card.getName(),"").toLowerCase(Locale.ROOT).contains(term) ||
                Objects.toString(card.getDesc().getHeroClass(),"").equalsIgnoreCase(term) ||
                Objects.toString(card.getDesc().getDescription(),"").toLowerCase(Locale.ROOT).contains(term))
            .sorted(Comparator.comparing(card -> card.getCardId()))
            .limit(Math.clamp(limit, 1, 200))
            .<Object>map(card -> new JsonObject().put("cardId",card.getCardId()).put("name",card.getName())
                .put("type",card.getCardType().name()).put("heroClass",card.getDesc().getHeroClass())
                .put("baseManaCost",card.getBaseManaCost()).put("set",card.getCardSet())
                .put("rarity",card.getRarity()).put("collectible",card.isCollectible())
                .put("description",card.getDesc().getDescription()).getMap()).toList();
    }
}
