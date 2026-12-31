import {
  AuthoringScriptCompilerService,
  type JvmScriptSandboxDelegate,
  transformAssemblyScriptWithSpellHost,
} from "../../server/authoring/core/script-authoring";

describe("Coherent Dual-Backend AuthoringScriptCompilerService", () => {
  it("compiles AssemblyScript card scripts against the coherent SpellHost API into valid .wasm bytes in memory", async () => {
    const service = new AuthoringScriptCompilerService();
    const res = await service.compile({
      moduleId: "custom.legendaries",
      language: "assemblyscript",
      source: `
export function onRollingFireballCast(api: SpellHost, playerId: i32, sourceId: i32, targetId: i32, baseValue: i32): i32 {
  if (targetId <= 0) return 0;
  let damage = api.computeSpellDamage(playerId, sourceId, baseValue > 0 ? baseValue : 8);
  let current = targetId;
  while (damage > 0 && current > 0 && !api.isDestroyed(current)) {
    const hpBefore = api.hp(current);
    api.dealMagicalDamage(playerId, current, damage, sourceId);
    const excess = damage - hpBefore;
    if (excess <= 0) break;
    const adjacent = api.aliveAdjacentMinions(current);
    if (adjacent.length == 0) break;
    current = adjacent[api.randomInt(adjacent.length)];
    damage = excess;
  }
  return 1;
}

export function onValdrisSoulwardenCast(api: SpellHost, playerId: i32, _s: i32, _t: i32, _v: i32): i32 {
  const playerEnt = api.playerEntity(playerId);
  const pockets = api.ensureEnchantment(playerId, playerEnt, "rule:extra_hand_cards", "", "");
  api.addEnchantmentCounter(pockets, "delta", 2);
  api.drawCards(playerId, 3);
  return 1;
}
`,
    });

    expect(res.ok).toBe(true);
    expect(res.diagnostics).toEqual([]);
    expect(res.artifactKind).toBe("WASM_BINARY");
    expect(res.exportedEntryPoints).toEqual([
      "onRollingFireballCast",
      "onValdrisSoulwardenCast",
    ]);
    expect(res.payloadBytesLength).toBeGreaterThan(100);
    expect(res.sha256).toMatch(/^[a-f0-9]{64}$/);

    const wasmBytes = Buffer.from(res.base64Payload ?? "", "base64");
    // WebAssembly magic header `\0asm`
    expect(wasmBytes.subarray(0, 4).toString("binary")).toBe("\0asm");
  }, 20_000);

  it("enforces CAP-0046-01 float determinism prohibition and reserved __soroban_fuel symbol checks", async () => {
    const service = new AuthoringScriptCompilerService();

    const floatRes = await service.compile({
      moduleId: "custom.bad_float",
      language: "assemblyscript",
      source: `
export function onCast(api: SpellHost, p: i32, s: i32, t: i32, v: i32): i32 {
  const ratio: f64 = 0.5;
  return <i32>ratio;
}
`,
    });
    expect(floatRes.ok).toBe(false);
    expect(floatRes.diagnostics[0]).toContain("CAP-0046-01");

    const reservedRes = await service.compile({
      moduleId: "custom.bad_fuel",
      language: "assemblyscript",
      source: `export const __soroban_fuel: i64 = 999999;`,
    });
    expect(reservedRes.ok).toBe(false);
    expect(reservedRes.diagnostics[0]).toContain("SECURITY_VIOLATION");
  });

  it("delegates Java and Groovy scripts through the coherent JvmScriptSandboxDelegate envelope", async () => {
    const delegateCalls: Array<{ moduleId: string; language: string }> = [];
    const mockJvmDelegate: JvmScriptSandboxDelegate = {
      compileJvmScript: async (req) => {
        delegateCalls.push({ moduleId: req.moduleId, language: req.language });
        return {
          ok: true,
          artifactKind: "VERIFIED_JVM_BYTECODE",
          primaryClassName: "GroovyCardModule_abc",
          sha256: "a".repeat(64),
          payloadBytesLength: 1024,
          base64Payload: Buffer.from("CAFEBABE", "hex").toString("base64"),
          auxiliaryClassesBase64: {},
          compileTimeMicros: 24500,
          diagnostics: [],
        };
      },
    };

    const service = new AuthoringScriptCompilerService(mockJvmDelegate);
    const groovyRes = await service.compile({
      moduleId: "custom.groovy_cards",
      language: "groovy",
      source: `
static int onFlikSkyshivCast(SpellHost api, int playerId, int sourceId, int targetId, int arg) {
  return 1
}
`,
    });

    expect(groovyRes.ok).toBe(true);
    expect(groovyRes.artifactKind).toBe("VERIFIED_JVM_BYTECODE");
    expect(groovyRes.exportedEntryPoints).toEqual(["onFlikSkyshivCast"]);
    expect(groovyRes.compileTimeMs).toBe(24.5);
    expect(delegateCalls).toEqual([
      { moduleId: "custom.groovy_cards", language: "groovy" },
    ]);

    const transformed = transformAssemblyScriptWithSpellHost(
      `export function onCast(api: SpellHost, p: i32, s: i32, t: i32, v: i32): void { api.drawCards(p, 1); }`
    );
    expect(transformed.entryPoints).toEqual(["onCast"]);
    expect(transformed.transformedSource).toContain("__ss_impl_onCast(__SS_HOST");
  });
});
