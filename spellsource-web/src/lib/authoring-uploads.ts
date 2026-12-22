export const uploadApi = "/api/authoring/uploads";
export const uploadLimit = 8 * 1024 * 1024;
export const uploadMediaTypes = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const uploadDocumentTypes: Readonly<Record<string,string>> = Object.freeze({
  txt: "text/plain", md: "text/markdown", json: "application/json", csv: "text/csv",
});
export const acceptedUploads = [...uploadMediaTypes, ...Object.keys(uploadDocumentTypes).map(ext => "."+ext)];
export function chatFileType(file: Pick<File,"name"|"type">) {
  if (uploadMediaTypes.includes(file.type)) return file.type;
  const extension = /\.([a-z]+)$/i.exec(file.name)?.[1].toLowerCase();
  return extension && Object.hasOwn(uploadDocumentTypes, extension) ? uploadDocumentTypes[extension] : undefined;
}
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

const SANDBOX_ARTIFACT_URL_RE =
  /^(?:sandbox:)?\/workspace\/artifacts\/([a-zA-Z0-9][a-zA-Z0-9._/-]{0,180}\.[a-z0-9]{1,12})$/;

export function rewriteSandboxArtifactUrl(url?: string): string | undefined {
  if (!url) return url;
  const match = SANDBOX_ARTIFACT_URL_RE.exec(url.trim());
  if (!match) return url;
  const rel = match[1];
  if (rel.includes("..") || rel.includes("//")) return url;
  return `${uploadApi}?artifact=${encodeURIComponent(rel)}`;
}

export async function uploadChatFile(file: File, signal?: AbortSignal) {
  const mediaType = chatFileType(file);
  if (!mediaType) throw new Error("Choose a PNG, JPEG, GIF, WebP, TXT, Markdown, JSON or CSV file.");
  if (file.size > uploadLimit) throw new Error("Choose a file under 8 MB.");
  const response = await fetch(`${uploadApi}?filename=${encodeURIComponent(file.name)}`, {
    method: "POST", headers:{"Content-Type":mediaType}, body: file, signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "The file could not be uploaded.");
  const url = new URL(result.url, location.origin).href;
  if (uploadMediaTypes.includes(result.mediaType)) return {type:"image" as const,name:file.name,contentType:result.mediaType as string,
    content:[{type:"image" as const,image:url,contentType:result.mediaType as string,filename:file.name}]};
  return {type:"file" as const,name:file.name,contentType:result.mediaType as string,
    content:[{type:"file" as const,data:url,sourceType:"url" as const,mimeType:result.mediaType as string,filename:file.name}]};
}
