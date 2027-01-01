import {contentAddressedArtHash} from "./assigned-card-art";
import {uploadedFile, uploadUrl} from "./authoring-uploads";
import { defaultPublicBaseUrl } from "./public-config";

export const artifactKinds = ["Artwork", "Card", "Class", "Deck", "Effect", "Match", "Palette", "Script", "Snapshot"] as const;
export type ArtifactKind = typeof artifactKinds[number];

export interface WorkshopSourceMessage {
  id?:string; projectId:string; threadId:string; authorSub?:string; role?:string; partsJson:unknown;
}
export interface WorkshopArtifact {
  messageId: string;
  id: string;
  kind: ArtifactKind | "Upload";
  title: string;
  projectId: string;
  threadId: string;
  toolCallId: string;
  thumbnail?: string;
  fileUrl?: string;
  cardKey?: string;
  filePath?: string;
  searchText?: string;
}

type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
}
function array(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function label(value: unknown): string { return typeof value === "string" ? value.trim().slice(0, 120) : ""; }
function humanizeCardKey(key: string): string {
  if (!key.includes("_")) return key;
  const stripped = key.replace(/^(?:spell|minion|hero_power|weapon|token|class|hero|permanent|location)_/i, "");
  const words = (stripped || key).split(/[_\s]+/).filter(Boolean);
  if (!words.length) return key;
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}
function thumbnail(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return;
  if (/^\/art\/[a-f0-9]{64}\.(?:png|webp)$/i.test(value) || value.startsWith("/api/authoring/uploads?")) return value;
  const aseMatch = value.match(/^\/art\/([a-f0-9]{64})\.(?:aseprite|ase)$/i);
  if (aseMatch) return `/art/${aseMatch[1]}.webp`;
}

export function messageUploads(message: WorkshopSourceMessage): WorkshopArtifact[] {
  if (message.role !== "user" || !message.authorSub) return [];
  return array(message.partsJson).flatMap((raw,index) => {
    const part = record(raw);
    if (part.type !== "file" || typeof part.url !== "string") return [];
    if (!part.url.startsWith("/api/authoring/uploads?")) {
      let origin: string;
      try { origin = new URL(part.url).origin; } catch { return []; }
      if (![defaultPublicBaseUrl, typeof window !== "undefined" ? location.origin : undefined].includes(origin)) return [];
    }
    const file = uploadedFile(part.url);
    if (!file || file.owner !== message.authorSub) return [];
    const url = uploadUrl(file.owner,file.name);
    return [{messageId:message.id || "", id:JSON.stringify([file.owner,"Upload",file.name]), kind:"Upload",
      projectId:message.projectId, threadId:message.threadId, toolCallId:"file-"+index,
      title:label(part.filename) || file.name.slice(65), fileUrl:url, ...(/\.(png|jpg|jpeg|gif|webp)$/i.test(file.name) ? {thumbnail:url} : {})}];
  });
}
export function messageArtifacts(message: WorkshopSourceMessage): WorkshopArtifact[] {
  if (message.role && message.role !== "assistant") return [];
  const results = new Map<string, WorkshopArtifact>();
  for (const raw of array(message.partsJson)) {
    const part = record(raw);
    if (part.type !== "tool-result" && part.type !== "dynamic-tool" && !String(part.type).startsWith("tool-")) continue;
    if (typeof part.toolCallId !== "string") continue;
    const toolCallId = part.toolCallId;
    const out = record(part.output ?? part.result);
    const data = {...out, ...record(out.structured)};
    if (data.status === "CONFLICT" || data.error) continue;
    const add = (
      kind: WorkshopArtifact["kind"],
      key: string,
      title: string,
      src?: unknown,
      cardKey?: string,
      filePath?: string,
      searchText?: string
    ) => {
      const id = JSON.stringify([message.projectId, kind, key]);
      if (!results.has(id))
        results.set(id, {
          id,
          kind,
          title,
          messageId: message.id || "",
          projectId: message.projectId,
          threadId: message.threadId,
          toolCallId,
          thumbnail: thumbnail(src),
          cardKey,
          ...(filePath ? { filePath } : {}),
          ...(searchText ? { searchText } : {}),
        });
    };
    if (data.kind === "data-savedArtwork" && typeof data.url === "string" && thumbnail(data.url)) {
      add("Artwork",data.url,label(data.filename) || "Saved artwork",data.url);
    }
    const sessionIds = [...array(part.workshopMatchSessionIds)];
    if (data.kind === "data-liveSession" && data.operation === "start_match") sessionIds.push(record(data.session).id);
    for (const id of sessionIds) {
      if (typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
        add("Match", id, "Match " + id.slice(0, 8));
      }
    }
    if (data.kind === "data-snapshotSaved") {
      const snapshot = record(data.snapshot);
      if (snapshot.id) add("Snapshot",String(snapshot.id),label(snapshot.label) || "Saved position");
    }
    if (data.kind === "data-compiledCardScript" && data.status === "COMPILED" && data.persisted === true && typeof data.cardKey === "string") {
      add("Script",String(data.revisionId || toolCallId)+"/"+data.cardKey, data.cardKey, undefined, data.cardKey);
    }
    for (const [index, rawItem] of array(data.items).entries()) {
      const item = record(rawItem);
      if (typeof item.artUrl !== "string") continue;
      add("Artwork", thumbnail(item.artUrl) || toolCallId + "/" + index, label(item.title) || label(item.cardKey) || label(item.prompt) || "Artwork", item.artUrl);
    }
    if (data.kind === "data-effectConcept" || data.kind === "data-comfyArt" || data.kind === "data-effectStudy") {
      for (const [index, src] of array(data.urls).entries()) if (typeof src === "string") add("Artwork", thumbnail(src) || toolCallId + "/" + index, label(data.prompt) || (data.kind === "data-comfyArt" ? "Concept art" : "Effect study"), src);
    }
    const isEffect =
      data.kind !== "data-vfxValidation" &&
      Boolean(
        data.particleHierarchySpec ||
          data.actorEventValidation ||
          data.kind === "data-vfxPreview" ||
          data.kind === "data-effectProposal"
      );
    if (isEffect) {
      const key = label(data.cardKey) || label(record(part.input).cardKey);
      const spec = record(data.particleHierarchySpec);
      const root = record(spec.root);
      const study = record(data.battlefieldStudy);
      const studySource = record(study.source);
      const patchCardDesc = key ? record(record(record(data.cardsMap)[key]).cardDesc) : {};
      const cardDesc = Object.keys(record(data.cardDesc)).length ? record(data.cardDesc) : patchCardDesc;
      const studyActorName = key
        ? array(study.players)
            .flatMap((player) => array(record(player).units))
            .map((unit) => record(unit))
            .find((unit) => unit.cardId === key)?.name
        : undefined;
      const specDesc = label(spec.description);
      const shortSpecTitle = specDesc && specDesc.length <= 64 && specDesc !== key ? specDesc : "";
      const effectTitle =
        label(cardDesc.name) ||
        label(studySource.name) ||
        label(studyActorName) ||
        (key ? humanizeCardKey(key) : "") ||
        shortSpecTitle ||
        "Particle effect";
      const hierarchyPath = label(data.hierarchyPath) || label(record(part.input).hierarchyPath);
      const emitterNames = array(root.children)
        .slice(0, 16)
        .map((node) => label(record(node).name))
        .filter(Boolean);
      const actorHooks = Object.keys(record(data.actorEventValidation)).slice(0, 12);
      const aliasTerms =
        key === "spell_asteroid_impact" || /\basteroid\b/i.test(effectTitle) ? "meteor" : "";
      const effectSearch = [
        key ? humanizeCardKey(key) : "",
        specDesc,
        label(spec.effectCategory ?? data.effectCategory),
        label(root.name),
        ...emitterNames,
        ...actorHooks,
        label(cardDesc.description) || label(studySource.description),
        aliasTerms,
      ]
        .filter(Boolean)
        .join(" ")
        .slice(0, 320);
      const preview = record(data.vfxPreview);
      add(
        "Effect",
        toolCallId,
        effectTitle,
        thumbnail(preview.animatedUrl) || preview.filmstripUrl,
        key || undefined,
        hierarchyPath || undefined,
        effectSearch || undefined
      );
    }
    for (const key of array(data.updatedCardKeys)) {
      if (typeof key !== "string") continue;
      const entry = record(record(data.cardsMap)[key]);
      if (!Object.keys(entry).length) continue;
      const art = record(record(entry.cardDesc).art);
      const named = record(art.cardSprite).named ?? record(art.sprite).named;
      const hash = contentAddressedArtHash(typeof named === "string" ? named : undefined)
        ?? contentAddressedArtHash(typeof entry.artHash === "string" ? entry.artHash : undefined);
      add(record(entry.cardDesc).type === "CLASS" ? "Class" : "Card", String(data.revisionId || toolCallId) + "/" + key, label(record(entry.cardDesc).name) || key, hash ? "/art/" + hash + ".png" : named, key);
    }
    if (data.kind === "data-constructedDeck" && data.deck && !String(record(part.input).operation || "").startsWith("list")) {
      const deck = record(data.deck);
      add("Deck", String(deck.id || toolCallId), label(deck.name ?? deck.title) || "Deck");
    }
    if (part.toolName === "author_palette" && (record(part.input ?? part.args).operation === "save" || String(out.summaryText || "").startsWith("Saved palette "))) {
      for (const obj of array(data.palettes)) {
        const name = label(record(obj).name);
        if (name) add("Palette", name, name);
      }
    }
    if (data.kind === "data-bespritedWidget" || data.kind === "data-bespritedMcp" || data.kind === "data-bespritedCapture") {
      const wsPath = label(data.workspacePath);
      const card = label(data.cardKey);
      const diffRec = record(data.strokeDiff);
      const firstMedia = record(array(out.media ?? data.media)[0]);
      const thumb =
        thumbnail(data.thumbnailUrl) ||
        thumbnail(data.artUrl) ||
        thumbnail(diffRec.afterUrl) ||
        thumbnail(diffRec.diffUrl) ||
        thumbnail(firstMedia.url) ||
        (typeof data.asset === "string" && /^[a-f0-9]{64}$/i.test(data.asset) ? "/art/" + data.asset + ".png" : undefined);
      if (wsPath || thumb) {
        add(
          "Artwork",
          wsPath || thumb || toolCallId,
          label(data.artifactTitle) || card || "Sprite",
          thumb,
          card && card !== "active" ? card : undefined,
          wsPath || undefined
        );
      }
    }
    for (const [i, m] of array(out.media ?? data.media).entries()) {
      const media = record(m);
      if (!["pixel_art", "aseprite_sheet"].includes(String(media.kind))) continue;
      const key = thumbnail(media.url) || toolCallId + "/" + i;
      add("Artwork", key, label(media.label) || "Artwork", media.url);
    }
  }
  return [...results.values()];
}
