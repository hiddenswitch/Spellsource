package net.demilich.metastone.game.scripting;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Map;
import java.util.Objects;

/**
 * Runtime-agnostic compiled artifact envelope stored on draft/published scripted cards and
 * registered in {@link CardScriptRegistry}.
 * <p>
 * Card definitions ({@code CardDesc} / {@code SpellDesc}) reference ONLY logical script URIs
 * like {@code "custom.legendaries/onRollingFireballCast"}; {@link CardScriptRegistry} dispatches
 * transparently to either {@code VERIFIED_JVM_BYTECODE} (Path 1: Java 25 / {@code @CompileStatic}
 * Groovy 4) or {@code WASM_BINARY} (Path 2: AssemblyScript {@code asc} &rarr; Chicory Wasm AOT).
 */
public record CompiledScriptArtifact(
		String moduleId,
		ArtifactKind kind,
		String primaryClassName,
		byte[] primaryBytes,
		Map<String, byte[]> auxiliaryClasses,
		String sourceLanguage,
		String sha256
) {
	public enum ArtifactKind {
		VERIFIED_JVM_BYTECODE,
		WASM_BINARY
	}

	public CompiledScriptArtifact {
		Objects.requireNonNull(moduleId, "moduleId");
		Objects.requireNonNull(kind, "kind");
		Objects.requireNonNull(primaryBytes, "primaryBytes");
		primaryBytes = primaryBytes.clone();
		auxiliaryClasses = auxiliaryClasses == null ? Map.of() : Map.copyOf(auxiliaryClasses);
		if (sha256 == null || sha256.isEmpty()) {
			sha256 = computeSha256(kind, primaryClassName, primaryBytes, auxiliaryClasses);
		}
	}

	public static CompiledScriptArtifact ofJvmBytecode(
			String moduleId,
			String primaryClassName,
			byte[] primaryClassBytes,
			Map<String, byte[]> auxiliaryClasses,
			String sourceLanguage
	) {
		return new CompiledScriptArtifact(
				moduleId,
				ArtifactKind.VERIFIED_JVM_BYTECODE,
				primaryClassName,
				primaryClassBytes,
				auxiliaryClasses,
				sourceLanguage,
				null);
	}

	public static CompiledScriptArtifact ofWasm(String moduleId, byte[] wasmBytes, String sourceLanguage) {
		return new CompiledScriptArtifact(
				moduleId,
				ArtifactKind.WASM_BINARY,
				null,
				wasmBytes,
				Map.of(),
				sourceLanguage,
				null);
	}

	/** Decode a stored module and authenticate its contents against the recorded digest. */
	public static CompiledScriptArtifact fromEnvelope(String moduleId, io.vertx.core.json.JsonObject envelope) {
		var decoder = java.util.Base64.getDecoder();
		byte[] payload = decoder.decode(envelope.getString("base64Payload"));
		var auxiliaries = new java.util.TreeMap<String, byte[]>();
		var classes = envelope.getJsonObject("auxiliaryClassesBase64");
		if (classes != null) {
			for (String name : classes.fieldNames()) {
				auxiliaries.put(name, decoder.decode(classes.getString(name)));
			}
		}
		var artifact = new CompiledScriptArtifact(moduleId, ArtifactKind.valueOf(envelope.getString("artifactKind")),
				envelope.getString("primaryClassName"), payload, auxiliaries, envelope.getString("language"), null);
		if (!artifact.sha256().equals(envelope.getString("sha256"))) {
			throw new IllegalArgumentException("Compiled artifact digest mismatch for " + moduleId);
		}
		return artifact;
	}

	private static String computeSha256(
			ArtifactKind kind,
			String primaryClassName,
			byte[] primaryBytes,
			Map<String, byte[]> auxiliaryClasses
	) {
		try {
			MessageDigest md = MessageDigest.getInstance("SHA-256");
			md.update(kind.name().getBytes(StandardCharsets.UTF_8));
			if (primaryClassName != null) {
				md.update(primaryClassName.getBytes(StandardCharsets.UTF_8));
			}
			md.update(primaryBytes);
			auxiliaryClasses.keySet().stream().sorted().forEach(k -> {
				md.update(k.getBytes(StandardCharsets.UTF_8));
				md.update(auxiliaryClasses.get(k));
			});
			return HexFormat.of().formatHex(md.digest());
		} catch (NoSuchAlgorithmException e) {
			throw new IllegalStateException(e);
		}
	}
}
