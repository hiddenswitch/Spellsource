import {isArtifactReference, type ChatArtifactReference} from "../../lib/authoring-artifact-reference";
import type {WorkshopArtifact} from "../../lib/authoring-artifacts";
import type { UIMessage } from "ai";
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
          if (message === messages.at(-1)) {
            const upload = await files().put(part.filename || "image", Buffer.from(legacy[2], "base64"));
            name = upload.name; mediaType = upload.mediaType;
          }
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
        resolved.push({...part, mediaType, url: dataUrl});
        if (name) resolved.push({type: "text", text: `Attached file in the coding workspace: /workspace/uploads/${name}`});
        attachedImageReference = dataUrl;
      }
      saved.push({...message, parts: persisted});
      model.push({...message, parts: resolved});
    }
    return {saved, model, attachedImageReference};
  } finally { store?.close(); }
}
