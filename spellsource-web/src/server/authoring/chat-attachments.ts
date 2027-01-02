import {isArtifactReference, type ChatArtifactReference} from "../../lib/authoring-artifact-reference";
import type {WorkshopArtifact} from "../../lib/authoring-artifacts";
import type { ModelMessage, UIMessage } from "ai";
import {createHash} from "node:crypto";
import { uploadLimit, uploadedFile, uploadUrl } from "../../lib/authoring-uploads";
import { userUploadStore, UserFilesError } from "./user-files";

export async function prepareChatAttachments(messages: UIMessage[], userSub: string, token: string,
  readReference?: (ref: ChatArtifactReference) => Promise<{artifact: Pick<WorkshopArtifact, "title" | "kind">} | null>) {
  let store: ReturnType<typeof userUploadStore> | undefined;
  const files = () => store ??= userUploadStore(userSub, token);
  const saved: UIMessage[] = [], model: UIMessage[] = [];
  const references = new Map<string, {artifact: Pick<WorkshopArtifact, "title" | "kind">} | null>();
  const reads = new Map<string, string>();
  let attachedImageReference: string | undefined;
  try {
    for (const message of messages) {
      const persisted: UIMessage["parts"] = [], resolved: UIMessage["parts"] = [];
      for (const part of message.parts) {
        if (message.role === "user" && part.type === "data-artifactReference") {
          const ref = part.data;
          if (!isArtifactReference(ref)) throw new UserFilesError(400, "Invalid chat reference.");
          const {messageId, toolCallId, artifactId} = ref;
          const locator = {messageId, toolCallId, artifactId};
          const key = JSON.stringify(locator);
          if (!references.has(key)) references.set(key, await readReference?.(ref) ?? null);
          const item = references.get(key)?.artifact;
          if (!item) {
            if (message === messages.at(-1)) throw new UserFilesError(404, "Referenced item unavailable.");
            resolved.push({type:"text", text:"[Previously referenced item unavailable]"});
            persisted.push(part);
            continue;
          }
          persisted.push({...part,data:{...locator,title:item.title,kind:item.kind}});
          resolved.push({type:"text",text:"Workshop reference selected by the user. Read its source with read_workshop_artifact: " + JSON.stringify(locator)});
          continue;
        }
        // Thoughts are shown to the person. The model writes new ones from the visible conversation.
        if (message.role === "assistant" && part.type === "reasoning") { persisted.push(part); continue; }
        if (message.role !== "user" || part.type !== "file") {
          persisted.push(part); resolved.push(part); continue;
        }
        const stored = uploadedFile(part.url);
        const legacy = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(part.url);
        if (!stored && !legacy) throw new UserFilesError(400, "Use an uploaded image as a reference.");
        if (stored && stored.owner !== userSub) {
          if (message === messages.at(-1)) throw new UserFilesError(404, "Attachment unavailable.");
          resolved.push({type: "text", text: "[Private attachment from another participant]"});
          persisted.push(part); continue;
        }

        if (stored && message !== messages.at(-1)) {
          // The initial turn saw the bytes. On replay use the owner's mount.
          persisted.push(part);
          const document = /\.(txt|md|csv|json)$/.test(stored.name);
          resolved.push({type:"text", text:`Attached ${document ? "document" : "file"} in the coding workspace: /workspace/uploads/${stored.name}`});
          if (!document) attachedImageReference = uploadUrl(userSub,stored.name);
          continue;
        }
        if (stored && /\.(txt|md|csv|json)$/.test(stored.name)) {
          const {mediaType} = await files().get(stored.name);
          persisted.push({...part, mediaType, url: uploadUrl(userSub, stored.name)});
          resolved.push({type: "text", text: `Attached document in the coding workspace: /workspace/uploads/${stored.name}`});
          continue;
        }
        let name: string | undefined = stored?.name;
        let dataUrl: string;
        let mediaType: string;
        if (legacy) {
          if (legacy[2].length > Math.ceil(uploadLimit / 3) * 4) throw new UserFilesError(413, "Choose an image under 8 MB.");
          mediaType = legacy[1]; dataUrl = part.url;
          // Already-saved inline history still works. Newly submitted files always persist by reference.
          const upload = await files().put(part.filename || "image", Buffer.from(legacy[2], "base64"));
          name = upload.name; mediaType = upload.mediaType;
        } else {
          const cached = reads.get(name!);
          if (cached) { dataUrl = cached; mediaType = dataUrl.slice(5, dataUrl.indexOf(";")); }
          else {
            const obj = await files().get(name!);
            mediaType = obj.mediaType;
            dataUrl = `data:${mediaType};base64,${obj.bytes.toString("base64")}`;
            reads.set(name!, dataUrl);
          }
        }
        persisted.push({...part, mediaType, url: name ? uploadUrl(userSub, name) : part.url});
        if (message === messages.at(-1)) resolved.push({...part, mediaType, url: dataUrl});
        if (name) resolved.push({type: "text", text: `Attached file in the coding workspace: /workspace/uploads/${name}`});
        attachedImageReference = dataUrl;
      }
      saved.push({...message, parts: persisted});
      model.push({...message, parts: resolved});
    }
    return {saved, model, attachedImageReference};
  } finally { store?.close(); }
}

// Cache only paths, scoped by owner. A restarted worker writes the same
// content-addressed filename. No signed URLs or image data in the cache.
const previewPaths = new Map<string, string>();

/** Only run on restored tool results. During an active tool call Mastra
 * receives real vision parts. On replay it would stringify them as JSON. */
export async function referenceHistoricalImages(messages: ModelMessage[], userSub: string, accessToken: string) {
  let store: ReturnType<typeof userUploadStore> | undefined;
  async function remember(data: string) {
    if (data.length > 12 * 1024 * 1024 || !data.startsWith("iVBORw0KGgo")) return "[Preview unavailable]";
    const bytes = Buffer.from(data, "base64");
    const key = userSub + ":" + createHash("sha256").update(bytes).digest("hex");
    let path = previewPaths.get(key);
    if (!path) {
      try {
        store ??= userUploadStore(userSub, accessToken);
        path = (await store.putArtifact("preview.png",bytes,"image/png")).workspacePath;
        if (previewPaths.size >= 2048) previewPaths.delete(previewPaths.keys().next().value!);
        previewPaths.set(key,path);
      } catch {
        return "[Preview storage unavailable. Reopen the source artifact if needed.]";
      }
    }
    return "Previous image (reopen with run_workspace_python inspectPng): " + path;
  }
  try {
    const result: ModelMessage[] = [];
    for (const msg of messages) {
      if (msg.role !== "tool") { result.push(msg); continue; }
      const content: typeof msg.content = [];
      for (const part of msg.content) {
        if (part.type !== "tool-result") { content.push(part); continue; }
        const output = part.output;
        if (output.type === "content") {
          const text: string[] = [];
          for (const item of output.value) {
            if (item.type === "text") text.push(item.text);
            else if (item.type === "file" && item.mediaType === "image/png" && item.data.type === "data") {
              const data = item.data.data;
              text.push(await remember(typeof data === "string" ? data : Buffer.from(new Uint8Array(data)).toString("base64")));
            }
          }
          content.push({...part,output:{type:"text",value:text.join("\n")}});
        } else if (output.type === "json" && output.value && typeof output.value === "object" &&
          "__workspaceMedia" in output.value && output.value.__workspaceMedia === true && output.value.mediaType === "image/png" &&
          typeof output.value.data === "string") {
          content.push({...part, output:{type:"text",value:String(output.value.text ?? "")+"\n"+await remember(output.value.data)}});
        } else content.push(part);
      }
      result.push({...msg,content});
    }
    return result;
  } finally { store?.close(); }
}
