import { NextApiRequest, NextApiResponse } from "next";
import { getSessionDirect } from "../auth/[...nextauth]";
import { comfyUrl } from "../../../lib/config";
import { GraphQLError } from "graphql";
import { artBatchSize, getPrompt, referenceEditModelUri, resolveArtSeed, type MutationGenerateArtArgs } from "../../../lib/art-prompt";
import { storeContentAddressedArt } from "../../../lib/s3-storage";
import { createHash, randomUUID } from "crypto";
import Redis from "ioredis";

export interface ExtendedGenerateArtArgs extends MutationGenerateArtArgs {
  backgroundSource?: "border" | "rect" | "none";
  projection?: "orthogonal" | "iso_2to1";
  modelUri?: string;
  projectId?: string;
  styleSheetArtHash?: string;
  referenceArtHash?: string;
  paletteHexes?: string[];
  async?: boolean;
}

export interface RedisArtJobResult {
  jobId: string;
  status: "QUEUED" | "COMPLETED" | "FAILED";
  urls: string[];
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

interface WorkerEvent {
  job_id?: string;
  event?: string;
  status?: string;
  variations?: { sha256: string; art_url: string; seed: number; rank_score?: number; art_w?: number; art_h?: number; scale?: number }[];
  urls?: string[];
  items?: RedisArtJobResult["items"];
  error?: string;
}

function terminalArtResult(jobId: string, event: WorkerEvent): RedisArtJobResult | undefined {
  const status = event.event ?? event.status;
  if (status === "FAILED") return { jobId, status, urls: [], error: event.error || "Art generation failed" };
  if (status !== "COMPLETED") return undefined;
  const items = event.items ?? event.variations?.map(v => ({
    sha256: v.sha256, url: v.art_url, seed: v.seed, rankScore: v.rank_score,
    width: v.art_w, height: v.art_h, scale: v.scale,
  }));
  return { jobId, status, items, urls: event.urls ?? (items ?? []).map(item => item.url || `/art/${item.sha256}.png`) };
}

export const ART_JOBS_STREAM_KEY = "spellsource:art:jobs";
export const ART_EVENTS_CHANNEL_PREFIX = "spellsource:art:events";

export function resolveArtRedisUrl(): string | undefined {
  const url = (process.env.SPELLSOURCE_ART_REDIS_URL ?? process.env.REDIS_URL ?? "").trim();
  return url.length > 0 ? url : undefined;
}

export async function enqueueFlux3RedisArtJob(
  args: ExtendedGenerateArtArgs & { userSub?: string; timeoutMs?: number },
  setCard?: { threadId: string; cardKey: string }
): Promise<RedisArtJobResult> {
  const redisUrl = resolveArtRedisUrl();
  if (!redisUrl) {
    throw new Error("Redis art broker URL is not configured");
  }

  const jobId = randomUUID();
  const batchSize = artBatchSize(args.batchSize);
  const numericSeed = resolveArtSeed(args.seed);
  const modelUri =
    args.referenceArtHash ? referenceEditModelUri : args.modelUri || "flux3-pixel-ep24-klein-distilled-qkv-int8-convrot.safetensors";

  const pubClient = new Redis(redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
  await pubClient.connect();

  try {
    const references = new Set([args.referenceArtHash, args.styleSheetArtHash].filter(Boolean));
    const styleSheetS3Keys = Array.from(references, hash => {
      if (typeof hash !== "string" || !/^[0-9a-f]{64}$/i.test(hash)) throw new Error("Invalid art reference hash");
      return `sha256/${hash.toLowerCase()}.png`;
    });
    const payload = {
      jobId,
      userSub: args.userSub ?? "anonymous",
      projectId: args.projectId ?? "",
      modelUri,
      checkpoint: args.referenceArtHash ? "qwen_image_2.1_int8_convrot" : "flux3_image_klein_bf16",
      steps: args.referenceArtHash ? 40 : 16,
      cfg: 1.0,
      batchSize,
      seed: numericSeed,
      styleSheetS3Keys,
      prompt: (args.positiveText ?? "").trim(),
      negative_prompt: (args.negativeText ?? "").trim(),
      positivePrompt: (args.positiveText ?? "").trim(),
      negativePrompt: (args.negativeText ?? "").trim(),
      backgroundSource: args.backgroundSource ?? "border",
      projection: args.projection ?? "orthogonal",
      styleSheetArtHash: args.styleSheetArtHash ?? "",
      referenceArtHash: args.referenceArtHash ?? "",
      paletteHexes: args.paletteHexes ?? [],
      createdAt: new Date().toISOString(),
    };

    if (args.async) {
      const entryId = await pubClient.xadd(
        ART_JOBS_STREAM_KEY,
        "*",
        "job_id",
        jobId,
        "payload",
        JSON.stringify(payload)
      );
      return {
        jobId,
        status: "QUEUED",
        statusUrl: `/api/art/generate?entry=${entryId}`,
        urls: [],
      };
    }

    const subClient = new Redis(redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
    await subClient.connect();
    let observedJobId: string = jobId;
    const channel = `${ART_EVENTS_CHANNEL_PREFIX}:${jobId}`;
    const timeoutMs = args.timeoutMs ?? 90_000;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let poll: ReturnType<typeof setInterval> | undefined;
    let entryId: string | null = null;
    try {
      await subClient.subscribe(channel, ART_EVENTS_CHANNEL_PREFIX);
      const completionPromise = new Promise<RedisArtJobResult>((resolve, reject) => {
        timer = setTimeout(() => {
          reject(new GraphQLError(`Timed out waiting for flux3-pixel job ${observedJobId}`));
        }, timeoutMs);

        function accept(event: WorkerEvent) {
          const result = terminalArtResult(observedJobId, event);
          if (result?.status === "FAILED") reject(new GraphQLError(result.error!));
          else if (result) resolve(result);
        }

        // A worker may finish during a Pub/Sub reconnect. Its terminal status is
        // retained with the same entry ID as the original submission.
        let checking = false;
        poll = setInterval(async () => {
          if (!entryId || checking) return;
          checking = true;
          try {
            const raw = await pubClient.get(`${ART_JOBS_STREAM_KEY}:result:${entryId}`);
            if (raw) accept(JSON.parse(raw));
          } catch {
            // Redis may also be reconnecting. The next poll retries the read.
          } finally {
            checking = false;
          }
        }, 5000);
        subClient.on("message", (ch, rawMessage) => {
          try {
            const event = JSON.parse(rawMessage) as WorkerEvent;
            if (ch === ART_EVENTS_CHANNEL_PREFIX && event.job_id !== observedJobId) return;
            accept(event);
          } catch {
            // ignore non-terminal status frames
          }
        });
      });

      const submit = async () => {
        if (!setCard) {
          entryId = await pubClient.xadd(ART_JOBS_STREAM_KEY, "*", "job_id", jobId, "payload", JSON.stringify(payload));
          return;
        }
        // A chat request may end before the worker finishes. Concurrent submissions
        // and retries for the same card should observe the original stream entry.
        const fingerprint = createHash("sha256").update(JSON.stringify([
          payload.userSub, payload.projectId, setCard.threadId, setCard.cardKey, payload.prompt,
          payload.modelUri, payload.projection, payload.backgroundSource, payload.styleSheetS3Keys,
        ])).digest("hex");
        const [id, job] = await pubClient.eval(`
          local prior = redis.call('GET', KEYS[2])
          if prior then
            local pair = cjson.decode(prior)
            local raw = redis.call('GET', KEYS[1] .. ':result:' .. pair[1])
            local result = raw and cjson.decode(raw)
            if not result or (result.event or result.status) ~= 'FAILED' then return pair end
          end
          local id = redis.call('XADD', KEYS[1], '*', 'job_id', ARGV[1], 'payload', ARGV[2])
          local pair = {id, ARGV[1]}
          redis.call('SET', KEYS[2], cjson.encode(pair), 'EX', 86400)
          return pair
        `, 2, ART_JOBS_STREAM_KEY, `${ART_JOBS_STREAM_KEY}:set-card:${fingerprint}`, jobId, JSON.stringify(payload)) as [string, string];
        entryId = id;
        observedJobId = job;
        if (job !== jobId) await subClient.subscribe(`${ART_EVENTS_CHANNEL_PREFIX}:${job}`);
      };
      const submission = submit();
      const [, result] = await Promise.all([submission, completionPromise]);
      return result;
    } finally {
      clearInterval(poll);
      clearTimeout(timer);
      await subClient.quit().catch(() => undefined);
    }
  } finally {
    await pubClient.quit().catch(() => undefined);
  }
}

export async function readOwnedArtResult(entry: string, userSub: string): Promise<RedisArtJobResult | null> {
  const redisUrl = resolveArtRedisUrl();
  if (!redisUrl || !/^\d+-\d+$/.test(entry)) return null;
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 2 });
  try {
    const [row] = await redis.xrange(ART_JOBS_STREAM_KEY, entry, entry);
    if (!row) return null;
    const fields = row[1];
    const payloadIndex = fields.findIndex((field, index) => index % 2 === 0 && field === "payload");
    if (payloadIndex < 0) return null;
    const payload = JSON.parse(fields[payloadIndex + 1]);
    if (payload.userSub !== userSub) return null;
    const raw = await redis.get(`${ART_JOBS_STREAM_KEY}:result:${entry}`);
    if (!raw) {
      if (Date.now() - Number(entry.split("-")[0]) >= 86_400_000) {
        return { jobId: payload.jobId, status: "FAILED", error: "This art request has expired", urls: [] };
      }
      return { jobId: payload.jobId, status: "QUEUED", urls: [] };
    }
    return terminalArtResult(payload.jobId, JSON.parse(raw)) ?? null;
  } finally {
    await redis.quit().catch(() => undefined);
  }
}

export const generateArtDirectComfy = async (args: MutationGenerateArtArgs): Promise<string[]> => {
  const prompt = getPrompt(args);

  const comfyResponse = await fetch(comfyUrl + "/api/v1/prompts", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(prompt),
  });

  const comfyResult = (await comfyResponse.json()) as { urls?: string[] } | null;

  if (!comfyResponse.ok || !comfyResult || !Array.isArray(comfyResult.urls)) {
    throw new GraphQLError("Failed to generate image");
  }

  if (!comfyResult.urls.length) throw new GraphQLError("Image generator returned no images");
  return Promise.all(comfyResult.urls.map(async source => {
    const url = new URL(source, comfyUrl);
    const image = await fetch(comfyUrl + url.pathname + url.search);
    if (!image.ok) throw new GraphQLError("Failed to retrieve generated image");
    const { artUrl } = await storeContentAddressedArt(Buffer.from(await image.arrayBuffer()), image.headers.get("content-type") || "image/png");
    return artUrl;
  }));
};

export const generateArt = async (
  args: ExtendedGenerateArtArgs & { userSub?: string }
): Promise<string[] | RedisArtJobResult> => {
  if (resolveArtRedisUrl()) {
    const brokerResult = await enqueueFlux3RedisArtJob(args);
    if (args.async) {
      return brokerResult;
    }
    return brokerResult.urls;
  }
  if (args.referenceArtHash || args.styleSheetArtHash) throw new GraphQLError("Reference-image generation requires the art worker");
  return generateArtDirectComfy(args);
};

export default async function generateArtHandler(req: NextApiRequest, res: NextApiResponse) {
  const session = await getSessionDirect(req);
  const userId = session?.token?.sub;

  if (!userId) {
    res.status(401).json("Must be logged in");
    return;
  }

  try {
    if (req.method === "GET") {
      res.setHeader("Cache-Control", "private, no-store");
      const result = await readOwnedArtResult(String(req.query.entry ?? ""), userId);
      if (!result) return res.status(404).json({ error: "Art request unavailable" });
      return res.status(200).json(result);
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).end();
    }
    const parsedBody: ExtendedGenerateArtArgs =
      typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    const result = await generateArt({ ...parsedBody, userSub: userId });
    res.status(200).json(result);
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    res.status(500).json({ error: message });
  }
}
