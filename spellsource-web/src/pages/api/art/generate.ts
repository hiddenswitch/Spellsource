import { SpanKind } from "@opentelemetry/api";
import { privateArtBytes, storePrivateArt } from "../../../server/authoring/art-proposals";
import { ENDUSER_ID_ATTR, runWithChildSpan } from "../../../server/telemetry/tracing";
import { z } from "zod";
import { NextApiRequest, NextApiResponse } from "next";
import { getValidNextAuthSession } from "../../../server/authoring/request-auth";
import { ComfyRejection, comfyCatalogue, followComfy, pause, readComfyImage, readComfyOutputs, submitComfyGraph, withComfyPromptAbortCancel, type ComfyOutputs, type ComfyRequestOptions } from "../../../server/comfy-client";
import { installedLoraNames, listKrea2Loras, loraPixelScale, pixelReports, resolveKrea2LoraChoice } from "../../../lib/comfy-graph";
import { prepareReference, prepareReferencePixels } from "../../../lib/art-reference";
import { getPrompt, artLoraName, artModelUri, particleCell, particleLora, particleMatte, ParticleInputError, resolveArtSeed, type MutationGenerateArtArgs } from "../../../lib/art-prompt";
import {finishParticle, particleGuide, type ParticleCandidate} from "../../../server/particle-art";
import { pngDimensions } from "../../../lib/png-dimensions";
import { getRequiredRedisClient } from "../../../lib/redis-client";
import { storeContentAddressedArt } from "../../../lib/s3-storage";
import { createHash, randomUUID } from "crypto";

export interface ExtendedGenerateArtArgs extends MutationGenerateArtArgs {
  backgroundSource?: "border" | "rect" | "none";
  projection?: "orthogonal" | "iso_2to1";
  backgroundHex?: string;
  modelUri?: string;
  lora?: string;
  loraRun?: string;
  loraStep?: number | "latest" | "final";
  projectId?: string;
  referenceArtHash?: string;
  privatePropIsSprite?: boolean;
  paletteHexes?: string[];
  async?: boolean;
}

export interface ArtJobResult {
  jobId: string;
  status: "QUEUED" | "COMPLETED" | "FAILED";
  urls: string[];
  particles?: ParticleCandidate[];
  prompt?: string;
  items?: {
    sha256: string;
    url: string;
    preview8xUrl?: string;
    seed: number;
    rankScore?: number;
    width?: number;
    height?: number;
    scale?: number;
  }[];
  error?: string;
  statusUrl?: string;
}

type Request = ExtendedGenerateArtArgs & { userSub: string; timeoutMs?: number; abortSignal?: AbortSignal } & Pick<ComfyRequestOptions, "accessToken" | "onProgress">;
const ttlSeconds = 86400;
function stateClient() {
  return getRequiredRedisClient("art");
}
function stateKey(id: string, owner: string) {
  return "art:prompt:" + createHash("sha256").update(JSON.stringify([owner, id])).digest("hex");
}

type PrivateArtSink = (bytes: Buffer, filename?: string) => Promise<{sha256: string; artUrl: string}>;

interface PromptState {
  privateConcept?: boolean;
  particleSize?: number;
  scale?: number;
  lora?: string;
  seed: number;
  count: number;
  result?: ArtJobResult;
  prompt?: string;
}

export async function readOwnedArtResult(id: string, owner: string, privateSink?: PrivateArtSink, accessToken?: string, signal?: AbortSignal): Promise<ArtJobResult | null> {
  const legacy = /^\d+-\d+$/.test(id);
  if (!legacy && !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const redis = stateClient();
  try {
    // During a rolling release, an editor tab can still hold a stream receipt.
    // Only read these receipts; every new submission goes to ComfyUI.
    if (legacy) {
      const stream = "spellsource:art:jobs";
      const [row] = await redis.xrange(stream, id, id);
      if (!row) return null;
      const fields = row[1];
      const index = fields.findIndex((field, n) => n % 2 === 0 && field === "payload");
      if (index < 0) return null;
      const job = JSON.parse(fields[index + 1]);
      if (job.userSub !== owner) return null;
      const raw = await redis.get(`${stream}:result:${id}`);
      const event = raw ? JSON.parse(raw) : {};
      const status = event.event ?? event.status;
      if (status === "COMPLETED") return {jobId: job.jobId, status, urls: event.urls ??
        (event.items ?? event.variations ?? []).map((item: {url?: string; art_url?: string; sha256: string}) => item.url ?? item.art_url ?? `/art/${item.sha256}.png`)};
      if (status === "FAILED" || Date.now() - Number(id.split("-")[0]) > ttlSeconds * 1000)
        return {jobId: job.jobId, status: "FAILED", urls: [], error: event.error ?? "Art request expired"};
      return {jobId: job.jobId, status: "QUEUED", urls: []};
    }
    const key = stateKey(id, owner);
    const raw = await redis.get(key);
    if (!raw) return null;
    const state: PromptState = JSON.parse(raw);
    if (state.result) return state.result;
    if ((state.privateConcept || state.particleSize) && !privateSink) return {jobId: id, status: "QUEUED", urls: []};
    const result: ArtJobResult = {jobId: id, status: "QUEUED", urls: [], prompt:state.prompt};
    let outputs: ComfyOutputs | undefined;
    try {
      outputs = await readComfyOutputs(id, { accessToken, signal });
      if (!outputs) return result;
    } catch (error) {
      if (!(error instanceof ComfyRejection)) throw error;
      result.status = "FAILED";
      result.error = error.message;
    }
    if (outputs) {
      const files = outputs.save?.images;
      if (!Array.isArray(files) || files.length !== state.count) throw new Error("Incomplete native art batch");
      const reports = pixelReports(outputs.report);
      if (state.particleSize) {
        const size = state.particleSize;
        result.particles = await Promise.all(files.map(async file =>
          finishParticle(await readComfyImage(file, {accessToken, signal}), size, privateSink!)));
        result.items = result.particles.flatMap(p => p.pngUrl && p.sha256 ? [{
          sha256: p.sha256, url: p.pngUrl, seed: state.seed, width: particleCell, height: particleCell, scale: 8,
        }] : []);
      } else result.items = await Promise.all(files.map(async (file, index) => {
        const png = await readComfyImage(file, {accessToken, signal});
        const dims = pngDimensions(png);
        const {sha256,artUrl} = await (state.privateConcept ? privateSink! : storeContentAddressedArt)(png);
        return {sha256, url: artUrl, seed: state.seed, width: dims.width, height: dims.height, scale: state.scale ?? 8,
          rankScore: reports[index]?.rank_score};
      }));
      result.urls = result.items.map(item => item.url);
      result.status = "COMPLETED";
    }
    await redis.set(key, JSON.stringify({...state, result}), "EX", ttlSeconds);
    return result;
  } finally {
    // Shared HMR-safe art Redis singleton remains open across status polls.
  }
}

export async function submitArtPrompt(args: Request, setCard?: {threadId: string; cardKey: string}, privateSink?: PrivateArtSink, privateProp?: Buffer): Promise<ArtJobResult> {
  return runWithChildSpan(
    "comfy.job",
    {
      kind: SpanKind.CLIENT,
      attributes: {
        [ENDUSER_ID_ATTR]: args.userSub,
        ...(args.projectId ? { "spellsource.project_id": args.projectId } : {}),
        ...(setCard?.threadId ? { "spellsource.thread_id": setCard.threadId } : {}),
        "comfy.batch_size": args.batchSize ?? 1,
      },
    },
    async (span) => {
      if (args.modelUri && args.modelUri !== artModelUri) throw new Error("Unsupported art model");
      if (args.particleSize && (!privateSink || setCard || args.referenceArtHash || args.modelUri)) {
        throw new ParticleInputError("Particle studies require private output and an optional private PNG guide.");
      }
      let effectiveLora = args.loraName;
      if (!effectiveLora && (args.lora || args.loraRun || args.loraStep !== undefined)) {
        let catalogue = await comfyCatalogue({ accessToken: args.accessToken, signal: args.abortSignal });
        const resolveFrom = (cat: typeof catalogue) => {
          if (args.lora && args.loraStep === undefined && args.loraRun === undefined) {
            const candidate = args.lora.endsWith(".safetensors") ? args.lora : `${args.lora}.safetensors`;
            if (!/^krea2[-_]/i.test(candidate) || !new Set(installedLoraNames(cat)).has(candidate)) {
              throw new ParticleInputError(`Krea 2 LoRA "${args.lora}" is not installed.`);
            }
            return candidate;
          }
          return resolveKrea2LoraChoice(cat, {
            lora: args.lora,
            loraRun: args.loraRun,
            loraStep: args.loraStep,
            defaultRun: args.particleSize ? "krea2-sprites-s8-vl-mix" : "krea2-sprites-s8-fit",
          }).lora;
        };
        try {
          effectiveLora = resolveFrom(catalogue);
        } catch {
          catalogue = await comfyCatalogue({
            accessToken: args.accessToken,
            signal: args.abortSignal,
            forceRefresh: true,
          });
          effectiveLora = resolveFrom(catalogue);
        }
        if (args.particleSize && (loraPixelScale(effectiveLora) ?? 8) !== 8) {
          throw new ParticleInputError("Particle studies require an s8 Krea 2 LoRA checkpoint.");
        }
      }
      const effectiveScale = effectiveLora ? (loraPixelScale(effectiveLora) ?? 8) : 8;
      const seed = resolveArtSeed(args.seed);
      const references = [];
      if (privateProp && args.particleSize) {
        const matte = particleMatte(args.positiveText, args.backgroundHex);
        references.push({role: "prop" as const, url: await particleGuide(privateProp, args.particleSize, matte.hex)});
      } else if (privateProp) {
        references.push(await prepareReferencePixels(privateProp, "prop", {isPixelSprite: args.privatePropIsSprite}));
      } else if (args.referenceArtHash) {
        references.push(await prepareReference(args.referenceArtHash, "prop"));
      }
      const prompt = getPrompt({...args, seed, ...(effectiveLora ? { loraName: effectiveLora } : {})}, references);
      const promptText = typeof prompt.positive.inputs.prompt === "string"
        ? prompt.positive.inputs.prompt
        : prompt.positive.inputs.text;
      const redis = stateClient();
      const deadline = Date.now() + (args.timeoutMs ?? 90000);
      const fingerprint = createHash("sha256").update(JSON.stringify([args.userSub, args.projectId, setCard,
        args.positiveText, args.width, args.height, args.projection, args.backgroundSource, args.backgroundHex, effectiveLora ?? null, Boolean(privateSink), privateProp ? createHash("sha256").update(privateProp).digest("hex") : args.referenceArtHash, args.batchSize])).digest("hex");
      const reuseKey = `art:card-prompt:${fingerprint}`;
      const reservation = "submitting-" + randomUUID();
      const options = { accessToken: args.accessToken, signal: args.abortSignal, onProgress: args.onProgress };
      let unfollow: (() => void) | undefined;
      try {
        let id = "";
        let ownedSubmission = false;
        if (setCard) {
          while (!(await redis.set(reuseKey, reservation, "EX", 300, "NX"))) {
            const prior = await redis.get(reuseKey);
            if (prior && !prior.startsWith("submitting-")) {
              const result = await readOwnedArtResult(prior, args.userSub, undefined, args.accessToken, args.abortSignal);
              if (result && result.status !== "FAILED") { id = prior; break; }
              await redis.eval("if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) end",1,reuseKey,prior);
            }
            if (Date.now() >= deadline) throw new Error("Timed out waiting for card art submission");
            await pause(500, args.abortSignal);
          }
        }
        if (!id) {
          id = await submitComfyGraph(prompt, options);
          ownedSubmission = true;
          await redis.set(stateKey(id, args.userSub), JSON.stringify({seed, count: args.batchSize ?? 1, prompt: promptText,
            privateConcept: Boolean(privateSink), particleSize: args.particleSize, scale: effectiveScale, ...(effectiveLora ? { lora: effectiveLora } : {})}), "EX", ttlSeconds);
          if (setCard) await redis.eval("if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('SET',KEYS[1],ARGV[2],'EX',ARGV[3]) end",1,reuseKey,reservation,id,ttlSeconds);
        }
        span.setAttribute("comfy.prompt_id", id);
        if (args.async) return { jobId: id, status: "QUEUED", statusUrl: `/api/art/generate?entry=${id}`, urls: [] };
        const pollUntilComplete = async (): Promise<ArtJobResult> => {
          unfollow = followComfy(id, prompt, options);
          while (Date.now() < deadline) {
            args.abortSignal?.throwIfAborted();
            const result = await readOwnedArtResult(id, args.userSub, privateSink, args.accessToken, args.abortSignal);
            if (!result) throw new Error("Art request expired");
            if (result.status !== "QUEUED") return result;
            await pause(1500, args.abortSignal);
          }
          throw new Error("Timed out waiting for generated art");
        };
        return ownedSubmission
          ? await withComfyPromptAbortCancel(id, options, pollUntilComplete)
          : await pollUntilComplete();
      } finally {
        unfollow?.();
      }
    }
  );
}

export async function generateArt(args: Request, prop?: Buffer) {
  const result = await submitArtPrompt(args, undefined, (bytes, name)=>storePrivateArt(args,bytes,name), prop);
  if (args.async || args.particleSize) return result;
  if (result.status === "FAILED") throw new Error(result.error);
  return result.urls;
}

export default async function generateArtHandler(req: NextApiRequest, res: NextApiResponse) {
  const session = await getValidNextAuthSession(req);
  const userId = session?.token?.sub;
  if (!userId) return res.status(401).json("Must be logged in");
  if (session.token?.isGuest) {
    return res.status(403).json({ error: "Sign in with a full Spellsource account to generate artwork." });
  }

  const accessToken = session.token?.accessToken as string | undefined;
  try {
    if (req.method === "GET") {
      res.setHeader("Cache-Control", "private, no-store");
      if (req.query.loras !== undefined) {
        const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
        const runFilter = typeof req.query.run === "string" ? req.query.run : undefined;
        const catalogue = await comfyCatalogue({ accessToken, forceRefresh });
        return res.status(200).json({
          defaultLora: artLoraName,
          particleLora,
          krea2Loras: listKrea2Loras(catalogue, {
            run: runFilter,
            includeCheckpoints: Boolean(runFilter),
          }),
        });
      }
      const result = await readOwnedArtResult(String(req.query.entry ?? ""), userId, (bytes,name)=>storePrivateArt({userSub:userId,accessToken},bytes,name), accessToken);
      if (!result) return res.status(404).json({ error: "Art request unavailable" });
      return res.status(200).json(result);
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).end();
    }
    const hash = z.string().regex(/^[a-f0-9]{64}$/i);
    const input = z.object({
      positiveText: z.string().trim().min(1).max(8192),
      negativeText: z.string().max(8192).default(""),
      seed: z.union([z.string().max(32), z.number()]).default(""),
      batchSize: z.coerce.number().int().min(1).max(8).optional(),
      width: z.coerce.number().int().min(128).max(2048).optional(),
      height: z.coerce.number().int().min(128).max(2048).optional(),
      particleSize: z.number().int().min(1).max(particleCell).optional(),
      privateReference: z.string().max(512).optional(),
      referenceArtHash: hash.optional(),
      projection: z.enum(["orthogonal", "iso_2to1"]).optional(),
      backgroundSource: z.enum(["border", "rect", "none"]).optional(),
      backgroundHex: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
      lora: z.string().trim().min(1).max(200).optional(),
      loraRun: z.string().trim().min(1).max(160).optional(),
      loraStep: z.union([z.coerce.number().int().min(1), z.enum(["latest", "final"])]).optional(),
      async: z.boolean().optional(),
    }).safeParse(typeof req.body === "string" ? JSON.parse(req.body) : req.body);
    if (!input.success) return res.status(400).json({error: "Invalid art request"});
    const {privateReference, ...args} = input.data;
    const owner = {userSub: userId, accessToken};
    const prop = await privateArtBytes(owner, privateReference);
    if (privateReference && !prop) return res.status(404).end();
    const result = await generateArt({ ...args, ...owner }, prop);
    res.status(200).json(result);
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    res.status(e instanceof ParticleInputError ? 400 : 500).json({ error: message });
  }
}
