import elasticlunr from "elasticlunr";
import {gzipSync, gunzipSync, strFromU8, strToU8} from "fflate";
import {messageArtifacts, messageUploads, type WorkshopArtifact, type WorkshopSourceMessage} from "./authoring-artifacts";

// Split identifiers and workspace paths across underscores, slashes, dots, hyphens, and whitespace
// so keys like `spell_meteor_shower` and `/workspace/artifacts/vfx/meteor-study/effect.json` match `"meteor"`.
elasticlunr.tokenizer.setSeperator(/[\s\-_/.]+/);

export interface SearchEntry {
  id: string;
  title: string;
  text: string;
  threadId?: string;
  artifact?: WorkshopArtifact;
}

// The serialized index is the only payload. Never include tool arguments,
// connections, unfiltered media or raw message parts in the document store.
export function searchEntries(row: WorkshopSourceMessage): SearchEntry[] {
  if (!row.id || !["assistant", "user"].includes(row.role ?? "")) return [];
  const artifacts = row.role === "user" ? messageUploads(row) : messageArtifacts(row);
  const entries: SearchEntry[] = artifacts.map(({ searchText, ...artifact }) => ({
    id: "file/" + row.id + "/" + artifact.id,
    title: artifact.title,
    text: [artifact.kind, artifact.cardKey, artifact.filePath, searchText].filter(Boolean).join(" "),
    artifact,
  }));
  const text = (Array.isArray(row.partsJson) ? row.partsJson : [])
    .filter(p => p?.type === "text" && typeof p.text === "string").map(p => p.text).join(" ");
  if (text) entries.push({id: "chat/" + row.id, title: "", text, threadId: row.threadId});
  return entries;
}

export function buildIndex(entries: SearchEntry[]) {
  const index = elasticlunr<SearchEntry>(idx => {
    idx.setRef("id");
    idx.addField("title");
    idx.addField("text");
    // Retain words such as "one" and "the" in card names.
    idx.pipeline.remove(elasticlunr.stopWordFilter);
  });
  for (const entry of entries) index.updateDoc(entry);
  return index;
}

export function encodeIndex(entries: SearchEntry[]) {
  return gzipSync(strToU8(JSON.stringify(buildIndex(entries).toJSON())), {level: 4});
}

export function decodeIndex(bytes: Uint8Array) {
  return elasticlunr.Index.load<SearchEntry>(JSON.parse(strFromU8(gunzipSync(bytes))));
}

export function findEntries(index: ReturnType<typeof buildIndex>, text: string) {
  return index.search(text.trim(), {bool:"AND", expand:true, fields:{title:{boost:3}, text:{boost:1}}})
    .map(hit => index.documentStore.getDoc(hit.ref));
}

export const searchOperation = "query WorkshopSearch($after: String) { workshopSearch(after: $after) { gzipBase64 after } }";
