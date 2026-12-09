package net.demilich.metastone.game.scripting;

/**
 * Terminal, uncatchable resource or security trap raised when an untrusted card script exceeds
 * its deterministic {@link SpellBudget} (CPU fuel, heap/linear memory bytes, or re-entrancy call
 * depth) or violates a sandbox invariant.
 * <p>
 * Extends {@link Error} with stack-trace suppression for zero-allocation trapping; the closed-world
 * bytecode verifier rejects any guest {@code try/catch} handler targeting {@link Error},
 * {@link Throwable}, or {@link SpellTrapError}.
 */
public final class SpellTrapError extends Error {
	public enum Kind {
		CPU_FUEL_EXHAUSTED,
		MEMORY_BUDGET_EXHAUSTED,
		CALL_DEPTH_EXCEEDED,
		SECURITY_VIOLATION,
		EXECUTION_TRAP
	}

	private final Kind kind;

	public SpellTrapError(Kind kind, String message) {
		super(message, null, false, false);
		this.kind = kind;
	}

	public SpellTrapError(Kind kind, String message, Throwable cause) {
		super(message, cause, false, false);
		this.kind = kind;
	}

	public Kind getKind() {
		return kind;
	}
}
