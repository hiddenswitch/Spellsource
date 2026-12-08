import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { createHash } from "crypto";
import { awsAccessKeyId, awsBucketName, awsSecretAccessKey } from "./config";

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
  hasCredentials: boolean;
} {
  const endpointUrl =
    (overrides?.endpointUrl ?? process.env.S3_ENDPOINT_URL ?? "").trim() || undefined;
  const region = (overrides?.region ?? process.env.AWS_REGION ?? "us-west-2").trim();
  const accessKeyId = overrides?.accessKeyId ?? process.env.AWS_ACCESS_KEY_ID ?? awsAccessKeyId;
  const secretAccessKey =
    overrides?.secretAccessKey ?? process.env.AWS_SECRET_ACCESS_KEY ?? awsSecretAccessKey;
  const bucketName =
    (
      overrides?.bucketName ??
      process.env.S3_ART_BUCKET ??
      process.env.AWS_BUCKET_NAME ??
      awsBucketName
    ).trim() || "spellsource-art";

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
    hasCredentials: Boolean(accessKeyId || endpointUrl),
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
  const { bucketName, hasCredentials } = resolveS3Config({
    bucketName: params.bucketName,
  });
  if (!hasCredentials) {
    return;
  }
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
