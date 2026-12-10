export const uploadApi = "/api/authoring/uploads";
export const uploadLimit = 8 * 1024 * 1024;
export const uploadMediaTypes = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const userSubjectPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const uploadNamePattern = /^[a-f0-9]{64}-[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,99}$/;

export function uploadUrl(owner: string, name: string): string {
  return `${uploadApi}?owner=${encodeURIComponent(owner)}&name=${encodeURIComponent(name)}`;
}

export function uploadedFile(value: string): {owner: string; name: string} | null {
  let url: URL;
  try { url = new URL(value, "https://spellsource.invalid"); } catch { return null; }
  if (url.pathname !== uploadApi) return null;
  const owner = url.searchParams.get("owner") ?? "";
  const name = url.searchParams.get("name") ?? "";
  return userSubjectPattern.test(owner) && uploadNamePattern.test(name) ? {owner, name} : null;
}

export async function uploadChatImage(file: File, signal?: AbortSignal) {
  if (!uploadMediaTypes.includes(file.type)) throw new Error("Choose a PNG, JPEG, GIF or WebP image.");
  if (file.size > uploadLimit) throw new Error("Choose an image under 8 MB.");
  const response = await fetch(`${uploadApi}?filename=${encodeURIComponent(file.name)}`, {
    method: "POST", body: file, signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "The image could not be uploaded.");
  const image = new URL(result.url, location.origin).href;
  return {type: "image" as const, name: file.name, contentType: file.type,
    content: [{type: "image" as const, image, contentType: result.mediaType, filename: file.name}]};
}
