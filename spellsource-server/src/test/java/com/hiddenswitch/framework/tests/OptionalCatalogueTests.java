package com.hiddenswitch.framework.tests;

import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.graphql.AuthoringMatchMode;
import com.hiddenswitch.framework.graphql.ScenarioInput;
import com.hiddenswitch.framework.graphql.StartAuthoringMatchInput;
import com.hiddenswitch.framework.impl.AuthoringMatchManager;
import com.hiddenswitch.framework.tests.impl.FrameworkTestBase;
import io.vertx.core.Vertx;
import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import io.vertx.junit5.VertxTestContext;
import io.vertx.sqlclient.Tuple;
import com.hiddenswitch.framework.impl.PackagedCardCatalogue;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import org.junit.jupiter.api.Test;
import java.util.UUID;
import java.nio.file.*;
import static io.vertx.await.Async.await;
import static org.junit.jupiter.api.Assertions.*;

class OptionalCatalogueTests extends FrameworkTestBase {
    @org.junit.jupiter.api.AfterEach
    void closeTestMatches() { AuthoringMatchManager.clearInMemoryStateForTesting(); }

    @Test
    void explicitFormatsAreIsolated(Vertx vertx, VertxTestContext testContext) {
        testVirtual(vertx, testContext, () -> {
            var owner = Environment.getSpellsourceUserId();
            var project = UUID.randomUUID();
            var revision = UUID.randomUUID();
            var key = project.toString();
            var publicBase = ClasspathCardCatalogue.INSTANCE;
            var file = System.getenv("TEST_CATALOGUE_BUNDLE");
            JsonObject bundle;
            JsonArray examples;
            if (file != null) {
                bundle = read(file);
                examples = read(System.getenv("TEST_CATALOGUE_SCENARIOS")).getJsonArray("scenarios");
            } else {
                var payload = PackagedCardCatalogue.releasePayload();
                var cards = payload.getJsonArray("cards");
                cards.add(new JsonObject().put("type","FORMAT").put("id","format_extra").put("name","Extra")
                    .put("sets",new JsonArray().add("EXTRA")).put("ruleCards",new JsonArray()));
                cards.add(new JsonObject().put("type","MINION").put("id","minion_extra").put("name","Extra minion")
                    .put("heroClass","ANY").put("baseManaCost",1).put("baseAttack",1).put("baseHp",1).put("set","EXTRA").put("collectible",true));
                bundle = new JsonObject().put("formats", new JsonArray().add("Extra")).put("payload",payload);
                var side = new JsonObject().put("heroClass","CRIMSON").put("hp",30).put("maxHp",30)
                    .put("mana",1).put("maxMana",1).put("deckCardIds", new JsonArray()).put("handCardIds",new JsonArray().add("minion_extra"));
                examples = new JsonArray().add(new JsonObject().put("formatName","Extra").put("seed",42).put("player0",side).put("player1",side));
            }
            query("select spellsource.install_authoring_catalogue($1)",bundle.put("catalogueKey",key));
            query("insert into spellsource.authoring_projects(id,owner_sub,title,slug) values ($1,$2,'Optional',$3)",project,owner,key);
            query("insert into spellsource.authoring_revisions(id,project_id,revision_number,author_sub,cards_map) values ($1,$2,1,$3,'{}')",revision,project,owner);
            for (Object example : examples) {
                var scenario = ((JsonObject) example).put("catalogueKey",key).mapTo(ScenarioInput.class);
                var wanted = scenario.getPlayer0().getHandCardIds().getFirst();
                assertFalse(publicBase.getCards().containsKey(wanted));
                var request = new StartAuthoringMatchInput.Builder().setProjectId(key).setRevisionId(revision.toString())
                    .setMode(AuthoringMatchMode.HOTSEAT_STEERED).setScenario(scenario).build();
                var match = await(AuthoringMatchManager.startAuthoringMatch(owner, request, null));
                var ctx = AuthoringMatchManager.inspectLiveContextForTesting(match.getSessionId());
                if (file != null) assertTrue(ctx.getCardCatalogue().gameLogicPlugins().length > publicBase.gameLogicPlugins().length);
                assertEquals(scenario.getFormatName(),ctx.getDeckFormat().getName());
                assertEquals(wanted,ctx.getPlayer1().getHand().get(0).getCardId());
                assertFalse(publicBase.getCards().containsKey(wanted));
                scenario.setFormatName("no-such-format");
                assertThrows(Exception.class, () -> await(AuthoringMatchManager.startAuthoringMatch(owner,request,null)));
            }
        });
    }

    private static JsonObject read(String path) {
        try { return new JsonObject(Files.readString(Path.of(path))); }
        catch (java.io.IOException e) { throw new IllegalArgumentException(e); }
    }

    private static void query(String sql, Object... values) {
        await(Environment.sqlClient().preparedQuery(sql).execute(Tuple.wrap(values)));
    }
}
