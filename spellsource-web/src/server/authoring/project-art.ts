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

// Badge labels are local to a conversation. Only immutable digests may cross
// threads, and a shared project must never expose another designer's files.
export async function resolveProjectArt(
  client: Pick<AuthoringGraphQLDataClient, "listChatThreads">,
  owner: string,
  projectId: string,
  hashes: Iterable<string>
) {
  const missing = new Set(hashes);
  const urls = new Map<string, string>();
  if (!missing.size) return urls;
  for (const thread of await client.listChatThreads(projectId, true)) {
    if (thread.createdBySub !== owner || thread.projectId !== projectId) continue;
    for (const badge of Object.values(thread.generationContextJson?.badges ?? {})) {
      if (!missing.has(badge.sha256)) continue;
      const file = uploadedFile(badge.artUrl);
      if (file?.owner !== owner || file.name.slice(0, 64) !== badge.sha256) continue;
      urls.set(badge.sha256, uploadUrl(owner, file.name));
      missing.delete(badge.sha256);
    }
  }
  for (const hash of missing) {
    if (!(await generatedArtBytes(hash)))
      throw new Error("Artwork unavailable. Choose an illustration from the project before assigning it.");
    urls.set(hash, "/art/" + hash + ".png");
  }
  return urls;
}
