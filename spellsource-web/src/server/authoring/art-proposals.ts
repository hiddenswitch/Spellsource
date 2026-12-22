import {createHash} from "node:crypto";
import sharp from "sharp";
import {uploadedFile, uploadUrl} from "../../lib/authoring-uploads";

interface Owner {userSub: string; accessToken?: string}

export interface ParsedWorkspaceArtPath {
  kind: "artifact" | "upload";
  relativePath: string;
}

/** Recognizes `/workspace/artifacts/...` or `/workspace/uploads/...` (with optional `sandbox:` prefix). */
export function parseWorkspaceArtPath(raw: string | undefined): ParsedWorkspaceArtPath | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/^sandbox:/i, "");
  if (trimmed.startsWith("/workspace/artifacts/")) {
    const relativePath = trimmed.slice("/workspace/artifacts/".length).replace(/^\/+/, "");
    return relativePath ? { kind: "artifact", relativePath } : null;
  }
  if (trimmed.startsWith("/workspace/uploads/")) {
    const relativePath = trimmed.slice("/workspace/uploads/".length).replace(/^\/+/, "");
    return relativePath ? { kind: "upload", relativePath } : null;
  }
  return null;
}

export async function readWorkspaceArtBytes(
  owner: Owner,
  rawPath: string
): Promise<{ bytes: Buffer; mediaType: string; relativePath: string } | undefined> {
  const parsed = parseWorkspaceArtPath(rawPath);
  if (!parsed) return undefined;
  const {userUploadStore} = await import("./user-files");
  const store = userUploadStore(owner.userSub, owner.accessToken ?? "");
  try {
    const file =
      parsed.kind === "artifact"
        ? await store.getArtifact(parsed.relativePath)
        : await store.get(parsed.relativePath);
    return { bytes: file.bytes, mediaType: file.mediaType, relativePath: parsed.relativePath };
  } finally {
    store.close();
  }
}

export async function readWorkspaceImagePngBytes(
  owner: Owner,
  rawPath: string
): Promise<{ pngBytes: Buffer; relativePath: string } | undefined> {
  const loaded = await readWorkspaceArtBytes(owner, rawPath);
  if (!loaded) return undefined;
  const meta = await sharp(loaded.bytes, { limitInputPixels: 16_777_216 }).metadata();
  if (!meta.format || !["png", "webp", "jpeg", "gif"].includes(meta.format)) {
    throw new Error(`Workspace file ${rawPath} is not a supported image.`);
  }
  const pngBytes =
    meta.format === "png"
      ? loaded.bytes
      : await sharp(loaded.bytes, { limitInputPixels: 16_777_216 }).png().toBuffer();
  return { pngBytes, relativePath: loaded.relativePath };
}

export async function storePrivateArt(owner: Owner, bytes: Buffer, filename = "generated-art.png") {
  const {userUploadStore} = await import("./user-files");
  const store = userUploadStore(owner.userSub, owner.accessToken ?? "");
  try {
    const {name} = await store.put(filename, bytes);
    return {sha256: name.slice(0, 64), artUrl: uploadUrl(owner.userSub, name)};
  } finally { store.close(); }
}

export async function privateArtBytes(owner: Owner, url?: string) {
  if (!url) return undefined;
  const hashMatch = /^\/api\/authoring\/uploads\?hash=([0-9a-f]{64})$/i.exec(url.trim());
  if (hashMatch) {
    const {userUploadStore} = await import("./user-files");
    const store = userUploadStore(owner.userSub, owner.accessToken ?? "");
    try { return (await store.getByHash(hashMatch[1])).bytes; } finally { store.close(); }
  }
  const file = uploadedFile(url);
  if (!file) return undefined;
  if (file.owner !== owner.userSub) throw new Error("Artwork unavailable.");
  const {userUploadStore} = await import("./user-files");
  const store = userUploadStore(owner.userSub, owner.accessToken ?? "");
  try { return (await store.get(file.name)).bytes; } finally { store.close(); }
}

export async function prepareAssignedArt(owner: Owner, url: string, hash: string) {
  const bytes = await privateArtBytes(owner, url);
  if (!bytes) return;
  if (createHash("sha256").update(bytes).digest("hex") !== hash) throw new Error("Artwork reference changed.");
  const {storeContentAddressedArt} = await import("../../lib/s3-storage");
  await storeContentAddressedArt(bytes);
}
