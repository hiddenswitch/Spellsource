package com.hiddenswitch.spellsource.sandbox;

import groovy.transform.CompileStatic;
import groovy.transform.stc.POJO;
import net.demilich.metastone.game.scripting.CompiledScriptArtifact;
import net.demilich.metastone.game.scripting.JvmClassfileSandboxVerifier;
import net.demilich.metastone.game.scripting.SorobanWasmInstrumenter;
import net.demilich.metastone.game.scripting.SpellHost;
import net.demilich.metastone.game.scripting.SpellTrapError;
import org.codehaus.groovy.control.CompilationUnit;
import org.codehaus.groovy.control.CompilerConfiguration;
import org.codehaus.groovy.control.Phases;
import org.codehaus.groovy.control.customizers.ASTTransformationCustomizer;
import org.codehaus.groovy.control.customizers.ImportCustomizer;
import org.codehaus.groovy.tools.GroovyClass;

import javax.tools.Diagnostic;
import javax.tools.DiagnosticCollector;
import javax.tools.FileObject;
import javax.tools.ForwardingJavaFileManager;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileObject;
import javax.tools.SimpleJavaFileObject;
import javax.tools.StandardJavaFileManager;
import javax.tools.ToolProvider;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.lang.classfile.ClassFile;
import java.lang.classfile.ClassModel;
import java.lang.classfile.CodeElement;
import java.lang.classfile.CodeModel;
import java.lang.classfile.MethodModel;
import java.lang.classfile.instruction.InvokeDynamicInstruction;
import java.lang.classfile.instruction.InvokeInstruction;
import java.lang.constant.ClassDesc;
import java.lang.constant.ConstantDescs;
import java.lang.constant.MethodTypeDesc;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Coherent authoring compiler facade abstracting across:
 * <ul>
 *   <li><b>Path 1A ({@link AuthoringLanguage#JAVA})</b>: Standard Java 25 compiled in-memory via
 *       {@link ToolProvider#getSystemJavaCompiler()} and verified by {@link JvmClassfileSandboxVerifier}.</li>
 *   <li><b>Path 1B ({@link AuthoringLanguage#GROOVY})</b>: Idiomatic Groovy 4 compiled in-memory
 *       with automatic {@code @CompileStatic @POJO} lowering into zero-Groovy-runtime POJO bytecode
 *       and verified by {@link JvmClassfileSandboxVerifier}.</li>
 *   <li><b>Path 2 ({@link AuthoringLanguage#ASSEMBLYSCRIPT})</b>: AssemblyScript ({@code asc})
 *       compiled against the coherent {@code SpellHost} SDK prelude into {@code .wasm} and
 *       verified/instrumented by {@link SorobanWasmInstrumenter}.</li>
 * </ul>
 * Every language authors against the exact same 20-method {@link SpellHost} capability contract and
 * produces a uniform {@link CompiledScriptArtifact} consumable by {@code CardScriptRegistry}.
 */
public final class AuthoringScriptCompiler {
	private static final Pattern PACKAGE_DECL = Pattern.compile("(?m)^\\s*package\\s+([A-Za-z_][A-Za-z0-9_.]*)\\s*;?");
	private static final Pattern IMPORT_LINES = Pattern.compile("(?m)^\\s*import\\s+[^;\\n]+;?\\s*$");
	private static final Pattern CLASS_DECL = Pattern.compile("(?m)\\b(?:class|interface|enum|record)\\s+([A-Za-z_$][A-Za-z0-9_$]*)");
	private static final Pattern AS_EXPORT_FN = Pattern.compile(
			"(?m)^\\s*export\\s+function\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*\\(\\s*([A-Za-z_][A-Za-z0-9_]*)\\s*:\\s*SpellHost\\b([^)]*)\\)\\s*(?::\\s*([A-Za-z0-9_]+))?");

	private static final ClassDesc CD_OBJECTS = ClassDesc.of("java.util.Objects");
	private static final MethodTypeDesc MTD_OBJECTS_EQUALS =
			MethodTypeDesc.of(ConstantDescs.CD_boolean, ConstantDescs.CD_Object, ConstantDescs.CD_Object);

	/**
	 * Canonical AssemblyScript {@code SpellHost} prelude providing 1:1 method-name, argument, and
	 * handle parity with Java/Groovy {@link net.demilich.metastone.game.scripting.SpellHost}.
	 */
	public static final String ASSEMBLYSCRIPT_SPELL_HOST_PRELUDE = """
			@external("spellsource", "player_entity")
			declare function __ss_player_entity(playerId: i32): i32;
			@external("spellsource", "enemy_hero")
			declare function __ss_enemy_hero(playerId: i32): i32;
			@external("spellsource", "owner_of")
			declare function __ss_owner_of(handle: i32): i32;
			@external("spellsource", "hp")
			declare function __ss_hp(handle: i32): i32;
			@external("spellsource", "attack")
			declare function __ss_attack(handle: i32): i32;
			@external("spellsource", "is_destroyed")
			declare function __ss_is_destroyed(handle: i32): i32;
			@external("spellsource", "source_card_id")
			declare function __ss_source_card_id(handle: i32, outPtr: usize, maxLen: i32): i32;
			@external("spellsource", "zone_entities")
			declare function __ss_zone_entities(kind: i32, argId: i32, outPtr: usize, maxCount: i32): i32;
			@external("spellsource", "compute_spell_damage")
			declare function __ss_compute_spell_damage(playerId: i32, sourceHandle: i32, baseDamage: i32): i32;
			@external("spellsource", "deal_magical_damage")
			declare function __ss_deal_magical_damage(playerId: i32, targetHandle: i32, amount: i32, sourceHandle: i32): void;
			@external("spellsource", "mark_as_destroyed")
			declare function __ss_mark_as_destroyed(actorHandle: i32, sourceHandle: i32): void;
			@external("spellsource", "remove_card")
			declare function __ss_remove_card(cardHandle: i32): void;
			@external("spellsource", "draw_cards")
			declare function __ss_draw_cards(playerId: i32, count: i32): void;
			@external("spellsource", "cast_child_damage_spell")
			declare function __ss_cast_child_damage_spell(playerId: i32, sourceHandle: i32, targetHandle: i32, damage: i32): void;
			@external("spellsource", "random_int")
			declare function __ss_random_int(bound: i32): i32;
			@external("spellsource", "ensure_enchantment")
			declare function __ss_ensure_enchantment(
			  playerId: i32, hostHandle: i32,
			  tagPtr: usize, tagLen: i32,
			  evPtr: usize, evLen: i32,
			  uriPtr: usize, uriLen: i32
			): i32;
			@external("spellsource", "add_enchantment_counter")
			declare function __ss_add_enchantment_counter(handle: i32, keyPtr: usize, keyLen: i32, delta: i32): i32;
			@external("spellsource", "get_enchantment_counter")
			declare function __ss_get_enchantment_counter(hostHandle: i32, tagPtr: usize, tagLen: i32, keyPtr: usize, keyLen: i32): i32;

			const __SS_STR_PTR: usize = memory.data(256);
			const __SS_ID_PTR: usize = memory.data(512);

			function __ss_read_zone(kind: i32, argId: i32): StaticArray<i32> {
			  const n = __ss_zone_entities(kind, argId, __SS_ID_PTR, 128);
			  const out = new StaticArray<i32>(n);
			  for (let i: i32 = 0; i < n; i++) {
			    unchecked(out[i] = load<i32>(__SS_ID_PTR + (<usize>i << 2)));
			  }
			  return out;
			}

			export class SpellHost {
			  playerEntity(playerId: i32): i32 { return __ss_player_entity(playerId); }
			  enemyHero(playerId: i32): i32 { return __ss_enemy_hero(playerId); }
			  ownerOf(handle: i32): i32 { return __ss_owner_of(handle); }
			  hp(handle: i32): i32 { return __ss_hp(handle); }
			  attack(handle: i32): i32 { return __ss_attack(handle); }
			  isDestroyed(handle: i32): bool { return __ss_is_destroyed(handle) != 0; }
			  sourceCardId(handle: i32): string {
			    const len = __ss_source_card_id(handle, __SS_STR_PTR, 256);
			    if (len <= 0) return "";
			    return String.UTF8.decodeUnsafe(__SS_STR_PTR, <usize>len);
			  }
			  battlefieldMinions(playerId: i32): StaticArray<i32> { return __ss_read_zone(0, playerId); }
			  handCards(playerId: i32): StaticArray<i32> { return __ss_read_zone(1, playerId); }
			  deckCards(playerId: i32): StaticArray<i32> { return __ss_read_zone(2, playerId); }
			  aliveAdjacentMinions(actorHandle: i32): StaticArray<i32> { return __ss_read_zone(3, actorHandle); }
			  computeSpellDamage(playerId: i32, sourceHandle: i32, baseDamage: i32): i32 {
			    return __ss_compute_spell_damage(playerId, sourceHandle, baseDamage);
			  }
			  dealMagicalDamage(playerId: i32, targetHandle: i32, amount: i32, sourceHandle: i32): void {
			    __ss_deal_magical_damage(playerId, targetHandle, amount, sourceHandle);
			  }
			  markAsDestroyed(actorHandle: i32, sourceHandle: i32): void {
			    __ss_mark_as_destroyed(actorHandle, sourceHandle);
			  }
			  removeCard(cardHandle: i32): void { __ss_remove_card(cardHandle); }
			  drawCards(playerId: i32, count: i32): void { __ss_draw_cards(playerId, count); }
			  castChildDamageSpell(playerId: i32, sourceHandle: i32, targetHandle: i32, damage: i32): void {
			    __ss_cast_child_damage_spell(playerId, sourceHandle, targetHandle, damage);
			  }
			  randomInt(bound: i32): i32 { return __ss_random_int(bound); }
			  ensureEnchantment(playerId: i32, hostHandle: i32, tag: string, eventType: string, scriptUri: string): i32 {
			    const tagBuf = String.UTF8.encode(tag);
			    const evBuf = String.UTF8.encode(eventType);
			    const uriBuf = String.UTF8.encode(scriptUri);
			    return __ss_ensure_enchantment(
			      playerId, hostHandle,
			      changetype<usize>(tagBuf), tagBuf.byteLength,
			      changetype<usize>(evBuf), evBuf.byteLength,
			      changetype<usize>(uriBuf), uriBuf.byteLength
			    );
			  }
			  addEnchantmentCounter(handle: i32, key: string, delta: i32): i32 {
			    const keyBuf = String.UTF8.encode(key);
			    return __ss_add_enchantment_counter(handle, changetype<usize>(keyBuf), keyBuf.byteLength, delta);
			  }
			  getEnchantmentCounter(hostHandle: i32, tag: string, key: string): i32 {
			    const tagBuf = String.UTF8.encode(tag);
			    const keyBuf = String.UTF8.encode(key);
			    return __ss_get_enchantment_counter(
			      hostHandle,
			      changetype<usize>(tagBuf), tagBuf.byteLength,
			      changetype<usize>(keyBuf), keyBuf.byteLength
			    );
			  }
			}
			const __SS_HOST: SpellHost = changetype<SpellHost>(memory.data(8));
			export function __ss_arena_reset(): void {
			  heap.reset();
			}
			""";

	private AuthoringScriptCompiler() {
	}

	public enum AuthoringLanguage {
		JAVA,
		GROOVY,
		ASSEMBLYSCRIPT;

		public static AuthoringLanguage fromString(String value) {
			if (value == null) {
				throw new IllegalArgumentException("language is required");
			}
			return switch (value.trim().toLowerCase(Locale.ROOT)) {
				case "java" -> JAVA;
				case "groovy" -> GROOVY;
				case "assemblyscript", "as", "asc", "wasm-ts" -> ASSEMBLYSCRIPT;
				default -> throw new IllegalArgumentException("Unsupported authoring language: " + value);
			};
		}
	}

	public record ScriptCompilationRequest(
			String moduleId,
			AuthoringLanguage language,
			String sourceCode,
			Path spellsourceWebDir
	) {
		public ScriptCompilationRequest(String moduleId, AuthoringLanguage language, String sourceCode) {
			this(moduleId, language, sourceCode, null);
		}
	}

	public record ScriptCompilationResult(
			boolean success,
			CompiledScriptArtifact artifact,
			List<String> diagnostics,
			long compileTimeMicros
	) {
	}

	public static ScriptCompilationResult compile(ScriptCompilationRequest request) {
		Objects.requireNonNull(request, "request");
		long t0 = System.nanoTime();
		try {
			return switch (request.language()) {
				case JAVA -> compileJava(request.moduleId(), request.sourceCode(), t0);
				case GROOVY -> compileGroovy(request.moduleId(), request.sourceCode(), t0);
				case ASSEMBLYSCRIPT -> compileAssemblyScript(
						request.moduleId(), request.sourceCode(), request.spellsourceWebDir(), t0);
			};
		} catch (SpellTrapError trap) {
			return new ScriptCompilationResult(
					false,
					null,
					List.of(trap.getKind() + ": " + trap.getMessage()),
					(System.nanoTime() - t0) / 1_000L);
		} catch (Exception e) {
			return new ScriptCompilationResult(
					false,
					null,
					List.of("Compilation failed: " + e.getMessage()),
					(System.nanoTime() - t0) / 1_000L);
		}
	}

	private static ScriptCompilationResult compileJava(String moduleId, String sourceCode, long t0) throws IOException {
		JavaCompiler compiler = ToolProvider.getSystemJavaCompiler();
		if (compiler == null) {
			return new ScriptCompilationResult(
					false,
					null,
					List.of("JDK ToolProvider.getSystemJavaCompiler() unavailable"),
					(System.nanoTime() - t0) / 1_000L);
		}

		String normalizedSource = ensureSpellHostImportIfMissing(sourceCode);
		String primaryClassName = SandboxDynamicCompiler.inferBinaryClassName(null, normalizedSource);
		if (!CLASS_DECL.matcher(normalizedSource).find()) {
			String simple = "JavaCardModule_" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
			normalizedSource = wrapBareMethodsInClass(normalizedSource, simple);
			primaryClassName = simple;
		}

		var diagnostics = new DiagnosticCollector<JavaFileObject>();
		Map<String, ByteArrayOutputStream> emitted = new LinkedHashMap<>();

		try (StandardJavaFileManager stdManager = compiler.getStandardFileManager(diagnostics, Locale.ROOT, StandardCharsets.UTF_8);
		     var memManager = new ForwardingJavaFileManager<StandardJavaFileManager>(stdManager) {
			     @Override
			     public JavaFileObject getJavaFileForOutput(Location loc, String className, JavaFileObject.Kind kind, FileObject sibling) {
				     ByteArrayOutputStream buf = new ByteArrayOutputStream();
				     emitted.put(className, buf);
				     return new SimpleJavaFileObject(
						     URI.create("mem:///" + className.replace('.', '/') + kind.extension), kind) {
					     @Override
					     public OutputStream openOutputStream() {
						     return buf;
					     }
				     };
			     }
		     }) {

			String finalSrc = normalizedSource;
			JavaFileObject unit = new SimpleJavaFileObject(
					URI.create("string:///" + primaryClassName.replace('.', '/') + ".java"),
					JavaFileObject.Kind.SOURCE) {
				@Override
				public CharSequence getCharContent(boolean ignoreEncodingErrors) {
					return finalSrc;
				}
			};

			List<String> options = List.of(
					"--enable-preview",
					"--release", Integer.toString(Runtime.version().feature()),
					"-parameters",
					"-classpath", System.getProperty("java.class.path", ""));

			Boolean ok = compiler.getTask(null, memManager, diagnostics, options, null, List.of(unit)).call();
			List<String> messages = new ArrayList<>();
			for (Diagnostic<? extends JavaFileObject> d : diagnostics.getDiagnostics()) {
				if (d.getKind() == Diagnostic.Kind.ERROR) {
					messages.add(String.format(Locale.ROOT, "ERROR:%d:%d: %s",
							d.getLineNumber(), d.getColumnNumber(), d.getMessage(Locale.ROOT)));
				}
			}
			if (!Boolean.TRUE.equals(ok) || !emitted.containsKey(primaryClassName)) {
				return new ScriptCompilationResult(false, null, messages, (System.nanoTime() - t0) / 1_000L);
			}

			return verifyAndBuildJvmArtifact(moduleId, primaryClassName, emitted, "java", t0);
		}
	}

	private static ScriptCompilationResult compileGroovy(String moduleId, String sourceCode, long t0) {
		String prepared = sourceCode;
		if (!CLASS_DECL.matcher(prepared).find()) {
			String simple = "GroovyCardModule_" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
			prepared = wrapBareMethodsInClass(prepared, simple);
		}
		// Annotate class declarations with @CompileStatic @POJO so groovyc emits pure POJO bytecode
		// with zero GroovyObject / MetaClass synthetic members.
		prepared = prepared.replaceFirst(
				"(?m)^(\\s*)(?:public\\s+)?(?:final\\s+)?class\\s+",
				"$1@groovy.transform.CompileStatic @groovy.transform.stc.POJO public final class ");
		String primaryClassName = SandboxDynamicCompiler.inferBinaryClassName(null, prepared);

		CompilerConfiguration config = new CompilerConfiguration();
		config.setTargetBytecode(CompilerConfiguration.JDK21);
		ImportCustomizer imports = new ImportCustomizer();
		imports.addImports(SpellHost.class.getName(), CompileStatic.class.getName(), POJO.class.getName());
		config.addCompilationCustomizers(imports);

		CompilationUnit cu = new CompilationUnit(config);
		cu.addSource(primaryClassName.replace('.', '/') + ".groovy", prepared);
		cu.compile(Phases.CLASS_GENERATION);

		Map<String, ByteArrayOutputStream> emitted = new LinkedHashMap<>();
		for (GroovyClass gc : cu.getClasses()) {
			ByteArrayOutputStream baos = new ByteArrayOutputStream(gc.getBytes().length);
			baos.writeBytes(normalizeGroovyPojoBytecode(gc.getBytes()));
			emitted.put(gc.getName(), baos);
		}
		if (!emitted.containsKey(primaryClassName) && !emitted.isEmpty()) {
			primaryClassName = emitted.keySet().iterator().next();
		}
		return verifyAndBuildJvmArtifact(moduleId, primaryClassName, emitted, "groovy", t0);
	}

	/**
	 * Rewrites {@code ScriptBytecodeAdapter.compareEqual(Object, Object)} (emitted by
	 * {@code @CompileStatic @POJO} Groovy for {@code strA == strB}) to pure JDK
	 * {@link Objects#equals(Object, Object)} so Groovy-authored card artifacts require zero
	 * {@code org.codehaus.groovy.*} classes at runtime and pass strict closed-world verification.
	 */
	private static byte[] normalizeGroovyPojoBytecode(byte[] rawBytes) {
		ClassFile cf = ClassFile.of();
		ClassModel model = cf.parse(rawBytes);
		return cf.transformClass(model, (cb, ce) -> {
			if (ce instanceof MethodModel mm && mm.code().isPresent()) {
				cb.transformMethod(mm, (mb, me) -> {
					if (me instanceof CodeModel cm) {
						mb.withCode(codeOut -> {
							for (CodeElement elem : cm.elementList()) {
								if (elem instanceof InvokeInstruction ii
										&& "org/codehaus/groovy/runtime/ScriptBytecodeAdapter".equals(ii.owner().asInternalName())
										&& "compareEqual".equals(ii.name().stringValue())
										&& "(Ljava/lang/Object;Ljava/lang/Object;)Z".equals(ii.typeSymbol().descriptorString())) {
									codeOut.invokestatic(CD_OBJECTS, "equals", MTD_OBJECTS_EQUALS);
								} else if (elem instanceof InvokeDynamicInstruction idi
										&& "Lorg/codehaus/groovy/vmplugin/v8/IndyInterface;".equals(idi.bootstrapMethod().owner().descriptorString())
										&& "staticArrayAccess".equals(idi.bootstrapMethod().methodName())) {
									switch (idi.typeSymbol().descriptorString()) {
										case "([II)I" -> codeOut.iaload();
										case "([JI)J" -> codeOut.laload();
										case "([ZI)Z", "([BI)B" -> codeOut.baload();
										case "([CI)C" -> codeOut.caload();
										case "([SI)S" -> codeOut.saload();
										default -> codeOut.aaload();
									}
								} else if (elem instanceof InvokeDynamicInstruction idi
										&& "Lorg/codehaus/groovy/vmplugin/v8/IndyInterface;".equals(idi.bootstrapMethod().owner().descriptorString())
										&& "staticArrayPut".equals(idi.bootstrapMethod().methodName())) {
									switch (idi.typeSymbol().descriptorString()) {
										case "([III)V" -> codeOut.iastore();
										case "([JIL)V", "([JIJ)V" -> codeOut.lastore();
										case "([ZIZ)V", "([BIB)V" -> codeOut.bastore();
										default -> codeOut.aastore();
									}
								} else if (elem instanceof InvokeInstruction ii
										&& "org/codehaus/groovy/runtime/typehandling/DefaultTypeTransformation".equals(ii.owner().asInternalName())
										&& "booleanUnbox".equals(ii.name().stringValue())
										&& "(Ljava/lang/Object;)Z".equals(ii.typeSymbol().descriptorString())) {
									codeOut.invokestatic(
											ClassDesc.of("java.lang.Boolean"),
											"valueOf",
											MethodTypeDesc.of(ClassDesc.of("java.lang.Boolean"), ConstantDescs.CD_String));
								} else {
									codeOut.with(elem);
								}
							}
						});
					} else {
						mb.with(me);
					}
				});
			} else {
				cb.with(ce);
			}
		});
	}

	private static ScriptCompilationResult verifyAndBuildJvmArtifact(
			String moduleId,
			String primaryClassName,
			Map<String, ByteArrayOutputStream> emitted,
			String sourceLanguage,
			long t0
	) {
		Set<String> allowedInternal = new HashSet<>();
		for (String binaryName : emitted.keySet()) {
			allowedInternal.add(binaryName.replace('.', '/'));
		}

		Map<String, byte[]> rawAux = new HashMap<>();
		byte[] primaryRaw = null;
		for (var entry : emitted.entrySet()) {
			byte[] bytes = entry.getValue().toByteArray();
			// Run strict closed-world verifier right at compile time for immediate diagnostics!
			JvmClassfileSandboxVerifier.verifyAndInstrument(bytes, allowedInternal);
			if (entry.getKey().equals(primaryClassName)) {
				primaryRaw = bytes;
			} else {
				rawAux.put(entry.getKey(), bytes);
			}
		}
		if (primaryRaw == null) {
			return new ScriptCompilationResult(
					false,
					null,
					List.of("Primary class '" + primaryClassName + "' not found in compiler outputs"),
					(System.nanoTime() - t0) / 1_000L);
		}
		CompiledScriptArtifact artifact = CompiledScriptArtifact.ofJvmBytecode(
				moduleId, primaryClassName, primaryRaw, rawAux, sourceLanguage);
		return new ScriptCompilationResult(true, artifact, List.of(), (System.nanoTime() - t0) / 1_000L);
	}

	public static String transformAssemblyScriptToWasmSource(String userSource) {
		String cleaned = userSource.replaceAll("(?m)^\\s*import\\s+type\\s+[^;\\n]+;?\\s*$", "")
				.replaceAll("(?m)^\\s*import\\s+\\{[^}]*SpellHost[^}]*}\\s+from\\s+[^;\\n]+;?\\s*$", "");

		StringBuilder wrappers = new StringBuilder();
		Matcher matcher = AS_EXPORT_FN.matcher(cleaned);
		StringBuffer rewritten = new StringBuffer();
		while (matcher.find()) {
			String fnName = matcher.group(1);
			String apiParam = matcher.group(2);
			String restParams = matcher.group(3);
			String retType = matcher.group(4) != null ? matcher.group(4) : "i32";
			boolean isVoid = "void".equals(retType);

			String implName = "__ss_impl_" + fnName;
			String replacement = "function " + implName + "(" + apiParam + ": SpellHost" + restParams + "): " + retType;
			matcher.appendReplacement(rewritten, Matcher.quoteReplacement(replacement));

			wrappers.append("\nexport function ").append(fnName)
					.append("(playerId: i32, sourceId: i32, targetId: i32, value: i32): i32 {\n");
			if (isVoid) {
				wrappers.append("  ").append(implName).append("(__SS_HOST, playerId, sourceId, targetId, value);\n")
						.append("  return 1;\n");
			} else {
				wrappers.append("  return ").append(implName).append("(__SS_HOST, playerId, sourceId, targetId, value);\n");
			}
			wrappers.append("}\n");
		}
		matcher.appendTail(rewritten);

		return ASSEMBLYSCRIPT_SPELL_HOST_PRELUDE + "\n" + rewritten + "\n" + wrappers;
	}

	private static ScriptCompilationResult compileAssemblyScript(
			String moduleId,
			String sourceCode,
			Path explicitWebDir,
			long t0
	) throws IOException, InterruptedException {
		if (Pattern.compile("\\b(?:f32|f64)\\b").matcher(sourceCode).find()) {
			throw new SpellTrapError(
					SpellTrapError.Kind.SECURITY_VIOLATION,
					"CAP-0046-01 determinism violation: floating-point types (f32/f64) are prohibited in card scripts");
		}
		Path webDir = resolveSpellsourceWebDir(explicitWebDir);
		String fullSource = transformAssemblyScriptToWasmSource(sourceCode);

		Path tempDir = Files.createTempDirectory("spellsource-asc-");
		try {
			Path inFile = tempDir.resolve("module.as.ts");
			Path outFile = tempDir.resolve("module.wasm");
			Files.writeString(inFile, fullSource, StandardCharsets.UTF_8);

			ProcessBuilder pb = new ProcessBuilder(
					"yarn", "asc",
					inFile.toAbsolutePath().toString(),
					"-o", outFile.toAbsolutePath().toString(),
					"--optimize",
					"--runtime", "stub",
					"--initialMemory", "2",
					"--maximumMemory", Integer.toString(SorobanWasmInstrumenter.MAX_MEMORY_PAGES),
					"--noExportMemory");
			pb.directory(webDir.toFile());
			pb.redirectErrorStream(true);
			Path compilerLog = tempDir.resolve("asc.log");
			pb.redirectOutput(compilerLog.toFile());
			Process proc = pb.start();
			boolean finished = proc.waitFor(30, TimeUnit.SECONDS);
			if (!finished) {
				proc.destroyForcibly();
				return new ScriptCompilationResult(
						false, null, List.of("asc compiler timed out after 30s"), (System.nanoTime() - t0) / 1_000L);
			}
			if (proc.exitValue() != 0 || !Files.exists(outFile)) {
				String cliOut;
				try (var log = Files.newInputStream(compilerLog)) {
					cliOut = new String(log.readNBytes(65536), StandardCharsets.UTF_8).trim();
				}
				return new ScriptCompilationResult(
						false,
						null,
						List.of(cliOut.isEmpty() ? "asc exited with status " + proc.exitValue() : cliOut),
						(System.nanoTime() - t0) / 1_000L);
			}

			byte[] wasmBytes = Files.readAllBytes(outFile);
			// Run Soroban CAP-0046-01 determinism & basic-block fuel validation immediately at compile time!
			SorobanWasmInstrumenter.validateOnly(wasmBytes);

			CompiledScriptArtifact artifact = CompiledScriptArtifact.ofWasm(moduleId, wasmBytes, "assemblyscript");
			return new ScriptCompilationResult(true, artifact, List.of(), (System.nanoTime() - t0) / 1_000L);
		} finally {
			try (var stream = Files.walk(tempDir)) {
				stream.sorted((a, b) -> b.compareTo(a)).forEach(p -> {
					try {
						Files.deleteIfExists(p);
					} catch (IOException ignored) {
					}
				});
			}
		}
	}

	private static Path resolveSpellsourceWebDir(Path explicitWebDir) {
		if (explicitWebDir != null && Files.isDirectory(explicitWebDir)) {
			return explicitWebDir;
		}
		for (Path candidate : List.of(
				Path.of("spellsource-web"),
				Path.of("../spellsource-web"))) {
			if (Files.isDirectory(candidate) && Files.exists(candidate.resolve("package.json"))) {
				return candidate.toAbsolutePath().normalize();
			}
		}
		throw new IllegalStateException("Could not locate spellsource-web directory with assemblyscript (yarn asc)");
	}

	private static String ensureSpellHostImportIfMissing(String source) {
		if (source.contains("net.demilich.metastone.game.scripting.SpellHost")) {
			return source;
		}
		Matcher pkg = PACKAGE_DECL.matcher(source);
		if (pkg.find()) {
			int end = pkg.end();
			return source.substring(0, end)
					+ "\nimport net.demilich.metastone.game.scripting.SpellHost;\n"
					+ source.substring(end);
		}
		return "import net.demilich.metastone.game.scripting.SpellHost;\n" + source;
	}

	private static String wrapBareMethodsInClass(String source, String simpleClassName) {
		StringBuilder header = new StringBuilder();
		Matcher pkg = PACKAGE_DECL.matcher(source);
		String body = source;
		if (pkg.find()) {
			header.append(pkg.group(0)).append("\n");
			body = body.substring(0, pkg.start()) + body.substring(pkg.end());
		}
		header.append("import net.demilich.metastone.game.scripting.SpellHost;\n");
		Matcher imp = IMPORT_LINES.matcher(body);
		StringBuffer remaining = new StringBuffer();
		while (imp.find()) {
			header.append(imp.group(0)).append("\n");
			imp.appendReplacement(remaining, "");
		}
		imp.appendTail(remaining);
		return header + "\npublic final class " + simpleClassName + " {\n" + remaining + "\n}\n";
	}
}
