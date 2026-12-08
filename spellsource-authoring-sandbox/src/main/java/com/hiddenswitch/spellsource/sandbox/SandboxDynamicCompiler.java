package com.hiddenswitch.spellsource.sandbox;

import groovy.lang.GroovyClassLoader;
import groovy.lang.Script;
import org.codehaus.groovy.control.CompilerConfiguration;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

import javax.tools.*;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.URI;
import java.security.SecureClassLoader;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Compiles Java 25 (via {@link ToolProvider#getSystemJavaCompiler()}) and Groovy 4
 * (via {@link GroovyClassLoader}) sources inside a disposable isolated {@link ClassLoader}.
 */
public final class SandboxDynamicCompiler {
	private static final Pattern PACKAGE_PATTERN = Pattern.compile("(?m)^\\s*package\\s+([a-zA-Z0-9_.]+)\\s*;?");
	private static final Pattern TYPE_DECL_PATTERN = Pattern.compile("(?m)(?:public\\s+)?(?:final\\s+)?class\\s+([A-Za-z_$][A-Za-z0-9_$]*)");
	private static final Pattern EXTENDS_TEST_BASE_PATTERN = Pattern.compile("\\bextends\\s+(?:net\\.demilich\\.metastone\\.tests\\.util\\.)?TestBase\\b");

	private SandboxDynamicCompiler() {
	}

	public record CompilationOutcome(
			boolean success,
			@Nullable Class<?> primaryClass,
			@Nullable SandboxIsolatedClassLoader classLoader,
			@NotNull List<String> diagnostics,
			boolean isGroovyScript
	) {
	}

	public static final class SandboxIsolatedClassLoader extends SecureClassLoader implements AutoCloseable {
		private final Map<String, byte[]> bytecodeByBinaryName = new HashMap<>();

		public SandboxIsolatedClassLoader(@NotNull ClassLoader parent) {
			super(parent);
		}

		public void putBytecode(@NotNull String binaryName, byte @NotNull [] bytes) {
			bytecodeByBinaryName.put(binaryName, bytes);
		}

		public Map<String, byte[]> getEmittedBytecode() {
			return Collections.unmodifiableMap(bytecodeByBinaryName);
		}

		@Override
		protected Class<?> findClass(String name) throws ClassNotFoundException {
			byte[] bytes = bytecodeByBinaryName.get(name);
			if (bytes != null) {
				return defineClass(name, bytes, 0, bytes.length);
			}
			return super.findClass(name);
		}

		@Override
		public void close() {
			bytecodeByBinaryName.clear();
		}
	}

	private static final class InMemoryJavaSource extends SimpleJavaFileObject {
		private final String sourceCode;

		InMemoryJavaSource(String binaryName, String sourceCode) {
			super(URI.create("string:///" + binaryName.replace('.', '/') + Kind.SOURCE.extension), Kind.SOURCE);
			this.sourceCode = sourceCode;
		}

		@Override
		public CharSequence getCharContent(boolean ignoreEncodingErrors) {
			return sourceCode;
		}
	}

	private static final class InMemoryClassOutput extends SimpleJavaFileObject {
		private final String binaryName;
		private final ByteArrayOutputStream buffer = new ByteArrayOutputStream();

		InMemoryClassOutput(String binaryName, Kind kind) {
			super(URI.create("mem:///" + binaryName.replace('.', '/') + kind.extension), kind);
			this.binaryName = binaryName;
		}

		@Override
		public OutputStream openOutputStream() {
			buffer.reset();
			return buffer;
		}

		byte[] toByteArray() {
			return buffer.toByteArray();
		}
	}

	private static final class InMemoryFileManager extends ForwardingJavaFileManager<StandardJavaFileManager> {
		private final SandboxIsolatedClassLoader targetLoader;
		private final List<InMemoryClassOutput> outputs = new ArrayList<>();

		InMemoryFileManager(StandardJavaFileManager delegate, SandboxIsolatedClassLoader targetLoader) {
			super(delegate);
			this.targetLoader = targetLoader;
		}

		@Override
		public JavaFileObject getJavaFileForOutput(Location location, String className, JavaFileObject.Kind kind, FileObject sibling) {
			var out = new InMemoryClassOutput(className, kind);
			outputs.add(out);
			return out;
		}

		@Override
		public ClassLoader getClassLoader(Location location) {
			return targetLoader;
		}

		void flushToLoader() {
			for (var out : outputs) {
				targetLoader.putBytecode(out.binaryName, out.toByteArray());
			}
		}
	}

	public static @NotNull String inferBinaryClassName(@Nullable String explicitName, @NotNull String source) {
		String pkg = null;
		Matcher pkgMatcher = PACKAGE_PATTERN.matcher(source);
		if (pkgMatcher.find()) {
			pkg = pkgMatcher.group(1);
		}
		Matcher clsMatcher = TYPE_DECL_PATTERN.matcher(source);
		if (clsMatcher.find()) {
			String simple = clsMatcher.group(1);
			return pkg != null ? pkg + "." + simple : simple;
		}
		if (explicitName != null && !explicitName.isBlank()) {
			String cleaned = explicitName.replace(".java", "").replace(".groovy", "").trim();
			return pkg != null && !cleaned.contains(".") ? pkg + "." + cleaned : cleaned;
		}
		return (pkg != null ? pkg + "." : "") + "SandboxScript_" + UUID.randomUUID().toString().replace("-", "");
	}

	public static @NotNull String remapTestBaseSuperclass(@NotNull String source) {
		return EXTENDS_TEST_BASE_PATTERN.matcher(source)
				.replaceAll("extends com.hiddenswitch.spellsource.sandbox.SandboxTestBase");
	}

	public record SourceUnit(@Nullable String explicitName, @NotNull String source, boolean remapTestBase) {
	}

	public static CompilationOutcome compileJava(
			@Nullable String explicitClassName,
			@NotNull String rawSource,
			boolean remapTestBase,
			@Nullable ClassLoader parentLoader
	) {
		return compileJavaUnits(List.of(new SourceUnit(explicitClassName, rawSource, remapTestBase)), parentLoader);
	}

	public static CompilationOutcome compileJavaUnits(
			@NotNull List<SourceUnit> units,
			@Nullable ClassLoader parentLoader
	) {
		JavaCompiler compiler = ToolProvider.getSystemJavaCompiler();
		if (compiler == null) {
			return new CompilationOutcome(false, null, null,
					List.of("JDK ToolProvider.getSystemJavaCompiler() is null (JRE instead of JDK)"), false);
		}
		if (units.isEmpty()) {
			return new CompilationOutcome(false, null, null, List.of("No Java compilation units provided"), false);
		}

		ClassLoader effectiveParent = parentLoader != null ? parentLoader : SandboxDynamicCompiler.class.getClassLoader();
		var isolatedLoader = new SandboxIsolatedClassLoader(effectiveParent);
		var diagnostics = new DiagnosticCollector<JavaFileObject>();

		try (StandardJavaFileManager stdManager = compiler.getStandardFileManager(diagnostics, Locale.ROOT, null);
		     InMemoryFileManager memManager = new InMemoryFileManager(stdManager, isolatedLoader)) {

			String classpath = System.getProperty("java.class.path", "");
			List<String> options = List.of(
					"--enable-preview",
					"--release", Integer.toString(Runtime.version().feature()),
					"-parameters",
					"-classpath", classpath
			);

			var compilationUnits = new ArrayList<JavaFileObject>(units.size());
			var binaryNames = new ArrayList<String>(units.size());
			for (var unit : units) {
				String source = unit.remapTestBase() ? remapTestBaseSuperclass(unit.source()) : unit.source();
				String binaryName = inferBinaryClassName(unit.explicitName(), source);
				binaryNames.add(binaryName);
				compilationUnits.add(new InMemoryJavaSource(binaryName, source));
			}

			Boolean ok = compiler.getTask(null, memManager, diagnostics, options, null, compilationUnits).call();

			var messages = new ArrayList<String>();
			for (Diagnostic<? extends JavaFileObject> d : diagnostics.getDiagnostics()) {
				if (d.getKind() == Diagnostic.Kind.ERROR || d.getKind() == Diagnostic.Kind.MANDATORY_WARNING || d.getKind() == Diagnostic.Kind.WARNING) {
					messages.add(String.format("%s:%d:%d: %s",
							d.getKind(), d.getLineNumber(), d.getColumnNumber(), d.getMessage(Locale.ROOT)));
				}
			}

			if (!Boolean.TRUE.equals(ok)) {
				return new CompilationOutcome(false, null, isolatedLoader, messages, false);
			}

			memManager.flushToLoader();
			Class<?> lastClass = null;
			for (String bn : binaryNames) {
				lastClass = isolatedLoader.loadClass(bn);
			}
			return new CompilationOutcome(true, lastClass, isolatedLoader, messages, false);
		} catch (IOException | ClassNotFoundException e) {
			return new CompilationOutcome(false, null, isolatedLoader, List.of("Java compilation failed: " + e), false);
		}
	}

	public static CompilationOutcome compileGroovy(
			@Nullable String explicitName,
			@NotNull String rawSource,
			boolean remapTestBase,
			@Nullable ClassLoader parentLoader
	) {
		String source = remapTestBase ? remapTestBaseSuperclass(rawSource) : rawSource;
		ClassLoader effectiveParent = parentLoader != null ? parentLoader : SandboxDynamicCompiler.class.getClassLoader();
		var isolatedLoader = new SandboxIsolatedClassLoader(effectiveParent);

		var config = new CompilerConfiguration();
		if (remapTestBase) {
			config.setScriptBaseClass(SandboxGroovyTestScript.class.getName());
		}

		try (GroovyClassLoader gcl = new GroovyClassLoader(isolatedLoader, config)) {
			String fileName = (explicitName != null && !explicitName.isBlank()
					? explicitName.replace(".groovy", "")
					: "SandboxGroovy_" + UUID.randomUUID().toString().substring(0, 8)) + ".groovy";
			Class<?> parsed = gcl.parseClass(source, fileName);
			boolean isScript = Script.class.isAssignableFrom(parsed);
			return new CompilationOutcome(true, parsed, isolatedLoader, List.of(), isScript);
		} catch (Exception e) {
			return new CompilationOutcome(false, null, isolatedLoader, List.of("Groovy compilation failed: " + e.getMessage()), false);
		}
	}
}
