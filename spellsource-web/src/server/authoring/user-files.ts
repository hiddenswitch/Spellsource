import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { AssumeRoleWithWebIdentityCommand, STSClient } from "@aws-sdk/nested-clients/sts";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { uploadDocumentTypes, uploadLimit, uploadNamePattern, userSubjectPattern } from "../../lib/authoring-uploads";
import { getServerConfig } from "../config";

export class UserFilesError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

export function userUploadStore(userSub: string, accessToken: string) {
  if (!userSubjectPattern.test(userSub) || !accessToken) throw new UserFilesError(401, "Sign in to use attachments.");
  const { bucket, endpointUrl: endpoint, region } = getServerConfig().s3.authoringFiles;
  if (!endpoint) throw new UserFilesError(503, "Attachment storage is unavailable.");
  const home = `users/${userSub}/`;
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
            Effect: "Allow", Action: ["s3:GetObject", "s3:PutObject"], Resource: ["uploads", "artifacts"].map(dir => `arn:aws:s3:::${bucket}/${home}${dir}/*`),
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
      if (!content.length || content.length > uploadLimit) throw new UserFilesError(413, "Choose a nonempty file under 8 MB.");
      const extension = fileName.split(".").pop()?.toLowerCase() ?? "";
      const documentType = Object.hasOwn(uploadDocumentTypes, extension)
        ? uploadDocumentTypes[extension as keyof typeof uploadDocumentTypes] : undefined;
      let mediaType: string;
      let suffix: string;
      if (documentType) {
        try {
          const text = new TextDecoder("utf-8", {fatal: true}).decode(content);
          if (text.includes("\0")) throw new Error();
          if (extension === "json") JSON.parse(text);
        } catch { throw new UserFilesError(415, "Check the document encoding and format."); }
        mediaType = documentType;
        suffix = extension;
      } else {
        let format: string | undefined;
        try { format = (await sharp(content, {limitInputPixels: 16_777_216}).metadata()).format; } catch { /* rejected below */ }
        if (!format || !["png","jpeg","webp","gif"].includes(format)) throw new UserFilesError(415, "Unsupported file format.");
        mediaType = `image/${format}`;
        suffix = format === "jpeg" ? "jpg" : format;
      }
      const name = objectName(fileName, content, suffix);
      await client.send(new PutObjectCommand({Bucket: bucket, Key: home + "uploads/" + name, Body: content, ContentType: mediaType}));
      if (mediaType.startsWith("image/")) {
        const hash = name.slice(0, 64).toLowerCase();
        await client
          .send(new PutObjectCommand({Bucket: bucket, Key: home + "uploads/by-hash/" + hash, Body: content, ContentType: mediaType}))
          .catch(() => undefined);
      }
      return {name, mediaType};
    },
    async putArtifact(fileName: string, bytes: Buffer, mediaType: string) {
      if (!bytes.length || bytes.length > 32 * 1024 * 1024) throw new UserFilesError(413, "Artifact must be between 1 byte and 32 MB.");
      const extension = fileName.split(".").pop()?.toLowerCase() ?? "";
      if (!/^[a-z0-9]{1,12}$/.test(extension)) throw new UserFilesError(400, "Invalid artifact filename.");
      const name = objectName(fileName, bytes, extension);
      await client.send(new PutObjectCommand({Bucket: bucket, Key: home + "artifacts/" + name, Body: bytes, ContentType: mediaType}));
      return {name, workspacePath: "/workspace/artifacts/" + name};
    },
    async putNamedArtifact(exactName: string, bytes: Buffer, mediaType: string) {
      if (!bytes.length || bytes.length > 32 * 1024 * 1024) throw new UserFilesError(413, "Artifact must be between 1 byte and 32 MB.");
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,140}\.[a-z0-9]{1,12}$/.test(exactName) || exactName.includes("..")) {
        throw new UserFilesError(400, "Invalid artifact filename.");
      }
      await client.send(new PutObjectCommand({Bucket: bucket, Key: home + "artifacts/" + exactName, Body: bytes, ContentType: mediaType}));
      return {name: exactName, workspacePath: "/workspace/artifacts/" + exactName};
    },
    async getArtifact(exactName: string) {
      if (
        !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,180}\.[a-z0-9]{1,12}$/.test(exactName) ||
        exactName.includes("..") ||
        exactName.includes("//") ||
        exactName.startsWith("/") ||
        exactName.endsWith("/")
      ) {
        throw new UserFilesError(404, "Artifact unavailable.");
      }
      const result = await client.send(new GetObjectCommand({Bucket: bucket, Key: home + "artifacts/" + exactName}));
      if (!result.Body || (result.ContentLength ?? 0) > 32 * 1024 * 1024) throw new UserFilesError(404, "Artifact unavailable.");
      const ext = exactName.split(".").pop()?.toLowerCase() ?? "";
      const inferredMediaType =
        ext === "png"
          ? "image/png"
          : ext === "webp"
          ? "image/webp"
          : ext === "gif"
          ? "image/gif"
          : ext === "jpg" || ext === "jpeg"
          ? "image/jpeg"
          : ext === "zip"
          ? "application/zip"
          : ext === "json"
          ? "application/json"
          : ext === "html" || ext === "htm"
          ? "text/html; charset=utf-8"
          : ext === "csv"
          ? "text/csv; charset=utf-8"
          : "application/octet-stream";
      const rawContentType = result.ContentType?.trim();
      const mediaType =
        rawContentType && rawContentType !== "application/octet-stream"
          ? rawContentType
          : inferredMediaType;
      return {bytes: Buffer.from(await result.Body.transformToByteArray()), mediaType};
    },
    async get(name: string) {
      if (!uploadNamePattern.test(name)) throw new UserFilesError(404, "Attachment unavailable.");
      const result = await client.send(new GetObjectCommand({Bucket: bucket, Key: home + "uploads/" + name}));
      if (!result.Body || (result.ContentLength ?? 0) > uploadLimit) throw new UserFilesError(404, "Attachment unavailable.");
      return {bytes: Buffer.from(await result.Body.transformToByteArray()), mediaType: result.ContentType || "application/octet-stream"};
    },
    async getByHash(hash: string) {
      const normalized = hash.trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(normalized)) throw new UserFilesError(404, "Attachment unavailable.");
      const result = await client.send(new GetObjectCommand({Bucket: bucket, Key: home + "uploads/by-hash/" + normalized}));
      if (!result.Body || (result.ContentLength ?? 0) > uploadLimit) throw new UserFilesError(404, "Attachment unavailable.");
      return {bytes: Buffer.from(await result.Body.transformToByteArray()), mediaType: result.ContentType || "image/png"};
    },
    close() { client.destroy(); },
  };
}

function objectName(fileName: string, bytes: Buffer, extension: string) {
  const stem = fileName.normalize("NFKC").replace(/\.[^.]*$/, "").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "file";
  return `${createHash("sha256").update(bytes).digest("hex")}-${stem}.${extension}`;
}
