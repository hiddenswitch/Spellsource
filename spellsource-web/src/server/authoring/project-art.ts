import { createHash } from "node:crypto";
import { uploadedFile, uploadUrl } from "../../lib/authoring-uploads";
import type { AuthoringGraphQLDataClient } from "./graphql-data-client";

export async function generatedArtBytes(sha256: string): Promise<string> {
  if (!/^[a-f0-9]{64}$/i.test(sha256)) return "";
  try {
    const { getS3Object } = await import("../../lib/s3-storage");
    const { body } = await getS3Object({ key: "sha256/" + sha256 + ".png" });
    if (createHash("sha256").update(body).digest("hex") === sha256) return body.toString("base64");
  } catch {
    // Some workers serve the canonical image over the art route.
  }
  if (process.env.NODE_ENV === "test") return "";
  try {
    const res = await fetch("http://127.0.0.1:" + (process.env.PORT || "3000") + "/art/" + sha256 + ".png", {
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const body = Buffer.from(await res.arrayBuffer());
      if (createHash("sha256").update(body).digest("hex") === sha256) return body.toString("base64");
    }
  } catch {
    // A checked URL remains available to the UI if the server cannot fetch the image.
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
