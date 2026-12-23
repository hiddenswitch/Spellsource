import type {AuthoringCardDesc, CardsMap} from "./authoring-types";

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Older patches sometimes stored a CardDesc directly alongside wrapped card entries.
// Preserve all other revision data on the server. Only the view skips unknown rows.
export function revisionCards(input: unknown, viewOnly = false): CardsMap {
  if (typeof input === "string") {
    try { input = JSON.parse(input); } catch { return {}; }
  }
  if (!record(input)) return {};
  const entries = Object.entries(input).flatMap(([cardKey, row]) => {
    if (record(row) && record(row.cardDesc)) return [[cardKey, row]];
    if (record(row) && typeof row.type === "string" && !("cardDesc" in row)) {
      return [[cardKey, {cardKey, cardDesc: row as AuthoringCardDesc}]];
    }
    return viewOnly ? [] : [[cardKey, row]];
  });
  return Object.fromEntries(entries) as CardsMap;
}
