import { SpanKind } from "@opentelemetry/api";
import sharp from "sharp";
import { z } from "zod";
import { runWithChildSpan } from "../telemetry/tracing";
import { storePrivateArt } from "./art-proposals";
import rawCorpus from "./spellsource-reference-corpus.json";

export interface SpellsourceCorpusSprite {
  sha256: string;
  title: string;
  category: string;
  faction: string;
  artist: string;
  projection: string;
  width: number;
  height: number;
  frames: number;
  summary: string;
}

export type GroundedReferenceSource = "spellsource" | "wikimedia" | "openverse";

export interface GroundedReferenceItem {
  id: string;
  title: string;
  source: GroundedReferenceSource;
  role: "prop" | "style";
  isPixelSprite: boolean;
  sha256: string;
  artUrl: string;
  width: number;
  height: number;
  summary?: string;
  license?: string;
  attribution?: string;
  score: number;
}

export interface GroundedReferenceWithBytes extends GroundedReferenceItem {
  bytes: Buffer;
}

export const searchReferenceArtInputSchema = z.object({
  query: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .describe(
      "Concrete visual subject, creature, prop, garment, or architecture to retrieve reference art for (e.g. 'fiddler crab', 'brass owl lantern', 'armored beetle knight')."
    ),
  source: z
    .enum(["auto", "both", "web", "spellsource"])
    .default("auto")
    .describe(
      "Where to search: 'auto'/'both' retrieves real-world visual grounding (Wikimedia/Openverse) plus canonical Spellsource pixel-art sprites; 'web' searches real-world references only; 'spellsource' searches the 693-sprite Spellsource corpus only."
    ),
  view: z
    .enum(["front-facing", "2:1 dimetric"])
    .optional()
    .describe("Optional target projection to boost matching orthogonal vs 2:1 dimetric Spellsource sprites."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(6)
    .default(3)
    .describe("Maximum number of grounded reference images to return (1-6)."),
  includeImages: z
    .boolean()
    .default(true)
    .describe("Attach the retrieved reference images directly to the tool output for vision inspection."),
});

export const searchReferenceArtDescription =
  "Search and retrieve visual reference art (grounding) from real-world open-licensed photography/illustrations (Wikimedia Commons & Openverse) and the canonical 693-sprite Spellsource pixel-art corpus. Stores retrieved web references privately in the designer's workspace so their returned artUrl or sha256 can be passed directly as reference images to generate_card_art_variations or run_comfy_workflow, and attaches PNGs for vision inspection.";

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "art",
  "as",
  "at",
  "background",
  "block",
  "blocks",
  "by",
  "card",
  "cel",
  "crisp",
  "dark",
  "deep",
  "drawn",
  "edges",
  "empty",
  "flat",
  "for",
  "frame",
  "from",
  "grid",
  "hard",
  "hex",
  "image",
  "in",
  "indigo",
  "into",
  "is",
  "isolated",
  "it",
  "its",
  "left",
  "light",
  "lit",
  "matte",
  "no",
  "of",
  "on",
  "one",
  "outline",
  "outlined",
  "pixel",
  "pixels",
  "px",
  "ramps",
  "scale",
  "shaded",
  "shading",
  "silhouette",
  "small",
  "solid",
  "space",
  "spellsource",
  "sprite",
  "square",
  "standing",
  "step",
  "style",
  "subject",
  "the",
  "three",
  "to",
  "top",
  "transparent",
  "view",
  "with",
  "zero",
]);

const ALLOWED_WEB_HOSTS = new Set([
  "commons.wikimedia.org",
  "upload.wikimedia.org",
  "api.openverse.org",
]);

const MAX_REMOTE_IMAGE_BYTES = 8 * 1024 * 1024;
const REMOTE_FETCH_TIMEOUT_MS = 8_000;
const USER_AGENT = "SpellsourceWorkshopReferenceGrounding/1.0 (https://spellsource.com)";

const corpus: readonly SpellsourceCorpusSprite[] = rawCorpus as SpellsourceCorpusSprite[];

interface IndexedCorpusEntry {
  sprite: SpellsourceCorpusSprite;
  titleTokens: Set<string>;
  allTokens: Map<string, number>;
  haystackLower: string;
}

let cachedIndex: {
  entries: IndexedCorpusEntry[];
  idf: Map<string, number>;
} | null = null;

export function tokenizeVisualQuery(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/#[0-9a-f]{6,8}\b/g, " ")
    .replace(/\b\d+x\d+(?:-pixel)?\b/g, " ")
    .replace(/\b\d+x\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ");
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of cleaned.split(/\s+/)) {
    if (raw.length < 2 || STOP_WORDS.has(raw) || /^\d+$/.test(raw)) continue;
    const stem = raw.length > 4 && raw.endsWith("s") && !raw.endsWith("ss") ? raw.slice(0, -1) : raw;
    if (!STOP_WORDS.has(stem) && !seen.has(stem)) {
      seen.add(stem);
      out.push(stem);
    }
  }
  return out;
}

export function extractGroundingSubjectQuery(brief: string): string {
  const tokens = tokenizeVisualQuery(brief);
  return tokens.slice(0, 6).join(" ") || brief.trim().slice(0, 80);
}

function getCorpusIndex() {
  if (cachedIndex) return cachedIndex;
  const df = new Map<string, number>();
  const entries: IndexedCorpusEntry[] = corpus.map((sprite) => {
    const titleTokens = new Set(tokenizeVisualQuery(`${sprite.title} ${sprite.category} ${sprite.faction}`));
    const bodyTokens = tokenizeVisualQuery(`${sprite.title} ${sprite.category} ${sprite.faction} ${sprite.summary}`);
    const freq = new Map<string, number>();
    for (const t of bodyTokens) {
      freq.set(t, (freq.get(t) ?? 0) + 1);
    }
    for (const t of titleTokens) {
      freq.set(t, (freq.get(t) ?? 0) + 2);
    }
    for (const t of freq.keys()) {
      df.set(t, (df.get(t) ?? 0) + 1);
    }
    return {
      sprite,
      titleTokens,
      allTokens: freq,
      haystackLower: `${sprite.title} ${sprite.category} ${sprite.summary}`.toLowerCase(),
    };
  });

  const n = Math.max(1, entries.length);
  const idf = new Map<string, number>();
  for (const [token, count] of df) {
    idf.set(token, Math.log(1 + (n - count + 0.5) / (count + 0.5)));
  }
  cachedIndex = { entries, idf };
  return cachedIndex;
}

export function searchSpellsourceCorpusMetadata(
  query: string,
  options?: {
    view?: "front-facing" | "2:1 dimetric";
    limit?: number;
    preferSingleFrame?: boolean;
  }
): Array<{ sprite: SpellsourceCorpusSprite; score: number }> {
  const { entries, idf } = getCorpusIndex();
  const qTokens = tokenizeVisualQuery(query);
  const phrase = qTokens.slice(0, 3).join(" ");
  const targetProj = options?.view === "2:1 dimetric" ? "iso_2to1" : options?.view === "front-facing" ? "orthogonal" : undefined;
  const preferSingle = options?.preferSingleFrame ?? !/\b(anim|sheet|frames|walk|attack|loop)\b/i.test(query);

  const scored: Array<{ sprite: SpellsourceCorpusSprite; score: number }> = [];
  for (const entry of entries) {
    let score = 0;
    for (const token of qTokens) {
      const tf = entry.allTokens.get(token) ?? 0;
      if (tf > 0) {
        const w = idf.get(token) ?? 1;
        score += w * (1 + Math.log(1 + tf));
        if (entry.titleTokens.has(token)) score += w * 1.4;
      } else {
        for (const cand of entry.allTokens.keys()) {
          if (cand.length >= 4 && token.length >= 4 && (cand.startsWith(token) || token.startsWith(cand))) {
            score += (idf.get(cand) ?? 1) * 0.55;
            break;
          }
        }
      }
    }
    if (score <= 0) continue;
    if (phrase.length >= 4 && entry.haystackLower.includes(phrase)) {
      score += 2.5;
    }
    if (targetProj && entry.sprite.projection === targetProj) {
      score *= 1.2;
    }
    if (preferSingle && entry.sprite.frames === 1) {
      score *= 1.15;
    }
    if (["minion", "champion", "commission", "champion_unit"].includes(entry.sprite.category)) {
      score *= 1.1;
    }
    scored.push({ sprite: entry.sprite, score: Number(score.toFixed(4)) });
  }

  scored.sort((a, b) => b.score - a.score || a.sprite.title.localeCompare(b.sprite.title));
  return scored.slice(0, Math.max(1, Math.min(12, options?.limit ?? 4)));
}

function assertAllowlistedHttpsUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) {
    throw new Error(`Disallowed reference URL protocol or authority: ${parsed.origin}`);
  }
  if (!ALLOWED_WEB_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Disallowed reference host: ${parsed.hostname}`);
  }
  return parsed;
}

async function fetchAllowlistedBytes(
  rawUrl: string,
  fetchImpl: typeof fetch = fetch,
  maxRedirects = 3
): Promise<Buffer> {
  let current = assertAllowlistedHttpsUrl(rawUrl);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const response = await fetchImpl(current.href, {
      method: "GET",
      redirect: "manual",
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "image/png,image/jpeg,image/webp,application/json;q=0.9,*/*;q=0.1",
      },
      signal: AbortSignal.timeout(REMOTE_FETCH_TIMEOUT_MS),
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const loc = response.headers.get("location");
      await response.body?.cancel();
      if (!loc || hop === maxRedirects) {
        throw new Error("Reference redirect limit exceeded");
      }
      current = assertAllowlistedHttpsUrl(new URL(loc, current).href);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Reference HTTP ${response.status}`);
    }
    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (contentLength > MAX_REMOTE_IMAGE_BYTES) {
      await response.body?.cancel();
      throw new Error("Reference image exceeds maximum size");
    }
    const arrayBuf = await response.arrayBuffer();
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > MAX_REMOTE_IMAGE_BYTES) {
      throw new Error("Reference image size out of bounds");
    }
    return Buffer.from(arrayBuf);
  }
  throw new Error("Reference fetch exhausted redirects");
}

interface RawWebCandidate {
  title: string;
  source: "wikimedia" | "openverse";
  imageUrl: string;
  license?: string;
  attribution?: string;
  score: number;
}

function stripHtmlTags(raw?: string): string | undefined {
  if (!raw) return undefined;
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200) || undefined;
}

async function queryWikimediaCandidates(
  query: string,
  limit: number,
  fetchImpl: typeof fetch = fetch
): Promise<RawWebCandidate[]> {
  const subject = extractGroundingSubjectQuery(query);
  const url = new URL("https://commons.wikimedia.org/w/api.php");
  url.searchParams.set("action", "query");
  url.searchParams.set("generator", "search");
  url.searchParams.set("gsrnamespace", "6");
  url.searchParams.set("gsrsearch", `filetype:bitmap ${subject}`);
  url.searchParams.set("gsrlimit", String(Math.min(8, Math.max(3, limit * 2))));
  url.searchParams.set("prop", "imageinfo");
  url.searchParams.set("iiprop", "url|mime|size|extmetadata");
  url.searchParams.set("iiurlwidth", "1024");
  url.searchParams.set("format", "json");
  url.searchParams.set("origin", "*");

  const rawBytes = await fetchAllowlistedBytes(url.href, fetchImpl);
  const json = JSON.parse(rawBytes.toString("utf8")) as {
    query?: {
      pages?: Record<
        string,
        {
          title?: string;
          index?: number;
          imageinfo?: Array<{
            thumburl?: string;
            url?: string;
            mime?: string;
            width?: number;
            height?: number;
            extmetadata?: {
              LicenseShortName?: { value?: string };
              Artist?: { value?: string };
              ImageDescription?: { value?: string };
            };
          }>;
        }
      >;
    };
  };

  const pages = Object.values(json.query?.pages ?? {});
  pages.sort((a, b) => (a.index ?? 999) - (b.index ?? 999));
  const out: RawWebCandidate[] = [];
  for (const [idx, page] of pages.entries()) {
    const info = page.imageinfo?.[0];
    if (!info) continue;
    if (!["image/jpeg", "image/png", "image/webp"].includes(String(info.mime ?? ""))) continue;
    const candidateUrl = info.thumburl || info.url;
    if (!candidateUrl) continue;
    try {
      assertAllowlistedHttpsUrl(candidateUrl);
    } catch {
      continue;
    }
    const cleanTitle = (page.title ?? "Wikimedia reference").replace(/^File:/i, "").replace(/\.[a-z0-9]+$/i, "");
    out.push({
      title: cleanTitle.slice(0, 140),
      source: "wikimedia",
      imageUrl: candidateUrl,
      license: stripHtmlTags(info.extmetadata?.LicenseShortName?.value),
      attribution:
        stripHtmlTags(info.extmetadata?.Artist?.value) ??
        stripHtmlTags(info.extmetadata?.ImageDescription?.value),
      score: Number((10 - idx * 0.75).toFixed(3)),
    });
  }
  return out;
}

async function queryOpenverseCandidates(
  query: string,
  limit: number,
  fetchImpl: typeof fetch = fetch
): Promise<RawWebCandidate[]> {
  const subject = extractGroundingSubjectQuery(query);
  const url = new URL("https://api.openverse.org/v1/images/");
  url.searchParams.set("q", subject);
  url.searchParams.set("page_size", String(Math.min(8, Math.max(3, limit * 2))));

  const rawBytes = await fetchAllowlistedBytes(url.href, fetchImpl);
  const json = JSON.parse(rawBytes.toString("utf8")) as {
    results?: Array<{
      title?: string;
      thumbnail?: string;
      url?: string;
      license?: string;
      creator?: string;
    }>;
  };

  const out: RawWebCandidate[] = [];
  for (const [idx, item] of (json.results ?? []).entries()) {
    const thumb = item.thumbnail;
    if (!thumb) continue;
    try {
      assertAllowlistedHttpsUrl(thumb);
    } catch {
      continue;
    }
    out.push({
      title: (item.title || subject).slice(0, 140),
      source: "openverse",
      imageUrl: thumb,
      license: item.license ? item.license.toUpperCase() : undefined,
      attribution: item.creator ? item.creator.slice(0, 120) : undefined,
      score: Number((9.5 - idx * 0.75).toFixed(3)),
    });
  }
  return out;
}

async function sanitizeExternalReferencePng(rawBytes: Buffer): Promise<{
  pngBytes: Buffer;
  width: number;
  height: number;
}> {
  const pngBytes = await sharp(rawBytes, { limitInputPixels: 16_777_216 })
    .rotate()
    .flatten({ background: "#ffffff" })
    .resize({
      width: 1024,
      height: 1024,
      fit: "inside",
      withoutEnlargement: true,
    })
    .png()
    .toBuffer();
  const meta = await sharp(pngBytes).metadata();
  if (!meta.width || !meta.height || meta.width < 16 || meta.height < 16) {
    throw new Error("Reference image dimensions too small");
  }
  return { pngBytes, width: meta.width, height: meta.height };
}

export async function retrieveGroundedReferences(
  owner: { userSub: string; accessToken?: string },
  options: {
    query: string;
    source?: "auto" | "both" | "web" | "spellsource";
    view?: "front-facing" | "2:1 dimetric";
    limit?: number;
    fetchImpl?: typeof fetch;
    loadSpellsourceBytes?: (sha256: string) => Promise<Buffer>;
    storePrivateFn?: (bytes: Buffer, filename: string) => Promise<{ sha256: string; artUrl: string }>;
  }
): Promise<GroundedReferenceWithBytes[]> {
  return runWithChildSpan(
    "art.grounding.search",
    {
      kind: SpanKind.CLIENT,
      attributes: {
        "art.grounding.query": options.query.slice(0, 200),
        "art.grounding.source": options.source ?? "auto",
      },
    },
    async (span) => {
      const mode = options.source ?? "auto";
      const limit = Math.max(1, Math.min(6, options.limit ?? 3));
      const fetchFn = options.fetchImpl ?? fetch;
      const storeFn =
        options.storePrivateFn ??
        ((bytes: Buffer, filename: string) => storePrivateArt(owner, bytes, filename));
      const loadS3Sprite =
        options.loadSpellsourceBytes ??
        (async (sha256: string) => {
          const { getS3Object } = await import("../../lib/s3-storage");
          const { body } = await getS3Object({ key: `sha256/${sha256.toLowerCase()}.png` });
          return body;
        });

      const wantWeb = mode === "web" || mode === "auto" || mode === "both";
      const wantSpellsource = mode === "spellsource" || mode === "auto" || mode === "both";

      const results: GroundedReferenceWithBytes[] = [];

      if (wantWeb) {
        const webTargetCount = mode === "web" ? limit : Math.max(1, Math.ceil(limit / 2));
        const [wikiRes, openverseRes] = await Promise.allSettled([
          queryWikimediaCandidates(options.query, webTargetCount, fetchFn),
          queryOpenverseCandidates(options.query, webTargetCount, fetchFn),
        ]);
        const candidates: RawWebCandidate[] = [
          ...(wikiRes.status === "fulfilled" ? wikiRes.value : []),
          ...(openverseRes.status === "fulfilled" ? openverseRes.value : []),
        ];
        candidates.sort((a, b) => b.score - a.score);

        const seenUrls = new Set<string>();
        for (const cand of candidates) {
          if (results.length >= webTargetCount) break;
          if (seenUrls.has(cand.imageUrl)) continue;
          seenUrls.add(cand.imageUrl);
          try {
            const raw = await fetchAllowlistedBytes(cand.imageUrl, fetchFn);
            const { pngBytes, width, height } = await sanitizeExternalReferencePng(raw);
            const stored = await storeFn(pngBytes, `reference-${cand.source}.png`);
            results.push({
              id: `${cand.source}:${stored.sha256.slice(0, 12)}`,
              title: cand.title,
              source: cand.source,
              role: "prop",
              isPixelSprite: false,
              sha256: stored.sha256,
              artUrl: stored.artUrl,
              width,
              height,
              license: cand.license,
              attribution: cand.attribution,
              score: cand.score,
              bytes: pngBytes,
            });
          } catch {
            // Skip unreachable or invalid external candidate and try next
          }
        }
      }

      if (wantSpellsource && results.length < limit) {
        const remaining = limit - results.length;
        const corpusHits = searchSpellsourceCorpusMetadata(options.query, {
          view: options.view,
          limit: remaining + 3,
        });
        const assignRole: "prop" | "style" = results.some((r) => r.role === "prop") ? "style" : "prop";
        for (const hit of corpusHits) {
          if (results.length >= limit) break;
          try {
            const bytes = await loadS3Sprite(hit.sprite.sha256);
            results.push({
              id: `spellsource:${hit.sprite.sha256.slice(0, 12)}`,
              title: hit.sprite.title,
              source: "spellsource",
              role: results.some((r) => r.role === "prop") ? "style" : assignRole,
              isPixelSprite: true,
              sha256: hit.sprite.sha256,
              artUrl: `/art/${hit.sprite.sha256}.png`,
              width: hit.sprite.width,
              height: hit.sprite.height,
              summary: hit.sprite.summary,
              license: "Spellsource Canonical Corpus",
              attribution: hit.sprite.artist,
              score: hit.score,
              bytes,
            });
          } catch {
            // Skip if S3 sprite object is absent in offline unit environments
          }
        }
      }

      span.setAttribute("art.grounding.result_count", results.length);
      return results;
    }
  );
}
