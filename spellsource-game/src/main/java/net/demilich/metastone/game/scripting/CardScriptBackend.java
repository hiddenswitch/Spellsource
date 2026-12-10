package net.demilich.metastone.game.scripting;

/**
 * Pluggable script execution backend SPI bridging {@link CompiledScriptArtifact} payloads to
 * verified, deterministically metered {@link CompiledCardModule} instances.
 */
public interface CardScriptBackend {

	CompiledScriptArtifact.ArtifactKind supportedKind();

	CompiledCardModule loadModule(CompiledScriptArtifact artifact);
}
