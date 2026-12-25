package net.demilich.metastone.game.scripting;

import com.dylibso.chicory.compiler.MachineFactoryCompiler;
import com.dylibso.chicory.runtime.ByteArrayMemory;
import com.dylibso.chicory.runtime.ExportFunction;
import com.dylibso.chicory.runtime.GlobalInstance;
import com.dylibso.chicory.runtime.HostFunction;
import com.dylibso.chicory.runtime.ImportValues;
import com.dylibso.chicory.runtime.Instance;
import com.dylibso.chicory.runtime.Machine;
import com.dylibso.chicory.wasm.ChicoryException;
import com.dylibso.chicory.wasm.WasmModule;
import com.dylibso.chicory.wasm.types.MemoryLimits;
import com.dylibso.chicory.wasm.types.ValType;

import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Collections;
import java.util.Deque;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Function;
import java.util.function.Supplier;

/**
 * Path 2 {@link CardScriptBackend}: loads raw {@code .wasm} binaries (compiled from AssemblyScript
 * {@code asc} or Rust/C), applies {@link SorobanWasmInstrumenter} for CAP-0046-01 determinism
 * validation and inline basic-block fuel injection, compiles the module once to pure JVM bytecode
 * via Chicory's {@link MachineFactoryCompiler}, and executes invocations with the Soroban
 * {@code FuelRefillable} Host &harr; VM fuel shuttle across re-entrant triggers.
 */
public final class WasmChicoryScriptBackend implements CardScriptBackend {
	private static final String IMPORT_MODULE = "spellsource";

	@Override
	public CompiledScriptArtifact.ArtifactKind supportedKind() {
		return CompiledScriptArtifact.ArtifactKind.WASM_BINARY;
	}

	@Override
	public CompiledCardModule loadModule(CompiledScriptArtifact artifact) {
		if (artifact.kind() != CompiledScriptArtifact.ArtifactKind.WASM_BINARY) {
			throw new IllegalArgumentException("Expected WASM_BINARY artifact, got " + artifact.kind());
		}
		WasmModule instrumentedModule = SorobanWasmInstrumenter.validateAndInstrument(artifact.primaryBytes());
		Function<Instance, Machine> aotMachineFactory = MachineFactoryCompiler.compile(instrumentedModule);
		return new ChicoryAotCardModule(artifact.moduleId(), instrumentedModule, aotMachineFactory);
	}

	private record ActiveCallFrame(SpellHost host, SpellBudget budget, GlobalInstance fuelGlobal) {
	}

	private static final class ChicoryAotCardModule implements CompiledCardModule {
		private final String moduleId;
		private final WasmModule instrumentedModule;
		private final Function<Instance, Machine> aotMachineFactory;
		// Per-thread reusable sandbox state supporting re-entrant cascades via frame stack
		private final ThreadLocal<WorkerInstance> threadWorker;

		ChicoryAotCardModule(
				String moduleId,
				WasmModule instrumentedModule,
				Function<Instance, Machine> aotMachineFactory
		) {
			this.moduleId = moduleId;
			this.instrumentedModule = instrumentedModule;
			this.aotMachineFactory = aotMachineFactory;
			this.threadWorker = ThreadLocal.withInitial(() -> new WorkerInstance(instrumentedModule, aotMachineFactory));
		}

		@Override
		public String moduleId() {
			return moduleId;
		}

		@Override
		public CompiledScriptArtifact.ArtifactKind kind() {
			return CompiledScriptArtifact.ArtifactKind.WASM_BINARY;
		}

		@Override
		public Set<String> entryPointNames() {
			var exports = instrumentedModule.exportSection();
			if (exports == null) {
				return Set.of();
			}
			Set<String> names = new LinkedHashSet<>();
			for (int i = 0; i < exports.exportCount(); i++) {
				var exp = exports.getExport(i);
				if (exp.exportType() == com.dylibso.chicory.wasm.types.ExternalType.FUNCTION
						&& !exp.name().startsWith("__")) {
					names.add(exp.name());
				}
			}
			return Collections.unmodifiableSet(names);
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
			WorkerInstance worker = threadWorker.get();
			// If this exact Wasm module is re-entered synchronously on the same thread (e.g. Rolling Fireball
			// triggering Valdris's death enchantment in the SAME Wasm module), share the worker's linear memory
			// or isolate fuel shuttle cleanly via the worker's frame stack!
			worker.invoke(moduleId, host, budget, entryPoint, playerId, sourceHandle, targetHandle, value);
		}
	}

	private static final class WorkerInstance {
		private final Deque<ActiveCallFrame> frameStack = new ArrayDeque<>(4);
		private final Instance instance;
		private final GlobalInstance fuelGlobal;
		private final ExportFunction arenaResetFn;

		WorkerInstance(WasmModule module, Function<Instance, Machine> aotMachineFactory) {
			ImportValues imports = ImportValues.builder()
					.addFunction(buildHostFunctions())
					.build();
			this.instance = Instance.builder(module)
					.withImportValues(imports)
					.withMemoryFactory(limits -> {
						int initial = Math.min(limits.initialPages(), SorobanWasmInstrumenter.MAX_MEMORY_PAGES);
						if (limits.initialPages() > SorobanWasmInstrumenter.MAX_MEMORY_PAGES) {
							throw new SpellTrapError(
									SpellTrapError.Kind.MEMORY_BUDGET_EXHAUSTED,
									"Wasm initial memory pages (" + limits.initialPages() + ") exceed maximum "
											+ SorobanWasmInstrumenter.MAX_MEMORY_PAGES);
						}
						int max = limits.maximumPages() > 0
								? Math.min(limits.maximumPages(), SorobanWasmInstrumenter.MAX_MEMORY_PAGES)
								: SorobanWasmInstrumenter.MAX_MEMORY_PAGES;
						return new ByteArrayMemory(new MemoryLimits(initial, Math.max(initial, max)));
					})
					.withMachineFactory(aotMachineFactory)
					.build();
			this.fuelGlobal = instance.exports().global(SorobanWasmInstrumenter.FUEL_GLOBAL_EXPORT);
			ExportFunction reset = null;
			try {
				reset = instance.export("__ss_arena_reset");
			} catch (RuntimeException ignored) {
			}
			this.arenaResetFn = reset;
		}

		void invoke(
				String moduleId,
				SpellHost host,
				SpellBudget budget,
				String entryPoint,
				int playerId,
				int sourceHandle,
				int targetHandle,
				int value
		) {
			final ExportFunction exportFn;
			try {
				exportFn = instance.export(entryPoint);
			} catch (RuntimeException e) {
				throw new SpellTrapError(
						SpellTrapError.Kind.EXECUTION_TRAP,
						"Unknown Wasm export '" + entryPoint + "' on module " + moduleId,
						e);
			}

			ActiveCallFrame frame = new ActiveCallFrame(host, budget, fuelGlobal);
			frameStack.push(frame);
			long leased = budget.leaseFuelToVm();
			fuelGlobal.setValue(leased);
			try {
				exportFn.apply(playerId, sourceHandle, targetHandle, value);
				budget.returnFuelFromVm(fuelGlobal.getValue());
			} catch (SpellTrapError trap) {
				// Ensure budget lease flag is cleared if trap originated inside a host callback or Wasm trap
				budget.returnFuelFromVm(Math.max(0L, fuelGlobal.getValue()));
				throw trap;
			} catch (ChicoryException ce) {
				long remaining = fuelGlobal.getValue();
				if (remaining < 0) {
					budget.returnFuelFromVm(remaining);
					throw new SpellTrapError(
							SpellTrapError.Kind.CPU_FUEL_EXHAUSTED,
							"WebAssembly basic-block CPU fuel exhausted in " + moduleId + "/" + entryPoint,
							ce);
				}
				budget.returnFuelFromVm(remaining);
				throw new SpellTrapError(
						SpellTrapError.Kind.EXECUTION_TRAP,
						"WebAssembly runtime trap in " + moduleId + "/" + entryPoint + ": " + ce.getMessage(),
						ce);
			} catch (RuntimeException re) {
				budget.returnFuelFromVm(Math.max(0L, fuelGlobal.getValue()));
				throw new SpellTrapError(
						SpellTrapError.Kind.EXECUTION_TRAP,
						"WebAssembly execution error in " + moduleId + "/" + entryPoint + ": " + re.getMessage(),
						re);
			} finally {
				frameStack.pop();
				if (frameStack.isEmpty() && arenaResetFn != null) {
					// Soroban CAP-0046-10 arena reclamation: once the outermost Wasm frame on this worker unwinds,
					// reset the bump-allocator offset in O(1) so long GSVB searches use constant linear memory.
					fuelGlobal.setValue(64L);
					try {
						arenaResetFn.apply();
					} catch (RuntimeException ignored) {
					}
					fuelGlobal.setValue(0L);
				}
			}
		}

		/**
		 * Executes a {@link SpellHost} callback wrapped in Stellar Soroban's 8-step fuel shuttle:
		 * 1) return consumed Wasm fuel to {@link SpellBudget},
		 * 2) run host logic (which charges CAP-0046-10 host cost &amp; may re-enter nested Wasm/JVM triggers),
		 * 3) lease residual {@link SpellBudget} back into Wasm {@code $__soroban_fuel}.
		 */
		private long[] shuttle(Supplier<long[]> hostAction) {
			ActiveCallFrame frame = frameStack.peek();
			if (frame == null) {
				throw new SpellTrapError(SpellTrapError.Kind.SECURITY_VIOLATION, "Wasm host callback invoked outside active frame");
			}
			frame.budget().returnFuelFromVm(frame.fuelGlobal().getValue());
			boolean reLeased = false;
			try {
				long[] result = hostAction.get();
				long nextFuel = frame.budget().leaseFuelToVm();
				frame.fuelGlobal().setValue(nextFuel);
				reLeased = true;
				return result;
			} finally {
				if (!reLeased) {
					frame.fuelGlobal().setValue(0L);
				}
			}
		}

		private SpellHost h() {
			ActiveCallFrame f = frameStack.peek();
			if (f == null) {
				throw new SpellTrapError(SpellTrapError.Kind.SECURITY_VIOLATION, "No active SpellHost on Wasm worker");
			}
			return f.host();
		}

		private HostFunction[] buildHostFunctions() {
			return new HostFunction[]{
					// Standard AssemblyScript runtime abort hook (`env.abort(msgPtr, filePtr, line, col)`)
					new HostFunction(
							"env",
							"abort",
							List.of(ValType.I32, ValType.I32, ValType.I32, ValType.I32),
							List.of(),
							(_inst, args) -> {
								throw new SpellTrapError(
										SpellTrapError.Kind.EXECUTION_TRAP,
										"AssemblyScript abort() at line " + (int) args[2] + ":" + (int) args[3]);
							}),
					new HostFunction(
							IMPORT_MODULE,
							"player_entity",
							List.of(ValType.I32),
							List.of(ValType.I32),
							(_inst, args) -> shuttle(() -> new long[]{h().playerEntity((int) args[0])})),
					new HostFunction(
							IMPORT_MODULE,
							"enemy_hero",
							List.of(ValType.I32),
							List.of(ValType.I32),
							(_inst, args) -> shuttle(() -> new long[]{h().enemyHero((int) args[0])})),
					new HostFunction(
							IMPORT_MODULE,
							"owner_of",
							List.of(ValType.I32),
							List.of(ValType.I32),
							(_inst, args) -> shuttle(() -> new long[]{h().ownerOf((int) args[0])})),
					new HostFunction(
							IMPORT_MODULE,
							"hp",
							List.of(ValType.I32),
							List.of(ValType.I32),
							(_inst, args) -> shuttle(() -> new long[]{h().hp((int) args[0])})),
					new HostFunction(
							IMPORT_MODULE,
							"attack",
							List.of(ValType.I32),
							List.of(ValType.I32),
							(_inst, args) -> shuttle(() -> new long[]{h().attack((int) args[0])})),
					new HostFunction(
							IMPORT_MODULE,
							"is_destroyed",
							List.of(ValType.I32),
							List.of(ValType.I32),
							(_inst, args) -> shuttle(() -> new long[]{h().isDestroyed((int) args[0]) ? 1 : 0})),
					new HostFunction(
							IMPORT_MODULE,
							"source_card_id",
							List.of(ValType.I32, ValType.I32, ValType.I32),
							List.of(ValType.I32),
							(inst, args) -> shuttle(() -> {
								String s = h().sourceCardId((int) args[0]);
								byte[] utf8 = s.getBytes(StandardCharsets.UTF_8);
								int maxLen = Math.max(0, Math.min(256, (int) args[2]));
								int len = Math.min(utf8.length, maxLen);
								if (len > 0) {
									inst.memory().write((int) args[1], utf8, 0, len);
								}
								return new long[]{len};
							})),
					new HostFunction(
							IMPORT_MODULE,
							"zone_entities",
							List.of(ValType.I32, ValType.I32, ValType.I32, ValType.I32),
							List.of(ValType.I32),
							(inst, args) -> shuttle(() -> {
								int kind = (int) args[0];
								int argId = (int) args[1];
								int outPtr = (int) args[2];
								int maxCount = Math.max(0, Math.min(128, (int) args[3]));
								int[] handles = switch (kind) {
									case 0 -> h().battlefieldMinions(argId);
									case 1 -> h().handCards(argId);
									case 2 -> h().deckCards(argId);
									case 3 -> h().aliveAdjacentMinions(argId);
									default -> new int[0];
								};
								int n = Math.min(handles.length, maxCount);
								for (int i = 0; i < n; i++) {
									inst.memory().writeI32(outPtr + i * 4, handles[i]);
								}
								return new long[]{n};
							})),
					new HostFunction(
							IMPORT_MODULE,
							"compute_spell_damage",
							List.of(ValType.I32, ValType.I32, ValType.I32),
							List.of(ValType.I32),
							(_inst, args) -> shuttle(() -> new long[]{
									h().computeSpellDamage((int) args[0], (int) args[1], (int) args[2])
							})),
					new HostFunction(
							IMPORT_MODULE,
							"deal_magical_damage",
							List.of(ValType.I32, ValType.I32, ValType.I32, ValType.I32),
							List.of(),
							(_inst, args) -> shuttle(() -> {
								h().dealMagicalDamage((int) args[0], (int) args[1], (int) args[2], (int) args[3]);
								return null;
							})),
					new HostFunction(
							IMPORT_MODULE,
							"mark_as_destroyed",
							List.of(ValType.I32, ValType.I32),
							List.of(),
							(_inst, args) -> shuttle(() -> {
								h().markAsDestroyed((int) args[0], (int) args[1]);
								return null;
							})),
					new HostFunction(
							IMPORT_MODULE,
							"remove_card",
							List.of(ValType.I32),
							List.of(),
							(_inst, args) -> shuttle(() -> {
								h().removeCard((int) args[0]);
								return null;
							})),
					new HostFunction(
							IMPORT_MODULE,
							"draw_cards",
							List.of(ValType.I32, ValType.I32),
							List.of(),
							(_inst, args) -> shuttle(() -> {
								h().drawCards((int) args[0], (int) args[1]);
								return null;
							})),
					new HostFunction(
							IMPORT_MODULE,
							"cast_child_damage_spell",
							List.of(ValType.I32, ValType.I32, ValType.I32, ValType.I32),
							List.of(),
							(_inst, args) -> shuttle(() -> {
								h().castChildDamageSpell((int) args[0], (int) args[1], (int) args[2], (int) args[3]);
								return null;
							})),
					new HostFunction(
							IMPORT_MODULE,
							"random_int",
							List.of(ValType.I32),
							List.of(ValType.I32),
							(_inst, args) -> shuttle(() -> new long[]{h().randomInt((int) args[0])})),
					new HostFunction(
							IMPORT_MODULE,
							"ensure_enchantment",
							List.of(
									ValType.I32, ValType.I32,
									ValType.I32, ValType.I32,
									ValType.I32, ValType.I32,
									ValType.I32, ValType.I32),
							List.of(ValType.I32),
							(inst, args) -> shuttle(() -> {
								String tag = readBoundedUtf8(inst, (int) args[2], (int) args[3]);
								String ev = readBoundedUtf8(inst, (int) args[4], (int) args[5]);
								String uri = readBoundedUtf8(inst, (int) args[6], (int) args[7]);
								return new long[]{h().ensureEnchantment((int) args[0], (int) args[1], tag, ev, uri)};
							})),
					new HostFunction(
							IMPORT_MODULE,
							"add_enchantment_counter",
							List.of(ValType.I32, ValType.I32, ValType.I32, ValType.I32),
							List.of(ValType.I32),
							(inst, args) -> shuttle(() -> {
								String key = readBoundedUtf8(inst, (int) args[1], (int) args[2]);
								return new long[]{h().addEnchantmentCounter((int) args[0], key, (int) args[3])};
							})),
					new HostFunction(
							IMPORT_MODULE,
							"get_enchantment_counter",
							List.of(ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32),
							List.of(ValType.I32),
							(inst, args) -> shuttle(() -> {
								String tag = readBoundedUtf8(inst, (int) args[1], (int) args[2]);
								String key = readBoundedUtf8(inst, (int) args[3], (int) args[4]);
								return new long[]{h().getEnchantmentCounter((int) args[0], tag, key)};
							}))
			};
		}

		private static String readBoundedUtf8(Instance inst, int ptr, int len) {
			if (len <= 0) {
				return "";
			}
			int clamped = Math.min(len, 256);
			return inst.memory().readString(ptr, clamped);
		}
	}
}
