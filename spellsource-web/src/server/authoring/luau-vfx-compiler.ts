import type { ParticleHierarchySpec } from "../../lib/authoring-types";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import sharp from "sharp";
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
  seed: z.number().int().nonnegative().default(2166),
  source: z.string().min(1).max(32768),
  bytecodeB64: z.string().optional(),
});

export const luauVfxScriptInputSchema = z.object({
  apiVersion: z.union([z.literal(2), z.literal(3)]).default(2),
  seed: z.number().int().nonnegative().default(2166),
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
  ok: boolean;
  abiVersion?: number;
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

// Validate the resources used by the compiler's hero and minion probes before saving.
// The player also binds every executed branch against the actual cast group.
function checkPlanBindings(
  spec: ParticleHierarchySpec, hooks: number, bindings: string[], sprites: string[]
) {
  const ambient = spec.effectCategory === "OngoingStatus";
  if (!(hooks & (ambient ? 8 : 2))) {
    throw new Error(ambient ? "This status requires plan_status." : "This spell requires plan_launch.");
  }
  const clips = new Set([...sprites, ...(spec.inlineTextures ?? []).map((s) => s.name)]);
  const emitters = new Map<string, number>();
  const branches = new Set<string>();
  const visit = (node: ParticleHierarchySpec["root"]) => {
    const view = node.missileView as {enabled?: boolean; role?: string} | undefined;
    if (node !== spec.root && view?.enabled) {
      const role = view.role || node.name;
      branches.add(/cast/i.test(role) ? "Cast" : /hit|impact/i.test(role) ? "Hit" : "Missile");
    }
    if (node !== spec.root && node.particleSystem) {
      emitters.set(node.name, (emitters.get(node.name) ?? 0) + 1);
    }
    for (const child of node.children ?? []) {
      if (child && typeof child === "object") visit(child as ParticleHierarchySpec["root"]);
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

export async function compileLuauVfxScript(
  rawScript: LuauVfxScriptInput,
  hierarchy?: ParticleHierarchySpec
): Promise<{ compiled: CompiledLuauVfxScript; generatedInlineTextures: GeneratedInlineSheet[] }> {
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
      let bytecodeB64 = parsed.bytecodeB64;
      if (parsed.source && parsed.source.trim().length > 0) {
        const res = await runLuauCli(binPath, ["compile", "-", parsed.apiVersion === 3 ? "--validate-plan" : "--validate-vfx"], parsed.source);
        if (!res.ok || !res.bytecodeB64) {
          throw new Error(`Luau VFX choreography script failed validation: ${res.error ?? "compile error"}`);
        }
        if (parsed.apiVersion === 3) {
          if (res.abiVersion !== 2 || !res.planHooks || !res.bindings) {
            throw new Error("The native Luau compiler could not validate this plan. Update ss_luau_cli.");
          }
          if (hierarchy) checkPlanBindings(hierarchy, res.planHooks, res.bindings, names);
        }
        bytecodeB64 = res.bytecodeB64;
      }

      const generatedInlineTextures: GeneratedInlineSheet[] = [];
      const compiledSprites: CompiledLuauProceduralSprite[] = [];

      for (const sp of parsed.proceduralSprites ?? []) {
        const res = await runLuauCli(
          binPath,
          ["render-sprite", "-", String(sp.width), String(sp.height), String(sp.frameCount), String(sp.seed)],
          sp.source
        );
        if (!res.ok || !res.bytecodeB64 || !res.rgbaB64) {
          throw new Error(
            `Luau procedural sprite '${sp.name}' failed validation: ${res.error ?? "runtime error"}`
          );
        }

        const rgbaBuf = Buffer.from(res.rgbaB64, "base64");
        const base64Png = await packSpriteCelsToHorizontalStripPngB64(
          rgbaBuf,
          sp.width,
          sp.height,
          sp.frameCount
        );

        compiledSprites.push({
          name: sp.name,
          width: sp.width,
          height: sp.height,
          frameCount: sp.frameCount,
          seed: sp.seed,
          source: sp.source,
          bytecodeB64: res.bytecodeB64,
        });

        generatedInlineTextures.push({
          name: sp.name,
          textureId: sp.name,
          base64Png,
          gridCols: sp.frameCount,
          gridRows: 1,
          pixelsPerUnit: 50,
          framesPerSecond: 12,
        });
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

      return { compiled, generatedInlineTextures };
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
