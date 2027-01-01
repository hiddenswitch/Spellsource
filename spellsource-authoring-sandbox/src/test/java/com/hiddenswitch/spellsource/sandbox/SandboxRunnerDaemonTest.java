package com.hiddenswitch.spellsource.sandbox;

import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import static org.junit.jupiter.api.Assertions.*;

public class SandboxRunnerDaemonTest {

	private static SandboxRunnerDaemon daemon;

	@BeforeAll
	static void setUp() {
		daemon = new SandboxRunnerDaemon();
		daemon.ensurePrewarmed();
	}

	@Test
	void testValidateAndJitValidDraftMinionWithCompanionToken() {
		var tokenCard = new JsonObject()
				.put("name", "Ember Spark")
				.put("baseManaCost", 1)
				.put("type", "MINION")
				.put("heroClass", "RED")
				.put("baseAttack", 1)
				.put("baseHp", 1)
				.put("rarity", "FREE")
				.put("description", "")
				.put("collectible", false)
				.put("set", "CUSTOM")
				.put("fileFormatVersion", 1);

		var summonerMinion = new JsonObject()
				.put("name", "Cinder Engineer")
				.put("baseManaCost", 3)
				.put("type", "MINION")
				.put("heroClass", "RED")
				.put("baseAttack", 2)
				.put("baseHp", 3)
				.put("rarity", "COMMON")
				.put("description", "Opener: Summon an Ember Spark.")
				.put("battlecry", new JsonObject()
						.put("targetSelection", "NONE")
						.put("spell", new JsonObject()
								.put("class", "SummonSpell")
								.put("card", "token_ember_spark_draft")))
				.put("attributes", new JsonObject().put("BATTLECRY", true))
				.put("collectible", true)
				.put("set", "CUSTOM")
				.put("fileFormatVersion", 1);

		var req = new JsonObject()
				.put("id", "val-1")
				.put("command", "validate_and_jit_cards")
				.put("smokeGames", 2)
				.put("cards", new JsonObject()
						.put("token_ember_spark_draft", tokenCard)
						.put("minion_cinder_engineer_draft", summonerMinion));

		var resp = daemon.handleRequest(req);
		assertTrue(resp.getBoolean("ok"), () -> "Expected validation + JIT to pass: " + resp.encodePrettily());
		assertEquals("val-1", resp.getString("id"));
		assertTrue(resp.getInteger("jitCompiledNodes", 0) > 0, "Expected DescBytecodeCompiler to JIT-compile SpellDesc AST");
		assertEquals(2, resp.getInteger("smokeGamesCompleted", 0));
	}

	@Test
	void testValidateAndJitRejectsInvalidCardsAndMissingReferences() {
		// Missing BATTLECRY attribute on "Opener:" description + dangling card reference
		var invalidMinion = new JsonObject()
				.put("name", "Broken Summoner")
				.put("baseManaCost", 2)
				.put("type", "MINION")
				.put("heroClass", "RED")
				.put("baseAttack", 2)
				.put("baseHp", 2)
				.put("rarity", "COMMON")
				.put("description", "Opener: Summon a ghost.")
				.put("battlecry", new JsonObject()
						.put("targetSelection", "NONE")
						.put("spell", new JsonObject()
								.put("class", "SummonSpell")
								.put("card", "token_nonexistent_card_xyz")))
				.put("attributes", new JsonObject())
				.put("collectible", true)
				.put("set", "CUSTOM")
				.put("fileFormatVersion", 1);

		var resp = daemon.handleRequest(new JsonObject()
				.put("command", "validate_and_jit_cards")
				.put("smokeGames", 0)
				.put("cards", new JsonObject()
						.put("minion_broken_summoner", invalidMinion)
						.put("spell_malformed_json", "{ not-valid-json ")));

		assertFalse(resp.getBoolean("ok"), "Expected invalid cards to fail validation");
		var reports = resp.getJsonArray("cards");
		assertNotNull(reports);
		assertEquals(2, reports.size());
		String combinedErrors = reports.encode();
		assertTrue(combinedErrors.contains("token_nonexistent_card_xyz"),
				"Expected missing card reference error in: " + combinedErrors);
		assertTrue(combinedErrors.contains("JSON schema parse error"),
				"Expected JSON schema parse error in: " + combinedErrors);
	}

	@Test
	void testRunJavaJUnit6AndGroovy4TestsWithTranscriptsAndJsonLinesStream() throws Exception {
		var draftBolt = new JsonObject()
				.put("name", "Solar Bolt")
				.put("baseManaCost", 2)
				.put("type", "SPELL")
				.put("heroClass", "RED")
				.put("rarity", "COMMON")
				.put("description", "Deal $6 damage.")
				.put("targetSelection", "ANY")
				.put("spell", new JsonObject()
						.put("class", "DamageSpell")
						.put("value", 6))
				.put("attributes", new JsonObject())
				.put("collectible", true)
				.put("set", "CUSTOM")
				.put("fileFormatVersion", 1);

		String javaTestSource = """
				package com.example.draft;

				import net.demilich.metastone.tests.util.TestBase;
				import org.junit.jupiter.api.Test;
				import static org.junit.jupiter.api.Assertions.assertEquals;

				public class SolarBoltJavaTest extends TestBase {
					@Test
					public void testSolarBoltDealsSixDamage() {
						System.out.println("DEBUG_STDOUT_FROM_JAVA_TEST");
						runGym((context, player, opponent) -> {
							int beforeHp = opponent.getHero().getHp();
							playCard(context, player, "spell_solar_bolt_draft", opponent.getHero());
							assertEquals(beforeHp - 6, opponent.getHero().getHp());
						});
					}
				}
				""";

		String groovyTestSource = """
				runGym { context, player, opponent ->
					int startHp = opponent.hero.hp
					playCard(context, player, 'spell_solar_bolt_draft', opponent.hero)
					assert opponent.hero.hp == startHp - 6
				}
				""";

		var runReq = new JsonObject()
				.put("id", "test-suite-1")
				.put("command", "run_junit_or_groovy_tests")
				.put("cards", new JsonObject().put("spell_solar_bolt_draft", draftBolt))
				.put("tests", new JsonArray()
						.add(new JsonObject()
								.put("name", "SolarBoltJavaTest")
								.put("language", "java")
								.put("source", javaTestSource))
						.add(new JsonObject()
								.put("name", "SolarBoltGroovySpec")
								.put("language", "groovy")
								.put("source", groovyTestSource)));

		String jsonLinesInput = runReq.encode() + "\n" + new JsonObject().put("id", "bye").put("command", "shutdown").encode() + "\n";
		var out = new ByteArrayOutputStream();
		daemon.serveStream(
				new ByteArrayInputStream(jsonLinesInput.getBytes(StandardCharsets.UTF_8)),
				out
		);

		String[] lines = out.toString(StandardCharsets.UTF_8).trim().split("\\R");
		assertEquals(2, lines.length, "System.out.println inside user test must be captured, never corrupting JSON-Lines stdout");

		var resp = new JsonObject(lines[0]);
		assertTrue(resp.getBoolean("ok"), () -> "Expected both Java JUnit and Groovy tests to pass: " + resp.encodePrettily());
		var testOutcomes = resp.getJsonArray("tests");
		assertEquals(2, testOutcomes.size());
		assertTrue(testOutcomes.getJsonObject(0).getBoolean("passed"));
		assertTrue(testOutcomes.getJsonObject(0).getString("stdout", "").contains("DEBUG_STDOUT_FROM_JAVA_TEST"));
		assertTrue(testOutcomes.getJsonObject(1).getBoolean("passed"));
		assertFalse(resp.getJsonArray("transcripts").isEmpty(), "Expected Trace.replayWithLogs / runGym transcripts");
	}

	@Test
	void testCompileCustomSpellExperimentInDisposableClassLoader() {
		// Exercise the disposable loader within the spell namespace allowed by DescDeserializer.
		String customSpellJava = """
				package net.demilich.metastone.game.spells.custom;

				import net.demilich.metastone.game.GameContext;
				import net.demilich.metastone.game.Player;
				import net.demilich.metastone.game.entities.Actor;
				import net.demilich.metastone.game.entities.Entity;
				import net.demilich.metastone.game.spells.Spell;
				import net.demilich.metastone.game.spells.desc.SpellArg;
				import net.demilich.metastone.game.spells.desc.SpellDesc;

				public class DrainShieldCustomSpell extends Spell {
					@Override
					public void onCast(GameContext context, Player player, SpellDesc desc, Entity source, Entity target) {
						int amount = desc.getValue(SpellArg.VALUE, context, player, target, source, 3);
						context.getLogic().gainArmor(player, amount);
						if (target instanceof Actor actor) {
							context.getLogic().damage(player, actor, amount, source);
						}
					}
				}
				""";

		var customCard = new JsonObject()
				.put("name", "Siphon Bastion")
				.put("baseManaCost", 3)
				.put("type", "SPELL")
				.put("heroClass", "RED")
				.put("rarity", "RARE")
				.put("description", "Gain 5 Armor and deal $5 damage.")
				.put("targetSelection", "ANY")
				.put("spell", new JsonObject()
						.put("class", "net.demilich.metastone.game.spells.custom.DrainShieldCustomSpell")
						.put("value", 5))
				.put("attributes", new JsonObject())
				.put("collectible", true)
				.put("set", "CUSTOM")
				.put("fileFormatVersion", 1);

		String customTestGroovy = """
				runGym { context, player, opponent ->
					int hpBefore = opponent.hero.hp
					playCard(context, player, 'spell_siphon_bastion_exp', opponent.hero)
					assert player.hero.armor == 5
					assert opponent.hero.hp == hpBefore - 5
				}
				""";

		var resp = daemon.handleRequest(new JsonObject()
				.put("command", "compile_custom_spell_experiment")
				.put("language", "java")
				.put("spellClassName", "net.demilich.metastone.game.spells.custom.DrainShieldCustomSpell")
				.put("spellSource", customSpellJava)
				.put("testLanguage", "groovy")
				.put("testSource", customTestGroovy)
				.put("cards", new JsonObject().put("spell_siphon_bastion_exp", customCard)));

		assertTrue(resp.getBoolean("ok"), () -> "Expected custom Spell experiment to compile and pass: " + resp.encodePrettily());
		assertEquals("net.demilich.metastone.game.spells.custom.DrainShieldCustomSpell", resp.getString("spellClassName"));
		assertEquals("spellsource-game/src/main/java/net/demilich/metastone/game/spells/custom/DrainShieldCustomSpell.java",
				resp.getString("suggestedRepoPath"));
	}

	@Test
	void testConcurrentCatalogueIsolationAcrossTwoParallelProjects() throws Exception {
		// Project A defines spell_isolated_test with 4 damage; Project B defines the SAME cardId with 11 damage!
		var cardProjectA = new JsonObject()
				.put("name", "Isolated Strike A")
				.put("baseManaCost", 1)
				.put("type", "SPELL")
				.put("heroClass", "RED")
				.put("rarity", "COMMON")
				.put("description", "Deal $4 damage.")
				.put("targetSelection", "ANY")
				.put("spell", new JsonObject().put("class", "DamageSpell").put("value", 4))
				.put("attributes", new JsonObject())
				.put("collectible", true)
				.put("set", "CUSTOM")
				.put("fileFormatVersion", 1);

		var cardProjectB = cardProjectA.copy()
				.put("name", "Isolated Strike B")
				.put("description", "Deal $11 damage.")
				.put("spell", new JsonObject().put("class", "DamageSpell").put("value", 11));

		String groovyVerifyA = """
				runGym { context, player, opponent ->
					int start = opponent.hero.hp
					playCard(context, player, 'spell_isolated_conflict_id', opponent.hero)
					assert opponent.hero.hp == start - 4
				}
				""";

		String groovyVerifyB = """
				runGym { context, player, opponent ->
					int start = opponent.hero.hp
					playCard(context, player, 'spell_isolated_conflict_id', opponent.hero)
					assert opponent.hero.hp == start - 11
				}
				""";

		try (var pool = Executors.newFixedThreadPool(6)) {
			List<Callable<JsonObject>> tasks = new ArrayList<>();
			for (int i = 0; i < 6; i++) {
				final boolean isProjectA = (i % 2 == 0);
				tasks.add(() -> daemon.handleRequest(new JsonObject()
						.put("command", "run_junit_or_groovy_tests")
						.put("cards", new JsonObject().put("spell_isolated_conflict_id", isProjectA ? cardProjectA : cardProjectB))
						.put("language", "groovy")
						.put("name", isProjectA ? "ProjectASpec" : "ProjectBSpec")
						.put("source", isProjectA ? groovyVerifyA : groovyVerifyB)));
			}

			List<Future<JsonObject>> futures = pool.invokeAll(tasks);
			for (var f : futures) {
				var res = f.get();
				assertTrue(res.getBoolean("ok"), () -> "Parallel project execution leaked or failed: " + res.encodePrettily());
			}
		}

		// Base ClasspathCardCatalogue.INSTANCE must remain completely untouched
		assertFalse(ClasspathCardCatalogue.INSTANCE.getCards().containsKey("spell_isolated_conflict_id"),
				"Base ClasspathCardCatalogue.INSTANCE must never be mutated by draft projects");
	}

	@Test
	void testUnixSocketPathDefaultsToEnvironmentWhenCliFlagOmitted() {
		assertEquals(
				java.nio.file.Path.of("/tmp/env-sandbox.sock"),
				SandboxRunnerDaemon.resolveUnixSocketPath(new String[0], java.util.Map.of("SPELLSOURCE_SANDBOX_SOCK", "/tmp/env-sandbox.sock"))
		);
		assertEquals(
				java.nio.file.Path.of("/tmp/cli-sandbox.sock"),
				SandboxRunnerDaemon.resolveUnixSocketPath(
						new String[]{"--unix-socket", "/tmp/cli-sandbox.sock"},
						java.util.Map.of("SPELLSOURCE_SANDBOX_SOCK", "/tmp/env-sandbox.sock"))
		);
		assertNull(
				SandboxRunnerDaemon.resolveUnixSocketPath(
						new String[]{"--tcp-port", "9100"},
						java.util.Map.of("SPELLSOURCE_SANDBOX_SOCK", "/tmp/env-sandbox.sock"))
		);
		assertNull(SandboxRunnerDaemon.resolveUnixSocketPath(new String[0], java.util.Map.of()));
	}
}
