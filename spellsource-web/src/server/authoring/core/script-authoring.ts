import { execFile } from "child_process";
import { createHash } from "crypto";

export type AuthoringScriptLanguage = "java" | "groovy" | "assemblyscript";

export type ScriptArtifactKind = "VERIFIED_JVM_BYTECODE" | "WASM_BINARY";

export interface AuthoringScriptCompileRequest {
  moduleId: string;
  language: AuthoringScriptLanguage;
  source: string;
}

export interface CompiledScriptArtifactEnvelope {
  ok: boolean;
  moduleId: string;
  language: AuthoringScriptLanguage;
  artifactKind?: ScriptArtifactKind;
  primaryClassName?: string | null;
  sha256?: string;
  payloadBytesLength?: number;
  base64Payload?: string;
  auxiliaryClassesBase64?: Record<string, string>;
  exportedEntryPoints: string[];
  lifecycleHooks?: string[];
  compileTimeMs: number;
  diagnostics: string[];
}

export const GAME_LOGIC_PLUGIN_HOOK_NAMES: readonly string[] = [
  "onGameStart",
  "onTurnStart",
  "onTurnEnd",
  "onCardPlayedFromHand",
  "onMinionSummoned",
  "onAfterDamage",
  "onMinionDeathResolved",
  "onEnchantmentAdded",
  "onSpellCasted",
  "onSecretRevealed",
];

const GAME_LOGIC_PLUGIN_HOOK_SET = new Set<string>(GAME_LOGIC_PLUGIN_HOOK_NAMES);

export function extractLifecycleHooks(entryPoints: readonly string[]): string[] {
  return entryPoints.filter((ep) => GAME_LOGIC_PLUGIN_HOOK_SET.has(ep));
}

export interface JvmScriptSandboxDelegate {
  compileJvmScript(req: {
    moduleId: string;
    language: "java" | "groovy";
    source: string;
  }): Promise<{
    ok: boolean;
    artifactKind?: ScriptArtifactKind;
    primaryClassName?: string | null;
    sha256?: string;
    payloadBytesLength?: number;
    base64Payload?: string;
    auxiliaryClassesBase64?: Record<string, string>;
    compileTimeMicros?: number;
    diagnostics: string[];
  }>;
}

/**
 * Canonical AssemblyScript `SpellHost` SDK prelude giving Path 2 (`asc` -> Chicory Wasm AOT)
 * 100% method-name, parameter-order, and capability-handle parity with Path 1 (Java 25 & Groovy 4).
 */
export const ASSEMBLYSCRIPT_SPELL_HOST_PRELUDE = `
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
`;

const AS_EXPORT_HANDLER_RE =
  /^\s*export\s+function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*SpellHost\b([^)]*)\)\s*(?::\s*([A-Za-z0-9_]+))?/gm;

const JVM_ENTRY_POINT_RE =
  /\b(?:public\s+)?static\s+(?:int|void)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*SpellHost\b/g;

export function extractExportedEntryPoints(
  language: AuthoringScriptLanguage,
  source: string
): string[] {
  const names = new Set<string>();
  if (language === "assemblyscript") {
    let match: RegExpExecArray | null;
    const re = new RegExp(AS_EXPORT_HANDLER_RE.source, "gm");
    while ((match = re.exec(source)) !== null) {
      if (match[1]) names.add(match[1]);
    }
    const rawExportRe = /^\s*export\s+function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/gm;
    while ((match = rawExportRe.exec(source)) !== null) {
      if (match[1]) names.add(match[1]);
    }
  } else {
    let match: RegExpExecArray | null;
    const re = new RegExp(JVM_ENTRY_POINT_RE.source, "g");
    while ((match = re.exec(source)) !== null) {
      if (match[1]) names.add(match[1]);
    }
  }
  return Array.from(names);
}

export function transformAssemblyScriptWithSpellHost(userSource: string): {
  transformedSource: string;
  entryPoints: string[];
} {
  const strippedImports = userSource
    .replace(/^\s*import\s+type\s+[^;\n]+;?\s*$/gm, "")
    .replace(/^\s*import\s+\{[^}]*SpellHost[^}]*\}\s+from\s+[^;\n]+;?\s*$/gm, "");

  const entryPoints: string[] = [];
  const wrappers: string[] = [];

  const rewritten = strippedImports.replace(
    AS_EXPORT_HANDLER_RE,
    (_full, fnName: string, apiParam: string, restParams: string, retType?: string) => {
      const effectiveRet = retType ?? "i32";
      const implName = `__ss_impl_${fnName}`;
      entryPoints.push(fnName);
      if (effectiveRet === "void") {
        wrappers.push(
          `export function ${fnName}(playerId: i32, sourceId: i32, targetId: i32, value: i32): i32 {\n` +
            `  ${implName}(__SS_HOST, playerId, sourceId, targetId, value);\n` +
            `  return 1;\n` +
            `}`
        );
      } else {
        wrappers.push(
          `export function ${fnName}(playerId: i32, sourceId: i32, targetId: i32, value: i32): i32 {\n` +
            `  return ${implName}(__SS_HOST, playerId, sourceId, targetId, value);\n` +
            `}`
        );
      }
      return `function ${implName}(${apiParam}: SpellHost${restParams}): ${effectiveRet}`;
    }
  );

  return {
    transformedSource: `${ASSEMBLYSCRIPT_SPELL_HOST_PRELUDE}\n${rewritten}\n${wrappers.join("\n")}\n`,
    entryPoints: entryPoints.length > 0 ? entryPoints : extractExportedEntryPoints("assemblyscript", userSource),
  };
}

const ASC_ARGS = [
  "card_module.ts",
  "-o",
  "card_module.wasm",
  "--optimize",
  "--runtime",
  "stub",
  "--initialMemory",
  "2",
  "--maximumMemory",
  "32",
  "--noExportMemory",
];

async function runAscCompileInMemory(
  transformedSource: string
): Promise<{ wasmBytes: Uint8Array | null; errorText: string }> {
  // asc is ESM-only. Run it through Node's ESM loader for both the web server and tests.
  const runnerScript = [
    'import asc from "assemblyscript/asc";',
    'const chunks = [];',
    'for await (const c of process.stdin) chunks.push(c);',
    'const src = Buffer.concat(chunks).toString("utf8");',
    'const outputs = {};',
    'const stderr = asc.createMemoryStream();',
    `const { error } = await asc.main(${JSON.stringify(ASC_ARGS)}, {`,
    '  readFile: (f) => (f === "card_module.ts" ? src : null),',
    '  writeFile: (f, c) => { outputs[f] = typeof c === "string" ? Buffer.from(c) : c; },',
    '  listFiles: () => [],',
    '  stderr,',
    '});',
    'const wasm = outputs["card_module.wasm"];',
    'process.stdout.write(JSON.stringify({',
    '  ok: !error && Boolean(wasm),',
    '  wasmBase64: wasm ? Buffer.from(wasm).toString("base64") : "",',
    '  err: stderr.toString().trim() || (error ? error.message : ""),',
    '}));',
  ].join("\n");

  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      ["--input-type=module", "-e", runnerScript],
      { cwd: process.cwd(), timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
      (execErr, stdout, stderrOut) => {
        if (execErr && !stdout) {
          resolve({
            wasmBytes: null,
            errorText: stderrOut.trim() || execErr.message,
          });
          return;
        }
        try {
          const parsed = JSON.parse(stdout) as {
            ok: boolean;
            wasmBase64: string;
            err: string;
          };
          if (!parsed.ok || !parsed.wasmBase64) {
            resolve({
              wasmBytes: null,
              errorText: parsed.err || "asc compilation failed",
            });
            return;
          }
          resolve({
            wasmBytes: new Uint8Array(Buffer.from(parsed.wasmBase64, "base64")),
            errorText: "",
          });
        } catch (parseErr) {
          resolve({
            wasmBytes: null,
            errorText: `Failed to parse asc compiler output: ${String(parseErr)}`,
          });
        }
      }
    );
    child.stdin?.end(transformedSource, "utf8");
  });
}

/**
 * Coherent, backend-agnostic card script compiler facade.
 * - Compiles `"assemblyscript"` directly in memory via `assemblyscript/asc` into a CAP-0046-01
 *   deterministic `.wasm` binary ready for `SorobanWasmInstrumenter` + Chicory JVM-Bytecode AOT.
 * - Routes `"java"` and `"groovy"` through `JvmScriptSandboxDelegate` (Path 1 closed-world
 *   JDK 25 `java.lang.classfile` verifier & Soroban fuel/allocation rewriter).
 */
export class AuthoringScriptCompilerService {
  private readonly jvmDelegate?: JvmScriptSandboxDelegate;

  public constructor(jvmDelegate?: JvmScriptSandboxDelegate) {
    this.jvmDelegate = jvmDelegate;
  }

  public async compile(
    request: AuthoringScriptCompileRequest
  ): Promise<CompiledScriptArtifactEnvelope> {
    const startMs = performance.now();
    const moduleId = request.moduleId.trim();
    if (!moduleId) {
      return {
        ok: false,
        moduleId,
        language: request.language,
        exportedEntryPoints: [],
        compileTimeMs: 0,
        diagnostics: ["moduleId must not be empty"],
      };
    }

    if (request.language === "assemblyscript") {
      return this.compileAssemblyScriptInMemory(moduleId, request.source, startMs);
    }

    if (!this.jvmDelegate) {
      return {
        ok: false,
        moduleId,
        language: request.language,
        exportedEntryPoints: extractExportedEntryPoints(request.language, request.source),
        compileTimeMs: Math.round((performance.now() - startMs) * 100) / 100,
        diagnostics: [
          `JVM authoring sandbox delegate is required to compile '${request.language}' scripts`,
        ],
      };
    }

    const res = await this.jvmDelegate.compileJvmScript({
      moduleId,
      language: request.language,
      source: request.source,
    });
    const elapsedMs =
      res.compileTimeMicros !== undefined
        ? Math.round((res.compileTimeMicros / 1000) * 100) / 100
        : Math.round((performance.now() - startMs) * 100) / 100;

    return {
      ok: res.ok,
      moduleId,
      language: request.language,
      artifactKind: res.artifactKind,
      primaryClassName: res.primaryClassName,
      sha256: res.sha256,
      payloadBytesLength: res.payloadBytesLength,
      base64Payload: res.base64Payload,
      auxiliaryClassesBase64: res.auxiliaryClassesBase64,
      exportedEntryPoints: extractExportedEntryPoints(request.language, request.source),
      lifecycleHooks: extractLifecycleHooks(extractExportedEntryPoints(request.language, request.source)),
      compileTimeMs: elapsedMs,
      diagnostics: res.diagnostics,
    };
  }

  private async compileAssemblyScriptInMemory(
    moduleId: string,
    userSource: string,
    startMs: number
  ): Promise<CompiledScriptArtifactEnvelope> {
    if (/\b(?:f32|f64)\b/.test(userSource)) {
      return {
        ok: false,
        moduleId,
        language: "assemblyscript",
        exportedEntryPoints: extractExportedEntryPoints("assemblyscript", userSource),
        compileTimeMs: Math.round((performance.now() - startMs) * 100) / 100,
        diagnostics: [
          "CAP-0046-01 determinism violation: floating-point types (f32/f64) are prohibited in card scripts; use integer math (i32/i64)",
        ],
      };
    }
    if (userSource.includes("__soroban_fuel")) {
      return {
        ok: false,
        moduleId,
        language: "assemblyscript",
        exportedEntryPoints: extractExportedEntryPoints("assemblyscript", userSource),
        compileTimeMs: Math.round((performance.now() - startMs) * 100) / 100,
        diagnostics: [
          "SECURITY_VIOLATION: '__soroban_fuel' is a reserved Soroban fuel metering symbol",
        ],
      };
    }

    const { transformedSource, entryPoints } = transformAssemblyScriptWithSpellHost(userSource);
    const { wasmBytes, errorText } = await runAscCompileInMemory(transformedSource);

    const elapsedMs = Math.round((performance.now() - startMs) * 100) / 100;
    if (!wasmBytes) {
      return {
        ok: false,
        moduleId,
        language: "assemblyscript",
        exportedEntryPoints: entryPoints,
        compileTimeMs: elapsedMs,
        diagnostics: [errorText || "asc compilation failed"],
      };
    }

    const sha256 = createHash("sha256")
      .update("WASM_BINARY")
      .update(Buffer.from(wasmBytes))
      .digest("hex");

    return {
      ok: true,
      moduleId,
      language: "assemblyscript",
      artifactKind: "WASM_BINARY",
      primaryClassName: null,
      sha256,
      payloadBytesLength: wasmBytes.byteLength,
      base64Payload: Buffer.from(wasmBytes).toString("base64"),
      auxiliaryClassesBase64: {},
      exportedEntryPoints: entryPoints,
      lifecycleHooks: extractLifecycleHooks(entryPoints),
      compileTimeMs: elapsedMs,
      diagnostics: [],
    };
  }
}
