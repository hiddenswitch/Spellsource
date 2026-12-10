package net.demilich.metastone.game.scripting;

import java.util.EnumMap;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.LongAdder;

/**
 * Runtime-agnostic registry resolving logical script URIs ({@code "moduleId/entryPoint"}) to
 * verified, content-addressed {@link CompiledCardModule} instances across both Path 1
 * ({@code VERIFIED_JVM_BYTECODE}) and Path 2 ({@code WASM_BINARY} Chicory AOT).
 */
public final class CardScriptRegistry {
	private static final CardScriptRegistry GLOBAL = createWithStandardBackends();
	private static final ThreadLocal<CardScriptRegistry> THREAD_OVERRIDE = new ThreadLocal<>();

	private final Map<CompiledScriptArtifact.ArtifactKind, CardScriptBackend> backends =
			new EnumMap<>(CompiledScriptArtifact.ArtifactKind.class);
	private final ConcurrentHashMap<String, CompiledCardModule> modulesBySha256 = new ConcurrentHashMap<>();
	private final ConcurrentHashMap<String, CompiledCardModule> modulesById = new ConcurrentHashMap<>();
	private final ConcurrentHashMap<String, java.util.function.Supplier<CompiledScriptArtifact>> storedArtifacts = new ConcurrentHashMap<>();
	private final Map<String, Map<String, String>> moduleAliases = new ConcurrentHashMap<>();
	private final ConcurrentHashMap<String, LongAdder> callCountersByModule = new ConcurrentHashMap<>();

	public CardScriptRegistry() {
	}

	public static CardScriptRegistry createWithStandardBackends() {
		CardScriptRegistry registry = new CardScriptRegistry();
		registry.registerBackend(new JvmBytecodeScriptBackend());
		registry.registerBackend(new WasmChicoryScriptBackend());
		return registry;
	}

	public static CardScriptRegistry global() {
		return GLOBAL;
	}

	public static CardScriptRegistry active() {
		CardScriptRegistry override = THREAD_OVERRIDE.get();
		return override != null ? override : GLOBAL;
	}

	public static void setThreadOverride(CardScriptRegistry registry) {
		if (registry == null) {
			THREAD_OVERRIDE.remove();
		} else {
			THREAD_OVERRIDE.set(registry);
		}
	}

	public void registerBackend(CardScriptBackend backend) {
		Objects.requireNonNull(backend, "backend");
		backends.put(backend.supportedKind(), backend);
	}

	public CompiledCardModule registerArtifact(CompiledScriptArtifact artifact) {
		Objects.requireNonNull(artifact, "artifact");
		CardScriptBackend backend = backends.get(artifact.kind());
		if (backend == null) {
			throw new IllegalStateException("No CardScriptBackend registered for " + artifact.kind());
		}
		CompiledCardModule compiled = modulesBySha256.computeIfAbsent(artifact.sha256(), _sha -> backend.loadModule(artifact));
		modulesById.put(artifact.moduleId(), compiled);
		callCountersByModule.computeIfAbsent(artifact.moduleId(), _k -> new LongAdder());
		return compiled;
	}

	/** Install a pinned binding. Verify and link its code only if a match uses it. */
	public void bindStoredArtifact(String id, java.util.function.Supplier<CompiledScriptArtifact> artifact) {
		if (storedArtifacts.putIfAbsent(id, artifact) != null) {
			throw new IllegalArgumentException("Duplicate published module " + id);
		}
		callCountersByModule.putIfAbsent(id, new LongAdder());
	}

	/** Resolve a callback in the namespace of the module that installed it. */
	public void bindModuleAliases(String id, Map<String, String> aliases) {
		moduleAliases.put(id, Map.copyOf(aliases));
	}

	public String resolveCallback(String owner, String uri) {
		int slash = uri.lastIndexOf('/');
		if (slash < 0) return owner + "/" + uri;
		String logicalId = uri.substring(0, slash);
		return moduleAliases.getOrDefault(owner, Map.of()).getOrDefault(logicalId, logicalId) + uri.substring(slash);
	}

	public CompiledCardModule requireModule(String moduleId) {
		CompiledCardModule module = modulesById.computeIfAbsent(moduleId, id -> {
			var stored = storedArtifacts.get(id);
			if (stored == null) return null;
			var artifact = stored.get();
			return backends.get(artifact.kind()).loadModule(artifact);
		});
		if (module == null) {
			throw new IllegalStateException("Unregistered card script module: " + moduleId);
		}
		return module;
	}

	public void recordInvocation(String moduleId) {
		LongAdder adder = callCountersByModule.get(moduleId);
		if (adder != null) {
			adder.increment();
		}
	}

	public long resetAndReadInvocations(String moduleId) {
		LongAdder adder = callCountersByModule.get(moduleId);
		return adder == null ? 0L : adder.sumThenReset();
	}

	public record ParsedScriptUri(String moduleId, String entryPoint) {
		public static ParsedScriptUri parse(String scriptUri) {
			if (scriptUri == null || scriptUri.isBlank()) {
				throw new IllegalArgumentException("Script URI must not be blank");
			}
			int slash = scriptUri.lastIndexOf('/');
			if (slash <= 0 || slash == scriptUri.length() - 1) {
				throw new IllegalArgumentException(
						"Expected script URI of form 'moduleId/entryPoint', got: " + scriptUri);
			}
			return new ParsedScriptUri(scriptUri.substring(0, slash), scriptUri.substring(slash + 1));
		}
	}
}
