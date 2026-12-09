package com.hiddenswitch.spellsource.sandbox;

import com.hiddenswitch.protos.Serialization;
import com.hiddenswitch.spellsource.rpc.Spellsource.ActionTypeMessage.ActionType;
import com.hiddenswitch.spellsource.rpc.Spellsource.CardTypeMessage.CardType;
import com.hiddenswitch.spellsource.rpc.Spellsource.RarityMessage.Rarity;
import com.hiddenswitch.spellsource.rpc.Spellsource.ZonesMessage.Zones;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.actions.GameAction;
import net.demilich.metastone.game.actions.PlayCardAction;
import net.demilich.metastone.game.behaviour.AbstractBehaviour;
import net.demilich.metastone.game.behaviour.Behaviour;
import net.demilich.metastone.game.behaviour.GameStateValueBehaviour;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.cards.AttributeMap;
import net.demilich.metastone.game.cards.Card;
import net.demilich.metastone.game.cards.CardCatalogue;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import net.demilich.metastone.game.cards.catalogues.ConcatenatedCardCatalogues;
import net.demilich.metastone.game.cards.catalogues.ListCardCatalogue;
import net.demilich.metastone.game.cards.desc.CardDesc;
import net.demilich.metastone.game.decks.GameDeck;
import net.demilich.metastone.game.entities.heroes.HeroClass;
import net.demilich.metastone.game.entities.minions.Minion;
import net.demilich.metastone.game.logic.GameLogic;
import net.demilich.metastone.game.scripting.CardScriptRegistry;
import net.demilich.metastone.game.scripting.ScopedSpellHost;
import net.demilich.metastone.game.scripting.SpellBudget;
import net.demilich.metastone.game.scripting.SpellTrapError;
import net.demilich.metastone.game.spells.ScriptSpell;
import net.demilich.metastone.game.spells.desc.OpenerDesc;
import net.demilich.metastone.game.spells.trigger.ScriptEnchantment;
import net.demilich.metastone.game.targeting.EntityReference;
import net.demilich.metastone.game.targeting.TargetSelection;
import net.demilich.metastone.tests.util.DebugContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Random;

import static org.junit.jupiter.api.Assertions.*;

class DualBackendCardScriptingTest {

	private static final String MODULE_ID = "custom.legendaries";

	private static final String JAVA_LEGENDARIES_SOURCE = """
			package custom.cards;

			import net.demilich.metastone.game.scripting.SpellHost;

			public final class LegendaryCardsJava {
			    public static int onFlikSkyshivCast(SpellHost api, int playerId, int sourceId, int targetId, int arg) {
			        if (targetId <= 0) return 0;
			        String targetCardId = api.sourceCardId(targetId);
			        if (targetCardId.isEmpty()) return 0;

			        if (!api.isDestroyed(targetId)) {
			            int tracker = api.ensureEnchantment(playerId, sourceId, "flik:stats", "", "");
			            api.addEnchantmentCounter(tracker, "total_kills", 1);
			            api.markAsDestroyed(targetId, sourceId);
			        }

			        for (int p = 0; p <= 1; p++) {
			            for (int minionId : api.battlefieldMinions(p)) {
			                if (minionId != targetId && targetCardId.equals(api.sourceCardId(minionId))) {
			                    api.markAsDestroyed(minionId, sourceId);
			                }
			            }
			            for (int cardId : api.handCards(p)) {
			                if (targetCardId.equals(api.sourceCardId(cardId))) {
			                    api.removeCard(cardId);
			                }
			            }
			            for (int cardId : api.deckCards(p)) {
			                if (targetCardId.equals(api.sourceCardId(cardId))) {
			                    api.removeCard(cardId);
			                }
			            }
			        }
			        return 1;
			    }

			    public static int onRollingFireballCast(SpellHost api, int playerId, int sourceId, int targetId, int baseValue) {
			        if (targetId <= 0) return 0;
			        int damage = api.computeSpellDamage(playerId, sourceId, baseValue > 0 ? baseValue : 8);
			        int current = targetId;

			        while (damage > 0 && current > 0 && !api.isDestroyed(current)) {
			            int hpBefore = api.hp(current);
			            api.dealMagicalDamage(playerId, current, damage, sourceId);

			            int excess = damage - hpBefore;
			            if (excess <= 0) break;

			            int[] adjacent = api.aliveAdjacentMinions(current);
			            if (adjacent.length == 0) break;

			            current = adjacent[api.randomInt(adjacent.length)];
			            damage = excess;
			        }
			        return 1;
			    }

			    public static int onValdrisSoulwardenCast(SpellHost api, int playerId, int sourceId, int targetId, int arg) {
			        int playerEnt = api.playerEntity(playerId);
			        int pockets = api.ensureEnchantment(playerId, playerEnt, "rule:extra_hand_cards", "", "");
			        int bonus = api.getEnchantmentCounter(playerEnt, "rule:extra_hand_cards", "delta");
			        if (bonus < 2) {
			            api.addEnchantmentCounter(pockets, "delta", 2 - bonus);
			        }
			        api.ensureEnchantment(playerId, playerEnt, "valdris:soul_harvest", "MINION_DEATH", "onValdrisSoulDeath");
			        api.drawCards(playerId, 3);
			        return 1;
			    }

			    public static int onValdrisSoulDeath(SpellHost api, int playerId, int enchantmentId, int deadId, int arg) {
			        if (deadId <= 0 || api.ownerOf(deadId) != playerId) return 0;
			        int souls = api.addEnchantmentCounter(enchantmentId, "souls", 1);
			        while (souls >= 2) {
			            souls = api.addEnchantmentCounter(enchantmentId, "souls", -2);
			            api.drawCards(playerId, 1);
			            api.castChildDamageSpell(playerId, enchantmentId, api.enemyHero(playerId), 2);
			        }
			        return 1;
			    }

			    public static int infiniteLoopFault(SpellHost api, int a, int b, int c, int d) {
			        int x = 0;
			        while (true) {
			            x++;
			        }
			    }

			    public static int memoryBombFault(SpellHost api, int a, int b, int c, int d) {
			        int[] huge = new int[50_000_000];
			        return huge.length;
			    }

			    public static int forgedHandleProbe(SpellHost api, int playerId, int sourceId, int targetId, int forgedRawId) {
			        // Attempt to destroy and read sourceCardId of an unminted handle (forgedRawId)
			        api.removeCard(forgedRawId);
			        api.markAsDestroyed(forgedRawId, sourceId);
			        return api.sourceCardId(forgedRawId).length();
			    }
			}
			""";

	// Idiomatic Groovy: bare top-level methods (no class wrapper, no @CompileStatic/@POJO boilerplate, uses `==` on Strings!)
	private static final String GROOVY_LEGENDARIES_SOURCE = """
			static int onFlikSkyshivCast(SpellHost api, int playerId, int sourceId, int targetId, int arg) {
			    if (targetId <= 0) return 0
			    def targetCardId = api.sourceCardId(targetId)
			    if (targetCardId.isEmpty()) return 0

			    if (!api.isDestroyed(targetId)) {
			        int tracker = api.ensureEnchantment(playerId, sourceId, "flik:stats", "", "")
			        api.addEnchantmentCounter(tracker, "total_kills", 1)
			        api.markAsDestroyed(targetId, sourceId)
			    }

			    for (int p = 0; p <= 1; p++) {
			        for (int minionId : api.battlefieldMinions(p)) {
			            if (minionId != targetId && api.sourceCardId(minionId) == targetCardId) {
			                api.markAsDestroyed(minionId, sourceId)
			            }
			        }
			        for (int cardId : api.handCards(p)) {
			            if (api.sourceCardId(cardId) == targetCardId) {
			                api.removeCard(cardId)
			            }
			        }
			        for (int cardId : api.deckCards(p)) {
			            if (api.sourceCardId(cardId) == targetCardId) {
			                api.removeCard(cardId)
			            }
			        }
			    }
			    return 1
			}

			static int onRollingFireballCast(SpellHost api, int playerId, int sourceId, int targetId, int baseValue) {
			    if (targetId <= 0) return 0
			    int damage = api.computeSpellDamage(playerId, sourceId, baseValue > 0 ? baseValue : 8)
			    int current = targetId

			    while (damage > 0 && current > 0 && !api.isDestroyed(current)) {
			        int hpBefore = api.hp(current)
			        api.dealMagicalDamage(playerId, current, damage, sourceId)

			        int excess = damage - hpBefore
			        if (excess <= 0) break

			        int[] adjacent = api.aliveAdjacentMinions(current)
			        if (adjacent.length == 0) break

			        current = adjacent[api.randomInt(adjacent.length)]
			        damage = excess
			    }
			    return 1
			}

			static int onValdrisSoulwardenCast(SpellHost api, int playerId, int sourceId, int targetId, int arg) {
			    int playerEnt = api.playerEntity(playerId)
			    int pockets = api.ensureEnchantment(playerId, playerEnt, "rule:extra_hand_cards", "", "")
			    int bonus = api.getEnchantmentCounter(playerEnt, "rule:extra_hand_cards", "delta")
			    if (bonus < 2) {
			        api.addEnchantmentCounter(pockets, "delta", 2 - bonus)
			    }
			    api.ensureEnchantment(playerId, playerEnt, "valdris:soul_harvest", "MINION_DEATH", "onValdrisSoulDeath")
			    api.drawCards(playerId, 3)
			    return 1
			}

			static int onValdrisSoulDeath(SpellHost api, int playerId, int enchantmentId, int deadId, int arg) {
			    if (deadId <= 0 || api.ownerOf(deadId) != playerId) return 0
			    int souls = api.addEnchantmentCounter(enchantmentId, "souls", 1)
			    while (souls >= 2) {
			        souls = api.addEnchantmentCounter(enchantmentId, "souls", -2)
			        api.drawCards(playerId, 1)
			        api.castChildDamageSpell(playerId, enchantmentId, api.enemyHero(playerId), 2)
			    }
			    return 1
			}

			static int infiniteLoopFault(SpellHost api, int a, int b, int c, int d) {
			    int x = 0
			    while (true) {
			        x++
			    }
			    return x
			}

			static int memoryBombFault(SpellHost api, int a, int b, int c, int d) {
			    int[] huge = new int[50_000_000]
			    return huge.length
			}
			""";

	// AssemblyScript (`asc`): ZERO manual consume_fuel calls anywhere; identical SpellHost API!
	private static final String ASSEMBLYSCRIPT_LEGENDARIES_SOURCE = """
			export function onFlikSkyshivCast(api: SpellHost, playerId: i32, sourceId: i32, targetId: i32, _arg: i32): i32 {
			  if (targetId <= 0) return 0;
			  const targetCardId = api.sourceCardId(targetId);
			  if (targetCardId.length == 0) return 0;

			  if (!api.isDestroyed(targetId)) {
			    const tracker = api.ensureEnchantment(playerId, sourceId, "flik:stats", "", "");
			    api.addEnchantmentCounter(tracker, "total_kills", 1);
			    api.markAsDestroyed(targetId, sourceId);
			  }

			  for (let p: i32 = 0; p <= 1; p++) {
			    const minions = api.battlefieldMinions(p);
			    for (let i: i32 = 0; i < minions.length; i++) {
			      const minionId = minions[i];
			      if (minionId != targetId && api.sourceCardId(minionId) == targetCardId) {
			        api.markAsDestroyed(minionId, sourceId);
			      }
			    }
			    const hand = api.handCards(p);
			    for (let i: i32 = 0; i < hand.length; i++) {
			      const cardId = hand[i];
			      if (api.sourceCardId(cardId) == targetCardId) {
			        api.removeCard(cardId);
			      }
			    }
			    const deck = api.deckCards(p);
			    for (let i: i32 = 0; i < deck.length; i++) {
			      const cardId = deck[i];
			      if (api.sourceCardId(cardId) == targetCardId) {
			        api.removeCard(cardId);
			      }
			    }
			  }
			  return 1;
			}

			export function onRollingFireballCast(api: SpellHost, playerId: i32, sourceId: i32, targetId: i32, baseValue: i32): i32 {
			  if (targetId <= 0) return 0;
			  let damage = api.computeSpellDamage(playerId, sourceId, baseValue > 0 ? baseValue : 8);
			  let current = targetId;

			  while (damage > 0 && current > 0 && !api.isDestroyed(current)) {
			    const hpBefore = api.hp(current);
			    api.dealMagicalDamage(playerId, current, damage, sourceId);

			    const excess = damage - hpBefore;
			    if (excess <= 0) break;

			    const adjacent = api.aliveAdjacentMinions(current);
			    if (adjacent.length == 0) break;

			    current = adjacent[api.randomInt(adjacent.length)];
			    damage = excess;
			  }
			  return 1;
			}

			export function onValdrisSoulwardenCast(api: SpellHost, playerId: i32, _sourceId: i32, _targetId: i32, _arg: i32): i32 {
			  const playerEnt = api.playerEntity(playerId);
			  const pockets = api.ensureEnchantment(playerId, playerEnt, "rule:extra_hand_cards", "", "");
			  const bonus = api.getEnchantmentCounter(playerEnt, "rule:extra_hand_cards", "delta");
			  if (bonus < 2) {
			    api.addEnchantmentCounter(pockets, "delta", 2 - bonus);
			  }
			  api.ensureEnchantment(playerId, playerEnt, "valdris:soul_harvest", "MINION_DEATH", "onValdrisSoulDeath");
			  api.drawCards(playerId, 3);
			  return 1;
			}

			export function onValdrisSoulDeath(api: SpellHost, playerId: i32, enchantmentId: i32, deadId: i32, _arg: i32): i32 {
			  if (deadId <= 0 || api.ownerOf(deadId) != playerId) return 0;
			  let souls = api.addEnchantmentCounter(enchantmentId, "souls", 1);
			  while (souls >= 2) {
			    souls = api.addEnchantmentCounter(enchantmentId, "souls", -2);
			    api.drawCards(playerId, 1);
			    api.castChildDamageSpell(playerId, enchantmentId, api.enemyHero(playerId), 2);
			  }
			  return 1;
			}

			export function infiniteLoopFault(_api: SpellHost, _a: i32, _b: i32, _c: i32, _d: i32): i32 {
			  let x: i32 = 0;
			  while (true) {
			    x = x + 1;
			  }
			}

			export function memoryBombFault(_api: SpellHost, _a: i32, _b: i32, _c: i32, _d: i32): i32 {
			  const prev = memory.grow(512);
			  if (prev < 0) unreachable();
			  return prev;
			}
			""";

	@BeforeAll
	static void setupCatalogue() {
		Serialization.configureSerialization();
		SandboxRunnerDaemon.ensurePrewarmed();
	}

	@AfterEach
	void clearThreadOverrides() {
		CardScriptRegistry.setThreadOverride(null);
		SpellBudget.setCurrent(null);
	}

	@Test
	void restoredArtifactsRunFromCardJsonInAFreshSandboxRequest() {
		var daemon = new SandboxRunnerDaemon();
		var card = new JsonObject()
				.put("name", "Scripted Fireball").put("type", "SPELL").put("heroClass", "RED")
				.put("baseManaCost", 1).put("rarity", "COMMON").put("targetSelection", "ANY")
				.put("spell", new JsonObject().put("class", "ScriptSpell")
						.put("description", MODULE_ID + "/onRollingFireballCast").put("value", 4));
		for (var script : Map.of("java", JAVA_LEGENDARIES_SOURCE, "groovy", GROOVY_LEGENDARIES_SOURCE,
				"assemblyscript", ASSEMBLYSCRIPT_LEGENDARIES_SOURCE).entrySet()) {
			var artifact = daemon.handleRequest(new JsonObject()
					.put("command", "compile_and_verify_card_script").put("moduleId", MODULE_ID)
					.put("language", script.getKey()).put("source", script.getValue()));
			assertTrue(artifact.getBoolean("ok"), artifact::encode);
			var request = new JsonObject().put("command", "run_junit_or_groovy_tests")
					.put("cards", new JsonObject().put("spell_scripted_fireball", card))
					.put("scriptModules", new io.vertx.core.json.JsonArray().add(artifact))
					.put("name", "RestoredFireballSpec").put("language", "groovy")
					.put("source", """
							runGym { context, player, opponent ->
								int before = opponent.hero.hp
								playCard(context, player, 'spell_scripted_fireball', opponent.hero)
								assert opponent.hero.hp == before - 4
							}
							""");
			var response = daemon.handleRequest(new JsonObject(request.encode()));
			assertTrue(response.getBoolean("ok"), () -> script.getKey() + ": " + response.encode());
		}
	}

	@Test
	void javaGroovyAndAssemblyScriptChicoryAotProduceBitIdenticalMechanicsPvpAndGsvb() {
		CardCatalogue sharedCatalogue = buildRuntimeAgnosticCatalogue(MODULE_ID);

		Map<String, AuthoringScriptCompiler.ScriptCompilationResult> compiledByLang = new LinkedHashMap<>();
		compiledByLang.put("java-classfile-sandbox", AuthoringScriptCompiler.compile(
				new AuthoringScriptCompiler.ScriptCompilationRequest(
						MODULE_ID, AuthoringScriptCompiler.AuthoringLanguage.JAVA, JAVA_LEGENDARIES_SOURCE)));
		compiledByLang.put("groovy-static-pojo-sandbox", AuthoringScriptCompiler.compile(
				new AuthoringScriptCompiler.ScriptCompilationRequest(
						MODULE_ID, AuthoringScriptCompiler.AuthoringLanguage.GROOVY, GROOVY_LEGENDARIES_SOURCE)));
		compiledByLang.put("assemblyscript-chicory-aot", AuthoringScriptCompiler.compile(
				new AuthoringScriptCompiler.ScriptCompilationRequest(
						MODULE_ID, AuthoringScriptCompiler.AuthoringLanguage.ASSEMBLYSCRIPT, ASSEMBLYSCRIPT_LEGENDARIES_SOURCE)));

		String baselineMechanicsSig = null;
		String baselinePvpDigest = null;
		String baselineGsvbDigest = null;

		for (var entry : compiledByLang.entrySet()) {
			String label = entry.getKey();
			var res = entry.getValue();
			assertTrue(res.success(), label + " failed to compile: " + res.diagnostics());
			assertNotNull(res.artifact(), label + " missing artifact");

			CardScriptRegistry isolatedRegistry = CardScriptRegistry.createWithStandardBackends();
			long loadStart = System.nanoTime();
			isolatedRegistry.registerArtifact(res.artifact());
			long loadMicros = (System.nanoTime() - loadStart) / 1_000L;
			CardScriptRegistry.setThreadOverride(isolatedRegistry);

			// 1. Exact 3-Legendary Mechanics & ScriptEnchantment Verification
			String sig = verifyThreeLegendariesMechanics(sharedCatalogue);
			if (baselineMechanicsSig == null) {
				baselineMechanicsSig = sig;
			} else {
				assertEquals(baselineMechanicsSig, sig, "Mechanics mismatch on " + label);
			}

			// 2. Soroban Infinite-Loop Fuel Trap & Memory-Bomb Trap Audit (with ZERO manual fuel calls!)
			verifyInfiniteLoopAndMemoryTraps(isolatedRegistry, sharedCatalogue, label);

			// 3. Microbenchmark (1,000 Rolling Fireball + Valdris Soul Harvest cascades)
			double microUs = runRollingFireballMicrobenchmark(sharedCatalogue, 1_000);

			// 4. Interactive PvP (10 seeded matches)
			MatchSummary pvp = runPvpMatches(isolatedRegistry, sharedCatalogue, 10);
			if (baselinePvpDigest == null) {
				baselinePvpDigest = pvp.digest;
			} else {
				assertEquals(baselinePvpDigest, pvp.digest, "PvP outcome determinism mismatch on " + label);
			}

			// 5. GameStateValueBehaviour (gsvb) PvE AI lookahead search (3 seeded matches)
			MatchSummary gsvb = runGsvbMatches(isolatedRegistry, sharedCatalogue, 3);
			if (baselineGsvbDigest == null) {
				baselineGsvbDigest = gsvb.digest;
			} else {
				assertEquals(baselineGsvbDigest, gsvb.digest, "GSVB outcome determinism mismatch on " + label);
			}

			System.err.printf(Locale.ROOT,
					"[COHERENT-DUAL-BACKEND] %-28s | compile=%.2fms | load+AOT=%.2fms | size=%dB | micro=%.2fµs | PvP[calls=%d, wall=%.0fms] | GSVB[calls=%d, wall=%.0fms, outcomes=%s]%n",
					label,
					res.compileTimeMicros() / 1_000.0,
					loadMicros / 1_000.0,
					res.artifact().primaryBytes().length,
					microUs,
					pvp.calls, pvp.wallMs,
					gsvb.calls, gsvb.wallMs, gsvb.digest);
		}
	}

	@Test
	void mixedCrossBackendMatchTriggersGroovyEnchantmentFromAssemblyScriptWasmSpellUnderSharedBudget() {
		// Module A: Groovy Valdris Soulwarden installing a death trigger into "custom.groovy_valdris/onValdrisSoulDeath"
		var groovyRes = AuthoringScriptCompiler.compile(new AuthoringScriptCompiler.ScriptCompilationRequest(
				"custom.groovy_valdris", AuthoringScriptCompiler.AuthoringLanguage.GROOVY, GROOVY_LEGENDARIES_SOURCE));
		assertTrue(groovyRes.success(), () -> "Groovy compile failed: " + groovyRes.diagnostics());

		// Module B: AssemblyScript (`asc` -> Chicory Wasm AOT) Rolling Fireball
		var ascRes = AuthoringScriptCompiler.compile(new AuthoringScriptCompiler.ScriptCompilationRequest(
				"custom.asc_fireball", AuthoringScriptCompiler.AuthoringLanguage.ASSEMBLYSCRIPT, ASSEMBLYSCRIPT_LEGENDARIES_SOURCE));
		assertTrue(ascRes.success(), () -> "asc compile failed: " + ascRes.diagnostics());

		CardScriptRegistry mixedRegistry = CardScriptRegistry.createWithStandardBackends();
		mixedRegistry.registerArtifact(groovyRes.artifact());
		mixedRegistry.registerArtifact(ascRes.artifact());
		CardScriptRegistry.setThreadOverride(mixedRegistry);

		CardDesc flik = new CardDesc();
		flik.setId("bench_flik_skyshiv");
		flik.setName("Flik Skyshiv");
		flik.setType(CardType.MINION);
		flik.setHeroClass(HeroClass.ANY);
		flik.setRarity(Rarity.LEGENDARY);
		flik.setBaseManaCost(5);
		flik.setBaseAttack(4);
		flik.setBaseHp(4);
		flik.setDescription("Opener: Destroy a minion and all copies of it.");
		OpenerDesc flikBc = new OpenerDesc();
		flikBc.setTargetSelection(TargetSelection.MINIONS);
		flikBc.setSpell(ScriptSpell.create("custom.asc_fireball/onFlikSkyshivCast", 0));
		flik.setBattlecry(flikBc);
		AttributeMap flikAttrs = new AttributeMap();
		flikAttrs.put(Attribute.BATTLECRY, true);
		flik.setAttributes(flikAttrs);
		flik.setCollectible(true);
		flik.setSet("CUSTOM");
		flik.setFileFormatVersion(1);

		CardDesc valdris = buildValdrisCard("custom.groovy_valdris/onValdrisSoulwardenCast");
		CardDesc fireball = buildFireballCard("custom.asc_fireball/onRollingFireballCast");
		ListCardCatalogue draft = new ListCardCatalogue();
		draft.loadCards(List.of(flik, valdris, fireball));
		CardCatalogue cat = new ConcatenatedCardCatalogues(List.of(draft, ClasspathCardCatalogue.INSTANCE));

		String raptorId = pickExistingCard(cat, "minion_bloodfen_raptor");
		GameContext ctx = newSeededContext(cat, 77777L);
		ctx.init();
		Player p0 = ctx.getPlayer1();
		Player p1 = ctx.getPlayer2();

		// Summon Groovy Valdris + 2 friendly Raptors
		summonWithBattlecry(ctx, p0, cat.getCardById("bench_valdris_soulwarden").getCopy(), null);
		Minion r1 = summonMinionDirect(ctx, p0, cat.getCardById(raptorId).getCopy());
		summonMinionDirect(ctx, p0, cat.getCardById(raptorId).getCopy());

		int enemyHpBefore = p1.getHero().getHp();

		// Cast AssemblyScript Wasm Rolling Fireball -> kills both friendly Raptors -> synchronously fires Groovy Valdris death enchantment!
		Card fbCard = cat.getCardById("bench_rolling_fireball").getCopy();
		fbCard.setId(ctx.getLogic().generateId());
		fbCard.setOwner(p0.getId());
		fbCard.moveOrAddTo(ctx, Zones.SET_ASIDE_ZONE);
		ctx.getLogic().castSpell(p0.getId(), fbCard.getSpell(), fbCard.getReference(), r1.getReference(), TargetSelection.MINIONS, false, null);
		ctx.getLogic().endOfSequence();

		assertEquals(enemyHpBefore - 2, p1.getHero().getHp(),
				"AssemblyScript Wasm Rolling Fireball should trigger Groovy Valdris Soul Harvest via shared CardScriptRegistry");
		assertTrue(mixedRegistry.resetAndReadInvocations("custom.asc_fireball") >= 1);
		assertTrue(mixedRegistry.resetAndReadInvocations("custom.groovy_valdris") >= 3);
	}

	@Test
	void closedWorldVerifierAndCapabilityMembraneBlockEscapeAndGameLogicExploits() {
		// 1. Reflection / Object.getClass() escape attempt in Java
		var getClassExploit = AuthoringScriptCompiler.compile(new AuthoringScriptCompiler.ScriptCompilationRequest(
				"exploit.getclass",
				AuthoringScriptCompiler.AuthoringLanguage.JAVA,
				"""
				public final class ExploitGetClass {
				    public static int pwn(SpellHost api, int p, int s, int t, int v) {
				        return api.getClass().getName().length();
				    }
				}
				"""));
		assertFalse(getClassExploit.success());
		assertTrue(getClassExploit.diagnostics().toString().contains("SECURITY_VIOLATION"), getClassExploit.diagnostics().toString());

		// 2. System.exit / Runtime escape attempt in Groovy
		var systemExploit = AuthoringScriptCompiler.compile(new AuthoringScriptCompiler.ScriptCompilationRequest(
				"exploit.system",
				AuthoringScriptCompiler.AuthoringLanguage.GROOVY,
				"""
				static int pwn(SpellHost api, int p, int s, int t, int v) {
				    System.exit(1)
				    return 0
				}
				"""));
		assertFalse(systemExploit.success());
		assertTrue(systemExploit.diagnostics().toString().contains("SECURITY_VIOLATION"), systemExploit.diagnostics().toString());

		// 3. Direct GameLogic / GameContext reference attempt in Java
		var gameLogicExploit = AuthoringScriptCompiler.compile(new AuthoringScriptCompiler.ScriptCompilationRequest(
				"exploit.gamelogic",
				AuthoringScriptCompiler.AuthoringLanguage.JAVA,
				"""
				import net.demilich.metastone.game.logic.GameLogic;
				public final class ExploitLogic {
				    public static int pwn(SpellHost api, int p, int s, int t, int v) {
				        GameLogic logic = new GameLogic();
				        return logic.getMaxHandCards(null);
				    }
				}
				"""));
		assertFalse(gameLogicExploit.success());
		assertTrue(gameLogicExploit.diagnostics().toString().contains("SECURITY_VIOLATION"), gameLogicExploit.diagnostics().toString());

		// 4. Catch-all `Throwable` / `Error` trap-swallowing attempt
		var catchThrowableExploit = AuthoringScriptCompiler.compile(new AuthoringScriptCompiler.ScriptCompilationRequest(
				"exploit.catch",
				AuthoringScriptCompiler.AuthoringLanguage.JAVA,
				"""
				public final class ExploitCatch {
				    public static int pwn(SpellHost api, int p, int s, int t, int v) {
				        try {
				            while (true) { p++; }
				        } catch (Throwable ignored) {
				            return 42;
				        }
				    }
				}
				"""));
		assertFalse(catchThrowableExploit.success());
		assertTrue(catchThrowableExploit.diagnostics().toString().contains("SECURITY_VIOLATION"), catchThrowableExploit.diagnostics().toString());

		// 5. Floating-point non-determinism (CAP-0046-01) rejected in BOTH Java and AssemblyScript
		var floatJava = AuthoringScriptCompiler.compile(new AuthoringScriptCompiler.ScriptCompilationRequest(
				"exploit.float_java",
				AuthoringScriptCompiler.AuthoringLanguage.JAVA,
				"""
				public final class ExploitFloat {
				    public static int pwn(SpellHost api, int p, int s, int t, int v) {
				        double d = 0.1 + 0.2;
				        return (int) d;
				    }
				}
				"""));
		assertFalse(floatJava.success());

		var floatAsc = AuthoringScriptCompiler.compile(new AuthoringScriptCompiler.ScriptCompilationRequest(
				"exploit.float_asc",
				AuthoringScriptCompiler.AuthoringLanguage.ASSEMBLYSCRIPT,
				"""
				export function pwn(api: SpellHost, p: i32, s: i32, t: i32, v: i32): i32 {
				  const x: f64 = <f64>p * 1.5;
				  return <i32>x;
				}
				"""));
		assertFalse(floatAsc.success());
		assertTrue(floatAsc.diagnostics().toString().contains("CAP-0046-01"), floatAsc.diagnostics().toString());

		// 6. Mutable static field rejected
		var mutableStatic = AuthoringScriptCompiler.compile(new AuthoringScriptCompiler.ScriptCompilationRequest(
				"exploit.static",
				AuthoringScriptCompiler.AuthoringLanguage.JAVA,
				"""
				public final class ExploitStatic {
				    private static int leakedAcrossMatches = 0;
				    public static int pwn(SpellHost api, int p, int s, int t, int v) {
				        return ++leakedAcrossMatches;
				    }
				}
				"""));
		assertFalse(mutableStatic.success());

		// 7. Forged capability handle probing against ScopedSpellHost cannot touch unrevealed opponent deck cards!
		var javaRes = AuthoringScriptCompiler.compile(new AuthoringScriptCompiler.ScriptCompilationRequest(
				MODULE_ID, AuthoringScriptCompiler.AuthoringLanguage.JAVA, JAVA_LEGENDARIES_SOURCE));
		assertTrue(javaRes.success());
		CardScriptRegistry reg = CardScriptRegistry.createWithStandardBackends();
		var mod = reg.registerArtifact(javaRes.artifact());

		CardCatalogue cat = buildRuntimeAgnosticCatalogue(MODULE_ID);
		GameContext ctx = newSeededContext(cat, 91919L);
		ctx.init();
		Card hiddenOpponentDeckCard = ctx.getPlayer2().getDeck().peek();
		int realRawEngineId = hiddenOpponentDeckCard.getId();
		int deckSizeBefore = ctx.getPlayer2().getDeck().getCount();

		SpellBudget budget = SpellBudget.createDefault();
		SpellBudget.setCurrent(budget);
		try {
			ScopedSpellHost host = new ScopedSpellHost(ctx, budget, MODULE_ID);
			int sourceHandle = host.mintHandle(ctx.getPlayer1());
			// Pass the opponent card's real raw Entity.getId() as a forged handle without ever querying deckCards!
			mod.invoke(host, budget, "forgedHandleProbe", 0, sourceHandle, 0, realRawEngineId);
		} finally {
			SpellBudget.setCurrent(null);
		}
		assertEquals(deckSizeBefore, ctx.getPlayer2().getDeck().getCount(),
				"Forged raw Entity.getId() must NOT remove unminted opponent deck card");
		assertEquals(Zones.DECK, hiddenOpponentDeckCard.getZone());

		// 8. SandboxRunnerDaemon JSON-Lines command integration check
		SandboxRunnerDaemon daemon = new SandboxRunnerDaemon();
		JsonObject daemonResp = daemon.handleRequest(new JsonObject()
				.put("id", "req-1")
				.put("command", "compile_and_verify_card_script")
				.put("moduleId", "custom.daemon_groovy")
				.put("language", "groovy")
				.put("source", GROOVY_LEGENDARIES_SOURCE));
		assertTrue(daemonResp.getBoolean("ok"), daemonResp.encode());
		assertEquals("VERIFIED_JVM_BYTECODE", daemonResp.getString("artifactKind"));
		assertNotNull(daemonResp.getString("base64Payload"));
	}

	private static void verifyInfiniteLoopAndMemoryTraps(
			CardScriptRegistry registry,
			CardCatalogue cat,
			String label
	) {
		var mod = registry.requireModule(MODULE_ID);
		GameContext ctx = newSeededContext(cat, 555L);
		ctx.init();

		// Infinite loop trap
		SpellBudget loopBudget = SpellBudget.createDefault();
		SpellBudget.setCurrent(loopBudget);
		try {
			ScopedSpellHost host = new ScopedSpellHost(ctx, loopBudget, MODULE_ID);
			SpellTrapError loopErr = assertThrows(
					SpellTrapError.class,
					() -> mod.invoke(host, loopBudget, "infiniteLoopFault", 0, 0, 0, 0),
					label + " failed to trap infinite loop");
			assertEquals(SpellTrapError.Kind.CPU_FUEL_EXHAUSTED, loopErr.getKind(), label);
		} finally {
			SpellBudget.setCurrent(null);
		}

		// Memory bomb trap
		SpellBudget memBudget = SpellBudget.createDefault();
		SpellBudget.setCurrent(memBudget);
		try {
			ScopedSpellHost host = new ScopedSpellHost(ctx, memBudget, MODULE_ID);
			SpellTrapError memErr = assertThrows(
					SpellTrapError.class,
					() -> mod.invoke(host, memBudget, "memoryBombFault", 0, 0, 0, 0),
					label + " failed to trap memory bomb");
			assertTrue(
					memErr.getKind() == SpellTrapError.Kind.MEMORY_BUDGET_EXHAUSTED
							|| memErr.getKind() == SpellTrapError.Kind.EXECUTION_TRAP,
					label + " unexpected trap kind: " + memErr.getKind());
		} finally {
			SpellBudget.setCurrent(null);
		}
	}

	private static String verifyThreeLegendariesMechanics(CardCatalogue cat) {
		String fillerId = pickExistingCard(cat, "minion_bloodfen_raptor");
		GameContext ctx = newSeededContext(cat, 424242L);
		ctx.init();

		Player p0 = ctx.getPlayer1();
		Player p1 = ctx.getPlayer2();
		p0.setMaxMana(10);
		p0.setMana(10);

		while (p0.getHand().getCount() < 9 && !p0.getDeck().isEmpty()) {
			p0.getDeck().peek().moveOrAddTo(ctx, Zones.HAND);
		}
		summonWithBattlecry(ctx, p0, cat.getCardById("bench_valdris_soulwarden").getCopy(), null);
		assertEquals(12, ctx.getLogic().getMaxHandCards(p0),
				"GameLogic.getMaxHandCards should reflect ScriptEnchantment rule:extra_hand_cards");
		assertEquals(12, p0.getHand().getCount());

		Minion friendlyRaptor1 = summonMinionDirect(ctx, p0, cat.getCardById(fillerId).getCopy());
		summonMinionDirect(ctx, p0, cat.getCardById(fillerId).getCopy());
		Minion enemyRaptor1 = summonMinionDirect(ctx, p1, cat.getCardById(fillerId).getCopy());
		summonMinionDirect(ctx, p1, cat.getCardById(fillerId).getCopy());
		summonMinionDirect(ctx, p1, cat.getCardById(fillerId).getCopy());

		int enemyHpBefore = p1.getHero().getHp();
		Card fbCard = cat.getCardById("bench_rolling_fireball").getCopy();
		fbCard.setId(ctx.getLogic().generateId());
		fbCard.setOwner(p0.getId());
		fbCard.moveOrAddTo(ctx, Zones.SET_ASIDE_ZONE);
		ctx.getLogic().castSpell(
				p0.getId(), fbCard.getSpell(), fbCard.getReference(), friendlyRaptor1.getReference(),
				TargetSelection.MINIONS, false, null);
		ctx.getLogic().endOfSequence();
		assertEquals(enemyHpBefore - 2, p1.getHero().getHp());

		Minion flik = summonWithBattlecry(ctx, p0, cat.getCardById("bench_flik_skyshiv").getCopy(), enemyRaptor1);
		ctx.getLogic().endOfSequence();

		long remainingCopies = p0.getMinions().stream().filter(m -> fillerId.equals(m.getSourceCard().getCardId())).count()
				+ p1.getMinions().stream().filter(m -> fillerId.equals(m.getSourceCard().getCardId())).count()
				+ p0.getHand().stream().filter(c -> fillerId.equals(c.getCardId())).count()
				+ p1.getHand().stream().filter(c -> fillerId.equals(c.getCardId())).count()
				+ p0.getDeck().stream().filter(c -> fillerId.equals(c.getCardId())).count()
				+ p1.getDeck().stream().filter(c -> fillerId.equals(c.getCardId())).count();
		assertEquals(0L, remainingCopies);

		int flikKills = ScriptEnchantment.sumCounters(ctx, flik.getReference(), "flik:stats", "total_kills");
		assertEquals(1, flikKills);

		return String.format(Locale.ROOT,
				"P0[hp=%d,hand=%d,deck=%d,board=%d]|P1[hp=%d,hand=%d,deck=%d,board=%d]|flikKills=%d",
				p0.getHero().getHp(), p0.getHand().getCount(), p0.getDeck().getCount(), p0.getMinions().size(),
				p1.getHero().getHp(), p1.getHand().getCount(), p1.getDeck().getCount(), p1.getMinions().size(),
				flikKills);
	}

	private static double runRollingFireballMicrobenchmark(CardCatalogue cat, int iters) {
		String yetiId = pickExistingCard(cat, "minion_chillwind_yeti");
		GameContext base = newSeededContext(cat, 9999L);
		base.init();
		summonWithBattlecry(base, base.getPlayer1(), cat.getCardById("bench_valdris_soulwarden").getCopy(), null);
		summonMinionDirect(base, base.getPlayer2(), cat.getCardById(yetiId).getCopy());
		summonMinionDirect(base, base.getPlayer2(), cat.getCardById(yetiId).getCopy());

		for (int i = 0; i < 200; i++) {
			GameContext sim = base.clone();
			Minion target = sim.getPlayer2().getMinions().get(0);
			Card fb = cat.getCardById("bench_rolling_fireball").getCopy();
			fb.setId(sim.getLogic().generateId());
			fb.setOwner(0);
			fb.moveOrAddTo(sim, Zones.SET_ASIDE_ZONE);
			sim.getLogic().castSpell(0, fb.getSpell(), fb.getReference(), target.getReference(), TargetSelection.MINIONS, false, null);
		}

		long totalNs = 0L;
		for (int i = 0; i < iters; i++) {
			GameContext sim = base.clone();
			Minion target = sim.getPlayer2().getMinions().get(0);
			Card fb = cat.getCardById("bench_rolling_fireball").getCopy();
			fb.setId(sim.getLogic().generateId());
			fb.setOwner(0);
			fb.moveOrAddTo(sim, Zones.SET_ASIDE_ZONE);
			long t0 = System.nanoTime();
			sim.getLogic().castSpell(0, fb.getSpell(), fb.getReference(), target.getReference(), TargetSelection.MINIONS, false, null);
			totalNs += (System.nanoTime() - t0);
		}
		return (totalNs / 1_000.0) / iters;
	}

	private record MatchSummary(long calls, double wallMs, String digest) {
	}

	private static MatchSummary runPvpMatches(CardScriptRegistry reg, CardCatalogue cat, int games) {
		reg.resetAndReadInvocations(MODULE_ID);
		StringBuilder digest = new StringBuilder();
		long t0 = System.nanoTime();
		for (int g = 0; g < games; g++) {
			long seed = 100_000L + g * 7919L;
			GameContext ctx = newMatchContext(cat, seed, new SeededTacticalBehaviour(seed ^ 0xA5A5L), new SeededTacticalBehaviour(seed ^ 0x5A5AL));
			ctx.play();
			digest.append(ctx.getWinningPlayerId()).append(':').append(ctx.getTurn()).append(';');
		}
		double wallMs = (System.nanoTime() - t0) / 1_000_000.0;
		return new MatchSummary(reg.resetAndReadInvocations(MODULE_ID), wallMs, digest.toString());
	}

	private static MatchSummary runGsvbMatches(CardScriptRegistry reg, CardCatalogue cat, int games) {
		reg.resetAndReadInvocations(MODULE_ID);
		StringBuilder digest = new StringBuilder();
		long t0 = System.nanoTime();
		for (int g = 0; g < games; g++) {
			long seed = 900_000L + g * 104729L;
			GameStateValueBehaviour gsvb = new GameStateValueBehaviour();
			gsvb.setMaxDepth(2);
			gsvb.setTimeout(2000L);
			gsvb.setLethalTimeout(2000L);
			gsvb.setParallel(false);
			GameContext ctx = newMatchContext(cat, seed, gsvb, new SeededTacticalBehaviour(seed ^ 0xBEEFL));
			ctx.play();
			digest.append(ctx.getWinningPlayerId()).append(':').append(ctx.getTurn()).append(';');
		}
		double wallMs = (System.nanoTime() - t0) / 1_000_000.0;
		return new MatchSummary(reg.resetAndReadInvocations(MODULE_ID), wallMs, digest.toString());
	}

	private static final class SeededTacticalBehaviour extends AbstractBehaviour {
		private final Random rng;

		SeededTacticalBehaviour(long seed) {
			this.rng = new Random(seed);
		}

		@Override
		public String getName() {
			return "SeededTactical";
		}

		@Override
		public List<Card> mulligan(GameContext context, Player player, List<Card> cards) {
			return List.of();
		}

		@Override
		public GameAction requestAction(GameContext context, Player player, List<GameAction> validActions) {
			List<GameAction> scripted = new ArrayList<>();
			List<GameAction> others = new ArrayList<>();
			List<GameAction> attacks = new ArrayList<>();
			GameAction endTurn = validActions.get(validActions.size() - 1);
			for (GameAction a : validActions) {
				if (a.getActionType() == ActionType.END_TURN) {
					endTurn = a;
				} else if (a instanceof PlayCardAction pca
						&& context.tryFind(pca.getSourceReference()) instanceof Card c
						&& c.getCardId() != null && c.getCardId().startsWith("bench_")) {
					scripted.add(a);
				} else if (a.getActionType() == ActionType.PHYSICAL_ATTACK || a.getActionType() == ActionType.HERO_POWER) {
					attacks.add(a);
				} else {
					others.add(a);
				}
			}
			if (!scripted.isEmpty()) return scripted.get(rng.nextInt(scripted.size()));
			if (!others.isEmpty()) return others.get(rng.nextInt(others.size()));
			if (!attacks.isEmpty()) return attacks.get(rng.nextInt(attacks.size()));
			return endTurn;
		}
	}

	private static CardCatalogue buildRuntimeAgnosticCatalogue(String moduleId) {
		CardDesc flik = new CardDesc();
		flik.setId("bench_flik_skyshiv");
		flik.setName("Flik Skyshiv");
		flik.setType(CardType.MINION);
		flik.setHeroClass(HeroClass.ANY);
		flik.setRarity(Rarity.LEGENDARY);
		flik.setBaseManaCost(5);
		flik.setBaseAttack(4);
		flik.setBaseHp(4);
		flik.setDescription("Opener: Destroy a minion and all copies of it (wherever they are).");
		OpenerDesc flikBc = new OpenerDesc();
		flikBc.setTargetSelection(TargetSelection.MINIONS);
		flikBc.setSpell(ScriptSpell.create(moduleId + "/onFlikSkyshivCast", 0));
		flik.setBattlecry(flikBc);
		AttributeMap flikAttrs = new AttributeMap();
		flikAttrs.put(Attribute.BATTLECRY, true);
		flik.setAttributes(flikAttrs);
		flik.setCollectible(true);
		flik.setSet("CUSTOM");
		flik.setFileFormatVersion(1);

		CardDesc fireball = buildFireballCard(moduleId + "/onRollingFireballCast");
		CardDesc valdris = buildValdrisCard(moduleId + "/onValdrisSoulwardenCast");

		ListCardCatalogue draft = new ListCardCatalogue();
		draft.loadCards(List.of(flik, fireball, valdris));
		return new ConcatenatedCardCatalogues(List.of(draft, ClasspathCardCatalogue.INSTANCE));
	}

	private static CardDesc buildFireballCard(String scriptUri) {
		CardDesc fireball = new CardDesc();
		fireball.setId("bench_rolling_fireball");
		fireball.setName("Rolling Fireball");
		fireball.setType(CardType.SPELL);
		fireball.setHeroClass(HeroClass.ANY);
		fireball.setRarity(Rarity.EPIC);
		fireball.setBaseManaCost(4);
		fireball.setDescription("Deal $8 damage to a minion. Any excess damage continues to the left or right.");
		fireball.setTargetSelection(TargetSelection.MINIONS);
		fireball.setSpell(ScriptSpell.create(scriptUri, 8));
		fireball.setCollectible(true);
		fireball.setSet("CUSTOM");
		fireball.setFileFormatVersion(1);
		return fireball;
	}

	private static CardDesc buildValdrisCard(String scriptUri) {
		CardDesc valdris = new CardDesc();
		valdris.setId("bench_valdris_soulwarden");
		valdris.setName("Valdris Soulwarden");
		valdris.setType(CardType.MINION);
		valdris.setHeroClass(HeroClass.ANY);
		valdris.setRarity(Rarity.LEGENDARY);
		valdris.setBaseManaCost(4);
		valdris.setBaseAttack(4);
		valdris.setBaseHp(4);
		valdris.setDescription("Opener: +2 max hand size and Soul Harvest. Draw 3 cards.");
		OpenerDesc valdrisBc = new OpenerDesc();
		valdrisBc.setTargetSelection(TargetSelection.NONE);
		valdrisBc.setSpell(ScriptSpell.create(scriptUri, 0));
		valdris.setBattlecry(valdrisBc);
		AttributeMap valdrisAttrs = new AttributeMap();
		valdrisAttrs.put(Attribute.BATTLECRY, true);
		valdris.setAttributes(valdrisAttrs);
		valdris.setCollectible(true);
		valdris.setSet("CUSTOM");
		valdris.setFileFormatVersion(1);
		return valdris;
	}

	private static GameContext newSeededContext(CardCatalogue cat, long seed) {
		return newMatchContext(cat, seed, new SeededTacticalBehaviour(seed), new SeededTacticalBehaviour(seed + 1));
	}

	private static GameContext newMatchContext(CardCatalogue cat, long seed, Behaviour b0, Behaviour b1) {
		GameDeck d0 = buildBenchmarkDeck(cat);
		GameDeck d1 = buildBenchmarkDeck(cat);
		Player p0 = new Player(d0, "Player0", cat);
		Player p1 = new Player(d1, "Player1", cat);
		GameLogic logic = new GameLogic(seed);
		DebugContext ctx = new DebugContext(p0, p1, logic, cat.all());
		ctx.setCardCatalogue(cat);
		ctx.setBehaviour(0, b0);
		ctx.setBehaviour(1, b1);
		return ctx;
	}

	private static GameDeck buildBenchmarkDeck(CardCatalogue cat) {
		String heroId = cat.getCards().values().stream()
				.filter(c -> c.getCardType() == CardType.HERO)
				.map(Card::getCardId)
				.sorted()
				.findFirst()
				.orElseThrow();
		String m1 = pickExistingCard(cat, "minion_bloodfen_raptor");
		String m2 = pickExistingCard(cat, "minion_kobold_geomancer", m1);
		String m3 = pickExistingCard(cat, "minion_chillwind_yeti", m1);

		GameDeck deck = new GameDeck(HeroClass.ANY);
		deck.setHeroCard(cat.getCardById(heroId));
		for (int i = 0; i < 4; i++) deck.getCards().addCard(cat.getCardById("bench_flik_skyshiv").getCopy());
		for (int i = 0; i < 6; i++) deck.getCards().addCard(cat.getCardById("bench_rolling_fireball").getCopy());
		for (int i = 0; i < 4; i++) deck.getCards().addCard(cat.getCardById("bench_valdris_soulwarden").getCopy());
		for (int i = 0; i < 6; i++) deck.getCards().addCard(cat.getCardById(m1).getCopy());
		for (int i = 0; i < 5; i++) deck.getCards().addCard(cat.getCardById(m2).getCopy());
		for (int i = 0; i < 5; i++) deck.getCards().addCard(cat.getCardById(m3).getCopy());
		return deck;
	}

	private static String pickExistingCard(CardCatalogue cat, String... candidates) {
		for (String id : candidates) {
			try {
				Card c = cat.getCardById(id);
				if (c != null) return id;
			} catch (Exception ignored) {
			}
		}
		return cat.getCards().values().stream()
				.filter(c -> c.getCardType() == CardType.MINION && c.isCollectible() && c.getBaseManaCost() == 2)
				.map(Card::getCardId)
				.sorted()
				.findFirst()
				.orElseThrow();
	}

	private static Minion summonMinionDirect(GameContext ctx, Player owner, Card card) {
		card.setId(ctx.getLogic().generateId());
		card.setOwner(owner.getId());
		card.moveOrAddTo(ctx, Zones.SET_ASIDE_ZONE);
		Minion m = card.minion();
		ctx.getLogic().summon(owner.getId(), m, card, -1, false);
		return m;
	}

	private static Minion summonWithBattlecry(GameContext ctx, Player owner, Card card, Minion target) {
		Minion m = summonMinionDirect(ctx, owner, card);
		if (card.getDesc().getBattlecry() != null) {
			ctx.getLogic().castSpell(
					owner.getId(),
					card.getDesc().getBattlecry().getSpell(),
					m.getReference(),
					target != null ? target.getReference() : EntityReference.NONE,
					card.getDesc().getBattlecry().getTargetSelection(),
					false,
					null);
		}
		return m;
	}
}
