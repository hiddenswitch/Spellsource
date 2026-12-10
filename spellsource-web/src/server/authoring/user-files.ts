import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { AssumeRoleWithWebIdentityCommand, STSClient } from "@aws-sdk/nested-clients/sts";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { uploadLimit, uploadNamePattern, userSubjectPattern } from "../../lib/authoring-uploads";

export class UserFilesError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

export function userUploadStore(userSub: string, accessToken: string) {
  if (!userSubjectPattern.test(userSub) || !accessToken) throw new UserFilesError(401, "Sign in to use attachments.");
  const bucket = process.env.AUTHORING_FILES_BUCKET || "spellsource-authoring-files";
  const endpoint = process.env.AUTHORING_FILES_ENDPOINT || process.env.S3_ENDPOINT_URL;
  if (!endpoint) throw new UserFilesError(503, "Attachment storage is unavailable.");
  const prefix = `users/${userSub}/uploads/`;
  const region = "us-east-1";
  const client = new S3Client({
    endpoint, region, forcePathStyle: true, maxAttempts: 2,
    credentials: async () => {
      const sts = new STSClient({endpoint, region, maxAttempts: 2});
      try {
        const result = await sts.send(new AssumeRoleWithWebIdentityCommand({
          RoleArn: "arn:aws:iam:::role/spellsource-authoring-files",
          RoleSessionName: "authoring-attachments", DurationSeconds: 900,
          WebIdentityToken: accessToken,
          Policy: JSON.stringify({Version: "2012-10-17", Statement: [{
            Effect: "Allow", Action: ["s3:GetObject", "s3:PutObject"], Resource: `arn:aws:s3:::${bucket}/${prefix}*`,
          }]}),
        }));
        const c = result.Credentials;
        if (!c?.AccessKeyId || !c.SecretAccessKey || !c.SessionToken) throw new Error("Missing STS credentials");
        return {accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, sessionToken: c.SessionToken, expiration: c.Expiration};
      } finally { sts.destroy(); }
    },
  });
  return {
    async put(fileName: string, content: Buffer) {
      if (!content.length || content.length > uploadLimit) throw new UserFilesError(413, "Choose an image under 8 MB.");
      let format: string | undefined;
      try { format = (await sharp(content, {limitInputPixels: 16_777_216}).metadata()).format; } catch { /* rejected below */ }
      if (!format || !["png","jpeg","webp","gif"].includes(format)) throw new UserFilesError(415, "Choose a PNG, JPEG, WebP or GIF image.");
      const stem = fileName.normalize("NFKC").replace(/\.[^.]*$/, "").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "image";
      const name = `${createHash("sha256").update(content).digest("hex")}-${stem}.${format === "jpeg" ? "jpg" : format}`;
      const mediaType = `image/${format}`;
      await client.send(new PutObjectCommand({Bucket: bucket, Key: prefix + name, Body: content, ContentType: mediaType}));
      return {name, mediaType};
    },
    async get(name: string) {
      if (!uploadNamePattern.test(name)) throw new UserFilesError(404, "Attachment unavailable.");
      const result = await client.send(new GetObjectCommand({Bucket: bucket, Key: prefix + name}));
      if (!result.Body || (result.ContentLength ?? 0) > uploadLimit) throw new UserFilesError(404, "Attachment unavailable.");
      return {bytes: Buffer.from(await result.Body.transformToByteArray()), mediaType: result.ContentType || "application/octet-stream"};
    },
    close() { client.destroy(); },
  };
}
