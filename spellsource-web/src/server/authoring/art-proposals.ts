import {createHash} from "node:crypto";
import {uploadedFile, uploadUrl} from "../../lib/authoring-uploads";

interface Owner {userSub: string; accessToken?: string}

export async function storePrivateArt(owner: Owner, bytes: Buffer, filename = "generated-art.png") {
  const {userUploadStore} = await import("./user-files");
  const store = userUploadStore(owner.userSub, owner.accessToken ?? "");
  try {
    const {name} = await store.put(filename, bytes);
    return {sha256: name.slice(0, 64), artUrl: uploadUrl(owner.userSub, name)};
  } finally { store.close(); }
}

export async function privateArtBytes(owner: Owner, url?: string) {
  const file = url && uploadedFile(url);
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
