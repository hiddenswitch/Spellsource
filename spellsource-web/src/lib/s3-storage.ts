import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { createHash } from "crypto";
import { getServerConfig } from "../server/config";

export interface S3StorageEnv {
  endpointUrl?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  bucketName?: string;
}

export function resolveS3Config(overrides?: S3StorageEnv): {
  clientConfig: S3ClientConfig;
  bucketName: string;
} {
  const { art } = getServerConfig().s3;
  const endpointUrl = (overrides?.endpointUrl ?? art.endpointUrl ?? "").trim() || undefined;
  const region = (overrides?.region ?? art.region).trim();
  const accessKeyId = overrides?.accessKeyId ?? art.accessKeyId;
  const secretAccessKey = overrides?.secretAccessKey ?? art.secretAccessKey;
  const bucketName = (overrides?.bucketName ?? art.bucket).trim() || "spellsource-art";

  const clientConfig: S3ClientConfig = {
    region,
    ...(endpointUrl
      ? {
          endpoint: endpointUrl,
          forcePathStyle: Boolean(endpointUrl),
        }
      : {}),
    ...(accessKeyId || secretAccessKey
      ? {
          credentials: {
            accessKeyId,
            secretAccessKey,
          },
        }
      : {}),
  };

  return {
    clientConfig,
    bucketName,
  };
}

let cachedClientKey = "";
let cachedClient: S3Client | null = null;

export function getS3Client(overrides?: S3StorageEnv): S3Client {
  const { clientConfig } = resolveS3Config(overrides);
  const key = JSON.stringify({
    region: clientConfig.region,
    endpoint: clientConfig.endpoint,
    forcePathStyle: clientConfig.forcePathStyle,
  });
  if (!cachedClient || cachedClientKey !== key) {
    cachedClient = new S3Client(clientConfig);
    cachedClientKey = key;
  }
  return cachedClient;
}

export async function putS3Object(params: {
  key: string;
  body: Buffer | Uint8Array;
  contentType?: string;
  bucketName?: string;
}): Promise<void> {
  const { bucketName } = resolveS3Config({
    bucketName: params.bucketName,
  });
  const s3 = getS3Client();
  await s3.send(
    new PutObjectCommand({
      Bucket: bucketName,
      Key: params.key,
      Body: params.body,
      ContentType: params.contentType ?? "application/octet-stream",
    })
  );
}

export async function getS3Object(params: {
  key: string;
  bucketName?: string;
}): Promise<{ body: Buffer; contentType: string }> {
  const { bucketName } = resolveS3Config({ bucketName: params.bucketName });
  const s3 = getS3Client();
  const response = await s3.send(
    new GetObjectCommand({
      Bucket: bucketName,
      Key: params.key,
    })
  );
  if (!response.Body) {
    const err = new Error(`Empty S3 body for key ${params.key}`) as Error & {
      $metadata?: { httpStatusCode?: number };
    };
    err.$metadata = { httpStatusCode: 404 };
    throw err;
  }
  const bytes = await response.Body.transformToByteArray();
  return {
    body: Buffer.from(bytes),
    contentType: response.ContentType || "application/octet-stream",
  };
}

export async function storeContentAddressedArt(
  pngBuffer: Buffer,
  contentType = "image/png"
): Promise<{ sha256: string; s3Key1x: string; legacyKey: string; artUrl: string }> {
  const sha256 = createHash("sha256").update(pngBuffer).digest("hex");
  const s3Key1x = `sha256/${sha256}.png`;
  const legacyKey = `images/generated/${sha256}`;

  await Promise.all([
    putS3Object({ key: s3Key1x, body: pngBuffer, contentType }),
    putS3Object({ key: legacyKey, body: pngBuffer, contentType }),
  ]);

  return {
    sha256,
    s3Key1x,
    legacyKey,
    artUrl: `/art/${sha256}.png`,
  };
}

export async function storeContentAddressedAseprite(
  aseBuffer: Buffer
): Promise<{ sha256: string; s3Key: string; artUrl: string }> {
  const sha256 = createHash("sha256").update(aseBuffer).digest("hex");
  const s3Key = `sha256/${sha256}.aseprite`;
  await putS3Object({
    key: s3Key,
    body: aseBuffer,
    contentType: "application/octet-stream",
  });
  return {
    sha256,
    s3Key,
    artUrl: `/art/${sha256}.aseprite`,
  };
}

export async function storeContentAddressedWebp(
  webpBuffer: Buffer
): Promise<{ sha256: string; s3Key: string; artUrl: string }> {
  const sha256 = createHash("sha256").update(webpBuffer).digest("hex");
  const s3Key = `sha256/${sha256}.webp`;
  await putS3Object({
    key: s3Key,
    body: webpBuffer,
    contentType: "image/webp",
  });
  return {
    sha256,
    s3Key,
    artUrl: `/art/${sha256}.webp`,
  };
}

export interface ReadContentAddressedArtOptions {
  extension?: "png" | "aseprite" | "webp";
  verifyChecksum?: boolean;
  includeLegacyKey?: boolean;
  upstreamFirst?: boolean;
  upstreamFallbackUrls?: string[];
  upstreamTimeoutMs?: number;
  ifNoneMatch?: string;
}

export type ReadContentAddressedArtResult =
  | { status: "ok"; body: Buffer; contentType: string; source: "s3" | "upstream" }
  | { status: "not-modified" };

export async function readContentAddressedArt(
  sha256: string,
  options?: ReadContentAddressedArtOptions
): Promise<ReadContentAddressedArtResult | null> {
  const normalized = sha256.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    return null;
  }

  const verify = (body: Buffer): boolean =>
    !options?.verifyChecksum ||
    createHash("sha256").update(body).digest("hex").toLowerCase() === normalized;

  const tryUpstream = async (): Promise<ReadContentAddressedArtResult | null> => {
    for (const url of options?.upstreamFallbackUrls ?? []) {
      if (!url) continue;
      try {
        const resp = await fetch(url, {
          headers: options?.ifNoneMatch ? { "If-None-Match": options.ifNoneMatch } : undefined,
          ...(options?.upstreamTimeoutMs
            ? { signal: AbortSignal.timeout(options.upstreamTimeoutMs) }
            : {}),
        });
        if (resp.status === 304) {
          return { status: "not-modified" };
        }
        if (resp.ok) {
          const body = Buffer.from(await resp.arrayBuffer());
          if (verify(body)) {
            return {
              status: "ok",
              body,
              contentType: resp.headers.get("content-type") || "image/png",
              source: "upstream",
            };
          }
        }
      } catch {
        // Continue to next candidate
      }
    }
    return null;
  };

  const ext = options?.extension ?? "png";
  const defaultMime =
    ext === "aseprite"
      ? "application/octet-stream"
      : ext === "webp"
      ? "image/webp"
      : "image/png";

  const tryS3 = async (): Promise<ReadContentAddressedArtResult | null> => {
    const keys = [
      `sha256/${normalized}.${ext}`,
      ...(ext === "png" && options?.includeLegacyKey ? [`images/generated/${normalized}`] : []),
    ];
    for (const key of keys) {
      try {
        const s3 = await getS3Object({ key });
        if (verify(s3.body)) {
          return {
            status: "ok",
            body: s3.body,
            contentType: s3.contentType || defaultMime,
            source: "s3",
          };
        }
      } catch {
        // Continue to fallback
      }
    }
    return null;
  };

  if (options?.upstreamFirst) {
    return (await tryUpstream()) ?? (await tryS3());
  }
  return (await tryS3()) ?? (await tryUpstream());
}
