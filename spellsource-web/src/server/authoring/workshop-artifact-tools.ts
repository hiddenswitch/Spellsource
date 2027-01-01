import {contentAddressedArtHash} from "../../lib/assigned-card-art";
import { createHash } from "node:crypto";
import { readWorkshopMatchSpans } from "./workshop-match-trace";
import { z } from "zod";
import { messageArtifacts, messageUploads, type WorkshopArtifact } from "../../lib/authoring-artifacts";
import { uploadedFile, uploadUrl } from "../../lib/authoring-uploads";
import type { AuthoringGraphQLDataClient } from "./graphql-data-client";

type Client = Pick<AuthoringGraphQLDataClient, "executeGraphQL">;
type Row = { id: string; projectId: string; threadId: string; authorSub: string; role: string; partsJson: unknown };
type Dict = Record<string, unknown>;
const fields = "id projectId threadId authorSub role partsJson";
const rowQuery = `query ReadWorkshopArtifact($condition: AuthoringChatMessageCondition!) {
  allAuthoringChatMessages(first: 1, condition: $condition) { nodes { ${fields} } }
}`;
const searchQuery = `query SearchWorkshopArtifacts($condition: AuthoringChatMessageCondition!, $after: Cursor) {
  allAuthoringChatMessages(first: 16, condition: $condition, after: $after, orderBy: [CREATED_AT_DESC, ID_DESC]) {
    edges { cursor node { ${fields} } } pageInfo { hasNextPage }
  }
}`;

export const searchWorkshopArtifactsInputSchema = z.object({
  query: z.string().trim().max(200).optional(),
  kind: z.enum(["Artwork", "Card", "Class", "Deck", "Effect", "Palette", "Script", "Snapshot", "Upload", "Match"]).optional(),
  scope: z.enum(["project", "all_my_projects"]).default("project"),
  after: z.string().max(4096).optional(),
  limit: z.number().int().min(1).max(24).default(8),
});
export const readWorkshopArtifactInputSchema = z.object({
  messageId: z.string().uuid(),
  toolCallId: z.string().min(1).max(256),
  artifactId: z.string().min(1).max(4096),
  materialize: z.boolean().optional().describe("Write the selected generated image, match trace, snapshot, or document into the owner’s mounted /workspace/artifacts directory."),
  includeImage: z.boolean().optional().describe("Inspect the original pixels of a protected upload or private artwork in the model response."),
});
export const searchArtifactDescription = "Find your own prior Workshop cards, decks, classes, effects, scripts, snapshots, palettes, artwork or uploads. Search starts in this project; use all_my_projects when asked about another project. Continue with after; read a match with its pinned messageId, toolCallId and artifactId.";
export const readArtifactDescription = "Read one pinned artifact or original user attachment from its saved message. Supply the three identifiers from search or a composer reference. Returns only the selected artifact's fields and owner-scoped file reference.";

const dict = (v: unknown): Dict => v && typeof v === "object" && !Array.isArray(v) ? v as Dict : {};
const array = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
function primitives(obj: Dict, keys: string[], max = 240) {
  const result: Dict = {};
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string") result[key] = value.slice(0, max);
    if (typeof value === "boolean" || typeof value === "number" && Number.isFinite(value)) result[key] = value;
  }
  return result;
}
function strings(value: unknown, limit: number) {
  return array(value).filter((item): item is string => typeof item === "string").slice(0, limit).map(item => item.slice(0, 180));
}
function ownItems(row: Row, owner: string) {
  if (row.authorSub !== owner || !row.id || !["assistant", "user"].includes(row.role)) return [];
  const items = row.role === "user" ? messageUploads(row) : messageArtifacts(row);
  return items.filter(item => {
    const url = item.kind === "Upload" ? item.fileUrl : item.thumbnail;
    if (!url) return item.kind !== "Upload";
    if (/^\/art\/[a-f0-9]{64}\.(?:png|webp)$/i.test(url)) return item.kind !== "Upload";
    const stored = uploadedFile(url);
    if (!stored || stored.owner !== owner || url !== uploadUrl(stored.owner, stored.name)) return false;
    return true; // messageUploads has already checked the original file URL and actor.
  });
}
function metadata(item: WorkshopArtifact, messageId: string) {
  return { artifactId: item.id, messageId, toolCallId: item.toolCallId, projectId: item.projectId,
    threadId: item.threadId, kind: item.kind, title: item.title,
    ...(item.cardKey ? { cardKey: item.cardKey } : {}),
    ...(item.filePath ? { filePath: item.filePath } : {}) };
}

const cursorSchema = z.object({ after: z.string().max(2500).nullable(), skip: z.number().int().min(0).max(100000) });
function nextCursor(after: string | null, skip: number) {
  return Buffer.from(JSON.stringify({ after, skip })).toString("base64url");
}
export async function searchWorkshopArtifacts(client: Client, owner: string, projectId: string,
  raw: z.input<typeof searchWorkshopArtifactsInputSchema>) {
  const input = searchWorkshopArtifactsInputSchema.parse(raw);
  const condition = input.scope === "project" ? { authorSub: owner, projectId } : { authorSub: owner };
  let cursor: z.infer<typeof cursorSchema> = { after: null, skip: 0 };
  if (input.after) {
    try { cursor = cursorSchema.parse(JSON.parse(Buffer.from(input.after, "base64url").toString())); }
    catch { throw new Error("Invalid artifact search cursor."); }
  }
  const query = input.query?.toLowerCase() ?? "";
  const hits: ReturnType<typeof metadata>[] = [];
  for (let page = 0; page < 4; page++) {
    const { allAuthoringChatMessages: result } = await client.executeGraphQL<{
      allAuthoringChatMessages: { edges: {cursor: string; node: Row}[]; pageInfo: {hasNextPage: boolean} }
    }>(searchQuery, { condition, after: cursor.after });
    for (const { cursor: end, node } of result.edges) {
      const items = input.scope === "project" && node.projectId !== projectId ? [] : ownItems(node, owner);
      for (let i = cursor.skip; i < items.length; i++) {
        const item = items[i];
        if (input.kind && item.kind !== input.kind || ![item.title, item.kind, item.cardKey ?? "", item.filePath ?? "", item.searchText ?? ""]
          .some(value => value.toLowerCase().includes(query))) continue;
        if (hits.length === input.limit) return { items: hits, after: nextCursor(cursor.after, i) };
        hits.push(metadata(item, node.id));
      }
      cursor = { after: end, skip: 0 };
    }
    if (!result.pageInfo.hasNextPage || !result.edges.length) return { items: hits, after: null };
    if (hits.length === input.limit) break;
  }
  return { items: hits, after: nextCursor(cursor.after, cursor.skip) };
}

function contentHash(entry:Dict, card:Dict) {
  const value = dict(dict(card.art).sprite).named ?? entry.artHash;
  return typeof value === "string" ? contentAddressedArtHash(value) : undefined;
}
function selectedDetail(item: WorkshopArtifact, row: Row, preview: boolean): Dict {
  if (item.kind === "Upload") {
    const index = /^file-(\d+)$/.exec(item.toolCallId);
    const part = dict(index ? array(row.partsJson)[Number(index[1])] : undefined);
    const file = item.fileUrl && uploadedFile(item.fileUrl);
    if (row.role !== "user" || part.type !== "file" || !file || file.owner !== row.authorSub) return {};
    return { ...primitives(part, ["filename", "mediaType"]), url: uploadUrl(file.owner, file.name),
      workspacePath: "/workspace/uploads/" + file.name };
  }
  const part = dict(array(row.partsJson).find(candidate => dict(candidate).toolCallId === item.toolCallId && (dict(candidate).output || dict(candidate).result || dict(candidate).workshopMatchSessionIds)));
  const out = dict(part.output ?? part.result);
  const data = { ...out, ...dict(out.structured) };
  if (item.kind === "Artwork") {
    if (preview && !item.thumbnail) {
      const key = JSON.parse(item.id)[2];
      const media = dict(array(out.media ?? data.media).find((_,i)=>key === item.toolCallId + "/" + i));
      if (["pixel_art","aseprite_sheet"].includes(String(media.kind)) && typeof media.base64Data === "string"
          && media.base64Data.length <= 4000000 && /^iVBORw0KGgo[A-Za-z0-9+/=]+$/.test(media.base64Data))
        return {url:"data:image/png;base64," + media.base64Data};
    }
    const image = dict(array(data.items).find(entry => item.thumbnail && dict(entry).artUrl === item.thumbnail));
    return { ...primitives(image, ["sha256", "badge", "width", "height", "seed", "prompt"], 1000),
      ...(item.thumbnail ? { url: item.thumbnail } : {}) };
  }
  if (item.kind === "Palette") {
    const palette = dict(array(data.palettes).find(entry => dict(entry).name === item.title));
    return { ...primitives(palette, ["name", "preferred"]), colors: strings(palette.colors, 256).filter(s => /^#[a-f\d]{6}$/i.test(s)) };
  }
  if (item.kind === "Deck") {
    const deck = dict(data.deck);
    return { ...primitives(deck, ["id", "name", "heroClass", "format"]), cardIds: strings(deck.cardIds, 120) };
  }
  const entry = dict(dict(data.cardsMap)[item.cardKey ?? ""]);
  if (item.kind === "Card" || item.kind === "Class") {
    const card = dict(entry.cardDesc);
    const effect = primitives(dict(card.spell), ["class", "value", "target", "targetSelection", "card", "attribute"]);
    return { ...primitives(card, ["id", "name", "type", "heroClass", "rarity", "collectible", "description",
      "baseManaCost", "baseAttack", "baseHp", "damage", "durability", "race", "targetSelection", "hero", "heroPower"], 1600),
      ...(Object.keys(effect).length ? { spell: effect } : {}), ...primitives(data, ["revisionId"]),
      ...(preview && contentHash(entry, card) ? {artHash:contentHash(entry,card)} : {}) };
  }
  if (item.kind === "Script") {
    const script = dict(data.scriptModule ?? entry.scriptModule);
    return { ...primitives(script, ["moduleId", "language", "artifactKind", "sha256"]),
      ...primitives(script, ["source"], 10000), exportedEntryPoints: strings(script.exportedEntryPoints, 24) };
  }
  if (item.kind === "Match") {
    const sessionId = JSON.parse(item.id)[2];
    const fromSnapshotId = dict(part.workshopMatchPositions)[sessionId];
    return {sessionId, ...(typeof fromSnapshotId === "string" ? {fromSnapshotId} : {}),
      ...(dict(data.matchSetup).kind === "constructed" ? {matchKind:"constructed"} : {})};
  }
  if (item.kind === "Snapshot") {
    const snapshot = dict(data.snapshot);
    return primitives(snapshot, ["id", "label", "pinnedRevisionId", "sourceSessionId", "contentVersion", "turnNumber", "createdAt"]);
  }
  if (item.kind === "Effect") {
    const spec = dict(data.particleHierarchySpec);
    const root = dict(spec.root);
    const study = dict(data.battlefieldStudy);
    const studySource = dict(study.source);
    const actorHooks = Object.keys(dict(data.actorEventValidation)).slice(0, 16);
    const emitters = array(root.children).slice(0, 32).map(node => primitives(dict(node), ["name", "role", "anchor"]));
    const hierarchyPath = primitives(data, ["hierarchyPath"]).hierarchyPath ?? primitives(dict(part.input), ["hierarchyPath"]).hierarchyPath;
    return {
      ...primitives(spec, ["version", "effectCategory", "description", "stepperFps"]),
      ...primitives(data, ["effectCategory", "revisionId", "cardKey"]),
      ...(studySource.name && !spec.description ? { description: String(studySource.name).slice(0, 240) } : {}),
      ...(hierarchyPath ? { hierarchyPath } : {}),
      ...(primitives(root, ["name"]).name ? { rootName: primitives(root, ["name"]).name } : {}),
      ...(actorHooks.length ? { actorEvents: actorHooks } : {}),
      ...(emitters.length ? { emitters } : {}),
    };
  }
  return {};
}

export async function readWorkshopArtifact(client: Client, owner: string, raw: z.input<typeof readWorkshopArtifactInputSchema>, preview = false) {
  const input = readWorkshopArtifactInputSchema.parse(raw);
  const condition = preview ? { id: input.messageId } : { id: input.messageId, authorSub: owner };
  const { allAuthoringChatMessages } = await client.executeGraphQL<{ allAuthoringChatMessages: { nodes: Row[] } }>(
    rowQuery, { condition });
  const row = allAuthoringChatMessages.nodes[0];
  if (!row || row.id !== input.messageId) return null;
  const effectiveAuthor = preview && row.role === "assistant" ? row.authorSub : owner;
  const selected = ownItems(row, effectiveAuthor).find(item => item.id === input.artifactId && item.toolCallId === input.toolCallId);
  if (!selected) return null;
  if (selected.kind === "Upload" && row.authorSub !== owner) return null;
  const detail = selectedDetail(selected, row, preview);
  if (selected.kind === "Upload" && !detail.workspacePath) return null;
  if (selected.kind === "Match") {
    if (detail.matchKind === "constructed") {
      const {workshopConstructedMatchById: archive} = await client.executeGraphQL<{
        workshopConstructedMatchById?: {projectId:string; messageId:string; ownerSub:string; toolCall:string} | null;
      }>("query ArtifactQueueMatchAccess($id:UUID!){workshopConstructedMatchById(id:$id){projectId messageId ownerSub toolCall}}",
        {id: detail.sessionId});
      if (archive?.projectId !== row.projectId || archive.ownerSub !== owner
          || archive.messageId !== row.id || archive.toolCall !== selected.toolCallId) return null;
    } else if (!await authorizedSession(client, owner, row.projectId, detail.sessionId)) {
      return null;
    }
  }
  return { artifact: metadata(selected, row.id), detail };
}

type Pinned = NonNullable<Awaited<ReturnType<typeof readWorkshopArtifact>>>;

async function authorizedSession(client: Client, owner: string, projectId: string, sessionId: unknown) {
  if (typeof sessionId !== "string" || !z.string().uuid().safeParse(sessionId).success) return null;
  const response = await client.executeGraphQL<{allAuthoringLiveSessions:{nodes:{id:string;projectId:string;ownerSub:string}[]}}>(
    "query ArtifactMatchAccess($condition:AuthoringLiveSessionCondition!){ allAuthoringLiveSessions(first:1,condition:$condition){nodes{id projectId ownerSub}}}",
    {condition:{id:sessionId,projectId,ownerSub:owner}});
  const session = response.allAuthoringLiveSessions.nodes[0];
  return session?.id === sessionId && session.ownerSub === owner && session.projectId === projectId ? session : null;
}

export async function materializeWorkshopArtifact(client: Client, owner: string, accessToken: string, pinned: Pinned) {
  const {artifact,detail} = pinned;
  if (artifact.kind === "Upload") return detail;
  const {userUploadStore} = await import("./user-files");
  const files = userUploadStore(owner,accessToken);
  try {
    if (artifact.kind === "Artwork") {
      const url = detail.url;
      if (typeof url !== "string") throw new Error("The saved image has no downloadable reference.");
      const ref = uploadedFile(url);
      let image: Buffer, mediaType: string;
      if (ref?.owner === owner && url === uploadUrl(owner,ref.name)) {
        const file = await files.get(ref.name);
        image = file.bytes; mediaType = file.mediaType;
      } else {
        const hash = /^\/art\/([a-f0-9]{64})\.png$/i.exec(url)?.[1]?.toLowerCase();
        if (!hash) throw new Error("Artwork unavailable.");
        const {getS3Object} = await import("../../lib/s3-storage");
        const object = await getS3Object({key:"sha256/"+hash+".png"});
        if (createHash("sha256").update(object.body).digest("hex") !== hash) throw new Error("Artwork checksum mismatch.");
        image = object.body; mediaType = object.contentType;
      }
      const extension = ({"image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/gif":"gif"} as Record<string,string>)[mediaType];
      if (!extension) throw new Error("Unsupported artwork format.");
      return {...await files.putArtifact("artwork."+extension,image,mediaType),mediaType,bytes:image.length};
    }

    let json = JSON.stringify(detail, null, 2);
    if (artifact.kind === "Match" || artifact.kind === "Snapshot") {
      const projectId = artifact.projectId;
      const constructed = artifact.kind === "Match" && detail.matchKind === "constructed";
      const session = constructed ? null : await authorizedSession(client,owner,projectId,detail.sessionId ?? detail.sourceSessionId);
      if (artifact.kind === "Match" && !session && !constructed) throw new Error("Match unavailable.");
      const {workshopReplayText} = constructed ? await client.executeGraphQL<{workshopReplayText:string|null}>(
        "query ConstructedReplay($project:UUID!,$archive:UUID!){workshopReplayText:workshopConstructedReplay(matchProject:$project,archive:$archive)}",
        {project:projectId,archive:detail.sessionId}) : await client.executeGraphQL<{workshopReplayText:string|null}>(
        "query ArtifactReplay($project:UUID!,$session:UUID,$snapshot:UUID){workshopReplayText(matchProject:$project,matchSession:$session,savedSnapshot:$snapshot)}",
        {project:projectId,session:session?.id ?? null,snapshot:artifact.kind === "Snapshot" ? detail.id : null});
      if (!workshopReplayText) throw new Error("A saved replay is unavailable for this match.");
      const traceSession = constructed ? String(detail.sessionId) : session?.id;
      const spans = traceSession ? await readWorkshopMatchSpans(traceSession,accessToken) : [];
      // PostgreSQL returns an authorized JSON object as text; re-serializing it would round a 64-bit replay seed.
      json = '{"artifact":'+JSON.stringify(detail)+',"replay":'+workshopReplayText+
        ',"telemetry":'+JSON.stringify({service:"spellsource-workshop",spans})+'}';
    }
    const body = Buffer.from(json+"\n");
    const saved = await files.putArtifact(artifact.kind.toLowerCase()+".json",body,"application/json");
    return {...saved,mediaType:"application/json",bytes:body.length};
  } finally { files.close(); }
}
