import { NextApiRequest, NextApiResponse } from "next";
import { getSessionDirect } from "../auth/[...nextauth]";
import { comfyUrl } from "../../../lib/config";
import { GraphQLError } from "graphql";
import { getPrompt, resolveArtSeed, type MutationGenerateArtArgs } from "../../../lib/art-prompt";
import { putS3Object, storeContentAddressedArt } from "../../../lib/s3-storage";
import { randomUUID } from "crypto";
import Redis from "ioredis";

export interface ExtendedGenerateArtArgs extends MutationGenerateArtArgs {
  batchSize?: number;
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
  }[];
  error?: string;
}

export const ART_JOBS_STREAM_KEY = "spellsource:art:jobs";
export const ART_EVENTS_CHANNEL_PREFIX = "spellsource:art:events";

export function resolveArtRedisUrl(): string | undefined {
  const url = (process.env.SPELLSOURCE_ART_REDIS_URL ?? process.env.REDIS_URL ?? "").trim();
  return url.length > 0 ? url : undefined;
}

export async function enqueueFlux3RedisArtJob(
  args: ExtendedGenerateArtArgs & { userSub?: string; timeoutMs?: number }
): Promise<RedisArtJobResult> {
  const redisUrl = resolveArtRedisUrl();
  if (!redisUrl) {
    throw new Error("Redis art broker URL is not configured");
  }

  const jobId = randomUUID();
  const batchSize = Math.min(8, Math.max(1, Number(args.batchSize ?? 1)));
  const numericSeed = resolveArtSeed(args.seed);
  const modelUri =
    args.modelUri || "flux3-pixel-ep24-klein-distilled-qkv-int8-convrot.safetensors";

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
      checkpoint: "flux3_image_klein_bf16",
      steps: 16,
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
      await pubClient.xadd(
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
        urls: [],
      };
    }

    const subClient = new Redis(redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
    await subClient.connect();
    const channel = `${ART_EVENTS_CHANNEL_PREFIX}:${jobId}`;
    const timeoutMs = args.timeoutMs ?? 90_000;

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await subClient.subscribe(channel, ART_EVENTS_CHANNEL_PREFIX);
      const completionPromise = new Promise<RedisArtJobResult>((resolve, reject) => {
        timer = setTimeout(() => {
          reject(new GraphQLError(`Timed out waiting for flux3-pixel job ${jobId}`));
        }, timeoutMs);

        subClient.on("message", (ch, rawMessage) => {
          try {
            const parsed = JSON.parse(rawMessage) as {
              job_id?: string;
              event?: string;
              variations?: { sha256: string; art_url: string; seed: number; rank_score?: number }[];
              status?: string;
              urls?: string[];
              items?: RedisArtJobResult["items"];
              error?: string;
            };
            if (ch === ART_EVENTS_CHANNEL_PREFIX && parsed.job_id !== jobId) return;
            const status = parsed.event ?? parsed.status;
            if (status === "COMPLETED") {
              const items = parsed.items ?? parsed.variations?.map(v => ({
                sha256: v.sha256, url: v.art_url, seed: v.seed, rankScore: v.rank_score,
              }));
              const urls =
                parsed.urls ??
                (items ?? []).map((item) => item.url || `/art/${item.sha256}.png`);
              resolve({
                jobId,
                status: "COMPLETED",
                urls,
                items,
              });
            } else if (status === "FAILED") {
              reject(new GraphQLError(parsed.error || "flux3-pixel generation failed"));
            }
          } catch {
            // ignore non-terminal status frames
          }
        });
      });

      const submission = pubClient.xadd(ART_JOBS_STREAM_KEY, "*", "job_id", jobId, "payload", JSON.stringify(payload));
      const [, result] = await Promise.all([submission, completionPromise]);
      return result;
    } finally {
      clearTimeout(timer);
      await subClient.quit().catch(() => undefined);
    }
  } finally {
    await pubClient.quit().catch(() => undefined);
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

  const urls = comfyResult.urls;

  let relativePath = "/";
  try {
    const parsedUrl = new URL(urls[0]);
    relativePath = parsedUrl.pathname + parsedUrl.search;
  } catch {
    relativePath = urls[0];
  }

  if (!relativePath) {
    throw new GraphQLError("Failed to retrieve generated image");
  }

  const image = await fetch(comfyUrl + relativePath);
  const body = Buffer.from(await image.arrayBuffer());
  const contentType = image.headers.get("content-type") || "image/png";
  const s3Key = relativePath.replace("/api/v1/", "");

  try {
    await putS3Object({
      key: s3Key,
      body,
      contentType,
    });
    await storeContentAddressedArt(body, contentType);
  } catch (e: unknown) {
    console.error("Failed to persist generated art to S3/SeaweedFS:", e);
  }

  return urls;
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
    const parsedBody: ExtendedGenerateArtArgs =
      typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    const result = await generateArt({ ...parsedBody, userSub: userId });
    res.status(200).json(result);
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    res.status(500).json({ error: message });
  }
}
