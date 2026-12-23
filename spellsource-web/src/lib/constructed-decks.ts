export type CollectionDeck = {
  id: string;
  name: string;
  heroClass: string;
  format: string;
  userId?: string | null;
  isStandardDeck: boolean;
  inventory: {cardId?: string | null; count: number; entity?: {cardId?: string | null} | null}[];
  validationReport?: { valid: boolean; errors: string[] } | null;
};

// Older servers sent a zero proto default for an individual inventory row.
export function inventoryCardIds(deck?: CollectionDeck | null) {
  return deck?.inventory.flatMap(row => {
    const id = row.cardId || row.entity?.cardId;
    return id ? Array<string>(row.count || 1).fill(id) : [];
  }) ?? [];
}

// SQL stores one row per copy. Keep repeated IDs and leave unchanged rows alone.
export function deckChanges(before: string[], after: string[]) {
  const delta = new Map<string, number>();
  for (const id of before) delta.set(id, (delta.get(id) ?? 0) - 1);
  for (const id of after) delta.set(id, (delta.get(id) ?? 0) + 1);
  const pushCardIds: string[] = [], pullAllCardIds: string[] = [];
  for (const [id, count] of delta) {
    for (let i = 0; i < Math.abs(count); i++) (count > 0 ? pushCardIds : pullAllCardIds).push(id);
  }
  return {
    ...(pushCardIds.length ? {pushCardIds} : {}),
    ...(pullAllCardIds.length ? {pullAllCardIds} : {}),
  };
}

export function communityDeckInput(text: string, classes: Record<string, string>) {
  const lines = text.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const name = lines.find(line => /^(?:##+|#*\s*name:)\s*\S/i.test(line));
  const hero = lines.find(line => /^#*\s*class:/i.test(line))?.split(":").slice(1).join(":").trim();
  if (!name || !hero) throw Error("Include a deck name and class.");
  const id = Object.keys(classes).find(key => [key, classes[key]].some(value => value?.toLowerCase() === hero.toLowerCase()));
  const rows = lines.filter(line => !/^(?:#|name:|class:|format:|hero:)/i.test(line));
  if (!rows.length || rows.some(row => !/^\d+x\s*\S/i.test(row))) throw Error("Use a count and card name on each line, like 2x Alley Lookout.");
  return lines.map(line => {
    if (/^#*\s*class:/i.test(line)) return "Class: " + (id ?? hero);
    return line.replace(/^(\d+)X/, "$1x");
  }).join("\n");
}
