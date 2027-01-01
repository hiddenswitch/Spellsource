package com.hiddenswitch.framework.tests;

import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.graphql.AuthoringBoardMinionInput;
import com.hiddenswitch.framework.graphql.AuthoringMatchConnection;
import com.hiddenswitch.framework.graphql.AuthoringMatchMode;
import com.hiddenswitch.framework.graphql.AuthoringPlayerScenarioInput;
import com.hiddenswitch.framework.graphql.SaveAuthoringSnapshotInput;
import com.hiddenswitch.framework.graphql.ScenarioInput;
import com.hiddenswitch.framework.graphql.StartAuthoringMatchInput;
import com.hiddenswitch.framework.impl.AuthoringMatchManager;
import com.hiddenswitch.framework.impl.ModelConversions;
import com.hiddenswitch.framework.tests.impl.FrameworkTestBase;
import io.vertx.core.Vertx;
import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import io.vertx.junit5.VertxTestContext;
import io.vertx.sqlclient.Tuple;
import net.demilich.metastone.game.actions.DiscoverAction;
import net.demilich.metastone.game.entities.heroes.HeroClass;
import net.demilich.metastone.game.scripting.CompiledScriptArtifact;
import net.demilich.metastone.game.scripting.SpellHost;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.math.BigInteger;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

import static io.vertx.await.Async.await;
import static org.junit.jupiter.api.Assertions.*;

class PublishedDiscoverIntegrationTests extends FrameworkTestBase {
	private static final String MODULE = "release.impact";
	private static final String IMPACT = "spell_release_impact";
	private static final String DISCOVER = "spell_release_discover";

	public static final class OriginalImpact {
		public static void onCast(SpellHost host, int player, int source, int target, int value) {
			host.dealMagicalDamage(player, host.enemyHero(player), 3, source);
		}
	}

	public static final class UpdatedImpact {
		public static void onCast(SpellHost host, int player, int source, int target, int value) {
			host.dealMagicalDamage(player, host.enemyHero(player), 7, source);
		}
	}

	@AfterEach
	void closeTestMatches() {
		AuthoringMatchManager.clearInMemoryStateForTesting();
	}

	@Test
	void pinnedNestingBoxStartsFromSavedDraftAndAfterPublicationAndNewHead(Vertx vertx, VertxTestContext testContext) {
		testVirtual(vertx, testContext, () -> {
			var owner = Environment.getSpellsourceUserId();
			var project = UUID.randomUUID();
			var pinned = UUID.randomUUID();
			var newer = UUID.randomUUID();
			var box = "/art/" + "b".repeat(64) + ".png";
			var layout = new JsonObject().put("baseCardSprite", box).encode();
			var cards = new JsonObject();
			for (var id : List.of("minion_farm_hen", "token_farm_egg", "minion_farm_goose", "minion_farm_goat", "minion_opponent")) {
				var minion = new JsonObject().put("id", id).put("type", "MINION").put("name", id)
						.put("baseManaCost", 1).put("baseAttack", 1).put("baseHp", 2)
						.put("heroClass", "ANY").put("rarity", "COMMON").put("set", "CUSTOM").put("collectible", true);
				if (id.equals("minion_farm_hen")) {
					minion.put("art", new JsonObject().put("cardLayoutJson", layout)
							.put("battlefieldCardSprite", new JsonObject().put("named", box)));
				}
				cards.put(id, new JsonObject().put("cardKey", id).put("cardDesc", minion));
			}
			query("insert into spellsource.authoring_projects(id, owner_sub, title, slug) values ($1,$2,'Nesting box',$3)",
					project, owner, project.toString());
			query("insert into spellsource.authoring_revisions(id, project_id, revision_number, author_sub, cards_map) values ($1,$2,29,$3,$4)",
					pinned, project, owner, cards);
			query("update spellsource.authoring_projects set head_revision_id=$2 where id=$1", project, pinned);
			var player = AuthoringPlayerScenarioInput.builder().setHeroClass(HeroClass.RED)
					.setHp(26).setMaxHp(30).setMana(4).setMaxMana(4)
					.setDeckCardIds(List.of("minion_farm_goose", "minion_farm_goat", "minion_farm_hen", "minion_farm_goose"))
					.setHandCardIds(List.of("minion_farm_hen", "minion_farm_goat"))
					.setBoardMinions(List.of("minion_farm_hen", "token_farm_egg", "minion_farm_goose").stream()
							.map(id -> AuthoringBoardMinionInput.builder().setCardId(id).build()).toList()).build();
			var opponent = AuthoringPlayerScenarioInput.builder().setHeroClass(HeroClass.BLUE)
					.setHp(27).setMaxHp(30).setMana(3).setMaxMana(3)
					.setBoardMinions(List.of(AuthoringBoardMinionInput.builder().setCardId("minion_opponent").build())).build();
			var input = StartAuthoringMatchInput.builder().setProjectId(project.toString()).setRevisionId(pinned.toString())
					.setMode(AuthoringMatchMode.BOT).setScenario(ScenarioInput.builder()
							.setPlayer0(player).setPlayer1(opponent).setSeed(170131L).build()).build();
			// A Workshop Play button supplies a revision ID, with no draft override.
			Runnable verify = () -> {
				var match = await(AuthoringMatchManager.startAuthoringMatch(owner, input, null));
				assertEquals(pinned.toString(), match.getActiveRevisionId());
				var context = AuthoringMatchManager.inspectLiveContextForTesting(match.getSessionId());
				assertEquals(3, context.getPlayer1().getMinions().size());
				assertEquals(1, context.getPlayer2().getMinions().size());
				var hen = context.getPlayer1().getMinions().get(0);
				assertEquals("minion_farm_hen", hen.getSourceCard().getCardId());
				assertEquals(layout, ModelConversions.toArt(hen.getSourceCard()).getCardLayoutJson());
			};
			verify.run();
			await(Environment.transactionPool().withTransaction(conn ->
					conn.preparedQuery("select set_config('user.id',$1,true)").execute(Tuple.of(owner))
							.compose(ignored -> conn.preparedQuery("""
									select spellsource.publish_authoring_revision($1,$2,array['minion_farm_hen'],$3)
									""").execute(Tuple.of(project, pinned, UUID.randomUUID())))));
			query("insert into spellsource.authoring_revisions(id,project_id,revision_number,author_sub,cards_map) values ($1,$2,30,$3,'{}')",
					newer, project, owner);
			query("update spellsource.authoring_projects set head_revision_id=$2 where id=$1", project, newer);
			verify.run();
		});
	}

	@Test
	void legacyWebslingerStartsAlongsidePublishedOverlord(Vertx vertx, VertxTestContext testContext) {
		testVirtual(vertx, testContext, () -> {
			var owner = Environment.getSpellsourceUserId();
			var project = UUID.randomUUID();
			var revision = UUID.randomUUID();
			var entries = new JsonObject("""
					{
					  "class_webslinger":{"cardDesc":{"type":"CLASS","name":"Webslinger","heroClass":"CRIMSON","hero":"hero_web","set":"CUSTOM","rarity":"FREE"}},
					  "hero_web":{"cardDesc":{"type":"HERO","name":"Web Hero","heroClass":"CRIMSON","heroPower":"power_web","set":"CUSTOM","rarity":"FREE","attributes":{"MAX_HP":30,"HP":30}}},
					  "power_web":{"cardDesc":{"type":"HERO_POWER","name":"Web Power","heroClass":"CRIMSON","set":"CUSTOM","rarity":"FREE","baseManaCost":2,"spell":{"class":"DrawCardSpell","value":1}}}
					}
					""");
			query("insert into spellsource.authoring_projects(id, owner_sub, title, slug) values ($1,$2,'Webslinger',$3)",
					project, owner, project.toString());
			query("insert into spellsource.authoring_revisions(id, project_id, revision_number, author_sub, cards_map) values ($1,$2,1,$3,$4)",
					revision, project, owner, entries);
			await(Environment.transactionPool().withTransaction(conn ->
					conn.preparedQuery("select set_config('user.id',$1,true)").execute(Tuple.of(owner))
							.compose(ignored -> conn.preparedQuery("""
									select spellsource.publish_authoring_revision($1,$2,array['class_webslinger','hero_web','power_web'],$3)
									""").execute(Tuple.of(project, revision, UUID.randomUUID())))));
			var match = await(AuthoringMatchManager.startAuthoringMatch(owner, new StartAuthoringMatchInput.Builder()
					.setProjectId(project.toString()).setRevisionId(revision.toString()).setMode(AuthoringMatchMode.BOT).build(), null));
			var context = AuthoringMatchManager.inspectLiveContextForTesting(match.getSessionId());
			var catalogue = context.getCardCatalogue();
			var classId = context.getPlayer1().getHero().getHeroClass();
			assertDoesNotThrow(() -> UUID.fromString(classId));
			assertEquals("hero_web", catalogue.getHeroCard(classId).getCardId());
			assertEquals("hero_wraith_mandron", catalogue.getHeroCard("CRIMSON").getCardId());
			assertEquals(classId, catalogue.getCardById(owner + "_" + project + "_class_webslinger").getDesc().getHeroClass());
		});
	}

	@Test
	void runningMatchAndSharedReplayKeepTheirDiscoverPoolAndCompiledHandler(Vertx vertx, VertxTestContext testContext) {
		testVirtual(vertx, testContext, () -> {
			var owner = Environment.getSpellsourceUserId();
			var project = UUID.randomUUID();
			var original = UUID.randomUUID();
			var updated = UUID.randomUUID();
			var first = "minion_first_" + project;
			var second = "minion_later_" + project;
			publishMinion(owner, first);
			query("insert into spellsource.authoring_projects(id, owner_sub, title, slug) values ($1,$2,'Discover fixture',$3)",
					project, owner, project.toString());
			saveRevision(project, original, 1, owner, first, second, OriginalImpact.class);
			var initial = start(project, original, owner);
			var context = AuthoringMatchManager.inspectLiveContextForTesting(initial.getSessionId());
			assertEquals(1, context.getPlayer2().getMaxMana(), "An omitted opponent resource uses the scenario default");
			var initialVersion = context.getTrace().getContentVersion();
			assertNotNull(initialVersion);
			var playableModule = await(Environment.sqlClient().preparedQuery("""
					select entries #> array[$1::text,'scriptModule'] from spellsource.authoring_playable_content
					where version=$2::text::numeric and project_id=$3
					""").execute(Tuple.of(IMPACT, initialVersion, project))).iterator().next().getJsonObject(0);
			assertFalse(playableModule.containsKey("source"));
			assertFalse(playableModule.getString("base64Payload").isEmpty());
			var anonymous = await(Environment.transactionPool().withTransaction(conn ->
					conn.query("set local role spellsource_authoring_app").execute().compose(ignored ->
							conn.preparedQuery("""
									select (spellsource.get_shared_authoring_card($1,$2)).project_id,
									       has_table_privilege(current_user,'spellsource.authoring_playable_content','SELECT')
									""").execute(Tuple.of(project, IMPACT))))).iterator().next();
			assertNull(anonymous.getUUID(0), "The play-only project does not expose its draft or author source");
			assertFalse(anonymous.getBoolean(1), "The authoring app role cannot read archived executable payloads");

			// The live game is parked at its first action while another publisher commits.
			publishMinion(owner, second);
			saveRevision(project, updated, 2, owner, first, second, UpdatedImpact.class);

			play(owner, initial.getSessionId(), IMPACT);
			assertEquals(27, context.getPlayer2().getHero().getHp());
			var snapshot = await(AuthoringMatchManager.saveAuthoringSnapshot(owner, new SaveAuthoringSnapshotInput.Builder()
					.setProjectId(project.toString()).setSessionId(initial.getSessionId()).setLabel("After impact").build()));
			assertEquals(initialVersion, ((Map<?, ?>) snapshot.getTraceJson()).get("contentVersion"));
			assertDiscover(owner, initial.getSessionId(), Set.of(first));
			var snapshotId = UUID.fromString(snapshot.getSnapshotId());

			var link = await(Environment.transactionPool().withTransaction(conn ->
					conn.preparedQuery("select set_config('user.id',$1, true)").execute(Tuple.of(owner))
							.compose(ignored -> conn.preparedQuery("select spellsource.set_snapshot_play_link($1, true)->>'token'")
									.execute(Tuple.of(snapshotId))))).iterator().next().getString(0);
			var guest = await(AuthoringMatchManager.startSharedSnapshotMatch(link, null));
			var replay = AuthoringMatchManager.inspectLiveContextForTesting(guest.getSessionId());
			assertEquals(initialVersion, replay.getTrace().getContentVersion());
			assertEquals(27, replay.getPlayer2().getHero().getHp(), "Replay executes the saved compiled handler");
			assertDiscover("ephemeral:" + guest.getSessionId(), guest.getSessionId(), Set.of(first));

			var fresh = start(project, updated, owner);
			var newContext = AuthoringMatchManager.inspectLiveContextForTesting(fresh.getSessionId());
			assertTrue(new BigInteger(newContext.getTrace().getContentVersion()).compareTo(new BigInteger(initialVersion)) > 0);
			play(owner, fresh.getSessionId(), IMPACT);
			assertEquals(23, newContext.getPlayer2().getHero().getHp());
			assertDiscover(owner, fresh.getSessionId(), Set.of(first, second));
		});
	}

	private static AuthoringMatchConnection start(UUID project, UUID revision, String owner) {
		var player = new AuthoringPlayerScenarioInput.Builder().setHeroClass(HeroClass.RED).setHp(30).setMaxHp(30)
				.setMana(6).setMaxMana(6).setHandCardIds(List.of(IMPACT, DISCOVER)).build();
		var opponent = new AuthoringPlayerScenarioInput.Builder().setHeroClass(HeroClass.BLUE).setHp(30).setMaxHp(30).build();
		return await(AuthoringMatchManager.startAuthoringMatch(owner, new StartAuthoringMatchInput.Builder()
				.setProjectId(project.toString()).setRevisionId(revision.toString()).setMode(AuthoringMatchMode.HOTSEAT_STEERED)
				.setScenario(new ScenarioInput.Builder().setPlayer0(player).setPlayer1(opponent).setSeed(423L).build()).build(), null));
	}

	private static void assertDiscover(String owner, String session, Set<String> expected) {
		play(owner, session, DISCOVER);
		var choices = AuthoringMatchManager.getValidPlayerActions(owner, session);
		assertEquals(expected, choices.stream().map(DiscoverAction.class::cast)
				.map(action -> action.getCard().getCardId()).collect(Collectors.toSet()));
		AuthoringMatchManager.performPlayerAction(owner, session, 0);
	}

	private static void play(String owner, String session, String card) {
		var context = AuthoringMatchManager.inspectLiveContextForTesting(session);
		var actions = AuthoringMatchManager.getValidPlayerActions(owner, session);
		for (int i = 0; i < actions.size(); i++) {
			var action = actions.get(i);
			if (action.getSourceReference() == null) {
				continue;
			}
			var source = action.getSource(context);
			if (source != null && source.getSourceCard() != null && card.equals(source.getSourceCard().getCardId())) {
				AuthoringMatchManager.performPlayerAction(owner, session, i);
				return;
			}
		}
		fail("No playable action for " + card + " in " + actions);
	}

	private static void publishMinion(String owner, String id) {
		var minion = new JsonObject().put("id", id).put("name", id).put("type", "MINION").put("baseManaCost", 1)
				.put("baseAttack", 1).put("baseHp", 1).put("collectible", true).put("heroClass", "ANY").put("rarity", "COMMON").put("set", "CUSTOM");
		query("insert into spellsource.cards(id, created_by, card_script, is_published) values ($1,$2,$3, true)", id, owner, minion);
	}

	private static void saveRevision(UUID project, UUID revision, int number, String owner, String first, String second, Class<?> guest) throws IOException {
		byte[] code;
		var classFile = "/" + guest.getName().replace('.', '/') + ".class";
		try (var stream = guest.getResourceAsStream(classFile)) {
			assertNotNull(stream);
			code = stream.readAllBytes();
		}
		var artifact = CompiledScriptArtifact.ofJvmBytecode(MODULE, guest.getName(), code, Map.of(), "java");
		var module = new JsonObject().put("moduleId", MODULE).put("artifactKind", artifact.kind().name())
				.put("base64Payload", Base64.getEncoder().encodeToString(code)).put("language", "java")
				.put("primaryClassName", guest.getName()).put("sha256", artifact.sha256()).put("source", "Private author source");
		var impact = spell(IMPACT, new JsonObject().put("class", "ScriptSpell").put("description", MODULE + "/onCast")).put("scriptModule", module);
		var discover = spell(DISCOVER, new JsonObject().put("class", "DiscoverSpell").put("value", 3)
				.put("cardFilter", new JsonObject().put("class", "SpecificCardFilter").put("cards", new JsonArray(List.of(first, second)))));
		query("insert into spellsource.authoring_revisions(id, project_id, revision_number, author_sub, cards_map) values ($1,$2,$3,$4,$5)",
				revision, project, number, owner, new JsonObject().put(IMPACT, impact).put(DISCOVER, discover));
		query("update spellsource.authoring_projects set head_revision_id=$2 where id=$1", project, revision);
	}

	private static JsonObject spell(String id, JsonObject effect) {
		return new JsonObject().put("cardDesc", new JsonObject().put("id", id).put("name", id).put("type", "SPELL")
				.put("heroClass", "RED").put("baseManaCost", 0).put("rarity", "COMMON").put("set", "CUSTOM").put("targetSelection", "NONE").put("spell", effect));
	}

	private static void query(String sql, Object... values) {
		await(Environment.sqlClient().preparedQuery(sql).execute(Tuple.wrap(values)));
	}
}
