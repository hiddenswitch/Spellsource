package net.demilich.metastone.game.scripting;

/**
 * Soroban-style (CAP-0046-10) unified deterministic resource budget shared across host calls,
 * re-entrant {@code ScriptEnchantment} trigger cascades, and guest VM instruction fuel for both
 * verified JVM bytecode (Path 1) and Chicory WebAssembly AOT (Path 2).
 */
public final class SpellBudget {
	public static final long DEFAULT_MAX_CPU_UNITS = 50_000L;
	public static final long DEFAULT_MAX_MEMORY_BYTES = 1_048_576L; // 1 MiB
	public static final int DEFAULT_MAX_CALL_DEPTH = 16;

	private static final ThreadLocal<SpellBudget> ACTIVE = new ThreadLocal<>();

	private long cpuRemaining;
	private long memoryUsedBytes;
	private final long maxMemoryBytes;
	private int callDepth;
	private final int maxCallDepth;
	private boolean leasedToVm;
	private long leasedVmBaseline;

	public SpellBudget(long maxCpuUnits, long maxMemoryBytes, int maxCallDepth) {
		this.cpuRemaining = maxCpuUnits;
		this.maxMemoryBytes = maxMemoryBytes;
		this.maxCallDepth = maxCallDepth;
	}

	public static SpellBudget createDefault() {
		return new SpellBudget(DEFAULT_MAX_CPU_UNITS, DEFAULT_MAX_MEMORY_BYTES, DEFAULT_MAX_CALL_DEPTH);
	}

	public static SpellBudget currentOrNull() {
		return ACTIVE.get();
	}

	public static SpellBudget requireCurrent() {
		SpellBudget b = ACTIVE.get();
		if (b == null) {
			throw new SpellTrapError(SpellTrapError.Kind.SECURITY_VIOLATION, "No active SpellBudget bound on thread");
		}
		return b;
	}

	public static void setCurrent(SpellBudget budget) {
		if (budget == null) {
			ACTIVE.remove();
		} else {
			ACTIVE.set(budget);
		}
	}

	public void enterFrame() {
		if (callDepth >= maxCallDepth) {
			throw new SpellTrapError(
					SpellTrapError.Kind.CALL_DEPTH_EXCEEDED,
					"Script re-entrancy / recursion depth exceeded maximum of " + maxCallDepth);
		}
		callDepth++;
	}

	public void exitFrame() {
		if (callDepth > 0) {
			callDepth--;
		}
	}

	public int callDepth() {
		return callDepth;
	}

	public long cpuRemaining() {
		return cpuRemaining;
	}

	public long memoryUsedBytes() {
		return memoryUsedBytes;
	}

	public void chargeHostCpu(long units) {
		if (units <= 0) {
			return;
		}
		if (leasedToVm) {
			throw new SpellTrapError(
					SpellTrapError.Kind.SECURITY_VIOLATION,
					"VM fuel must be returned to host before charging host CPU budget");
		}
		cpuRemaining -= units;
		if (cpuRemaining < 0) {
			throw new SpellTrapError(SpellTrapError.Kind.CPU_FUEL_EXHAUSTED, "Spell CPU fuel budget exhausted during host call");
		}
	}

	public void chargeHostMemory(long bytes) {
		if (bytes <= 0) {
			return;
		}
		if (bytes > maxMemoryBytes - memoryUsedBytes) {
			throw new SpellTrapError(
					SpellTrapError.Kind.MEMORY_BUDGET_EXHAUSTED,
					"Spell memory budget (" + maxMemoryBytes + " bytes) exhausted");
		}
		memoryUsedBytes += bytes;
	}

	/**
	 * Soroban {@code FuelRefillable::add_fuel_to_vm}: transfers the current remaining CPU budget
	 * into a WebAssembly instance's inline {@code $__soroban_fuel} global.
	 */
	public long leaseFuelToVm() {
		if (leasedToVm) {
			throw new SpellTrapError(SpellTrapError.Kind.SECURITY_VIOLATION, "VM fuel already leased");
		}
		if (cpuRemaining < 0) {
			throw new SpellTrapError(SpellTrapError.Kind.CPU_FUEL_EXHAUSTED, "Spell CPU fuel budget exhausted");
		}
		leasedToVm = true;
		leasedVmBaseline = cpuRemaining;
		return leasedVmBaseline;
	}

	/**
	 * Soroban {@code FuelRefillable::return_fuel_to_host}: pulls consumed fuel back from the
	 * WebAssembly instance's {@code $__soroban_fuel} global into the unified host {@link SpellBudget}.
	 */
	public void returnFuelFromVm(long vmFuelRemaining) {
		if (!leasedToVm) {
			return;
		}
		leasedToVm = false;
		long consumed = Math.max(0L, leasedVmBaseline - vmFuelRemaining);
		cpuRemaining -= consumed;
		if (vmFuelRemaining < 0 || cpuRemaining < 0) {
			throw new SpellTrapError(SpellTrapError.Kind.CPU_FUEL_EXHAUSTED, "WebAssembly basic-block CPU fuel exhausted");
		}
	}

	// =========================================================================
	// Static bytecode-injected hooks called directly by Path 1 (Java / Groovy)
	// =========================================================================

	public static void chargeCpu(int units) {
		SpellBudget b = requireCurrent();
		b.cpuRemaining -= Math.max(1, units);
		if (b.cpuRemaining < 0) {
			throw new SpellTrapError(SpellTrapError.Kind.CPU_FUEL_EXHAUSTED, "JVM bytecode basic-block CPU fuel exhausted");
		}
	}

	public static void chargeObjectAlloc(int objectBytes) {
		SpellBudget b = requireCurrent();
		long cost = Math.max(16L, objectBytes);
		if (cost > b.maxMemoryBytes - b.memoryUsedBytes) {
			throw new SpellTrapError(SpellTrapError.Kind.MEMORY_BUDGET_EXHAUSTED, "Object allocation exceeded spell memory budget");
		}
		b.memoryUsedBytes += cost;
	}

	/**
	 * Stack-preserving pre-allocation hook for {@code NEWARRAY} and {@code ANEWARRAY}:
	 * takes {@code count} from top of operand stack, charges {@code 16 + count * elemBytes}
	 * BEFORE the JVM executes the array allocation, and returns {@code count} back onto the stack.
	 */
	public static int chargeArrayAlloc(int count, int elemBytes) {
		if (count < 0) {
			throw new NegativeArraySizeException(Integer.toString(count));
		}
		SpellBudget b = requireCurrent();
		long cost = 16L + (long) count * Math.max(1, elemBytes);
		if (cost > b.maxMemoryBytes - b.memoryUsedBytes) {
			throw new SpellTrapError(
					SpellTrapError.Kind.MEMORY_BUDGET_EXHAUSTED,
					"Array allocation (" + cost + " bytes) exceeded spell memory budget (" + b.maxMemoryBytes + " bytes)");
		}
		b.memoryUsedBytes += cost;
		return count;
	}

	public static String checkedStringConcat(String left, String right) {
		String a = left == null ? "null" : left;
		String b = right == null ? "null" : right;
		long bytes = 24L + ((long) a.length() + b.length()) * 2L;
		requireCurrent().chargeHostMemory(bytes);
		return a.concat(b);
	}
}
