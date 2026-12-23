import { contentAddressedArtHash } from "./assigned-card-art";
import type { ArtworkChange } from "./authoring-artwork-proposal";
import type { CardsMap, GenerationContextJson } from "./authoring-types";
import { uploadedFile, uploadUrl } from "./authoring-uploads";

export type ArtReview = {
  id: string;
  revision: string;
  proposal: string;
  expires: number;
  items: Array<{ cardKey: string; name: string; hash: string; url: string }>;
};

export function reviewItems(
  change: ArtworkChange,
  cards: CardsMap,
  badges: GenerationContextJson["badges"],
  owner: string
) {
  if (change.operation !== "assign" || !change.assignments.length || change.assignments.length > 100) return;
  const items: ArtReview["items"] = [];
  const seen = new Set<string>();
  for (const { cardKey, source } of change.assignments) {
    if (!Object.hasOwn(cards, cardKey) || !cards[cardKey]?.cardDesc || seen.has(cardKey)) return;
    seen.add(cardKey);
    const badge = Object.values(badges).find((b) => b.badge === source);
    const hash = contentAddressedArtHash(badge ? badge.sha256 : source);
    if (!hash) return;
    const file = badge && uploadedFile(badge.artUrl);
    if (file && (file.owner !== owner || file.name.slice(0, 64) !== hash)) return;
    if (badge && !file && contentAddressedArtHash(badge.artUrl) !== hash) return;
    const url = file ? uploadUrl(owner, file.name) : "/art/" + hash + ".png";
    items.push({ cardKey, name: cards[cardKey].cardDesc.name || cardKey, hash, url });
  }
  return items;
}
