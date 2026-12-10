package net.demilich.metastone.game.scripting;

import java.lang.classfile.ClassElement;
import java.lang.classfile.ClassFile;
import java.lang.classfile.ClassModel;
import java.lang.classfile.CodeBuilder;
import java.lang.classfile.CodeElement;
import java.lang.classfile.CodeModel;
import java.lang.classfile.FieldModel;
import java.lang.classfile.Instruction;
import java.lang.classfile.MethodElement;
import java.lang.classfile.MethodModel;
import java.lang.classfile.Opcode;
import java.lang.classfile.TypeKind;
import java.lang.classfile.instruction.BranchInstruction;
import java.lang.classfile.instruction.ExceptionCatch;
import java.lang.classfile.instruction.FieldInstruction;
import java.lang.classfile.instruction.InvokeDynamicInstruction;
import java.lang.classfile.instruction.InvokeInstruction;
import java.lang.classfile.instruction.LookupSwitchInstruction;
import java.lang.classfile.instruction.NewMultiArrayInstruction;
import java.lang.classfile.instruction.NewObjectInstruction;
import java.lang.classfile.instruction.NewPrimitiveArrayInstruction;
import java.lang.classfile.instruction.NewReferenceArrayInstruction;
import java.lang.classfile.instruction.ReturnInstruction;
import java.lang.classfile.instruction.TableSwitchInstruction;
import java.lang.classfile.instruction.ThrowInstruction;
import java.lang.constant.ClassDesc;
import java.lang.constant.ConstantDescs;
import java.lang.constant.MethodTypeDesc;
import java.lang.reflect.AccessFlag;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/**
 * Closed-world JDK 25 {@link java.lang.classfile} verifier and Soroban-style deterministic
 * CPU-fuel &amp; pre-allocation memory-budget bytecode instrumentor for Path 1 card scripts
 * (compiled from Java 25 or {@code @CompileStatic @POJO} Groovy 4).
 * <p>
 * Security &amp; determinism guarantees enforced <em>before</em> class loading:
 * <ul>
 *   <li><b>Closed-world symbol allowlist</b>: Only {@link SpellHost}, the module's own classes,
 *       and a small set of deterministic value methods on {@code Object}, {@code String},
 *       {@code Math}, {@code Integer}/{@code Long}/{@code Boolean}, and {@code Objects} may be
 *       referenced. {@code Object.getClass()}, {@code Object.hashCode()} (non-deterministic
 *       identity hash), {@code Class}, {@code System}, {@code Thread}, {@code MethodHandles},
 *       {@code File}, {@code GameContext}, and {@code GameLogic} are rejected at verification time.</li>
 *   <li><b>Stateless class invariant</b>: Mutable {@code static} fields and {@code finalize()} are
 *       prohibited so all card state lives in cloned {@code ScriptEnchantment} counters.</li>
 *   <li><b>CAP-0046-01 float &amp; lock prohibition</b>: All {@code float}/{@code double} opcodes
 *       and {@code monitorenter}/{@code monitorexit} instructions are rejected.</li>
 *   <li><b>Uncatchable {@link SpellTrapError}</b>: Catching {@code Throwable}, {@code Error},
 *       {@code SpellTrapError}, or catch-all {@code finally} handlers is rejected.</li>
 *   <li><b>Basic-block CPU fuel &amp; pre-allocation heap cap</b>: Coalesces straight-line instruction
 *       weights into {@link SpellBudget#chargeCpu(int)} calls and injects
 *       {@link SpellBudget#chargeArrayAlloc(int, int)} / {@link SpellBudget#chargeObjectAlloc(int)}
 *       <em>before</em> every {@code NEWARRAY}, {@code ANEWARRAY}, and {@code NEW} opcode.</li>
 * </ul>
 */
public final class JvmClassfileSandboxVerifier {
	private static final String SPELL_HOST_INTERNAL = "net/demilich/metastone/game/scripting/SpellHost";
	private static final String SPELL_BUDGET_INTERNAL = "net/demilich/metastone/game/scripting/SpellBudget";
	private static final String SPELL_TRAP_INTERNAL = "net/demilich/metastone/game/scripting/SpellTrapError";

	private static final ClassDesc CD_SPELL_BUDGET = ClassDesc.of("net.demilich.metastone.game.scripting.SpellBudget");
	private static final MethodTypeDesc MTD_CHARGE_CPU = MethodTypeDesc.of(ConstantDescs.CD_void, ConstantDescs.CD_int);
	private static final MethodTypeDesc MTD_CHARGE_OBJ = MethodTypeDesc.of(ConstantDescs.CD_void, ConstantDescs.CD_int);
	private static final MethodTypeDesc MTD_CHARGE_ARR =
			MethodTypeDesc.of(ConstantDescs.CD_int, ConstantDescs.CD_int, ConstantDescs.CD_int);
	private static final MethodTypeDesc MTD_CHECKED_CONCAT =
			MethodTypeDesc.of(ConstantDescs.CD_String, ConstantDescs.CD_String, ConstantDescs.CD_String);

	private static final Set<String> ALLOWED_STRING_METHODS = Set.of(
			"equals", "equalsIgnoreCase", "contentEquals", "length", "isEmpty", "isBlank",
			"charAt", "codePointAt", "indexOf", "lastIndexOf", "startsWith", "endsWith",
			"contains", "compareTo", "hashCode", "substring", "concat", "trim", "strip", "valueOf"
	);

	private static final Set<String> ALLOWED_MATH_METHODS = Set.of(
			"min", "max", "abs", "absExact", "addExact", "subtractExact", "multiplyExact",
			"floorDiv", "floorMod", "clamp"
	);

	private static final Set<String> ALLOWED_BOX_METHODS = Set.of(
			"valueOf", "intValue", "longValue", "booleanValue", "compare", "parseInt",
			"parseLong", "toString", "hashCode", "equals", "numberOfLeadingZeros",
			"numberOfTrailingZeros", "bitCount"
	);

	private JvmClassfileSandboxVerifier() {
	}

	public static byte[] verifyAndInstrument(byte[] rawClassBytes, Set<String> allowedModuleInternalNames) {
		ClassFile cf = ClassFile.of();
		ClassModel model = cf.parse(rawClassBytes);

		String selfInternal = model.thisClass().asInternalName();
		if (!allowedModuleInternalNames.contains(selfInternal)) {
			throw violation("Unexpected class internal name outside module allowlist: " + selfInternal);
		}
		if (model.superclass().isEmpty() || !"java/lang/Object".equals(model.superclass().get().asInternalName())) {
			throw violation("Script class " + selfInternal + " must extend java.lang.Object directly (found "
					+ model.superclass().map(c -> c.asInternalName()).orElse("<none>") + ")");
		}
		for (var iface : model.interfaces()) {
			String ifaceName = iface.asInternalName();
			if (!allowedModuleInternalNames.contains(ifaceName)) {
				throw violation("Disallowed interface implementation on script class: " + ifaceName);
			}
		}

		for (FieldModel field : model.fields()) {
			String desc = field.fieldTypeSymbol().descriptorString();
			checkNoFloatDescriptor(desc, "field " + field.fieldName().stringValue());
			if (field.flags().has(AccessFlag.STATIC) && !field.flags().has(AccessFlag.FINAL)) {
				throw violation("Mutable static field '" + field.fieldName().stringValue()
						+ "' is prohibited; store persistent state in ScriptEnchantment counters");
			}
			if (field.flags().has(AccessFlag.STATIC)) {
				if (!isPrimitiveOrStringDescriptor(desc)) {
					throw violation("Static final field '" + field.fieldName().stringValue()
							+ "' must be a primitive or String constant (found " + desc + ")");
				}
			}
		}

		for (MethodModel method : model.methods()) {
			String mName = method.methodName().stringValue();
			String mDesc = method.methodTypeSymbol().descriptorString();
			if ("finalize".equals(mName)) {
				throw violation("finalize() is prohibited in card scripts");
			}
			checkNoFloatDescriptor(mDesc, "method " + mName);
			if (method.flags().has(AccessFlag.NATIVE) || method.flags().has(AccessFlag.SYNCHRONIZED)) {
				throw violation("native and synchronized methods are prohibited: " + mName);
			}
			if (method.code().isPresent()) {
				verifyMethodBody(selfInternal, mName, method.code().get(), allowedModuleInternalNames);
			}
		}

		return cf.transformClass(model, (classBuilder, classElement) -> {
			if (classElement instanceof MethodModel method && method.code().isPresent()) {
				classBuilder.transformMethod(method, (methodBuilder, methodElement) -> {
					if (methodElement instanceof CodeModel codeModel) {
						methodBuilder.withCode(codeBuilder -> instrumentCode(codeBuilder, codeModel));
					} else {
						methodBuilder.with(methodElement);
					}
				});
			} else {
				classBuilder.with(classElement);
			}
		});
	}

	private static void verifyMethodBody(
			String ownerInternal,
			String methodName,
			CodeModel code,
			Set<String> allowedModuleInternalNames
	) {
		for (ExceptionCatch ec : code.exceptionHandlers()) {
			if (ec.catchType().isEmpty()) {
				throw violation("Catch-all / finally exception handlers are prohibited in "
						+ ownerInternal + "." + methodName + " (prevents intercepting SpellTrapError)");
			}
			String caught = ec.catchType().get().asInternalName();
			if ("java/lang/Throwable".equals(caught)
					|| "java/lang/Error".equals(caught)
					|| "java/lang/VirtualMachineError".equals(caught)
					|| SPELL_TRAP_INTERNAL.equals(caught)) {
				throw violation("Catching " + caught + " is prohibited in " + ownerInternal + "." + methodName);
			}
		}

		for (CodeElement elem : code.elementList()) {
			if (!(elem instanceof Instruction insn)) {
				continue;
			}
			Opcode op = insn.opcode();
			checkAllowedOpcode(op, ownerInternal, methodName);

			switch (insn) {
				case FieldInstruction fi -> {
					String targetOwner = fi.owner().asInternalName();
					checkNoFloatDescriptor(fi.typeSymbol().descriptorString(), "field access " + fi.name().stringValue());
					if (!allowedModuleInternalNames.contains(targetOwner)) {
						throw violation("Disallowed external field access: " + targetOwner + "." + fi.name().stringValue());
					}
				}
				case InvokeInstruction ii -> {
					String targetOwner = ii.owner().asInternalName();
					String targetName = ii.name().stringValue();
					String targetDesc = ii.typeSymbol().descriptorString();
					checkNoFloatDescriptor(targetDesc, "call " + targetOwner + "." + targetName);
					verifyAllowedInvocation(targetOwner, targetName, targetDesc, allowedModuleInternalNames);
				}
				case InvokeDynamicInstruction idi -> {
					String bsmOwnerDesc = idi.bootstrapMethod().owner().descriptorString();
					String bsmName = idi.bootstrapMethod().methodName();
					if (!"Ljava/lang/invoke/StringConcatFactory;".equals(bsmOwnerDesc)
							|| (!"makeConcatWithConstants".equals(bsmName) && !"makeConcat".equals(bsmName))) {
						throw violation("Disallowed invokedynamic bootstrap: " + bsmOwnerDesc + "." + bsmName);
					}
					for (ClassDesc param : idi.typeSymbol().parameterList()) {
						if (!isPrimitiveOrStringDescriptor(param.descriptorString())) {
							throw violation("String concatenation in card scripts only permits primitives and Strings (found "
									+ param.descriptorString() + ")");
						}
					}
				}
				case NewObjectInstruction noi -> {
					String created = noi.className().asInternalName();
					if (!allowedModuleInternalNames.contains(created)) {
						throw violation("Disallowed object instantiation 'new " + created + "'");
					}
				}
				case NewReferenceArrayInstruction nrai -> {
					String comp = nrai.componentType().asInternalName();
					if (!"java/lang/String".equals(comp) && !allowedModuleInternalNames.contains(comp)) {
						throw violation("Disallowed reference array component type: " + comp);
					}
				}
				case NewPrimitiveArrayInstruction npai -> {
					TypeKind tk = npai.typeKind();
					if (tk == TypeKind.FLOAT || tk == TypeKind.DOUBLE) {
						throw violation("Floating-point arrays are prohibited for determinism");
					}
				}
				case NewMultiArrayInstruction _nmai -> {
					throw violation("Multidimensional array opcode MULTIANEWARRAY is prohibited; use 1D arrays");
				}
				default -> {
				}
			}
		}
	}

	private static void verifyAllowedInvocation(
			String owner,
			String name,
			String desc,
			Set<String> allowedModuleInternalNames
	) {
		if (SPELL_BUDGET_INTERNAL.equals(owner)) {
			throw violation("Direct guest calls to SpellBudget are prohibited");
		}
		if (allowedModuleInternalNames.contains(owner) || SPELL_HOST_INTERNAL.equals(owner)) {
			return;
		}
		switch (owner) {
			case "java/lang/Object" -> {
				if (("<init>".equals(name) && "()V".equals(desc))
						|| ("equals".equals(name) && "(Ljava/lang/Object;)Z".equals(desc))) {
					return;
				}
				throw violation("Disallowed Object method '" + name + desc + "' (reflection & identity hashCode are prohibited)");
			}
			case "java/lang/String" -> {
				if (!ALLOWED_STRING_METHODS.contains(name)) {
					throw violation("Disallowed String method: String." + name + desc);
				}
				if ("valueOf".equals(name) && desc.contains("Ljava/lang/Object;")) {
					throw violation("String.valueOf(Object) is prohibited; convert primitives or Strings explicitly");
				}
				return;
			}
			case "java/lang/Math" -> {
				if (!ALLOWED_MATH_METHODS.contains(name)) {
					throw violation("Disallowed Math method: Math." + name + desc);
				}
				return;
			}
			case "java/lang/Integer", "java/lang/Long", "java/lang/Boolean" -> {
				if (!ALLOWED_BOX_METHODS.contains(name)) {
					throw violation("Disallowed wrapper method: " + owner + "." + name + desc);
				}
				return;
			}
			case "java/util/Objects" -> {
				if ("equals".equals(name) || "requireNonNull".equals(name)) {
					return;
				}
				throw violation("Disallowed Objects method: Objects." + name + desc);
			}
			case "java/util/Arrays" -> {
				if (("equals".equals(name) || "fill".equals(name) || "binarySearch".equals(name))
						&& !desc.contains("Ljava/lang/Object;")) {
					return;
				}
				throw violation("Disallowed Arrays method: Arrays." + name + desc);
			}
			default -> throw violation("Disallowed class reference in card script: " + owner + "." + name + desc);
		}
	}

	private static void checkAllowedOpcode(Opcode op, String owner, String method) {
		String name = op.name();
		if (op == Opcode.MONITORENTER || op == Opcode.MONITOREXIT || op == Opcode.JSR || op == Opcode.RET || op == Opcode.JSR_W) {
			throw violation("Prohibited opcode " + name + " in " + owner + "." + method);
		}
		if (name.startsWith("F") || name.startsWith("D")) {
			// Exclude DUP* opcodes starting with 'D'
			if (!name.startsWith("DUP")) {
				throw violation("Floating-point opcode " + name + " is prohibited for CAP-0046-01 determinism in "
						+ owner + "." + method);
			}
		}
		if (op == Opcode.I2F || op == Opcode.I2D || op == Opcode.L2F || op == Opcode.L2D
				|| op == Opcode.F2I || op == Opcode.F2L || op == Opcode.F2D
				|| op == Opcode.D2I || op == Opcode.D2L || op == Opcode.D2F
				|| op == Opcode.FALOAD || op == Opcode.DALOAD || op == Opcode.FASTORE || op == Opcode.DASTORE) {
			throw violation("Floating-point conversion/array opcode " + name + " is prohibited in " + owner + "." + method);
		}
	}

	private static void checkNoFloatDescriptor(String descriptor, String where) {
		for (int i = 0; i < descriptor.length(); i++) {
			char c = descriptor.charAt(i);
			if (c == 'F' || c == 'D') {
				// Make sure we are not inside an L...; class internal name!
				throwIfTopLevelFloat(descriptor, where);
				return;
			}
		}
	}

	private static void throwIfTopLevelFloat(String descriptor, String where) {
		boolean inClassName = false;
		for (int i = 0; i < descriptor.length(); i++) {
			char c = descriptor.charAt(i);
			if (inClassName) {
				if (c == ';') {
					inClassName = false;
				}
			} else if (c == 'L') {
				inClassName = true;
			} else if (c == 'F' || c == 'D') {
				throw violation("Floating-point type prohibited for determinism in " + where + " (" + descriptor + ")");
			}
		}
	}

	private static boolean isPrimitiveOrStringDescriptor(String desc) {
		return switch (desc) {
			case "Z", "B", "C", "S", "I", "J", "Ljava/lang/String;" -> true;
			default -> false;
		};
	}

	private static void instrumentCode(CodeBuilder out, CodeModel code) {
		List<CodeElement> elements = code.elementList();
		// Charge method-entry fuel so mutual/direct recursion always consumes budget immediately
		emitChargeCpu(out, 2);

		int pendingBasicBlockWeight = 0;
		for (CodeElement elem : elements) {
			if (elem instanceof Instruction insn) {
				pendingBasicBlockWeight++;
				boolean flushBeforeInsn = insn instanceof BranchInstruction
						|| insn instanceof LookupSwitchInstruction
						|| insn instanceof TableSwitchInstruction
						|| insn instanceof ReturnInstruction
						|| insn instanceof ThrowInstruction
						|| insn instanceof InvokeInstruction
						|| insn instanceof InvokeDynamicInstruction;

				if (flushBeforeInsn && pendingBasicBlockWeight > 0) {
					emitChargeCpu(out, pendingBasicBlockWeight);
					pendingBasicBlockWeight = 0;
				}

				// Pre-allocation heap memory metering
				if (insn instanceof NewObjectInstruction) {
					out.loadConstant(48);
					out.invokestatic(CD_SPELL_BUDGET, "chargeObjectAlloc", MTD_CHARGE_OBJ);
					out.with(insn);
				} else if (insn instanceof NewPrimitiveArrayInstruction npai) {
					out.loadConstant(primitiveByteSize(npai.typeKind()));
					out.invokestatic(CD_SPELL_BUDGET, "chargeArrayAlloc", MTD_CHARGE_ARR);
					out.with(insn);
				} else if (insn instanceof NewReferenceArrayInstruction) {
					out.loadConstant(8);
					out.invokestatic(CD_SPELL_BUDGET, "chargeArrayAlloc", MTD_CHARGE_ARR);
					out.with(insn);
				} else if (insn instanceof InvokeDynamicInstruction) {
					out.loadConstant(96);
					out.invokestatic(CD_SPELL_BUDGET, "chargeObjectAlloc", MTD_CHARGE_OBJ);
					out.with(insn);
				} else if (insn instanceof InvokeInstruction ii
						&& "java/lang/String".equals(ii.owner().asInternalName())
						&& "concat".equals(ii.name().stringValue())
						&& "(Ljava/lang/String;)Ljava/lang/String;".equals(ii.typeSymbol().descriptorString())) {
					out.invokestatic(CD_SPELL_BUDGET, "checkedStringConcat", MTD_CHECKED_CONCAT);
				} else if (insn instanceof InvokeInstruction ii
						&& "java/lang/String".equals(ii.owner().asInternalName())
						&& ("substring".equals(ii.name().stringValue()) || "valueOf".equals(ii.name().stringValue()))) {
					out.loadConstant(64);
					out.invokestatic(CD_SPELL_BUDGET, "chargeObjectAlloc", MTD_CHARGE_OBJ);
					out.with(insn);
				} else {
					out.with(insn);
				}
			} else {
				out.with(elem);
			}
		}
	}

	private static void emitChargeCpu(CodeBuilder out, int weight) {
		out.loadConstant(Math.max(1, weight));
		out.invokestatic(CD_SPELL_BUDGET, "chargeCpu", MTD_CHARGE_CPU);
	}

	private static int primitiveByteSize(TypeKind kind) {
		return switch (kind) {
			case BOOLEAN, BYTE -> 1;
			case CHAR, SHORT -> 2;
			case INT, FLOAT -> 4;
			case LONG, DOUBLE -> 8;
			default -> 8;
		};
	}

	private static SpellTrapError violation(String message) {
		return new SpellTrapError(SpellTrapError.Kind.SECURITY_VIOLATION, message);
	}
}
