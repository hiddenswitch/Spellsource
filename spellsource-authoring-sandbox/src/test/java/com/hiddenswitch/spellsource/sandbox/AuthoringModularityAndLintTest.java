package com.hiddenswitch.spellsource.sandbox;

import com.hiddenswitch.spellsource.rpc.Spellsource.CardTypeMessage.CardType;
import com.hiddenswitch.spellsource.testutils.CardDescriptionAlignmentLinter;
import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.cards.AttributeMap;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import net.demilich.metastone.game.cards.desc.CardDesc;
import net.demilich.metastone.game.spells.DamageSpell;
import net.demilich.metastone.game.spells.DrawCardSpell;
import net.demilich.metastone.game.spells.NullSpell;
import net.demilich.metastone.game.spells.desc.OpenerDesc;
import net.demilich.metastone.game.spells.desc.SpellDesc;
import net.demilich.metastone.game.targeting.EntityReference;
import net.demilich.metastone.game.targeting.TargetSelection;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

class AuthoringModularityAndLintTest {

	private static SandboxRunnerDaemon daemon;

	@BeforeAll
	static void setup() {
		daemon = new SandboxRunnerDaemon();
	}

	@Test
	void linterDetectsNullSpellStubs() {
		var spellCard = new CardDesc();
		spellCard.setId("spell_stub_bolt");
		spellCard.setName("Stub Bolt");
		spellCard.setType(CardType.SPELL);
		spellCard.setDescription("Deal 3 damage.");
		spellCard.setSpell(new SpellDesc(NullSpell.class));

		var findings = CardDescriptionAlignmentLinter.lint(spellCard);
		assertTrue(findings.stream().anyMatch(f -> "NULL_SPELL_STUB".equals(f.code())),
				"Expected NULL_SPELL_STUB finding, got: " + findings);

		var openerStub = new CardDesc();
		openerStub.setId("minion_stub_opener");
		openerStub.setName("Stub Opener");
		openerStub.setType(CardType.MINION);
		openerStub.setDescription("Opener: Draw a card.");
		var opener = new OpenerDesc();
		opener.setTargetSelection(TargetSelection.NONE);
		opener.setSpell(new SpellDesc(NullSpell.class));
		openerStub.setBattlecry(opener);
		var attrs = new AttributeMap();
		attrs.put(Attribute.BATTLECRY, true);
		openerStub.setAttributes(attrs);

		var openerFindings = CardDescriptionAlignmentLinter.lint(openerStub);
		assertTrue(openerFindings.stream().anyMatch(f -> "NULL_SPELL_STUB".equals(f.code())));

		var deathrattleStub = new CardDesc();
		deathrattleStub.setId("minion_stub_dr");
		deathrattleStub.setName("Stub DR");
		deathrattleStub.setType(CardType.MINION);
		deathrattleStub.setDescription("Deathrattle: Deal 2 damage.");
		deathrattleStub.setDeathrattle(new SpellDesc(NullSpell.class));
		var drAttrs = new AttributeMap();
		drAttrs.put(Attribute.DEATHRATTLES, true);
		deathrattleStub.setAttributes(drAttrs);

		var drFindings = CardDescriptionAlignmentLinter.lint(deathrattleStub);
		assertTrue(drFindings.stream().anyMatch(f -> "NULL_SPELL_STUB".equals(f.code())));
	}

	@Test
	void linterDetectsMissingKeywordAttributesWithoutEffectTextFalsePositives() {
		var missingKeywords = new CardDesc();
		missingKeywords.setId("minion_missing_kw");
		missingKeywords.setName("Keyword Knight");
		missingKeywords.setType(CardType.MINION);
		missingKeywords.setDescription("Taunt, Elusive, Rush. Divine Shield, Lifesteal, Reborn.");

		var findings = CardDescriptionAlignmentLinter.lint(missingKeywords);
		var messages = findings.stream().map(CardDescriptionAlignmentLinter.LintFinding::message).toList();
		assertEquals(6, findings.stream().filter(f -> "MISSING_KEYWORD_ATTRIBUTE".equals(f.code())).count(),
				"Expected 6 missing keyword attributes, got: " + messages);
		assertTrue(messages.stream().anyMatch(m -> m.contains("TAUNT")));
		assertTrue(messages.stream().anyMatch(m -> m.contains("UNTARGETABLE_BY_SPELLS")));
		assertTrue(messages.stream().anyMatch(m -> m.contains("RUSH")));
		assertTrue(messages.stream().anyMatch(m -> m.contains("DIVINE_SHIELD")));
		assertTrue(messages.stream().anyMatch(m -> m.contains("LIFESTEAL")));
		assertTrue(messages.stream().anyMatch(m -> m.contains("REBORN")));

		// Effect text mentioning keywords must NOT false-positive
		var buffer = new CardDesc();
		buffer.setId("minion_kw_granter");
		buffer.setName("Shield Granter");
		buffer.setType(CardType.MINION);
		buffer.setDescription("Guard. Opener: Give a friendly minion Taunt, Divine Shield, and Reborn.");
		var opener = new OpenerDesc();
		opener.setTargetSelection(TargetSelection.FRIENDLY_MINIONS);
		opener.setSpell(DrawCardSpell.create(1));
		buffer.setBattlecry(opener);
		var attrs = new AttributeMap();
		attrs.put(Attribute.TAUNT, true);
		attrs.put(Attribute.BATTLECRY, true);
		buffer.setAttributes(attrs);

		var bufferFindings = CardDescriptionAlignmentLinter.lint(buffer);
		assertTrue(bufferFindings.isEmpty(), "Expected no false positives, got: " + bufferFindings);
	}

	@Test
	void linterDetectsMismatchedBattlecryAndDeathrattleDeclarations() {
		// Battlecry mentioned after keyword, missing battlecry impl + attribute
		var missingBc = new CardDesc();
		missingBc.setId("minion_bad_bc");
		missingBc.setName("Bad Battlecry");
		missingBc.setType(CardType.MINION);
		missingBc.setDescription("Guard. Battlecry: Draw a card.");
		var attrs = new AttributeMap();
		attrs.put(Attribute.TAUNT, true);
		missingBc.setAttributes(attrs);

		var bcFindings = CardDescriptionAlignmentLinter.lint(missingBc);
		assertTrue(bcFindings.stream().anyMatch(f -> "MISSING_BATTLECRY_IMPL".equals(f.code())));
		assertTrue(bcFindings.stream().anyMatch(f -> "MISSING_BATTLECRY_ATTRIBUTE".equals(f.code())));

		// Orphan BATTLECRY + DEATHRATTLES attributes without implementations
		var orphan = new CardDesc();
		orphan.setId("minion_orphan_attrs");
		orphan.setName("Orphan Attrs");
		orphan.setType(CardType.MINION);
		orphan.setDescription("A vanilla minion.");
		var orphanAttrs = new AttributeMap();
		orphanAttrs.put(Attribute.BATTLECRY, true);
		orphanAttrs.put(Attribute.DEATHRATTLES, true);
		orphan.setAttributes(orphanAttrs);

		var orphanFindings = CardDescriptionAlignmentLinter.lint(orphan);
		assertTrue(orphanFindings.stream().anyMatch(f -> "ORPHAN_BATTLECRY_ATTRIBUTE".equals(f.code())));
		assertTrue(orphanFindings.stream().anyMatch(f -> "ORPHAN_DEATHRATTLE_ATTRIBUTE".equals(f.code())));
	}

	@Test
	void sandboxValidateAndJitCardsRejectsMisalignedCardsAndAcceptsAlignedCards() {
		var badCard = new JsonObject()
				.put("name", "Broken Stub")
				.put("baseManaCost", 2)
				.put("type", "MINION")
				.put("heroClass", "ANY")
				.put("baseAttack", 2)
				.put("baseHp", 3)
				.put("rarity", "COMMON")
				.put("description", "Taunt, Reborn. Deathrattle: Deal 2 damage.")
				.put("deathrattle", new JsonObject().put("class", "NullSpell"))
				.put("collectible", true)
				.put("set", "CUSTOM")
				.put("fileFormatVersion", 1);

		var badResp = daemon.handleRequest(new JsonObject()
				.put("command", "validate_and_jit_cards")
				.put("cards", new JsonObject().put("minion_broken_stub", badCard))
				.put("smokeGames", 0));

		assertFalse(badResp.getBoolean("ok"), "Expected validation failure for misaligned card");
		var cardReport = badResp.getJsonArray("cards").getJsonObject(0);
		assertFalse(cardReport.getBoolean("valid"));
		List<String> errors = cardReport.getJsonArray("errors").stream().map(Object::toString).toList();
		assertTrue(errors.stream().anyMatch(e -> e.contains("NullSpell")), "Expected NullSpell error: " + errors);
		assertTrue(errors.stream().anyMatch(e -> e.contains("TAUNT")), "Expected TAUNT error: " + errors);
		assertTrue(errors.stream().anyMatch(e -> e.contains("REBORN")), "Expected REBORN error: " + errors);
		assertTrue(errors.stream().anyMatch(e -> e.contains("DEATHRATTLES")), "Expected DEATHRATTLES error: " + errors);

		var goodCard = new JsonObject()
				.put("name", "Aligned Sentinel")
				.put("baseManaCost", 2)
				.put("type", "MINION")
				.put("heroClass", "ANY")
				.put("baseAttack", 2)
				.put("baseHp", 3)
				.put("rarity", "COMMON")
				.put("description", "Taunt, Reborn. Deathrattle: Deal 2 damage to the enemy hero.")
				.put("deathrattle", new JsonObject()
						.put("class", "DamageSpell")
						.put("target", "ENEMY_HERO")
						.put("value", 2))
				.put("attributes", new JsonObject()
						.put("TAUNT", true)
						.put("REBORN", true)
						.put("DEATHRATTLES", true))
				.put("collectible", true)
				.put("set", "CUSTOM")
				.put("fileFormatVersion", 1);

		var goodResp = daemon.handleRequest(new JsonObject()
				.put("command", "validate_and_jit_cards")
				.put("cards", new JsonObject().put("minion_aligned_sentinel", goodCard))
				.put("smokeGames", 0));

		assertTrue(goodResp.getBoolean("ok"), "Expected aligned card to pass validation: " + goodResp.encodePrettily());
	}

	@Test
	void projectScopedScriptedGameLogicPluginExecutesInSandboxAndLeavesBaseCatalogueIsolated() {
		String hookSource = """
				package custom.mechanics;

				import net.demilich.metastone.game.scripting.SpellHost;

				public final class BurnAuraHooks {
				    public static void onTurnStart(SpellHost api, int playerId, int sourceId, int targetId, int turn) {
				        int enemyHero = api.enemyHero(playerId);
				        if (enemyHero > 0) {
				            api.dealMagicalDamage(playerId, enemyHero, 1, sourceId);
				        }
				    }
				}
				""";

		var compileResp = daemon.handleRequest(new JsonObject()
				.put("command", "compile_and_verify_card_script")
				.put("moduleId", "project.burn_aura")
				.put("language", "java")
				.put("source", hookSource));

		assertTrue(compileResp.getBoolean("ok"), "Compilation failed: " + compileResp.encodePrettily());
		assertEquals(List.of("onTurnStart"), compileResp.getJsonArray("exportedEntryPoints").getList());
		assertEquals(List.of("onTurnStart"), compileResp.getJsonArray("lifecycleHooks").getList());

		var scriptModule = new JsonObject()
				.put("moduleId", "project.burn_aura")
				.put("language", "java")
				.put("artifactKind", compileResp.getString("artifactKind"))
				.put("primaryClassName", compileResp.getString("primaryClassName"))
				.put("sha256", compileResp.getString("sha256"))
				.put("base64Payload", compileResp.getString("base64Payload"))
				.put("auxiliaryClassesBase64", compileResp.getJsonObject("auxiliaryClassesBase64"))
				.put("lifecycleHooks", compileResp.getJsonArray("lifecycleHooks"));

		int basePluginCountBefore = ClasspathCardCatalogue.INSTANCE.gameLogicPlugins().length;

		String gymTest = """
				import com.hiddenswitch.spellsource.sandbox.SandboxTestBase;
				import org.junit.jupiter.api.Test;
				import static org.junit.jupiter.api.Assertions.*;

				public class BurnAuraLifecycleTest extends SandboxTestBase {
				    @Test
				    public void turnStartHookDealsOneDamageToEnemyHero() {
				        runGym((context, player, opponent) -> {
				            int hpBefore = opponent.getHero().getHp();
				            context.endTurn();
				            // Player 1's turn start triggers onTurnStart for opponent (damages player)
				            assertEquals(hpBefore, opponent.getHero().getHp());
				            int playerHpAfterOppTurn = player.getHero().getHp();
				            assertTrue(playerHpAfterOppTurn < 30, "Expected project onTurnStart hook to damage hero, hp=" + playerHpAfterOppTurn);
				            context.endTurn();
				            // Back to player 0's turn start -> damages opponent hero
				            assertEquals(hpBefore - 1, opponent.getHero().getHp());
				        });
				    }
				}
				""";

		var testResp = daemon.handleRequest(new JsonObject()
				.put("command", "run_junit_or_groovy_tests")
				.put("scriptModules", new JsonArray().add(scriptModule))
				.put("tests", new JsonArray().add(new JsonObject()
						.put("name", "BurnAuraLifecycleTest")
						.put("language", "java")
						.put("source", gymTest))));

		assertTrue(testResp.getBoolean("ok"), "Lifecycle hook gym test failed: " + testResp.encodePrettily());
		assertEquals(basePluginCountBefore, ClasspathCardCatalogue.INSTANCE.gameLogicPlugins().length,
				"Base ClasspathCardCatalogue must never be mutated by project-scoped plugins");
	}
}
