import { createHash } from "node:crypto";
import type { CardsMap, Rfc6902PatchOp } from "../../../lib/authoring-types";
import { escapeJsonPointerSegment } from "./rfc6902-patch";

// Match Java UUID.nameUUIDFromBytes in AuthoringClassIds, including the variant and version bits.
export function authoringClassId(projectId: string, cardKey: string): string {
  const bytes = createHash("md5").update(projectId.toLowerCase() + "/" + cardKey).digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x30;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex").toUpperCase();
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

const classFields = new Set(["heroClass", "heroClasses", "playerHeroClass", "bossHeroClass"]);
const reserved = new Set(["ANY", "SELF", "OPPONENT", "INHERIT"]);

// Work on the pending revision only. Record each changed reference so RFC 6902 commits
// include existing cards outside the current upsert, without replacing unrelated fields.
export function assignClassIds(projectId: string, cards: CardsMap, encounter: unknown, patches: Rfc6902PatchOp[]) {
  const aliases = new Map<string, string>();
  for (const [key, { cardDesc }] of Object.entries(cards)) {
    if (cardDesc.type !== "CLASS") continue;
    const alias = cardDesc.heroClass?.toUpperCase();
    if (!alias || reserved.has(alias) || aliases.has(alias)) {
      throw new Error("Give each CLASS its own heroClass reference, such as its class card key.");
    }
    aliases.set(alias, authoringClassId(projectId, key));
  }
  if (!aliases.size) return;

  function visit(node: unknown, path: string, field?: string) {
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      const child = path + "/" + escapeJsonPointerSegment(key);
      const name = Array.isArray(node) ? field : key;
      if (typeof value === "string" && name && classFields.has(name)) {
        const id = aliases.get(value.toUpperCase());
        if (id && id !== value) {
          (node as Record<string, unknown>)[key] = id;
          patches.push({ op: "replace", path: child, value: id });
        }
      } else if (typeof value === "object") {
        visit(value, child, name);
      }
    }
  }
  for (const [key, entry] of Object.entries(cards)) {
    visit(entry.cardDesc, "/cards_map/" + escapeJsonPointerSegment(key) + "/cardDesc");
  }
  visit(encounter, "/encounter_spec");
}
