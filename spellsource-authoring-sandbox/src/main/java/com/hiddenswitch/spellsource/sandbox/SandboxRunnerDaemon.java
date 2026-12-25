package com.hiddenswitch.spellsource.sandbox;

import com.google.common.base.Throwables;
import com.hiddenswitch.protos.Serialization;
import com.hiddenswitch.spellsource.rpc.Spellsource.CardTypeMessage.CardType;
import com.hiddenswitch.spellsource.testutils.CardDescriptionAlignmentLinter;
import com.hiddenswitch.spellsource.testutils.CardValidation;
import groovy.lang.Script;
import io.vertx.core.json.Json;
import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.behaviour.GameStateValueBehaviour;
import net.demilich.metastone.game.cards.*;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import net.demilich.metastone.game.cards.catalogues.ConcatenatedCardCatalogues;
import net.demilich.metastone.game.cards.catalogues.ListCardCatalogue;
import net.demilich.metastone.game.cards.desc.CardDesc;
import net.demilich.metastone.game.cards.desc.ParseValueType;
import net.demilich.metastone.game.cards.desc.compiler.DescBytecodeCompiler;
import net.demilich.metastone.game.decks.DeckFormat;
import net.demilich.metastone.game.decks.GameDeck;
import net.demilich.metastone.game.entities.heroes.HeroClass;
import net.demilich.metastone.game.logic.GameLogic;
import net.demilich.metastone.game.scripting.CardScriptRegistry;
import net.demilich.metastone.game.scripting.CompiledScriptArtifact;
import net.demilich.metastone.game.scripting.ScriptedGameLogicPlugin;
import net.demilich.metastone.game.spells.Spell;
import net.demilich.metastone.game.spells.SpellUtils;
import net.demilich.metastone.game.spells.desc.SpellArg;
import net.demilich.metastone.game.spells.desc.SpellDesc;
import net.demilich.metastone.game.spells.desc.condition.ConditionDesc;
import net.demilich.metastone.game.spells.desc.filter.EntityFilterArg;
import net.demilich.metastone.game.spells.desc.filter.EntityFilterDesc;
import net.demilich.metastone.game.spells.desc.trigger.EventTriggerDesc;
import net.demilich.metastone.game.spells.desc.valueprovider.ValueProviderDesc;
import net.demilich.metastone.game.targeting.IdFactoryImpl;
import net.demilich.metastone.game.targeting.TargetSelection;
import net.demilich.metastone.tests.util.TestBase;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;
import org.junit.jupiter.api.Test;
import org.junit.platform.engine.TestExecutionResult;
import org.junit.platform.engine.discovery.DiscoverySelectors;
import org.junit.platform.launcher.Launcher;
import org.junit.platform.launcher.LauncherDiscoveryRequest;
import org.junit.platform.launcher.TestExecutionListener;
import org.junit.platform.launcher.TestIdentifier;
import org.junit.platform.launcher.core.LauncherDiscoveryRequestBuilder;
import org.junit.platform.launcher.core.LauncherFactory;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.*;
import java.lang.reflect.Method;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.channels.Channels;
import java.nio.channels.ServerSocketChannel;
import java.nio.channels.SocketChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Warm in-pod JDK 25 + Groovy 4 + JUnit 6 authoring verification daemon.
 * <p>
 * Speaks JSON-Lines over {@code stdin}/{@code stdout} (default for {@code pods/exec}),
 * {@code --tcp-port <port>} (loopback {@code 127.0.0.1} only), or {@code --unix-socket <path>}.
 * Pre-warms immutable {@link ClasspathCardCatalogue#INSTANCE} once at startup and overlays
 * each request's draft {@link CardDesc}s inside an isolated {@link ConcatenatedCardCatalogues}
 * without mutating global catalogue state.
 */
public final class SandboxRunnerDaemon {
	private static final Logger LOGGER = LoggerFactory.getLogger(SandboxRunnerDaemon.class);
	private static final AtomicBoolean PREWARMED = new AtomicBoolean(false);
	private static final Object STDOUT_CAPTURE_LOCK = new Object();

	static {
		Serialization.configureSerialization();
	}

	public SandboxRunnerDaemon() {
		ensurePrewarmed();
	}

	public static void ensurePrewarmed() {
		if (PREWARMED.compareAndSet(false, true)) {
			long t0 = System.nanoTime();
			ClasspathCardCatalogue.INSTANCE.loadCardsFromPackage();
			long elapsedMs = (System.nanoTime() - t0) / 1_000_000L;
			LOGGER.info("Pre-warmed ClasspathCardCatalogue ({} cards) in {} ms",
					ClasspathCardCatalogue.INSTANCE.getCards().size(), elapsedMs);
		}
	}

	public static void main(String[] args) throws Exception {
		PrintStream protocolStdout = System.out;
		// Redirect default System.out to System.err so SLF4J/user prints never corrupt JSON-Lines on stdout
		System.setOut(System.err);

		var daemon = new SandboxRunnerDaemon();

		Integer tcpPort = null;
		for (int i = 0; i < args.length; i++) {
			if ("--tcp-port".equals(args[i]) && i + 1 < args.length) {
				tcpPort = Integer.parseInt(args[++i]);
			}
		}
		Path unixSocketPath = resolveUnixSocketPath(args, System.getenv());

		if (unixSocketPath != null) {
			daemon.serveUnixSocket(unixSocketPath);
		} else if (tcpPort != null) {
			daemon.serveTcpLoopback(tcpPort);
		} else {
			daemon.serveStream(System.in, protocolStdout);
		}
	}

	static @Nullable Path resolveUnixSocketPath(@NotNull String[] args, @NotNull Map<String, String> env) {
		boolean stdioOrTcpRequested = false;
		for (int i = 0; i < args.length; i++) {
			if ("--unix-socket".equals(args[i]) && i + 1 < args.length) {
				String raw = args[++i];
				return raw.isBlank() ? null : Path.of(raw.trim());
			}
			if ("--tcp-port".equals(args[i]) || "--stdio".equals(args[i])) {
				stdioOrTcpRequested = true;
			}
		}
		if (stdioOrTcpRequested) {
			return null;
		}
		String envSock = env.get("SPELLSOURCE_SANDBOX_SOCK");
		return (envSock == null || envSock.isBlank()) ? null : Path.of(envSock.trim());
	}

	public void serveStream(@NotNull InputStream in, @NotNull OutputStream out) throws IOException {
		var reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
		var writer = new BufferedWriter(new OutputStreamWriter(out, StandardCharsets.UTF_8));
		String line;
		while ((line = reader.readLine()) != null) {
			String trimmed = line.trim();
			if (trimmed.isEmpty()) {
				continue;
			}
			JsonObject response;
			try {
				var req = new JsonObject(trimmed);
				if ("shutdown".equalsIgnoreCase(req.getString("command"))) {
					writer.write(new JsonObject().put("id", req.getValue("id")).put("ok", true).put("shutdown", true).encode());
					writer.newLine();
					writer.flush();
					break;
				}
				response = handleRequest(req);
			} catch (Exception e) {
				response = new JsonObject()
						.put("ok", false)
						.put("error", "Malformed JSON-Lines request: " + e.getMessage());
			}
			writer.write(response.encode());
			writer.newLine();
			writer.flush();
		}
	}

	public void serveTcpLoopback(int port) throws IOException {
		try (ServerSocketChannel server = ServerSocketChannel.open()) {
			server.bind(new InetSocketAddress(InetAddress.getLoopbackAddress(), port));
			LOGGER.info("SandboxRunnerDaemon listening on 127.0.0.1:{}", ((InetSocketAddress) server.getLocalAddress()).getPort());
			while (true) {
				SocketChannel client = server.accept();
				Thread.ofVirtual().name("sandbox-tcp-client").start(() -> {
					try (client) {
						serveStream(Channels.newInputStream(client), Channels.newOutputStream(client));
					} catch (IOException e) {
						LOGGER.debug("TCP client disconnected: {}", e.getMessage());
					}
				});
			}
		}
	}

	public void serveUnixSocket(@NotNull Path socketPath) throws IOException {
		Files.deleteIfExists(socketPath);
		try (ServerSocketChannel server = ServerSocketChannel.open(StandardProtocolFamily.UNIX)) {
			server.bind(UnixDomainSocketAddress.of(socketPath));
			LOGGER.info("SandboxRunnerDaemon listening on unix://{}", socketPath);
			while (true) {
				SocketChannel client = server.accept();
				Thread.ofVirtual().name("sandbox-unix-client").start(() -> {
					try (client) {
						serveStream(Channels.newInputStream(client), Channels.newOutputStream(client));
					} catch (IOException e) {
						LOGGER.debug("Unix socket client disconnected: {}", e.getMessage());
					}
				});
			}
		} finally {
			Files.deleteIfExists(socketPath);
		}
	}

	// ─── Core Request Router ───────────────────────────────────────────────────

	public @NotNull JsonObject handleRequest(@NotNull JsonObject request) {
		ensurePrewarmed();
		long t0 = System.nanoTime();
		Object id = request.getValue("id");
		String command = request.getString("command", "");

		try {
			JsonObject payload = switch (command) {
				case "ping", "health" -> new JsonObject()
						.put("ok", true)
						.put("status", "READY")
						.put("gitCardsLoaded", ClasspathCardCatalogue.INSTANCE.getCards().size());
				case "validate_and_jit_cards" -> handleValidateAndJitCards(request);
				case "run_junit_or_groovy_tests" -> handleRunJunitOrGroovyTests(request);
				case "compile_custom_spell_experiment" -> handleCompileCustomSpellExperiment(request);
				case "compile_and_verify_card_script" -> handleCompileAndVerifyCardScript(request);
				default -> new JsonObject()
						.put("ok", false)
						.put("error", "Unknown command: " + command);
			};
			if (id != null) {
				payload.put("id", id);
			}
			payload.put("elapsedMs", (System.nanoTime() - t0) / 1_000_000L);
			return payload;
		} catch (Throwable t) {
			var err = new JsonObject()
					.put("ok", false)
					.put("error", t.getClass().getSimpleName() + ": " + t.getMessage())
					.put("elapsedMs", (System.nanoTime() - t0) / 1_000_000L);
			if (id != null) {
				err.put("id", id);
			}
			return err;
		}
	}

	// ─── 1. validate_and_jit_cards ─────────────────────────────────────────────

	private JsonObject handleValidateAndJitCards(JsonObject request) throws IOException {
		var rawCards = extractRawCardJsonEntries(request.getValue("cards"));
		var scriptRegistry = buildScriptRegistryFromRequest(request.getValue("scriptModules"));
		var scriptedPlugins = extractScriptedPluginsFromRequest(request.getValue("scriptModules"));
		int smokeGames = request.getInteger("smokeGames", 5);
		long timeoutMs = request.getLong("timeoutMs", 3000L);

		var parsedCards = new LinkedHashMap<String, CardDesc>();
		var cardReports = new LinkedHashMap<String, JsonObject>();
		var tempDir = Files.createTempDirectory("spellsource-sandbox-validate-");

		CardScriptRegistry.setThreadOverride(scriptRegistry);
		try {
			// Pass 1: JSON schema parse + CardValidation.validateCard + CardDescriptionAlignmentLinter
			for (var entry : rawCards.entrySet()) {
				String cardKey = entry.getKey();
				String rawJson = entry.getValue();
				var errors = new ArrayList<String>();
				var warnings = new ArrayList<String>();
				Path tempFile = tempDir.resolve(sanitizeFileName(cardKey) + ".json");
				Files.writeString(tempFile, rawJson, StandardCharsets.UTF_8);

				CardDesc desc = null;
				try {
					var schemaJsonObj = new JsonObject(rawJson);
					schemaJsonObj.remove("id");
					if (!schemaJsonObj.containsKey("set") || schemaJsonObj.getString("set") == null || schemaJsonObj.getString("set").isBlank()) {
						schemaJsonObj.put("set", "CUSTOM");
					}
					if (!schemaJsonObj.containsKey("fileFormatVersion")) {
						schemaJsonObj.put("fileFormatVersion", 1);
					}
					Files.writeString(tempFile, schemaJsonObj.encode(), StandardCharsets.UTF_8);

					desc = Json.decodeValue(schemaJsonObj.encode(), CardDesc.class);
					if (desc.getId() == null || desc.getId().isBlank()) {
						desc.setId(cardKey);
					}
					if (desc.getSet() == null || desc.getSet().isBlank()) {
						desc.setSet("CUSTOM");
					}
				} catch (Exception decodeErr) {
					errors.add("JSON schema parse error: " + Throwables.getRootCause(decodeErr).getMessage());
				}

				if (desc != null) {
					try {
						CardValidation.validateCard(tempFile.toFile());
					} catch (AssertionError | Exception validationErr) {
						errors.add(validationErr.getMessage() != null ? validationErr.getMessage() : validationErr.toString());
					}
					for (var finding : CardDescriptionAlignmentLinter.lint(desc)) {
						if (finding.severity() == CardDescriptionAlignmentLinter.Severity.ERROR) {
							if (!errors.contains(finding.message())) {
								errors.add(finding.message());
							}
						} else if (!warnings.contains(finding.message())) {
							warnings.add(finding.message());
						}
					}
					parsedCards.put(desc.getId(), desc);
				}

				cardReports.put(cardKey, new JsonObject()
						.put("cardId", desc != null ? desc.getId() : cardKey)
						.put("warnings", new JsonArray(warnings))
						.put("errors", new JsonArray(errors))
						.put("jitCompiledNodes", 0));
			}

			// Build isolated overlay catalogue (draft cards + project-scoped lifecycle plugins overlaid onto ClasspathCardCatalogue)
			var draftListCatalogue = new ListCardCatalogue();
			if (!parsedCards.isEmpty()) {
				draftListCatalogue.loadCards(new ArrayList<>(parsedCards.values()));
			}
			for (var plugin : scriptedPlugins) {
				draftListCatalogue.addGameLogicPlugin(plugin);
			}
			var overlayCatalogue = new ConcatenatedCardCatalogues(
					List.of(draftListCatalogue, ClasspathCardCatalogue.INSTANCE));

			// Pass 2: Card reference validation (against overlayCatalogue + CardValidation.validateCardReferences)
			//         AND DescBytecodeCompiler JIT bytecode lowering verification!
			for (var entry : parsedCards.entrySet()) {
				String cardId = entry.getKey();
				CardDesc desc = entry.getValue();
				var report = findReportForCardId(cardReports, cardId);
				var errors = report.getJsonArray("errors");

				// Reference check supporting companion draft tokens in overlayCatalogue
				Path tempFile = tempDir.resolve(sanitizeFileName(cardId) + ".json");
				validateCardReferencesAgainstOverlay(desc, tempFile.toFile(), overlayCatalogue, errors);

				// JIT compile all SpellDesc / ValueProviderDesc / EntityFilterDesc / ConditionDesc / EventTriggerDesc
				int compiledNodes = 0;
				try {
					Card frozenCard = overlayCatalogue.getCardById(cardId);
					compiledNodes = jitCompileCardAst(frozenCard.getDesc());
					DescBytecodeCompiler.drainPendingPrewarmIfNeeded();
				} catch (Throwable jitErr) {
					errors.add("DescBytecodeCompiler JIT error: " + Throwables.getRootCause(jitErr).getMessage());
				}

				report.put("jitCompiledNodes", compiledNodes);
				report.put("valid", errors.isEmpty());
			}

			for (var report : cardReports.values()) {
				if (!report.containsKey("valid")) {
					report.put("valid", report.getJsonArray("errors").isEmpty());
				}
			}

			boolean allCardsValid = cardReports.values().stream().allMatch(r -> r.getBoolean("valid", false));

			// Pass 3: N-game GameStateValueBehaviour smoke fuzz check
			var smokeErrors = new ArrayList<String>();
			int gamesCompleted = 0;
			if (allCardsValid && !parsedCards.isEmpty() && smokeGames > 0) {
				try {
					gamesCompleted = TestBase.assertTimeoutPreemptively(
							Duration.ofMillis(Math.max(500L, timeoutMs)),
							() -> {
								CardScriptRegistry.setThreadOverride(scriptRegistry);
								try {
									return runSmokeFuzzGames(parsedCards, overlayCatalogue, smokeGames);
								} finally {
									CardScriptRegistry.setThreadOverride(null);
								}
							},
							"Smoke fuzz games timed out"
					);
				} catch (Throwable fuzzErr) {
					var root = Throwables.getRootCause(fuzzErr);
					String msg = root.getMessage();
					if (msg == null || msg.isBlank()) {
						msg = fuzzErr.getMessage() != null ? fuzzErr.getMessage() : root.toString();
					}
					smokeErrors.add("Smoke fuzz failure: " + msg);
				}
			}

			int totalJitCompiledNodes = cardReports.values().stream()
					.mapToInt(r -> r.getInteger("jitCompiledNodes", 0))
					.sum();
			boolean overallOk = allCardsValid && smokeErrors.isEmpty();
			return new JsonObject()
					.put("ok", overallOk)
					.put("cards", new JsonArray(new ArrayList<>(cardReports.values())))
					.put("jitCompiledNodes", totalJitCompiledNodes)
					.put("smokeGamesPlayed", gamesCompleted)
					.put("smokeGamesCompleted", gamesCompleted)
					.put("smokeErrors", new JsonArray(smokeErrors));
		} finally {
			CardScriptRegistry.setThreadOverride(null);
			deleteDirectoryQuietly(tempDir);
		}
	}

	private static JsonObject findReportForCardId(Map<String, JsonObject> reports, String cardId) {
		var direct = reports.get(cardId);
		if (direct != null) {
			return direct;
		}
		for (var r : reports.values()) {
			if (cardId.equals(r.getString("cardId"))) {
				return r;
			}
		}
		var created = new JsonObject().put("cardId", cardId).put("errors", new JsonArray());
		reports.put(cardId, created);
		return created;
	}

	private static void validateCardReferencesAgainstOverlay(
			CardDesc desc,
			File cardFile,
			CardCatalogue overlayCatalogue,
			JsonArray errors
	) {
		boolean referencesDraftOnlyCard = false;
		for (var node : desc.bfs().build().toList()) {
			if (node.getKey().equals(SpellArg.CARD) || node.getKey().equals(EntityFilterArg.CARD)) {
				if (node.getValue() instanceof String refCardId && !SpellUtils.getSpecialCards().contains(refCardId)) {
					if (!hasCardInCatalogue(overlayCatalogue, refCardId)) {
						errors.add("Referenced card '" + refCardId + "' cannot be found in project or base catalogue");
					} else if (!hasCardInCatalogue(ClasspathCardCatalogue.INSTANCE, refCardId)) {
						referencesDraftOnlyCard = true;
					}
				}
			} else if (node.getKey().equals(SpellArg.CARDS) || node.getKey().equals(EntityFilterArg.CARDS)) {
				if (node.getValue() instanceof String[] refCards) {
					for (String refCardId : refCards) {
						if (!SpellUtils.getSpecialCards().contains(refCardId)) {
							if (!hasCardInCatalogue(overlayCatalogue, refCardId)) {
								errors.add("Referenced card '" + refCardId + "' cannot be found in project or base catalogue");
							} else if (!hasCardInCatalogue(ClasspathCardCatalogue.INSTANCE, refCardId)) {
								referencesDraftOnlyCard = true;
							}
						}
					}
				}
			}
		}

		if (!referencesDraftOnlyCard && cardFile.exists()) {
			try {
				CardValidation.validateCardReferences(cardFile);
			} catch (AssertionError | Exception e) {
				String msg = e.getMessage() != null ? e.getMessage() : e.toString();
				if (!errors.getList().contains(msg)) {
					errors.add(msg);
				}
			}
		}
	}

	private static boolean hasCardInCatalogue(CardCatalogue catalogue, String cardId) {
		try {
			return catalogue.getCardById(cardId) != null;
		} catch (Exception e) {
			return false;
		}
	}

	private static int jitCompileCardAst(CardDesc desc) {
		int compiledCount = 0;
		var seen = Collections.newSetFromMap(new IdentityHashMap<>());
		for (var node : desc.bfs().build().toList()) {
			Object val = node.getValue();
			if (val == null || !seen.add(val)) {
				continue;
			}
			if (val instanceof SpellDesc sd) {
				var cs = DescBytecodeCompiler.compileSpell(sd);
				Objects.requireNonNull(cs, "CompiledSpell was null for " + sd);
				compiledCount++;
			} else if (val instanceof ValueProviderDesc vpd) {
				var cvp = DescBytecodeCompiler.compile(vpd.create());
				Objects.requireNonNull(cvp, "CompiledValueProvider was null for " + vpd);
				compiledCount++;
			} else if (val instanceof EntityFilterDesc efd) {
				var cef = DescBytecodeCompiler.compile(efd.create());
				Objects.requireNonNull(cef, "CompiledEntityFilter was null for " + efd);
				compiledCount++;
			} else if (val instanceof ConditionDesc cd) {
				var cc = DescBytecodeCompiler.compile(cd.create());
				Objects.requireNonNull(cc, "CompiledCondition was null for " + cd);
				compiledCount++;
			} else if (val instanceof EventTriggerDesc etd) {
				var cet = DescBytecodeCompiler.compileTrigger(etd.create());
				Objects.requireNonNull(cet, "CompiledEventTrigger was null for " + etd);
				compiledCount++;
			}
		}
		return compiledCount;
	}

	private static int runSmokeFuzzGames(
			Map<String, CardDesc> draftCards,
			CardCatalogue overlayCatalogue,
			int smokeGames
	) {
		String heroClass = HeroClass.BROWN;
		for (var desc : draftCards.values()) {
			if (desc.getHeroClass() != null
					&& !desc.getHeroClass().equals(HeroClass.ANY)
					&& !desc.getHeroClass().equals("TEST")
					&& overlayCatalogue.getHeroCard(desc.getHeroClass()) != null) {
				heroClass = desc.getHeroClass();
				break;
			}
		}

		var deckIds = new ArrayList<String>();
		var playableDraftIds = new ArrayList<String>();
		for (var desc : draftCards.values()) {
			if (desc.getType() == CardType.MINION || desc.getType() == CardType.SPELL || desc.getType() == CardType.WEAPON) {
				playableDraftIds.add(desc.getId());
				for (int copy = 0; copy < 4 && deckIds.size() < 20; copy++) {
					deckIds.add(desc.getId());
				}
			}
		}

		var baseFmt = overlayCatalogue.spellsource() != null ? overlayCatalogue.spellsource() : overlayCatalogue.all();
		var neutrals = overlayCatalogue.queryNeutrals(baseFmt);
		int fillerIdx = 0;
		while (deckIds.size() < 30 && !neutrals.isEmpty()) {
			deckIds.add(neutrals.get(fillerIdx % neutrals.size()).getCardId());
			fillerIdx++;
		}

		var oppIds = new ArrayList<String>(30);
		for (int i = 0; i < 30 && !neutrals.isEmpty(); i++) {
			oppIds.add(neutrals.get(i % neutrals.size()).getCardId());
		}

		var format = new DeckFormat()
				.withName(baseFmt.getName())
				.withCardSets(overlayCatalogue.all().getSets())
				.setRuleCards(baseFmt.getRuleCards())
				.setSecondPlayerBonusCards(baseFmt.getSecondPlayerBonusCards());

		// Clear any stale interrupt flag before running smoke games
		Thread.interrupted();
		int completed = 0;
		for (int g = 0; g < smokeGames; g++) {
			if (Thread.currentThread().isInterrupted()) {
				throw new RuntimeException("Smoke fuzz games exceeded timeout after " + completed + "/" + smokeGames + " games");
			}
			var d0 = new GameDeck(overlayCatalogue, heroClass, deckIds);
			d0.setFormat(format);
			var d1 = new GameDeck(overlayCatalogue, HeroClass.RED, oppIds);
			d1.setFormat(format);

			var ctx = new GameContext(overlayCatalogue, format);
			ctx.setPlayer(0, new Player(d0, "SmokeP0", overlayCatalogue));
			ctx.setPlayer(1, new Player(d1, "SmokeP1", overlayCatalogue));
			var logic = new GameLogic(new IdFactoryImpl(), 1000L + g);
			logic.setContext(ctx);
			ctx.setLogic(logic);

			// Keep throwsExceptions=false on AI lookahead so normal search depth/budget cutoffs
			// (e.g., Discover/Choose One intermediate nodes) fall back cleanly instead of throwing
			// RuntimeException("interrupted"), while real card/spell runtime exceptions during
			// ctx.takeActionInTurn() still propagate and fail validation.
			var ai0 = new GameStateValueBehaviour();
			ai0.setParallel(false).setMaxDepth(2).setTimeout(150L).setThrowsExceptions(false);
			var ai1 = new GameStateValueBehaviour();
			ai1.setParallel(false).setMaxDepth(2).setTimeout(150L).setThrowsExceptions(false);
			ctx.setBehaviour(0, ai0);
			ctx.setBehaviour(1, ai1);

			ctx.init();
			// Inject one copy of first draft card into hand with sufficient mana on Game 0 so its play path is exercised
			if (g == 0 && !playableDraftIds.isEmpty()) {
				var injected = overlayCatalogue.getCardById(playableDraftIds.get(0));
				ctx.getLogic().receiveCard(0, injected);
			}
			int turnsCap = 0;
			while (!ctx.updateAndGetGameOver() && turnsCap < 12) {
				ctx.startTurn(ctx.getActivePlayerId());
				while (ctx.takeActionInTurn()) {
					// AI chooses actions
				}
				turnsCap++;
			}
			completed++;
		}
		return completed;
	}

	// ─── 2. run_junit_or_groovy_tests ──────────────────────────────────────────

	private JsonObject handleRunJunitOrGroovyTests(JsonObject request) throws Exception {
		var scriptedPlugins = extractScriptedPluginsFromRequest(request.getValue("scriptModules"));
		var overlayCatalogue = buildOverlayCatalogueFromRequest(request.getValue("cards"), null, scriptedPlugins);
		var scriptRegistry = buildScriptRegistryFromRequest(request.getValue("scriptModules"));
		long timeoutMs = request.getLong("timeoutMs", 5000L);
		var testSpecs = extractTestSpecs(request);
		return executeTestSuite(testSpecs, overlayCatalogue, scriptRegistry, null, timeoutMs);
	}

	private record TestSpec(String name, String language, String source) {
	}

	private List<TestSpec> extractTestSpecs(JsonObject request) {
		var list = new ArrayList<TestSpec>();
		var testsArr = request.getJsonArray("tests");
		if (testsArr != null) {
			for (int i = 0; i < testsArr.size(); i++) {
				var t = testsArr.getJsonObject(i);
				list.add(new TestSpec(
						t.getString("name", "SandboxTest_" + i),
						t.getString("language", "java").toLowerCase(Locale.ROOT),
						t.getString("source", "")
				));
			}
		} else if (request.getString("source") != null) {
			list.add(new TestSpec(
					request.getString("className", request.getString("name", "SandboxTest")),
					request.getString("language", "java").toLowerCase(Locale.ROOT),
					request.getString("source")
			));
		}
		return list;
	}

	private JsonObject executeTestSuite(
			List<TestSpec> testSpecs,
			CardCatalogue overlayCatalogue,
			@Nullable CardScriptRegistry scriptRegistry,
			@Nullable ClassLoader customParentLoader,
			long timeoutMs
	) throws Exception {
		var testResults = new JsonArray();
		var allTranscripts = new JsonArray();
		boolean allPassed = !testSpecs.isEmpty();

		for (var spec : testSpecs) {
			boolean isGroovy = "groovy".equalsIgnoreCase(spec.language());
			SandboxDynamicCompiler.CompilationOutcome compiled = isGroovy
					? SandboxDynamicCompiler.compileGroovy(spec.name(), spec.source(), true, customParentLoader)
					: SandboxDynamicCompiler.compileJava(spec.name(), spec.source(), true, customParentLoader);

			if (!compiled.success() || compiled.primaryClass() == null) {
				allPassed = false;
				testResults.add(new JsonObject()
						.put("name", spec.name())
						.put("language", spec.language())
						.put("status", "COMPILATION_ERROR")
						.put("passed", false)
						.put("diagnostics", new JsonArray(compiled.diagnostics())));
				if (compiled.classLoader() != null) {
					compiled.classLoader().close();
				}
				continue;
			}

			try (var isolatedLoader = compiled.classLoader()) {
				Class<?> testClass = compiled.primaryClass();
				var capturedOut = new ByteArrayOutputStream();

				List<JsonObject> methodOutcomes = SandboxExecutionScope.callWithCatalogueAndScripts(
						overlayCatalogue,
						scriptRegistry,
						() -> {
							ClassLoader prevCtxLoader = Thread.currentThread().getContextClassLoader();
							Thread.currentThread().setContextClassLoader(isolatedLoader);
							try {
								if (compiled.isGroovyScript() && !hasJUnitTestMethods(testClass)) {
									return List.of(runGroovyScriptTest(spec.name(), testClass, timeoutMs, capturedOut));
								}
								return runJUnitPlatformClass(spec.name(), testClass, timeoutMs, capturedOut);
							} finally {
								Thread.currentThread().setContextClassLoader(prevCtxLoader);
							}
						});

				String stdoutStr = capturedOut.toString(StandardCharsets.UTF_8);
				for (var outcome : methodOutcomes) {
					if (!outcome.getBoolean("passed", false)) {
						allPassed = false;
					}
					if (!stdoutStr.isEmpty()) {
						outcome.put("stdout", stdoutStr);
					}
					var transcripts = outcome.getJsonArray("transcripts");
					if (transcripts != null) {
						for (int i = 0; i < transcripts.size(); i++) {
							allTranscripts.add(transcripts.getValue(i));
						}
					}
					testResults.add(outcome);
				}
			}
		}

		return new JsonObject()
				.put("ok", allPassed)
				.put("tests", testResults)
				.put("transcripts", allTranscripts);
	}

	private static boolean hasJUnitTestMethods(Class<?> cls) {
		for (Method m : cls.getDeclaredMethods()) {
			if (m.isAnnotationPresent(Test.class)) {
				return true;
			}
		}
		return false;
	}

	private static JsonObject runGroovyScriptTest(
			String name,
			Class<?> scriptClass,
			long timeoutMs,
			ByteArrayOutputStream capturedOut
	) {
		long t0 = System.nanoTime();
		var activeScope = SandboxExecutionScope.currentScope();
		var activeLoader = Thread.currentThread().getContextClassLoader();
		try {
			withCapturedStdout(capturedOut, () -> {
				TestBase.assertTimeoutPreemptively(Duration.ofMillis(Math.max(500L, timeoutMs)), () ->
						SandboxExecutionScope.callWithExistingScope(activeScope, () -> {
							ClassLoader prev = Thread.currentThread().getContextClassLoader();
							Thread.currentThread().setContextClassLoader(activeLoader);
							try {
								Script script = (Script) scriptClass.getDeclaredConstructor().newInstance();
								script.run();
								return null;
							} finally {
								Thread.currentThread().setContextClassLoader(prev);
							}
						}), "Groovy test script timed out");
				return null;
			});
			var transcripts = SandboxExecutionScope.drainCurrentTranscripts();
			return new JsonObject()
					.put("name", name)
					.put("method", "run")
					.put("language", "groovy")
					.put("status", "PASSED")
					.put("passed", true)
					.put("durationMs", (System.nanoTime() - t0) / 1_000_000L)
					.put("transcripts", toJsonTranscripts(transcripts));
		} catch (Throwable err) {
			var root = unwrapGroovyThrowable(err);
			var transcripts = SandboxExecutionScope.drainCurrentTranscripts();
			return new JsonObject()
					.put("name", name)
					.put("method", "run")
					.put("language", "groovy")
					.put("status", "FAILED")
					.put("passed", false)
					.put("durationMs", (System.nanoTime() - t0) / 1_000_000L)
					.put("errorMessage", root.getMessage() != null ? root.getMessage() : root.toString())
					.put("stackTrace", filterStackTrace(root))
					.put("transcripts", toJsonTranscripts(transcripts));
		}
	}

	private static List<JsonObject> runJUnitPlatformClass(
			String suiteName,
			Class<?> testClass,
			long timeoutMs,
			ByteArrayOutputStream capturedOut
	) throws Exception {
		var results = new ArrayList<JsonObject>();
		Launcher launcher = LauncherFactory.create();
		LauncherDiscoveryRequest discoveryRequest = LauncherDiscoveryRequestBuilder.request()
				.selectors(DiscoverySelectors.selectClass(testClass))
				.configurationParameter("junit.jupiter.execution.timeout.default", timeoutMs + " ms")
				.build();

		var listener = new TestExecutionListener() {
			private final Map<TestIdentifier, Long> startTimes = new ConcurrentHashMap<>();

			@Override
			public void executionStarted(TestIdentifier testIdentifier) {
				if (testIdentifier.isTest()) {
					SandboxExecutionScope.drainCurrentTranscripts();
					startTimes.put(testIdentifier, System.nanoTime());
				}
			}

			@Override
			public void executionFinished(TestIdentifier testIdentifier, TestExecutionResult executionResult) {
				if (!testIdentifier.isTest()) {
					return;
				}
				long started = startTimes.getOrDefault(testIdentifier, System.nanoTime());
				long durationMs = (System.nanoTime() - started) / 1_000_000L;
				var transcripts = SandboxExecutionScope.drainCurrentTranscripts();
				boolean passed = executionResult.getStatus() == TestExecutionResult.Status.SUCCESSFUL;

				var item = new JsonObject()
						.put("name", suiteName)
						.put("method", testIdentifier.getDisplayName())
						.put("status", passed ? "PASSED" : "FAILED")
						.put("passed", passed)
						.put("durationMs", durationMs)
						.put("transcripts", toJsonTranscripts(transcripts));

				executionResult.getThrowable().ifPresent(err -> {
					var root = unwrapGroovyThrowable(err);
					item.put("errorMessage", root.getMessage() != null ? root.getMessage() : root.toString());
					item.put("stackTrace", filterStackTrace(root));
				});
				results.add(item);
			}
		};

		var activeScope = SandboxExecutionScope.currentScope();
		var activeLoader = Thread.currentThread().getContextClassLoader();
		withCapturedStdout(capturedOut, () -> {
			TestBase.assertTimeoutPreemptively(Duration.ofMillis(Math.max(1000L, timeoutMs * 2)), () ->
					SandboxExecutionScope.callWithExistingScope(activeScope, () -> {
						ClassLoader prev = Thread.currentThread().getContextClassLoader();
						Thread.currentThread().setContextClassLoader(activeLoader);
						try {
							launcher.execute(discoveryRequest, listener);
							return null;
						} finally {
							Thread.currentThread().setContextClassLoader(prev);
						}
					}), "JUnit test suite timed out");
			return null;
		});

		return results;
	}

	// ─── 3. compile_custom_spell_experiment ────────────────────────────────────

	private JsonObject handleCompileCustomSpellExperiment(JsonObject request) throws Exception {
		String language = request.getString("language", "java").toLowerCase(Locale.ROOT);
		String spellClassName = request.getString("spellClassName");
		String spellSource = request.getString("spellSource", "");
		long timeoutMs = request.getLong("timeoutMs", 5000L);

		if (spellSource.isBlank()) {
			return new JsonObject().put("ok", false).put("error", "spellSource is required");
		}

		boolean isGroovySpell = "groovy".equalsIgnoreCase(language);
		String testLanguage = request.getString("testLanguage", language).toLowerCase(Locale.ROOT);
		String testSource = request.getString("testSource");

		// If both custom Spell and test are Java, compile them together in one in-memory javac pass
		// so javac resolves direct type references to the custom Spell class too!
		if (!isGroovySpell && testSource != null && !testSource.isBlank() && "java".equalsIgnoreCase(testLanguage)) {
			var units = List.of(
					new SandboxDynamicCompiler.SourceUnit(spellClassName, spellSource, false),
					new SandboxDynamicCompiler.SourceUnit(request.getString("testName", "CustomSpellTest"), testSource, true)
			);
			var compiled = SandboxDynamicCompiler.compileJavaUnits(units, null);
			if (!compiled.success() || compiled.classLoader() == null || compiled.primaryClass() == null) {
				if (compiled.classLoader() != null) {
					compiled.classLoader().close();
				}
				return new JsonObject()
						.put("ok", false)
						.put("status", "COMPILATION_ERROR")
						.put("diagnostics", new JsonArray(compiled.diagnostics()));
			}
			try (var isolatedLoader = compiled.classLoader()) {
				String resolvedSpellBinaryName = SandboxDynamicCompiler.inferBinaryClassName(spellClassName, spellSource);
				Class<?> spellCls = isolatedLoader.loadClass(resolvedSpellBinaryName);
				if (!Spell.class.isAssignableFrom(spellCls)) {
					return new JsonObject().put("ok", false)
							.put("error", resolvedSpellBinaryName + " must extend net.demilich.metastone.game.spells.Spell");
				}

				var overlayCatalogue = buildOverlayCatalogueFromRequest(request.getValue("cards"), isolatedLoader);
				var capturedOut = new ByteArrayOutputStream();
				Class<?> testClass = compiled.primaryClass();
				var outcomes = SandboxExecutionScope.callWithCatalogue(overlayCatalogue, () -> {
					ClassLoader prev = Thread.currentThread().getContextClassLoader();
					Thread.currentThread().setContextClassLoader(isolatedLoader);
					try {
						return runJUnitPlatformClass("CustomSpellTest", testClass, timeoutMs, capturedOut);
					} finally {
						Thread.currentThread().setContextClassLoader(prev);
					}
				});

				boolean passed = !outcomes.isEmpty() && outcomes.stream().allMatch(o -> o.getBoolean("passed", false));
				return new JsonObject()
						.put("ok", passed)
						.put("spellClassName", spellCls.getName())
						.put("suggestedRepoPath", "spellsource-game/src/main/java/" + spellCls.getName().replace('.', '/') + ".java")
						.put("tests", new JsonArray(outcomes));
			}
		}

		// Otherwise compile custom Spell class first (Java or Groovy), then run optional Groovy test or smoke runGym
		SandboxDynamicCompiler.CompilationOutcome spellCompiled = isGroovySpell
				? SandboxDynamicCompiler.compileGroovy(spellClassName, spellSource, false, null)
				: SandboxDynamicCompiler.compileJava(spellClassName, spellSource, false, null);

		if (!spellCompiled.success() || spellCompiled.primaryClass() == null || spellCompiled.classLoader() == null) {
			if (spellCompiled.classLoader() != null) {
				spellCompiled.classLoader().close();
			}
			return new JsonObject()
					.put("ok", false)
					.put("status", "COMPILATION_ERROR")
					.put("diagnostics", new JsonArray(spellCompiled.diagnostics()));
		}

		try (var spellLoader = spellCompiled.classLoader()) {
			Class<?> spellCls = spellCompiled.primaryClass();
			if (!Spell.class.isAssignableFrom(spellCls)) {
				return new JsonObject()
						.put("ok", false)
						.put("error", spellCls.getName() + " must extend net.demilich.metastone.game.spells.Spell");
			}

			var overlayCatalogue = buildOverlayCatalogueFromRequest(request.getValue("cards"), spellLoader);

			if (testSource != null && !testSource.isBlank()) {
				var scriptRegistry = buildScriptRegistryFromRequest(request.getValue("scriptModules"));
				var suiteRes = executeTestSuite(
						List.of(new TestSpec("CustomSpellTest", testLanguage, testSource)),
						overlayCatalogue,
						scriptRegistry,
						spellLoader,
						timeoutMs
				);
				suiteRes.put("spellClassName", spellCls.getName());
				suiteRes.put("suggestedRepoPath", "spellsource-game/src/main/java/" + spellCls.getName().replace('.', '/') + ".java");
				return suiteRes;
			}

			// Default smoke execution via SandboxTestBase.runGym if no explicit testSource was passed
			var rawEntries = extractRawCardJsonEntries(request.getValue("cards"));
			var transcripts = SandboxExecutionScope.callWithCatalogue(overlayCatalogue, () -> {
				ClassLoader prev = Thread.currentThread().getContextClassLoader();
				Thread.currentThread().setContextClassLoader(spellLoader);
				try {
					var runner = new SandboxTestBase();
					runner.runGym((ctx, player, opponent) -> {
						for (var cardKey : rawEntries.keySet()) {
							Card card = ctx.getCardCatalogue().getCardById(cardKey);
							player.setMaxMana(10);
							player.setMana(10);
							ctx.getLogic().receiveCard(player.getId(), card);
							if (card.getCardType() == CardType.SPELL
									&& (card.getTargetSelection() == null || card.getTargetSelection() == TargetSelection.NONE)) {
								ctx.performAction(player.getId(), card.play());
							}
						}
					});
					return SandboxExecutionScope.drainCurrentTranscripts();
				} finally {
					Thread.currentThread().setContextClassLoader(prev);
				}
			});

			return new JsonObject()
					.put("ok", true)
					.put("spellClassName", spellCls.getName())
					.put("suggestedRepoPath", "spellsource-game/src/main/java/" + spellCls.getName().replace('.', '/') + ".java")
					.put("transcripts", toJsonTranscripts(transcripts));
		}
	}

	// ─── Utility Helpers ───────────────────────────────────────────────────────

	private static CardCatalogue buildOverlayCatalogueFromRequest(
			@Nullable Object rawCardsValue,
			@Nullable ClassLoader contextClassLoader
	) {
		return buildOverlayCatalogueFromRequest(rawCardsValue, contextClassLoader, List.of());
	}

	private static CardCatalogue buildOverlayCatalogueFromRequest(
			@Nullable Object rawCardsValue,
			@Nullable ClassLoader contextClassLoader,
			@NotNull List<ScriptedGameLogicPlugin> scriptedPlugins
	) {
		var rawEntries = extractRawCardJsonEntries(rawCardsValue);
		if (rawEntries.isEmpty() && scriptedPlugins.isEmpty()) {
			return ClasspathCardCatalogue.INSTANCE;
		}
		ClassLoader prev = Thread.currentThread().getContextClassLoader();
		if (contextClassLoader != null) {
			Thread.currentThread().setContextClassLoader(contextClassLoader);
		}
		try {
			var draftList = new ListCardCatalogue();
			if (!rawEntries.isEmpty()) {
				var descs = new ArrayList<CardDesc>(rawEntries.size());
				for (var entry : rawEntries.entrySet()) {
					var desc = Json.decodeValue(entry.getValue(), CardDesc.class);
					if (desc.getId() == null || desc.getId().isBlank()) {
						desc.setId(entry.getKey());
					}
					if (desc.getSet() == null || desc.getSet().isBlank()) {
						desc.setSet("CUSTOM");
					}
					if (desc.getHeroClass() == null && (desc.getHeroClasses() == null || desc.getHeroClasses().length == 0)) {
						desc.setHeroClass(HeroClass.ANY);
					}
					descs.add(desc);
				}
				draftList.loadCards(descs);
			}
			for (var plugin : scriptedPlugins) {
				draftList.addGameLogicPlugin(plugin);
			}
			return new ConcatenatedCardCatalogues(List.of(draftList, ClasspathCardCatalogue.INSTANCE));
		} finally {
			if (contextClassLoader != null) {
				Thread.currentThread().setContextClassLoader(prev);
			}
		}
	}

	@SuppressWarnings("unchecked")
	private static Map<String, String> extractRawCardJsonEntries(@Nullable Object rawCards) {
		var out = new LinkedHashMap<String, String>();
		if (rawCards == null) {
			return out;
		}
		if (rawCards instanceof JsonArray arr) {
			for (int i = 0; i < arr.size(); i++) {
				var val = arr.getValue(i);
				if (val instanceof JsonObject jo) {
					var inner = jo.containsKey("cardDesc") && jo.getValue("cardDesc") instanceof JsonObject
							? jo.getJsonObject("cardDesc")
							: jo;
					String key = inner.getString("id", "draft_card_" + i);
					out.put(key, inner.encode());
				} else if (val instanceof String s) {
					String key = "draft_card_" + i;
					try {
						var parsed = new JsonObject(s);
						key = parsed.getString("id", key);
					} catch (Exception ignored) {
					}
					out.put(key, s);
				}
			}
		} else if (rawCards instanceof JsonObject obj) {
			for (var key : obj.fieldNames()) {
				var val = obj.getValue(key);
				if (val instanceof JsonObject entryObj) {
					var inner = entryObj.containsKey("cardDesc") && entryObj.getValue("cardDesc") instanceof JsonObject
							? entryObj.getJsonObject("cardDesc").copy()
							: entryObj.copy();
					if (!inner.containsKey("id")) {
						inner.put("id", key);
					}
					out.put(key, inner.encode());
				} else if (val instanceof String s) {
					out.put(key, s);
				}
			}
		} else if (rawCards instanceof Map<?, ?> map) {
			return extractRawCardJsonEntries(new JsonObject((Map<String, Object>) map));
		} else if (rawCards instanceof List<?> list) {
			return extractRawCardJsonEntries(new JsonArray(list));
		}
		return out;
	}

	private static <T> T withCapturedStdout(ByteArrayOutputStream buffer, java.util.concurrent.Callable<T> task) throws Exception {
		synchronized (STDOUT_CAPTURE_LOCK) {
			PrintStream previousOut = System.out;
			var captureStream = new PrintStream(buffer, true, StandardCharsets.UTF_8);
			System.setOut(captureStream);
			try {
				return task.call();
			} finally {
				captureStream.flush();
				System.setOut(previousOut);
			}
		}
	}

	private static Throwable unwrapGroovyThrowable(Throwable t) {
		Throwable cur = t;
		while (cur.getCause() != null && (cur instanceof java.lang.reflect.InvocationTargetException
				|| cur.getClass().getName().startsWith("org.codehaus.groovy.runtime.InvokerInvocationException"))) {
			cur = cur.getCause();
		}
		return cur;
	}

	private static JsonArray filterStackTrace(Throwable t) {
		var arr = new JsonArray();
		for (var frame : t.getStackTrace()) {
			String cn = frame.getClassName();
			if (cn.startsWith("org.junit.") || cn.startsWith("jdk.internal.") || cn.startsWith("java.lang.reflect.")
					|| cn.startsWith("org.codehaus.groovy.runtime.callsite.")) {
				continue;
			}
			arr.add(frame.toString());
			if (arr.size() >= 15) {
				break;
			}
		}
		return arr;
	}

	private static JsonArray toJsonTranscripts(List<List<String>> transcripts) {
		var outer = new JsonArray();
		for (var t : transcripts) {
			outer.add(new JsonArray(t));
		}
		return outer;
	}

	private static List<JsonObject> extractScriptModuleEnvelopes(@Nullable Object rawScripts) {
		if (rawScripts == null) {
			return List.of();
		}
		List<JsonObject> items = new ArrayList<>();
		if (rawScripts instanceof JsonArray arr) {
			for (int i = 0; i < arr.size(); i++) {
				Object v = arr.getValue(i);
				if (v instanceof JsonObject obj) {
					items.add(obj);
				} else if (v instanceof Map<?, ?> map) {
					@SuppressWarnings("unchecked")
					var typed = (Map<String, Object>) map;
					items.add(new JsonObject(typed));
				}
			}
		} else if (rawScripts instanceof JsonObject obj) {
			for (String key : obj.fieldNames()) {
				Object v = obj.getValue(key);
				if (v instanceof JsonObject entry) {
					if (!entry.containsKey("moduleId")) {
						entry = entry.copy().put("moduleId", key);
					}
					items.add(entry);
				}
			}
		}
		return items;
	}

	private static List<ScriptedGameLogicPlugin> extractScriptedPluginsFromRequest(@Nullable Object rawScripts) {
		var items = extractScriptModuleEnvelopes(rawScripts);
		if (items.isEmpty()) {
			return List.of();
		}
		var plugins = new ArrayList<ScriptedGameLogicPlugin>();
		for (JsonObject entry : items) {
			String moduleId = entry.getString("moduleId", "");
			if (moduleId.isBlank()) {
				continue;
			}
			ScriptedGameLogicPlugin plugin = ScriptedGameLogicPlugin.fromEnvelope(moduleId, entry);
			if (plugin != null) {
				plugins.add(plugin);
			}
		}
		return plugins;
	}

	private static @Nullable CardScriptRegistry buildScriptRegistryFromRequest(@Nullable Object rawScripts) {
		List<JsonObject> items = extractScriptModuleEnvelopes(rawScripts);
		if (items.isEmpty()) {
			return null;
		}

		CardScriptRegistry registry = CardScriptRegistry.createWithStandardBackends();
		for (JsonObject entry : items) {
			String moduleId = entry.getString("moduleId", "");
			if (moduleId.isBlank()) {
				continue;
			}
			String base64Payload = entry.getString("base64Payload");
			String artifactKindRaw = entry.getString("artifactKind");
			if (base64Payload != null && !base64Payload.isBlank() && artifactKindRaw != null && !artifactKindRaw.isBlank()) {
				registry.registerArtifact(CompiledScriptArtifact.fromEnvelope(moduleId, entry));
			} else if (entry.getString("source") != null && !entry.getString("source").isBlank()) {
				var lang = AuthoringScriptCompiler.AuthoringLanguage.fromString(entry.getString("language", "groovy"));
				var compiled = AuthoringScriptCompiler.compile(
						new AuthoringScriptCompiler.ScriptCompilationRequest(moduleId, lang, entry.getString("source")));
				if (!compiled.success() || compiled.artifact() == null) {
					throw new IllegalArgumentException(
							"Failed to compile scriptModule '" + moduleId + "': " + String.join("; ", compiled.diagnostics()));
				}
				registry.registerArtifact(compiled.artifact());
			}
		}
		return registry;
	}

	private JsonObject handleCompileAndVerifyCardScript(JsonObject request) {
		String moduleId = request.getString("moduleId", "custom.module");
		String languageRaw = request.getString("language", "groovy");
		String sourceCode = request.getString("source", "");
		AuthoringScriptCompiler.AuthoringLanguage lang = AuthoringScriptCompiler.AuthoringLanguage.fromString(languageRaw);

		AuthoringScriptCompiler.ScriptCompilationResult result = AuthoringScriptCompiler.compile(
				new AuthoringScriptCompiler.ScriptCompilationRequest(moduleId, lang, sourceCode));

		var out = new JsonObject()
				.put("ok", result.success())
				.put("moduleId", moduleId)
				.put("language", lang.name().toLowerCase(Locale.ROOT))
				.put("compileTimeMicros", result.compileTimeMicros())
				.put("diagnostics", new JsonArray(result.diagnostics()));

		if (result.success() && result.artifact() != null) {
			var artifact = result.artifact();
			var auxJson = new JsonObject();
			for (var e : artifact.auxiliaryClasses().entrySet()) {
				auxJson.put(e.getKey(), Base64.getEncoder().encodeToString(e.getValue()));
			}
			var loadedModule = CardScriptRegistry.createWithStandardBackends().registerArtifact(artifact);
			var exportedEntryPoints = new ArrayList<>(loadedModule.entryPointNames());
			Collections.sort(exportedEntryPoints);
			var detectedLifecycleHooks = exportedEntryPoints.stream()
					.filter(ep -> ScriptedGameLogicPlugin.Hook.fromHookName(ep) != null)
					.toList();
			out.put("artifactKind", artifact.kind().name())
					.put("primaryClassName", artifact.primaryClassName())
					.put("sha256", artifact.sha256())
					.put("payloadBytesLength", artifact.primaryBytes().length)
					.put("base64Payload", Base64.getEncoder().encodeToString(artifact.primaryBytes()))
					.put("auxiliaryClassesBase64", auxJson)
					.put("exportedEntryPoints", new JsonArray(exportedEntryPoints))
					.put("lifecycleHooks", new JsonArray(detectedLifecycleHooks));
		}
		return out;
	}

	private static String sanitizeFileName(String name) {
		return name.replaceAll("[^a-zA-Z0-9._-]", "_");
	}

	private static void deleteDirectoryQuietly(Path dir) {
		if (dir == null || !Files.exists(dir)) {
			return;
		}
		try (var stream = Files.walk(dir)) {
			stream.sorted(Comparator.reverseOrder()).forEach(p -> {
				try {
					Files.deleteIfExists(p);
				} catch (IOException ignored) {
				}
			});
		} catch (IOException ignored) {
		}
	}
}
