package net.demilich.metastone.game.scripting;

import java.lang.invoke.MethodHandle;
import java.lang.invoke.MethodHandles;
import java.lang.invoke.MethodType;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.security.SecureClassLoader;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/**
 * Path 1 {@link CardScriptBackend}: verifies and Soroban-instruments JVM {@code .class} artifacts
 * (from Java 25 or {@code @CompileStatic @POJO} Groovy 4) via {@link JvmClassfileSandboxVerifier}
 * before loading them in a strict allowlist-filtering {@link ClassLoader} and binding zero-overhead
 * {@link MethodHandle} entry points.
 */
public final class JvmBytecodeScriptBackend implements CardScriptBackend {
	private static final Set<String> ALLOWED_PARENT_CLASSES = Set.of(
			"java.lang.Object",
			"java.lang.String",
			"java.lang.CharSequence",
			"java.lang.Math",
			"java.lang.Integer",
			"java.lang.Long",
			"java.lang.Boolean",
			"java.lang.Number",
			"java.lang.Comparable",
			"java.lang.Throwable",
			"java.lang.Error",
			"java.lang.Exception",
			"java.lang.RuntimeException",
			"java.lang.NegativeArraySizeException",
			"java.lang.IndexOutOfBoundsException",
			"java.lang.ArrayIndexOutOfBoundsException",
			"java.lang.ArithmeticException",
			"java.lang.NullPointerException",
			"java.lang.IllegalArgumentException",
			"java.lang.IllegalStateException",
			"java.lang.invoke.StringConcatFactory",
			"java.lang.invoke.MethodHandles",
			"java.lang.invoke.MethodHandles$Lookup",
			"java.lang.invoke.MethodType",
			"java.lang.invoke.CallSite",
			"java.util.Objects",
			"java.util.Arrays",
			SpellHost.class.getName(),
			SpellBudget.class.getName(),
			SpellTrapError.class.getName()
	);

	@Override
	public CompiledScriptArtifact.ArtifactKind supportedKind() {
		return CompiledScriptArtifact.ArtifactKind.VERIFIED_JVM_BYTECODE;
	}

	@Override
	public CompiledCardModule loadModule(CompiledScriptArtifact artifact) {
		if (artifact.kind() != CompiledScriptArtifact.ArtifactKind.VERIFIED_JVM_BYTECODE) {
			throw new IllegalArgumentException("Expected VERIFIED_JVM_BYTECODE artifact, got " + artifact.kind());
		}
		String primaryBinaryName = artifact.primaryClassName();
		if (primaryBinaryName == null || primaryBinaryName.isBlank()) {
			throw new SpellTrapError(SpellTrapError.Kind.SECURITY_VIOLATION, "Missing primaryClassName on JVM bytecode artifact");
		}

		Set<String> allowedInternalNames = new HashSet<>();
		allowedInternalNames.add(primaryBinaryName.replace('.', '/'));
		for (String auxName : artifact.auxiliaryClasses().keySet()) {
			allowedInternalNames.add(auxName.replace('.', '/'));
		}

		// Always verify & instrument at load time (never trust pre-uploaded .class bytes!)
		Map<String, byte[]> instrumentedClasses = new HashMap<>();
		instrumentedClasses.put(
				primaryBinaryName,
				JvmClassfileSandboxVerifier.verifyAndInstrument(artifact.primaryBytes(), allowedInternalNames));
		for (var entry : artifact.auxiliaryClasses().entrySet()) {
			instrumentedClasses.put(
					entry.getKey(),
					JvmClassfileSandboxVerifier.verifyAndInstrument(entry.getValue(), allowedInternalNames));
		}

		FilteringScriptClassLoader loader = new FilteringScriptClassLoader(
				JvmBytecodeScriptBackend.class.getClassLoader(),
				instrumentedClasses);

		final Class<?> primaryClass;
		try {
			primaryClass = Class.forName(primaryBinaryName, false, loader);
		} catch (ClassNotFoundException | LinkageError e) {
			throw new SpellTrapError(SpellTrapError.Kind.SECURITY_VIOLATION, "Failed to link verified script class: " + e.getMessage(), e);
		}

		Map<String, MethodHandle> entryPoints = discoverEntryPoints(primaryClass);
		return new JvmCompiledCardModule(artifact.moduleId(), entryPoints);
	}

	private static Map<String, MethodHandle> discoverEntryPoints(Class<?> primaryClass) {
		Map<String, MethodHandle> handles = new HashMap<>();
		MethodHandles.Lookup lookup = MethodHandles.publicLookup();
		MethodType canonicalInt = MethodType.methodType(
				int.class, SpellHost.class, int.class, int.class, int.class, int.class);
		MethodType canonicalVoid = MethodType.methodType(
				void.class, SpellHost.class, int.class, int.class, int.class, int.class);

		for (Method m : primaryClass.getDeclaredMethods()) {
			if (!Modifier.isPublic(m.getModifiers()) || !Modifier.isStatic(m.getModifiers())) {
				continue;
			}
			Class<?>[] params = m.getParameterTypes();
			if (params.length != 5
					|| params[0] != SpellHost.class
					|| params[1] != int.class
					|| params[2] != int.class
					|| params[3] != int.class
					|| params[4] != int.class) {
				continue;
			}
			try {
				if (m.getReturnType() == int.class) {
					MethodHandle mh = lookup.findStatic(primaryClass, m.getName(), canonicalInt);
					handles.put(m.getName(), MethodHandles.dropReturn(mh));
				} else if (m.getReturnType() == void.class) {
					MethodHandle mh = lookup.findStatic(primaryClass, m.getName(), canonicalVoid);
					handles.put(m.getName(), mh);
				}
			} catch (NoSuchMethodException | IllegalAccessException e) {
				throw new SpellTrapError(SpellTrapError.Kind.SECURITY_VIOLATION, "Cannot bind entry point " + m.getName(), e);
			}
		}
		return Map.copyOf(handles);
	}

	private static final class FilteringScriptClassLoader extends SecureClassLoader {
		private final Map<String, byte[]> moduleClasses;

		FilteringScriptClassLoader(ClassLoader parent, Map<String, byte[]> moduleClasses) {
			super(parent);
			this.moduleClasses = Map.copyOf(moduleClasses);
		}

		@Override
		protected Class<?> loadClass(String name, boolean resolve) throws ClassNotFoundException {
			synchronized (getClassLoadingLock(name)) {
				Class<?> loaded = findLoadedClass(name);
				if (loaded == null) {
					byte[] moduleBytes = moduleClasses.get(name);
					if (moduleBytes != null) {
						loaded = defineClass(name, moduleBytes, 0, moduleBytes.length);
					} else if (ALLOWED_PARENT_CLASSES.contains(name)) {
						loaded = super.loadClass(name, false);
					} else {
						throw new ClassNotFoundException("Sandbox ClassLoader denied access to " + name);
					}
				}
				if (resolve) {
					resolveClass(loaded);
				}
				return loaded;
			}
		}
	}

	private static final class JvmCompiledCardModule implements CompiledCardModule {
		private final String moduleId;
		private final Map<String, MethodHandle> entryPoints;

		JvmCompiledCardModule(String moduleId, Map<String, MethodHandle> entryPoints) {
			this.moduleId = moduleId;
			this.entryPoints = entryPoints;
		}

		@Override
		public String moduleId() {
			return moduleId;
		}

		@Override
		public CompiledScriptArtifact.ArtifactKind kind() {
			return CompiledScriptArtifact.ArtifactKind.VERIFIED_JVM_BYTECODE;
		}

		@Override
		public Set<String> entryPointNames() {
			return entryPoints.keySet();
		}

		@Override
		public void invoke(
				SpellHost host,
				SpellBudget budget,
				String entryPoint,
				int playerId,
				int sourceHandle,
				int targetHandle,
				int value
		) {
			MethodHandle mh = entryPoints.get(entryPoint);
			if (mh == null) {
				throw new SpellTrapError(
						SpellTrapError.Kind.EXECUTION_TRAP,
						"Unknown script entry point '" + entryPoint + "' on JVM module " + moduleId);
			}
			try {
				mh.invokeExact(host, playerId, sourceHandle, targetHandle, value);
			} catch (SpellTrapError trap) {
				throw trap;
			} catch (StackOverflowError soe) {
				throw new SpellTrapError(SpellTrapError.Kind.CALL_DEPTH_EXCEEDED, "JVM call stack exhausted in script", soe);
			} catch (Throwable t) {
				throw new SpellTrapError(SpellTrapError.Kind.EXECUTION_TRAP, "Script runtime exception: " + t.getMessage(), t);
			}
		}
	}
}
