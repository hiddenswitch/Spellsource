package net.demilich.metastone.game.scripting;

import com.dylibso.chicory.wasm.Encoding;
import com.dylibso.chicory.wasm.Parser;
import com.dylibso.chicory.wasm.WasmModule;
import com.dylibso.chicory.wasm.WasmWriter;
import com.dylibso.chicory.wasm.types.AnnotatedInstruction;
import com.dylibso.chicory.wasm.types.ExportSection;
import com.dylibso.chicory.wasm.types.ExternalType;
import com.dylibso.chicory.wasm.types.FunctionBody;
import com.dylibso.chicory.wasm.types.FunctionType;
import com.dylibso.chicory.wasm.types.OpCode;
import com.dylibso.chicory.wasm.types.RawSection;
import com.dylibso.chicory.wasm.types.SectionId;
import com.dylibso.chicory.wasm.types.ValType;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Stellar Soroban-style (CAP-0046-01 &amp; CAP-0046-10) WebAssembly validator and load-time
 * basic-block fuel injector for Path 2 ({@code asc} AssemblyScript / Wasm &rarr; Chicory AOT).
 * <p>
 * Card authors never write manual {@code consume_fuel} calls. Before passing a user's {@code .wasm}
 * module to Chicory's {@code MachineFactoryCompiler}, this pass:
 * <ol>
 *   <li>Enforces CAP-0046-01 structural &amp; determinism rules: rejects {@code f32}/{@code f64}
 *       floating-point and SIMD {@code v128} types/instructions and caps binary size, function
 *       count, and total instructions to prevent compiler-bomb DoS.</li>
 *   <li>Appends a synthetic mutable {@code i64} global (exported solely to the host as
 *       {@link #FUEL_GLOBAL_EXPORT}) without shifting any existing function, global, table, or
 *       memory index.</li>
 *   <li>Injects an inline, zero-FFI basic-block fuel decrement &amp; {@code < 0 -> unreachable}
 *       trap at every function entry and every {@code LOOP} header, then re-parses through
 *       Chicory's full WebAssembly spec validator.</li>
 * </ol>
 */
public final class SorobanWasmInstrumenter {
	public static final String FUEL_GLOBAL_EXPORT = "__soroban_fuel";
	public static final int MAX_WASM_BYTES = 512 * 1024;
	public static final int MAX_FUNCTIONS = 512;
	public static final int MAX_INSTRUCTIONS = 100_000;
	public static final int MAX_MEMORY_PAGES = 32; // 2 MiB hard ceiling
	private static final long INITIAL_START_FUEL = 10_000L;

	private SorobanWasmInstrumenter() {
	}

	/**
	 * Performs full CAP-0046-01 determinism validation, basic-block fuel injection, and WebAssembly
	 * spec verification without exposing Chicory internal types across module boundaries.
	 */
	public static void validateOnly(byte[] rawWasmBytes) {
		validateAndInstrument(rawWasmBytes);
	}

	public static WasmModule validateAndInstrument(byte[] rawWasmBytes) {
		if (rawWasmBytes == null || rawWasmBytes.length < 8) {
			throw new SpellTrapError(SpellTrapError.Kind.SECURITY_VIOLATION, "Invalid or empty WebAssembly binary");
		}
		if (rawWasmBytes.length > MAX_WASM_BYTES) {
			throw new SpellTrapError(
					SpellTrapError.Kind.SECURITY_VIOLATION,
					"WebAssembly binary size (" + rawWasmBytes.length + ") exceeds limit of " + MAX_WASM_BYTES);
		}

		final WasmModule parsed;
		try {
			parsed = Parser.parse(rawWasmBytes);
		} catch (RuntimeException e) {
			throw new SpellTrapError(
					SpellTrapError.Kind.SECURITY_VIOLATION,
					"WebAssembly validation failed: " + e.getMessage(),
					e);
		}

		validateDeterminismAndLimits(parsed);

		int importedGlobals = parsed.importSection().count(ExternalType.GLOBAL);
		int definedGlobals = parsed.globalSection().globalCount();
		int fuelGlobalIdx = importedGlobals + definedGlobals;

		List<RawSection> rawSections = new ArrayList<>();
		Parser.parseWithoutDecoding(rawWasmBytes, sec -> rawSections.add((RawSection) sec));

		WasmWriter writer = new WasmWriter();
		boolean wroteGlobal = false;
		boolean wroteExport = false;

		for (RawSection sec : rawSections) {
			int id = sec.sectionId();
			// In canonical Wasm binary order: GLOBAL=6, EXPORT=7, START=8, ELEMENT=9, CODE=10.
			if (!wroteGlobal && id > SectionId.GLOBAL) {
				writer.writeSection(SectionId.GLOBAL, buildAmendedGlobalSection(new byte[0], 0));
				wroteGlobal = true;
			}
			if (!wroteExport && id > SectionId.EXPORT) {
				writer.writeSection(SectionId.EXPORT, buildAmendedExportSection(new byte[0], 0, fuelGlobalIdx));
				wroteExport = true;
			}

			if (id == SectionId.GLOBAL) {
				writer.writeSection(SectionId.GLOBAL, buildAmendedGlobalSection(sec.contents(), definedGlobals));
				wroteGlobal = true;
			} else if (id == SectionId.EXPORT) {
				writer.writeSection(
						SectionId.EXPORT,
						buildAmendedExportSection(sec.contents(), parsed.exportSection().exportCount(), fuelGlobalIdx));
				wroteExport = true;
			} else if (id == SectionId.CODE) {
				int codePayloadOffsetInFile = findSubArrayOffset(rawWasmBytes, sec.contents());
				writer.writeSection(
						SectionId.CODE,
						instrumentCodeSection(sec.contents(), codePayloadOffsetInFile, parsed, fuelGlobalIdx));
			} else if (id != SectionId.CUSTOM) {
				// Strip custom debug/name sections so untrusted metadata cannot bloat AOT compilation
				writer.writeSection(sec);
			}
		}

		if (!wroteGlobal) {
			writer.writeSection(SectionId.GLOBAL, buildAmendedGlobalSection(new byte[0], 0));
		}
		if (!wroteExport) {
			writer.writeSection(SectionId.EXPORT, buildAmendedExportSection(new byte[0], 0, fuelGlobalIdx));
		}

		byte[] instrumentedBytes = writer.bytes();
		try {
			return Parser.parse(instrumentedBytes);
		} catch (RuntimeException e) {
			throw new SpellTrapError(
					SpellTrapError.Kind.SECURITY_VIOLATION,
					"Instrumented WebAssembly failed spec validation: " + e.getMessage(),
					e);
		}
	}

	private static void validateDeterminismAndLimits(WasmModule module) {
		for (FunctionType ft : module.typeSection().types()) {
			for (ValType p : ft.params()) {
				rejectNonDeterministicType(p, "function parameter");
			}
			for (ValType r : ft.returns()) {
				rejectNonDeterministicType(r, "function return");
			}
		}
		for (int i = 0; i < module.globalSection().globalCount(); i++) {
			rejectNonDeterministicType(module.globalSection().getGlobal(i).valueType(), "global");
		}

		ExportSection exports = module.exportSection();
		for (int i = 0; i < exports.exportCount(); i++) {
			if (FUEL_GLOBAL_EXPORT.equals(exports.getExport(i).name())) {
				throw new SpellTrapError(
						SpellTrapError.Kind.SECURITY_VIOLATION,
						"Guest WebAssembly module must not export reserved symbol " + FUEL_GLOBAL_EXPORT);
			}
		}

		int funcCount = module.codeSection().functionBodyCount();
		if (funcCount > MAX_FUNCTIONS) {
			throw new SpellTrapError(
					SpellTrapError.Kind.SECURITY_VIOLATION,
					"WebAssembly function count (" + funcCount + ") exceeds limit of " + MAX_FUNCTIONS);
		}

		int totalInsns = 0;
		for (int f = 0; f < funcCount; f++) {
			FunctionBody body = module.codeSection().getFunctionBody(f);
			for (ValType local : body.localTypes()) {
				rejectNonDeterministicType(local, "local variable");
			}
			for (AnnotatedInstruction insn : body.instructions()) {
				totalInsns++;
				if (totalInsns > MAX_INSTRUCTIONS) {
					throw new SpellTrapError(
							SpellTrapError.Kind.SECURITY_VIOLATION,
							"WebAssembly total instruction count exceeds limit of " + MAX_INSTRUCTIONS);
				}
				String opName = insn.opcode().name();
				if (opName.startsWith("F32_")
						|| opName.startsWith("F64_")
						|| opName.startsWith("V128_")
						|| opName.contains("_F32")
						|| opName.contains("_F64")) {
					throw new SpellTrapError(
							SpellTrapError.Kind.SECURITY_VIOLATION,
							"CAP-0046-01 determinism violation: floating-point / SIMD opcode prohibited: " + opName);
				}
			}
		}
	}

	private static void rejectNonDeterministicType(ValType type, String location) {
		if (type.equals(ValType.F32) || type.equals(ValType.F64) || type.equals(ValType.V128)) {
			throw new SpellTrapError(
					SpellTrapError.Kind.SECURITY_VIOLATION,
					"CAP-0046-01 determinism violation: floating-point / SIMD type prohibited in " + location);
		}
	}

	private static byte[] buildAmendedGlobalSection(byte[] existingPayload, int existingCount) {
		ByteArrayOutputStream out = new ByteArrayOutputStream(existingPayload.length + 16);
		WasmWriter.writeVarUInt32(out, existingCount + 1);
		if (existingCount > 0 && existingPayload.length > 0) {
			ByteBuffer buf = ByteBuffer.wrap(existingPayload);
			Encoding.readVarUInt32(buf);
			out.write(existingPayload, buf.position(), existingPayload.length - buf.position());
		}
		// Append mutable i64 global initialized to INITIAL_START_FUEL:
		// valtype=i64 (0x7E), mut=var (0x01), expr=[i64.const (0x42), s64_leb128(INITIAL_START_FUEL), end (0x0B)]
		out.write(0x7E);
		out.write(0x01);
		out.write(0x42);
		writeVarSInt64(out, INITIAL_START_FUEL);
		out.write(0x0B);
		return out.toByteArray();
	}

	private static byte[] buildAmendedExportSection(byte[] existingPayload, int existingCount, int fuelGlobalIdx) {
		ByteArrayOutputStream out = new ByteArrayOutputStream(existingPayload.length + 32);
		WasmWriter.writeVarUInt32(out, existingCount + 1);
		if (existingCount > 0 && existingPayload.length > 0) {
			ByteBuffer buf = ByteBuffer.wrap(existingPayload);
			Encoding.readVarUInt32(buf);
			out.write(existingPayload, buf.position(), existingPayload.length - buf.position());
		}
		byte[] nameBytes = FUEL_GLOBAL_EXPORT.getBytes(StandardCharsets.UTF_8);
		WasmWriter.writeVarUInt32(out, nameBytes.length);
		out.writeBytes(nameBytes);
		out.write(0x03); // ExternalType.GLOBAL = 0x03
		WasmWriter.writeVarUInt32(out, fuelGlobalIdx);
		return out.toByteArray();
	}

	private static byte[] instrumentCodeSection(
			byte[] rawCodePayload,
			int codePayloadFileOffset,
			WasmModule parsed,
			int fuelGlobalIdx
	) {
		ByteBuffer buf = ByteBuffer.wrap(rawCodePayload);
		int funcCount = (int) Encoding.readVarUInt32(buf);
		ByteArrayOutputStream sectionOut = new ByteArrayOutputStream(rawCodePayload.length + funcCount * 32);
		WasmWriter.writeVarUInt32(sectionOut, funcCount);

		for (int f = 0; f < funcCount; f++) {
			int bodySize = (int) Encoding.readVarUInt32(buf);
			int bodyStartInCode = buf.position();
			int bodyEndInCode = bodyStartInCode + bodySize;

			FunctionBody parsedBody = parsed.codeSection().getFunctionBody(f);
			List<AnnotatedInstruction> insns = parsedBody.instructions();

			// Collect splice points (offset inside rawCodePayload -> basic-block instruction weight)
			List<SplicePoint> splices = new ArrayList<>(4);
			if (!insns.isEmpty()) {
				int firstOffsetInCode = insns.get(0).address() - codePayloadFileOffset;
				splices.add(new SplicePoint(firstOffsetInCode, computeBlockWeight(insns, 0)));

				for (int i = 0; i < insns.size(); i++) {
					if (insns.get(i).opcode() == OpCode.LOOP && i + 1 < insns.size()) {
						int afterLoopHeaderInCode = insns.get(i + 1).address() - codePayloadFileOffset;
						splices.add(new SplicePoint(afterLoopHeaderInCode, computeBlockWeight(insns, i + 1)));
					}
				}
			}

			ByteArrayOutputStream bodyOut = new ByteArrayOutputStream(bodySize + splices.size() * 20);
			int cursor = bodyStartInCode;
			for (SplicePoint sp : splices) {
				if (sp.offsetInCode < cursor || sp.offsetInCode > bodyEndInCode) {
					throw new SpellTrapError(
							SpellTrapError.Kind.SECURITY_VIOLATION,
							"Malformed Wasm function body splice offset in function " + f);
				}
				bodyOut.write(rawCodePayload, cursor, sp.offsetInCode - cursor);
				bodyOut.writeBytes(encodeFuelSnippet(fuelGlobalIdx, sp.weight));
				cursor = sp.offsetInCode;
			}
			bodyOut.write(rawCodePayload, cursor, bodyEndInCode - cursor);

			byte[] newBodyBytes = bodyOut.toByteArray();
			WasmWriter.writeVarUInt32(sectionOut, newBodyBytes.length);
			sectionOut.writeBytes(newBodyBytes);

			buf.position(bodyEndInCode);
		}
		return sectionOut.toByteArray();
	}

	private record SplicePoint(int offsetInCode, int weight) {
	}

	private static int computeBlockWeight(List<AnnotatedInstruction> insns, int startIdx) {
		int weight = 0;
		for (int i = startIdx; i < insns.size(); i++) {
			weight++;
			OpCode op = insns.get(i).opcode();
			if (op == OpCode.LOOP
					|| op == OpCode.IF
					|| op == OpCode.ELSE
					|| op == OpCode.END
					|| op == OpCode.BR
					|| op == OpCode.BR_IF
					|| op == OpCode.BR_TABLE
					|| op == OpCode.CALL
					|| op == OpCode.CALL_INDIRECT
					|| op == OpCode.RETURN) {
				break;
			}
		}
		return Math.max(1, weight);
	}

	private static byte[] encodeFuelSnippet(int fuelGlobalIdx, int weight) {
		ByteArrayOutputStream out = new ByteArrayOutputStream(20);
		// global.get $fuel
		out.write(0x23);
		WasmWriter.writeVarUInt32(out, fuelGlobalIdx);
		// i64.const <weight>
		out.write(0x42);
		writeVarSInt64(out, Math.max(1, weight));
		// i64.sub
		out.write(0x7D);
		// global.set $fuel
		out.write(0x24);
		WasmWriter.writeVarUInt32(out, fuelGlobalIdx);
		// global.get $fuel
		out.write(0x23);
		WasmWriter.writeVarUInt32(out, fuelGlobalIdx);
		// i64.const 0
		out.write(0x42);
		out.write(0x00);
		// i64.lt_s
		out.write(0x53);
		// if (empty blocktype 0x40) -> unreachable -> end
		out.write(0x04);
		out.write(0x40);
		out.write(0x00);
		out.write(0x0B);
		return out.toByteArray();
	}

	private static void writeVarSInt64(ByteArrayOutputStream out, long value) {
		long v = value;
		boolean more = true;
		while (more) {
			int b = (int) (v & 0x7FL);
			v >>= 7;
			boolean signBitSet = (b & 0x40) != 0;
			if ((v == 0 && !signBitSet) || (v == -1 && signBitSet)) {
				more = false;
			} else {
				b |= 0x80;
			}
			out.write(b);
		}
	}

	private static int findSubArrayOffset(byte[] outer, byte[] inner) {
		if (inner.length == 0) {
			return 0;
		}
		outerLoop:
		for (int i = outer.length - inner.length; i >= 8; i--) {
			if (outer[i] == inner[0]) {
				for (int j = 1; j < inner.length; j++) {
					if (outer[i + j] != inner[j]) {
						continue outerLoop;
					}
				}
				return i;
			}
		}
		throw new SpellTrapError(SpellTrapError.Kind.SECURITY_VIOLATION, "Could not locate Wasm Code section offset");
	}
}
