package net.demilich.metastone.game.scripting;

/**
 * Immutable, thread-safe compiled card script module loaded by a {@link CardScriptBackend} and
 * cached by content SHA-256 inside {@link CardScriptRegistry}.
 */
public interface CompiledCardModule extends AutoCloseable {

	String moduleId();

	CompiledScriptArtifact.ArtifactKind kind();

	void invoke(
			SpellHost host,
			SpellBudget budget,
			String entryPoint,
			int playerId,
			int sourceHandle,
			int targetHandle,
			int value
	);

	@Override
	default void close() {
	}
}
