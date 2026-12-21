export function humanizeArtifactTitle(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^\/workspace\/artifacts\//i, "")
    .replace(/\.(aseprite|ase|png|webp|json)$/i, "")
    .replace(/^(minion|spell|weapon|hero_power|hero|token|card|class)_/i, "")
    .replace(/[_-]+/g, " ")
    .trim();
  if (!cleaned) return "Artwork";
  return cleaned.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}
