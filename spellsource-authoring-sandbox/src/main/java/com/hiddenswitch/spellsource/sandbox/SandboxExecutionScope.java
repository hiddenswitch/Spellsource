package com.hiddenswitch.spellsource.sandbox;

import net.demilich.metastone.game.cards.CardCatalogue;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import org.jetbrains.annotations.NotNull;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.concurrent.Callable;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * Per-execution thread-local scope isolating draft {@link CardCatalogue}s and
 * recording step-by-step {@code Trace} / {@code runGym} game transcripts across
 * concurrent authoring projects.
 */
public final class SandboxExecutionScope {
	private static final InheritableThreadLocal<ScopeState> CURRENT = new InheritableThreadLocal<>();

	public static final class ScopeState {
		private final CardCatalogue catalogue;
		private final List<List<String>> transcripts = new CopyOnWriteArrayList<>();

		private ScopeState(@NotNull CardCatalogue catalogue) {
			this.catalogue = Objects.requireNonNull(catalogue);
		}

		public @NotNull CardCatalogue catalogue() {
			return catalogue;
		}

		public List<String> newTranscriptBuffer() {
			var buf = new CopyOnWriteArrayList<String>();
			transcripts.add(buf);
			return buf;
		}

		public List<List<String>> drainTranscripts() {
			var out = new ArrayList<List<String>>(transcripts.size());
			for (var t : transcripts) {
				out.add(List.copyOf(t));
			}
			transcripts.clear();
			return out;
		}
	}

	private SandboxExecutionScope() {
	}

	public static @NotNull CardCatalogue currentCatalogue() {
		var scope = CURRENT.get();
		if (scope != null) {
			return scope.catalogue();
		}
		ClasspathCardCatalogue.INSTANCE.loadCardsFromPackage();
		return ClasspathCardCatalogue.INSTANCE;
	}

	public static ScopeState currentScope() {
		return CURRENT.get();
	}

	public static List<List<String>> drainCurrentTranscripts() {
		var scope = CURRENT.get();
		return scope != null ? scope.drainTranscripts() : List.of();
	}

	public static <T> T callWithCatalogue(@NotNull CardCatalogue catalogue, @NotNull Callable<T> callable) throws Exception {
		return callWithExistingScope(new ScopeState(catalogue), callable);
	}

	public static <T> T callWithExistingScope(ScopeState scope, @NotNull Callable<T> callable) throws Exception {
		var previous = CURRENT.get();
		if (scope != null) {
			CURRENT.set(scope);
		} else {
			CURRENT.remove();
		}
		try {
			return callable.call();
		} finally {
			if (previous != null) {
				CURRENT.set(previous);
			} else {
				CURRENT.remove();
			}
		}
	}
}
