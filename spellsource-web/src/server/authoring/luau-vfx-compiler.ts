import type { LuauLineCoverage, LuauValidation } from "../../lib/luau-validation";
import type { ParticleHierarchySpec } from "../../lib/authoring-types";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import sharp from "sharp";
import stock from "./stock-board.json";
import { z } from "zod";

const tracer = trace.getTracer("spellsource.authoring.luau_vfx");

export const luauProceduralSpriteInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_.-]+$/, "Procedural sprite name must be alphanumeric/underscore"),
  width: z.number().int().min(1).max(128).default(16),
  height: z.number().int().min(1).max(128).default(16),
  frameCount: z.number().int().min(1).max(32).default(4),
  seed: z.number().int().nonnegative().max(0xffffffff).default(2166),
  source: z.string().min(1).max(32768),
  bytecodeB64: z.string().optional(),
});

export const luauVfxScriptInputSchema = z.object({
  apiVersion: z.union([z.literal(2), z.literal(3)]).default(2),
  seed: z.number().int().nonnegative().max(0xffffffff).default(2166),
  source: z
    .string()
    .max(65536)
    .optional()
    .describe(
      "API 3 returns {plan_cast?, plan_launch?, plan_reaction?, plan_status?} for 60 FPS motion with 12 FPS cels. ABI v2 choreography script returning { cast?, flight_tick?, impact?, on_event? } receiving (evt, fx) to trigger hero-specific sprite tags, Feel/DOTween squash/shake/parabolic hops, outlines, shockwaves, and temporary status overlays."
    ),
  bytecodeB64: z.string().optional(),
  proceduralSprites: z
    .array(luauProceduralSpriteInputSchema)
    .max(8)
    .optional()
    .describe(
      "Procedural 50-PPU pixel-art sprite/cel-strip generators compiled & validated in the sandboxed Luau VM (back/front/contour layers, integer Bresenham, midpoint circle/ellipse/ring, Bayer dither, 1-px outline_layer)."
    ),
});

export type LuauVfxScriptInput = z.input<typeof luauVfxScriptInputSchema>;

export interface CompiledLuauProceduralSprite {
  name: string;
  width: number;
  height: number;
  frameCount: number;
  seed: number;
  source: string;
  bytecodeB64: string;
}

export interface CompiledLuauVfxScript {
  apiVersion: 2 | 3;
  seed: number;
  source?: string;
  bytecodeB64?: string;
  proceduralSprites?: CompiledLuauProceduralSprite[];
}

export interface GeneratedInlineSheet {
  name: string;
  textureId: string;
  base64Png: string;
  gridCols: number;
  gridRows: number;
  pixelsPerUnit: 50;
  framesPerSecond: number;
}

interface CliCompileResponse {
  layouts?: number[][];
  friend?: import("../../lib/battlefield-study").PreviewInput[];
  opponent?: import("../../lib/battlefield-study").PreviewInput[];
  ok: boolean;
  statusValidated?: boolean;
  abiVersion?: number;
  coverage?: LuauLineCoverage | null;
  planHooks?: number;
  bindings?: string[];
  bytecodeB64?: string;
  rgbaB64?: string;
  error?: string;
}

function resolveLuauCliBinary(): string | null {
  const candidates = [
    process.env.SS_LUAU_CLI_PATH,
    path.resolve(process.cwd(), "..", "native", "spellsource-luau", "build", "linux-x86_64", "ss_luau_cli"),
    path.resolve(process.cwd(), "native", "spellsource-luau", "build", "linux-x86_64", "ss_luau_cli"),
    "/usr/local/bin/ss_luau_cli",
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function runLuauCli(binPath: string, args: string[], stdinSource: string): Promise<CliCompileResponse> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      binPath,
      args,
      { timeout: 5000, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const trimmed = stdout?.trim() ?? "";
        if (trimmed.startsWith("{")) {
          try {
            resolve(JSON.parse(trimmed) as CliCompileResponse);
            return;
          } catch {
            // Fall through to error handling
          }
        }
        if (err) {
          reject(new Error(`ss_luau_cli failed: ${(stderr || err.message).trim()}`));
          return;
        }
        reject(new Error("ss_luau_cli returned invalid JSON output."));
      }
    );
    child.stdin?.end(stdinSource, "utf8");
  });
}

/** Exercise both rows across the supported seat counts using the shipping VM. */
export async function compileBoardLayout(source: string, width: number, height: number,
  regions: import("./battlefield-layout").BoardLayout["regions"]) {
  const bin = resolveLuauCliBinary();
  if (!bin) throw new Error("The native battlefield layout compiler is unavailable.");
  // Use actual render buffers and measured camera pitch. CSS sizes produce a
  // different crop and can cause Luau to choose the wrong layout.
  const probes = stock.profiles.flatMap(({width:w,height:h,orthoSize}) => {
    const pitch = Math.round(h / (100 * orthoSize));
    return Array.from({length:13}, (_,n) => [n,12-n]).concat([[2,1],[2,2],[7,7],[0,0],[12,12]])
      .map(([left,right]) => [w,h,left,right,pitch]);
  });
  const gallery = probes.length;
  // Also exercise the short touch and chat layouts, where a full row and
  // the compact tray leave the least space. The CLI accepts up to 127 probes.
  const sizes = [[1536,864,2],[1921,1080,3],[2048,1152,3],[2560,1440,3],[3840,2160,4],
    [1440,900,2],[1078,718,2],[1472,832,3],[1536,1024,4],[1152,2496,3],[2496,1152,4],[1280,720,2]];
  for (const [w,h,pitch] of sizes)
    for (const [a,b] of [[2,1],[2,2],[7,7],[12,12]]) probes.push([w,h,a,b,pitch]);
  const rects = regions.flatMap(r => [r.x, r.y, r.width, r.height, r.scale]);
  const result = await runLuauCli(bin, ["board", "-", [width,height].join(" "), rects.join(" "),
    ...probes.map(p => p.join(" "))], source);
  if (!result.ok || result.layouts?.length !== probes.length || (source && !result.bytecodeB64))
    throw new Error("Invalid battlefield layout. " + (result.error ?? "Check the native layout compiler."));
  const warnings = new Set<string>();
  result.layouts.forEach((row, index) => {
    const [w,h,friend,enemy] = probes[index];
    for (const [side, count] of [friend,enemy].entries()) {
      const first = (17 + side*12)*5;
      for (let i = 0; i < count; i++) {
        const slot = first + i*5;
        for (let j = first; j < slot; j += 5) {
          if (Math.abs(row[slot]-row[j])*w < 1 && Math.abs(row[slot+1]-row[j+1])*h < 1)
            throw new Error(`Overlapping minion centers at ${w}×${h}, ${count} minions, slots ${(j-first)/5+1} and ${i+1}.`);
        }
        if (row[slot+2]*w < 24) warnings.add(`Check narrow slots at ${w}×${h} with ${count} minions.`);
      }
    }
  });
  const views = result.layouts.flatMap((row, i) => {
    const [w,h,friend,enemy,pitch] = probes[i];
    return i < gallery && friend === 7 && enemy === 7 ? [{aspect:w/h, viewHeight:h/pitch, row}] : [];
  });
  return {bytecodeB64: result.bytecodeB64, coverage: result.coverage, probes: probes.length, warnings:[...warnings], views};
}

/** Execute the optional input planner once per seat. No script runs in the browser. */
export async function compilePreviewInputs(source: string, action: string, targeted: boolean, recipients: number) {
  const cli = resolveLuauCliBinary();
  if (!cli) throw new Error("The preview input compiler is unavailable.");
  const result = await runLuauCli(cli, ["preview", "-", action, targeted ? "aimed" : "direct", String(recipients)], source);
  if (!result.ok || !result.friend?.length || !result.opponent?.length) {
    throw new Error("Invalid preview inputs. " + (result.error ?? "Return a function(ctx) that supplies a list of inputs."));
  }
  return {friend:result.friend, opponent:result.opponent, coverage:result.coverage};
}

async function packSpriteCelsToHorizontalStripPngB64(
  rgbaBytes: Buffer,
  width: number,
  height: number,
  frameCount: number
): Promise<string> {
  const stripWidth = width * frameCount;
  const stripRaw = Buffer.alloc(stripWidth * height * 4);
  const celRowBytes = width * 4;
  const celBytes = celRowBytes * height;
  const stripRowBytes = stripWidth * 4;

  for (let f = 0; f < frameCount; f++) {
    const celStart = f * celBytes;
    // Native canvas uses bottom-left origin (y=0 at bottom) matching Unity Texture2D.SetPixels32;
    // flip vertically when encoding PNG so Unity Texture2D.LoadImage decodes identical pixel rows!
    for (let y = 0; y < height; y++) {
      const srcRow = celStart + (height - 1 - y) * celRowBytes;
      const dstRow = y * stripRowBytes + f * celRowBytes;
      rgbaBytes.copy(stripRaw, dstRow, srcRow, srcRow + celRowBytes);
    }
  }

  const pngBuf = await sharp(stripRaw, {
    raw: { width: stripWidth, height, channels: 4 },
  })
    .png()
    .toBuffer();
  return pngBuf.toString("base64");
}

// StatusVisualSpec has a separate v1 mask program. ActorStatusCompositor
// invokes it once at tick zero and WebGL consumes the compiled bytecode.
export async function compileStatusCompanion(input: unknown) {
  const companion = z.object({
    apiVersion: z.literal(1).default(1),
    source: z.string().min(1).max(65536).refine(s => Boolean(s.trim()), "Supply status Luau source."),
    seed: z.number().int().nonnegative().max(0xffffffff).default(1963),
    entryModule: z.string().optional(),
  }).parse(input);
  const binary = resolveLuauCliBinary();
  if (!binary) throw new Error("The Luau validator is unavailable on this host.");
  const result = await runLuauCli(binary, ["compile", "-", "--validate-status", String(companion.seed)], companion.source);
  if (!result.ok || !result.statusValidated || !result.bytecodeB64) {
    throw new Error("Luau status companion failed validation. " + (result.error ?? "Update ss_luau_cli."));
  }
  const validation: LuauValidation = {
    hooks: [], bindings: [], programs: [{ name: "Status", coverage: result.coverage ?? null }],
  };
  return { compiled: {...companion, bytecodeB64: result.bytecodeB64}, validation };
}

// Validate the resources used by the compiler's hero and minion probes before saving.
// The player also binds every executed branch against the actual cast group.
function checkPlanBindings(
  spec: ParticleHierarchySpec, hooks: number, bindings: string[], sprites: string[]
) {
  const ambient = spec.effectCategory === "OngoingStatus";
  if (!(hooks & (ambient ? 8 : 2))) {
    throw new Error(ambient ? "This status requires plan_status." : "This spell requires plan_launch.");
  }
  const textureNames = (spec.inlineTextures ?? []).map((s) => s.name);
  if (new Set(textureNames).size !== textureNames.length) throw new Error("Duplicate inline texture name.");
  const clips = new Set([...sprites, ...textureNames]);
  const emitters = new Map<string, number>();
  const branches = new Set<string>();
  const visit = (node: ParticleHierarchySpec["root"], depth = 0) => {
    if (depth > 64 || !node?.name || (node.children != null && !Array.isArray(node.children))) {
      throw new Error("Invalid VFX hierarchy. Check node names, depth and children.");
    }
    const view = node.missileView as {enabled?: boolean; role?: string} | undefined;
    if (node !== spec.root && view?.enabled) {
      const role = view.role || node.name;
      branches.add(/cast/i.test(role) ? "Cast" : /hit|impact/i.test(role) ? "Hit" : "Missile");
    }
    if (node !== spec.root && node.particleSystem) {
      emitters.set(node.name, (emitters.get(node.name) ?? 0) + 1);
    }
    for (const child of node.children ?? []) {
      if (child && typeof child === "object") visit(child as ParticleHierarchySpec["root"], depth + 1);
    }
  };
  visit(spec.root);
  for (const entry of bindings) {
    const [hook, kind, ...parts] = entry.split("/");
    if ((hook === "3") !== ambient) continue;
    const name = parts.join("/");
    const valid = kind === "clip" ? clips.has(name) :
      kind === "branch" ? branches.has(name) : emitters.get(name) === 1;
    if (!valid) throw new Error(`Missing or ambiguous Luau ${kind} "${name}" in this hierarchy.`);
  }
}

async function compileProceduralSpriteSheet(
  binPath: string,
  sp: z.infer<typeof luauProceduralSpriteInputSchema>,
  errorPrefix: string
): Promise<{
  compiledSprite: CompiledLuauProceduralSprite;
  sheet: GeneratedInlineSheet;
  coverage: LuauLineCoverage | null;
}> {
  const res = await runLuauCli(
    binPath,
    ["render-sprite", "-", String(sp.width), String(sp.height), String(sp.frameCount), String(sp.seed)],
    sp.source
  );
  if (!res.ok || !res.bytecodeB64 || !res.rgbaB64) {
    throw new Error(`${errorPrefix} '${sp.name}' failed validation: ${res.error ?? "runtime error"}`);
  }
  const rgbaBuf = Buffer.from(res.rgbaB64, "base64");
  const base64Png = await packSpriteCelsToHorizontalStripPngB64(rgbaBuf, sp.width, sp.height, sp.frameCount);
  return {
    compiledSprite: {
      name: sp.name,
      width: sp.width,
      height: sp.height,
      frameCount: sp.frameCount,
      seed: sp.seed,
      source: sp.source,
      bytecodeB64: res.bytecodeB64,
    },
    sheet: {
      name: sp.name,
      textureId: sp.name,
      base64Png,
      gridCols: sp.frameCount,
      gridRows: 1,
      pixelsPerUnit: 50,
      framesPerSecond: 12,
    },
    coverage: res.coverage ?? null,
  };
}

export async function compileLuauVfxScript(
  rawScript: LuauVfxScriptInput,
  hierarchy?: ParticleHierarchySpec,
  probeTargetCardId?: string,
  spellCardId?: string
): Promise<{ compiled: CompiledLuauVfxScript; generatedInlineTextures: GeneratedInlineSheet[]; validation: LuauValidation }> {
  return tracer.startActiveSpan("luau_vfx.compile", async (span) => {
    try {
      const parsed = luauVfxScriptInputSchema.parse(rawScript);
      const binPath = resolveLuauCliBinary();
      if (!binPath) {
        throw new Error(
          "Sandboxed Luau compiler binary (ss_luau_cli) is not available on this host."
        );
      }

      if (parsed.apiVersion === 3 && !parsed.source?.trim()) {
        throw new Error("Supply Luau source to validate a version 3 plan.");
      }
      const names = (parsed.proceduralSprites ?? []).map((sprite) => sprite.name);
      if (new Set(names).size !== names.length) throw new Error("Duplicate procedural sprite name.");
      if (!parsed.source?.trim() && (parsed.bytecodeB64 || !names.length)) {
        throw new Error("Supply Luau source for validation. Bytecode alone cannot be saved.");
      }
      const validation: LuauValidation = { hooks: [], bindings: [], programs: [] };
      let bytecodeB64: string | undefined;
      if (parsed.source && parsed.source.trim().length > 0) {
        const args = ["compile", "-", parsed.apiVersion === 3 ? "--validate-plan" : "--validate-vfx", String(parsed.seed)];
        if (probeTargetCardId || spellCardId) args.push(probeTargetCardId ?? "");
        if (spellCardId) args.push(spellCardId.slice(0, 63));
        const res = await runLuauCli(binPath, args, parsed.source);
        if (!res.ok || !res.bytecodeB64) {
          throw new Error(`Luau VFX choreography script failed validation: ${res.error ?? "compile error"}`);
        }
        validation.bindings = res.bindings ?? [];
        if (parsed.apiVersion === 3) {
          if (res.abiVersion !== 2 || !res.planHooks || !res.bindings) {
            throw new Error("The native Luau compiler could not validate this plan. Update ss_luau_cli.");
          }
          validation.hooks = ["plan_cast", "plan_launch", "plan_reaction", "plan_status"]
            .filter((_, index) => res.planHooks! & (1 << index));
          if (hierarchy) checkPlanBindings(hierarchy, res.planHooks, res.bindings, names);
        } else if (hierarchy) {
          const clips = new Set([...names, ...(hierarchy.inlineTextures ?? []).map(sheet => sheet.name)]);
          for (const binding of validation.bindings) {
            const [, kind, ...path] = binding.split("/");
            if (kind === "clip" && !clips.has(path.join("/"))) throw new Error(`Missing Luau clip "${path.join("/")}".`);
          }
        }
        validation.programs.push({ name: parsed.apiVersion === 3 ? "Plan" : "Events", coverage: res.coverage ?? null });
        bytecodeB64 = res.bytecodeB64;
      }

      const generatedInlineTextures: GeneratedInlineSheet[] = [];
      const compiledSprites: CompiledLuauProceduralSprite[] = [];

      for (const sp of parsed.proceduralSprites ?? []) {
        const { compiledSprite, sheet, coverage } = await compileProceduralSpriteSheet(
          binPath,
          sp,
          "Luau procedural sprite"
        );
        validation.programs.push({ name: sp.name, coverage });
        compiledSprites.push(compiledSprite);
        generatedInlineTextures.push(sheet);
      }

      span.setAttribute("luau.has_event_script", Boolean(bytecodeB64));
      span.setAttribute("luau.procedural_sprite_count", compiledSprites.length);

      const compiled: CompiledLuauVfxScript = {
        apiVersion: parsed.apiVersion,
        seed: parsed.seed,
        ...(parsed.source ? { source: parsed.source } : {}),
        ...(bytecodeB64 ? { bytecodeB64 } : {}),
        ...(compiledSprites.length > 0 ? { proceduralSprites: compiledSprites } : {}),
      };

      return { compiled, generatedInlineTextures, validation };
    } catch (err) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: err instanceof Error ? err.message : String(err),
      });
      if (err instanceof Error) {
        span.recordException(err);
      }
      throw err;
    } finally {
      span.end();
    }
  });
}

// One compilation path for the agent, the editor's preflight and revision writes.
// Always regenerate bytecode and procedural textures from the supplied sources.
export async function prepareVfxHierarchy(
  spec: ParticleHierarchySpec,
  script: unknown = spec?.luauScript,
  probeTargetCardId?: string,
  spellCardId?: string
) {
  if (script == null) return { spec, validation: undefined };
  if (!spec?.root?.name || !["SpellVfx", "OngoingStatus"].includes(spec.effectCategory)
      || (spec.inlineTextures != null && !Array.isArray(spec.inlineTextures))) {
    throw new Error("Luau requires a SpellVfx or OngoingStatus hierarchy with a named root.");
  }
  const { compiled, generatedInlineTextures, validation } =
    await compileLuauVfxScript(script as LuauVfxScriptInput, spec, probeTargetCardId, spellCardId);
  const textures = [...(spec.inlineTextures ?? [])];
  for (const sheet of generatedInlineTextures) {
    const index = textures.findIndex(existing => existing.name === sheet.name);
    if (index < 0) textures.push(sheet);
    else textures[index] = sheet;
  }
  return { spec: { ...spec, luauScript: compiled, inlineTextures: textures }, validation };
}

export const cardLayoutLuauInputSchema = z.object({
  seed: z.number().int().nonnegative().max(0xffffffff).default(2166),
  source: z.string().min(1).max(65536),
  bytecodeB64: z.string().optional(),
  proceduralSprites: z.array(luauProceduralSpriteInputSchema).max(8).optional(),
});

/**
 * Validates and pre-compiles optional `luauScript` / `layoutLuau` (`plan_card_layout(ctx)`) and
 * `proceduralSprites` (`draw_sprite`) inside `cardDesc.art.cardLayoutJson`, stamping portable
 * `bytecodeB64` (for WebGL VM execution) and `inlineTextures` (`50 PPU` PNG strips).
 */
export async function compileCardLayoutJson(
  rawLayoutJson: string
): Promise<{ compiledJson: string; validation?: LuauValidation }> {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawLayoutJson) as Record<string, unknown>;
  } catch {
    throw new Error("Invalid cardLayoutJson: expected a valid JSON object.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("cardLayoutJson must be a JSON object.");
  }

  const rawLuau = parsed.luauScript ?? parsed.layoutLuau;
  const topProcedural = Array.isArray(parsed.proceduralSprites) ? parsed.proceduralSprites : [];
  if (!rawLuau && topProcedural.length === 0) {
    return { compiledJson: rawLayoutJson };
  }

  const binPath = resolveLuauCliBinary();
  if (!binPath) {
    throw new Error("Sandboxed Luau compiler binary (ss_luau_cli) is not available on this host.");
  }

  const validation: LuauValidation = { hooks: [], bindings: [], programs: [] };
  const nextObj: Record<string, unknown> = { ...parsed };
  const allProceduralRaw: unknown[] = [...topProcedural];

  if (rawLuau !== undefined && rawLuau !== null) {
    const normalizedLuau =
      typeof rawLuau === "string"
        ? { seed: 2166, source: rawLuau }
        : cardLayoutLuauInputSchema.parse(rawLuau);
    if (!normalizedLuau.source.trim()) {
      throw new Error("Supply Luau source for cardLayoutJson.luauScript.");
    }
    if (Array.isArray((normalizedLuau as { proceduralSprites?: unknown[] }).proceduralSprites)) {
      allProceduralRaw.push(...((normalizedLuau as { proceduralSprites?: unknown[] }).proceduralSprites ?? []));
    }

    const res = await runLuauCli(
      binPath,
      ["card-layout", "-", String(normalizedLuau.seed)],
      normalizedLuau.source
    );
    if (!res.ok || !res.bytecodeB64) {
      throw new Error(`Card layout Luau script failed validation: ${res.error ?? "compile error"}`);
    }
    validation.hooks.push("plan_card_layout");
    validation.programs.push({ name: "CardLayout", coverage: res.coverage ?? null });
    nextObj.luauScript = {
      seed: normalizedLuau.seed,
      source: normalizedLuau.source,
      bytecodeB64: res.bytecodeB64,
    };
    delete nextObj.layoutLuau;
  }

  if (allProceduralRaw.length > 0) {
    const parsedSprites = z.array(luauProceduralSpriteInputSchema).max(8).parse(allProceduralRaw);
    const names = parsedSprites.map((s) => s.name);
    if (new Set(names).size !== names.length) {
      throw new Error("Duplicate procedural sprite name in cardLayoutJson.");
    }

    const compiledSprites: CompiledLuauProceduralSprite[] = [];
    const inlineTextures: GeneratedInlineSheet[] = Array.isArray(nextObj.inlineTextures)
      ? [...(nextObj.inlineTextures as GeneratedInlineSheet[])]
      : [];

    for (const sp of parsedSprites) {
      const { compiledSprite, sheet, coverage } = await compileProceduralSpriteSheet(
        binPath,
        sp,
        "Card layout procedural sprite"
      );
      validation.programs.push({ name: sp.name, coverage });
      compiledSprites.push(compiledSprite);
      const existingIdx = inlineTextures.findIndex((t) => t.name === sp.name);
      if (existingIdx < 0) inlineTextures.push(sheet);
      else inlineTextures[existingIdx] = sheet;
    }

    nextObj.proceduralSprites = compiledSprites;
    nextObj.inlineTextures = inlineTextures;
  }

  return { compiledJson: JSON.stringify(nextObj), validation };
}
