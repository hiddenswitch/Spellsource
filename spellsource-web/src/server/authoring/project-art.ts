import { createHash } from "node:crypto";
import { uploadedFile, uploadUrl } from "../../lib/authoring-uploads";
import { getServerConfig } from "../config";
import type { AuthoringGraphQLDataClient } from "./graphql-data-client";

export async function generatedArtBytes(sha256: string): Promise<string> {
  if (!/^[a-f0-9]{64}$/i.test(sha256)) return "";
  const normalized = sha256.toLowerCase();
  const cfg = getServerConfig();
  const s3Module = await import("../../lib/s3-storage");
  if (typeof s3Module.readContentAddressedArt === "function") {
    const resolved = await s3Module.readContentAddressedArt(normalized, {
      verifyChecksum: true,
      upstreamFallbackUrls: cfg.isTestRuntime
        ? []
        : [`http://127.0.0.1:${cfg.serverPort}/art/${normalized}.png`],
      upstreamTimeoutMs: 8000,
    });
    return resolved?.status === "ok" ? resolved.body.toString("base64") : "";
  }
  try {
    const { body } = await s3Module.getS3Object({ key: `sha256/${normalized}.png` });
    if (createHash("sha256").update(body).digest("hex") === normalized) {
      return body.toString("base64");
    }
  } catch {
    // Fallback unavailable
  }
  return "";
}

const BARE_UPLOAD_NAME_RE = /\b([0-9a-f]{64}-[a-zA-Z0-9._-]+\.(?:png|webp|gif|jpg))\b/gi;

function collectOwnerUploadUrlsByHash(
  value: unknown,
  owner: string,
  missing: Set<string>,
  urls: Map<string, string>,
  depth = 0
): void {
  if (!missing.size || depth > 10 || value === null || value === undefined) return;
  if (typeof value === "string") {
    const file = uploadedFile(value);
    if (file && file.owner === owner) {
      const hash = file.name.slice(0, 64).toLowerCase();
      if (missing.has(hash)) {
        urls.set(hash, uploadUrl(owner, file.name));
        missing.delete(hash);
      }
      return;
    }
    BARE_UPLOAD_NAME_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = BARE_UPLOAD_NAME_RE.exec(value)) !== null) {
      const name = match[1];
      const hash = name.slice(0, 64).toLowerCase();
      if (missing.has(hash)) {
        urls.set(hash, uploadUrl(owner, name));
        missing.delete(hash);
        if (!missing.size) return;
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectOwnerUploadUrlsByHash(item, owner, missing, urls, depth + 1);
      if (!missing.size) return;
    }
    return;
  }
  if (typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectOwnerUploadUrlsByHash(v, owner, missing, urls, depth + 1);
      if (!missing.size) return;
    }
  }
}

// Badge labels are local to a conversation. Only immutable digests may cross
// threads, and a shared project must never expose another designer's files.
export async function resolveProjectArt(
  client: Pick<AuthoringGraphQLDataClient, "listChatThreads"> &
    Partial<Pick<AuthoringGraphQLDataClient, "getThreadMessages">>,
  owner: string,
  projectId: string,
  hashes: Iterable<string>,
  preferredThreadId?: string,
  accessToken?: string
) {
  const missing = new Set(Array.from(hashes, (h) => h.toLowerCase()));
  const urls = new Map<string, string>();
  if (!missing.size) return urls;
  const threads = await client.listChatThreads(projectId, true);
  const ownedThreads = threads.filter(
    (thread) => thread.createdBySub === owner && thread.projectId === projectId
  );
  for (const thread of ownedThreads) {
    for (const badge of Object.values(thread.generationContextJson?.badges ?? {})) {
      const sha = badge.sha256.toLowerCase();
      if (!missing.has(sha)) continue;
      const file = uploadedFile(badge.artUrl);
      if (file?.owner !== owner || file.name.slice(0, 64).toLowerCase() !== sha) continue;
      urls.set(sha, uploadUrl(owner, file.name));
      missing.delete(sha);
    }
  }
  if (missing.size > 0 && typeof client.getThreadMessages === "function") {
    const ordered = preferredThreadId
      ? [
          ...ownedThreads.filter((t) => t.id === preferredThreadId),
          ...ownedThreads.filter((t) => t.id !== preferredThreadId),
        ]
      : ownedThreads;
    for (const thread of ordered) {
      if (!missing.size) break;
      try {
        const messages = await client.getThreadMessages(thread.id);
        for (let i = messages.length - 1; i >= 0 && missing.size > 0; i--) {
          collectOwnerUploadUrlsByHash(messages[i]?.partsJson, owner, missing, urls);
        }
      } catch {
        // Ignore unreadable thread history and continue searching
      }
    }
  }
  if (missing.size > 0 && accessToken) {
    try {
      const { userUploadStore } = await import("./user-files");
      const store = userUploadStore(owner, accessToken);
      try {
        for (const hash of missing) {
          try {
            const hit = await store.getByHash(hash);
            if (hit.bytes.length > 0) {
              urls.set(hash, `/api/authoring/uploads?hash=${hash}`);
              missing.delete(hash);
            }
          } catch {
            // Not in private by-hash store; fall through to public content-addressed art
          }
        }
      } finally {
        store.close();
      }
    } catch {
      // Offline / unit-test storage unavailable
    }
  }
  for (const hash of missing) {
    if (!(await generatedArtBytes(hash)))
      throw new Error(
        "Artwork unavailable. Choose a variation badge (e.g. A1), a Besprited saved artHash, or a /workspace/artifacts/...png path before assigning it."
      );
    urls.set(hash, "/art/" + hash + ".png");
  }
  return urls;
}
