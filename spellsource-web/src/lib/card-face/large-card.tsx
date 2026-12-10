import React from "react";
import { cardStats } from "../card-stats";
import layers from "./prefab-layers.json";
import icons from "./prefab-icons.json";
import classPalettes from "./prefab-palettes.json";
import portraitSizes from "./portrait-sizes.json";
import bodyFont from "./Adumu.json";
import numberFont from "./trenco.json";

export const CARD_WIDTH = 102;
export const CARD_HEIGHT = 158;

type Color = { r?: number; g?: number; b?: number; a?: number };
export type FaceCard = {
  id?: string;
  name?: string;
  type?: string;
  race?: string;
  tribes?: readonly string[];
  heroClass?: string;
  rarity?: string;
  collectible?: boolean;
  attributes?: Record<string, unknown>;
  deathrattle?: unknown;
  trigger?: unknown;
  description?: string;
  baseManaCost?: number;
  baseAttack?: number;
  baseHp?: number;
  damage?: number;
  durability?: number;
  art?: { particleHierarchyJson?: string; body?: { vertex?: Color }; highlight?: Color; primary?: Color; secondary?: Color; shadow?: Color; sprite?: { named?: string } };
};

export const SPELL_PORTRAIT = "/static/card-images/blue-fireball.png";

export function isSpellPortrait(card: FaceCard) {
  return card.type === "SPELL" || card.type === "HERO_POWER";
}

// Authored particle textures may be animated sheets. Use their first frame
// for the static catalogue face; the WebGL player renders the full hierarchy.
function particleFrame(card: FaceCard) {
  if (!isSpellPortrait(card) || !card.art?.particleHierarchyJson) return;
  try {
    const hierarchy = JSON.parse(card.art.particleHierarchyJson);
    const emitter = hierarchy.root?.children?.[0]?.particleSystem ?? hierarchy.root?.particleSystem;
    const assetPath = emitter?.textureSheetAnimation?.sprites?.[0]?.assetPath;
    const name = typeof assetPath === "string" ? assetPath.replace(/^inline:\/\//, "") : undefined;
    const textures = Array.isArray(hierarchy.inlineTextures) ? hierarchy.inlineTextures : [];
    const texture = textures.find((item: { name?: string }) => item.name === name) ?? textures[0];
    if (typeof texture?.base64Png === "string" && texture.base64Png.startsWith("iVBORw0KGgo")) {
      const start = emitter?.main?.startColor?.color;
      const stops = emitter?.colorOverLifetime?.color?.colorKeys;
      const middle = Array.isArray(stops) && stops.length ? stops[Math.floor(stops.length / 2)]?.color : undefined;
      const tint = (channel: keyof Color) => Math.max(0, Math.min(1, (start?.[channel] ?? 1) * (middle?.[channel] ?? 1)));
      return { tint: { r: tint("r"), g: tint("g"), b: tint("b"), a: tint("a") }, src: "data:image/png;base64," + texture.base64Png, cols: Math.max(1, Number(texture.gridCols) || 1), rows: Math.max(1, Number(texture.gridRows) || 1) };
    }
  } catch {
    // Older drafts can contain an unfinished JSON hierarchy.
  }
}

export function spriteSource(card: FaceCard) {
  if (isSpellPortrait(card)) return SPELL_PORTRAIT;
  const sprite = card.art?.sprite?.named || "Selkie";
  if (/^(?:https?:\/\/|data:image\/|\/)/.test(sprite)) return sprite;
  return "/api/art/" + encodeURIComponent(sprite);
}

export function toRgbaString(color?: Color) {
  if (!color) return undefined;
  const asUnit = (value: number) => Math.min(1, Math.max(0, value > 1 ? value / 255 : value));
  const channel = (value?: number) => Math.round(asUnit(Number(value) || 0) * 255);
  return `rgba(${channel(color.r)},${channel(color.g)},${channel(color.b)},${asUnit(color.a ?? 1)})`;
}

type FaceFont = { units: number; glyphs: Record<string, (string | number)[]> };
const letter = (font: FaceFont, char: string) => font.glyphs[char] ?? font.glyphs["?"];
const advance = (font: FaceFont, char: string) => Number(letter(font, char)[0]) / font.units;

function wrap(text: string, font: FaceFont, size: number, width: number, tracking: number) {
  const lines: string[] = [];
  let line = "";
  let current = 0;
  const flush = () => {
    lines.push(line);
    line = "";
    current = 0;
  };
  for (const word of text.match(/[^\s]+|\n/g) ?? []) {
    if (word === "\n") {
      flush();
      continue;
    }
    const wordWidth = Array.from(word).reduce((w, c) => w + advance(font, c) * size + tracking, 0);
    if (line && current + (advance(font, " ") * size + tracking) + wordWidth > width) flush();
    if (line) {
      line += " ";
      current += advance(font, " ") * size + tracking;
    }
    for (const char of word) {
      const w = advance(font, char) * size + tracking;
      if (line && current + w > width) flush();
      line += char;
      current += w;
    }
  }
  if (line) flush();
  return lines;
}

function Lettering({ text, x, y, width, height, size, numeric = false, color = "#fff", center = false, tracking = 0, lineHeight = 1, maxLines = Infinity, alignMiddle = false }: { text: string; x: number; y: number; width: number; height: number; size: number; numeric?: boolean; color?: string; center?: boolean; tracking?: number; lineHeight?: number; maxLines?: number; alignMiddle?: boolean }) {
  // Trenco digits occupy 320 of the 1024 em units in the source font.
  const font: FaceFont = numeric ? { ...numberFont, units: 400 } : bodyFont;
  let lines = wrap(text, font, size, width, tracking);
  while ((lines.length * size * lineHeight > height || lines.length > maxLines) && size > 7) {
    size -= 0.25;
    lines = wrap(text, font, size, width, tracking);
  }
  const capacity = Math.max(1, Math.min(maxLines, Math.floor(height / (size * lineHeight))));
  if (lines.length > capacity) {
    lines = lines.slice(0, capacity);
    lines[capacity - 1] = lines[capacity - 1].slice(0, -1) + "…";
  }
  const scale = size / font.units;
  const glyphId = "glyph-" + React.useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const offset = numeric ? 1.2 : size * 0.064;
  return (
    <g data-card-lettering={text}>
      <defs>
        <g id={glyphId}>
          {lines.map((line, index) => {
            const chars = Array.from(line);
            const baseline = y + (alignMiddle ? (height - lines.length * size * lineHeight) / 2 : 0) + (index * lineHeight + 0.82) * size;
            let left = center ? x + (width - chars.reduce((w, c) => w + advance(font, c) * size + tracking, 0)) / 2 : x;
            return (
              <g key={index}>
                {chars.map((char, i) => {
                  const [step, path] = letter(font, char);
                  const position = left;
                  left += Number(step) * scale + tracking;
                  if (!font.glyphs[char])
                    return (
                      <text key={i} x={position} y={baseline} fontSize={size} fontFamily="sans-serif">
                        {char}
                      </text>
                    );
                  return path ? <path key={i} transform={`translate(${position} ${baseline}) scale(${scale} ${-scale})`} d={String(path)} /> : null;
                })}
              </g>
            );
          })}
        </g>
      </defs>
      <use xlinkHref={"#" + glyphId} x={-offset} y={offset} fill={numeric ? "#000" : "#060836"} />
      <use xlinkHref={"#" + glyphId} fill={color} />
    </g>
  );
}

type Tint = "primary" | "secondary" | "shadow" | "highlight";
type Icon = keyof typeof icons;
const typeIcons: Record<string, Icon> = { MINION: "Minion Icon", SPELL: "Spell Icon", HERO_POWER: "Skill Icon", HERO: "Champion Icon", WEAPON: "Weapon Icon", PERMANENT: "Permanent Icon" };
const statusIcons: [string, Icon][] = [
  ["RUSH", "Dash Icon"],
  ["DEFLECT", "Deflect Icon"],
  ["DEATHRATTLES", "Aftermath Icon"],
  ["CHARGE", "Blitz Icon"],
  ["TAUNT", "Guard Icon"],
  ["POISONOUS", "Toxic"],
  ["STEALTH", "Hidden"],
  ["HOSTS_TRIGGER", "Trigger"],
  ["WINDFURY", "Double Strike"],
  ["LIFESTEAL", "Lifesteal"],
  ["DIVINE_SHIELD", "Dodge"],
];

function IconTray({ card }: { card: FaceCard }) {
  const selected: Icon[] = [];
  if (typeIcons[card.type ?? ""]) selected.push(typeIcons[card.type!]);
  const attributes = { ...card.attributes, DEATHRATTLES: card.deathrattle || card.attributes?.DEATHRATTLES, HOSTS_TRIGGER: card.trigger || card.attributes?.HOSTS_TRIGGER };
  for (const [key, icon] of statusIcons) if ((attributes as Record<string, unknown>)[key]) selected.push(icon);
  const rarity = card.collectible === false ? "Uncollectible" : card.rarity?.toLowerCase();
  if (rarity) {
    const name = (rarity[0].toUpperCase() + rarity.slice(1) + " Rarity") as Icon;
    if (icons[name]) selected.push(name);
  }
  const naturalWidth = selected.reduce((sum, name) => sum + icons[name].w + 2, -2);
  const scale = naturalWidth <= 104 ? 1 : 0.5;
  const rows: Icon[][] = [];
  let width = 0;
  for (const name of selected) {
    const increment = (icons[name].w + 2) * scale;
    if (!rows.length || width + increment - 2 * scale > 104) {
      rows.push([]);
      width = 0;
    }
    rows[rows.length - 1].push(name);
    width += increment;
  }
  const heights = rows.map((row) => Math.max(...row.map((name) => icons[name].h * scale)));
  let top = 314 - (heights.reduce((total, height) => total + height, 0) + rows.length - 1) / 2;
  return (
    <g data-card-icons="true">
      {rows.map((row, i) => {
        let x = 114 - (row.reduce((sum, name) => sum + icons[name].w + 2, -2) * scale) / 2;
        const rowY = top;
        top += heights[i] + 1;
        return row.map((name) => {
          const icon = icons[name];
          const left = x;
          x += (icon.w + 2) * scale;
          return <image key={name} aria-label={name} x={Math.round(left + icon.x * scale)} y={Math.round(rowY + (heights[i] - icon.h * scale) / 2 + icon.y * scale)} width={icon.imageWidth * scale} height={icon.imageHeight * scale} xlinkHref={icon.src} />;
        });
      })}
    </g>
  );
}

function classColor(card: FaceCard, tint: Tint): Color {
  const palette = classPalettes[card.heroClass as keyof typeof classPalettes] ?? classPalettes.ANY;
  const hex = palette[tint] ?? classPalettes.ANY[tint];
  return card.art?.[tint] ?? { r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255 };
}

function TintFilter({ id, color }: { id: string; color: Color }) {
  const unit = (value = 0) => Math.max(0, Math.min(1, value > 1 ? value / 255 : value));
  return (
    <filter id={id} colorInterpolationFilters="sRGB">
      <feComponentTransfer>
        <feFuncR type="linear" slope={unit(color.r)} />
        <feFuncG type="linear" slope={unit(color.g)} />
        <feFuncB type="linear" slope={unit(color.b)} />
        <feFuncA type="linear" slope={unit(color.a ?? 1)} />
      </feComponentTransfer>
    </filter>
  );
}

function prefabLayer(layer: (typeof layers)[number], id: string) {
  return <image key={layer.name} x={layer.x} y={layer.y} width={layer.w} height={layer.h} filter={layer.tint ? `url(#${id}-${layer.tint})` : undefined} xlinkHref={layer.src} />;
}

// The exported rects and sprites come from Assets/Prefabs/Pixel/Large Card.prefab
// at Unity 6f273675, used by RogueRunAuthorCardOverlay and the collection.
export function LargeCardFace({ card, portrait, portraitSize, scale = 2 }: { card: FaceCard; portrait?: string | null; portraitSize?: readonly number[]; scale?: number }) {
  const stats = cardStats(card as Parameters<typeof cardStats>[0]);
  const name = card.name || card.id || "";
  const rules = (card.description ?? "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>|[$#\[\]]/g, "");
  const id = React.useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const particle = particleFrame(card);
  const spell = isSpellPortrait(card);
  const sprite = portrait === undefined ? spriteSource(card) : portrait;
  const named = card.art?.sprite?.named ?? (portrait === undefined ? "Selkie" : "");
  const knownSize = spell ? [48, 48] : portraitSizes[named as keyof typeof portraitSizes];
  const [measured, setMeasured] = React.useState<{ url: string; size: number[] }>();
  React.useEffect(() => {
    if (!sprite || knownSize || portraitSize) return;
    const image = new Image();
    image.onload = () => setMeasured({ url: sprite, size: [image.naturalWidth, image.naturalHeight] });
    image.src = sprite;
    return () => {
      image.onload = null;
    };
  }, [sprite, !!knownSize, portraitSize]);
  const [w, h] = portraitSize ?? knownSize ?? (measured && measured.url === sprite ? measured.size : [32, 32]);
  const factor = Math.min(spell ? 1 : 2, 164 / Math.max(1, w), 145 / Math.max(1, h));
  const width = w * factor,
    height = h * factor;
  const left = 111 - width / 2,
    top = 207 - height;
  const mana = String(card.baseManaCost ?? 0);
  const tribe = (card.tribes?.length ? card.tribes : [card.race]).filter((name) => name && name !== "NONE").join("/");
  const bodyColor = toRgbaString(card.art?.body?.vertex) ?? (classPalettes[card.heroClass as keyof typeof classPalettes] ?? classPalettes.ANY).body;
  return (
    <svg xmlns="http://www.w3.org/2000/svg" xmlnsXlink="http://www.w3.org/1999/xlink" width={CARD_WIDTH * scale} height={CARD_HEIGHT * scale} viewBox={`0 0 216 ${(216 * CARD_HEIGHT) / CARD_WIDTH}`} role="img" aria-label={name} data-card-face={card.id || name} style={{ maxWidth: "100%", height: "auto", verticalAlign: "middle", imageRendering: "pixelated" }}>
      <title>{name}</title>
      <desc>{[card.type, mana + " mana", rules, stats?.join("/")].filter(Boolean).join(". ")}</desc>
      <defs>
        {(["primary", "secondary", "shadow", "highlight"] as Tint[]).map((tint) => (
          <TintFilter key={tint} id={id + "-" + tint} color={classColor(card, tint)} />
        ))}
        {particle && <TintFilter id={id + "-effect"} color={particle.tint} />}
      </defs>
      {layers.slice(0, 4).map((layer) => prefabLayer(layer, id))}
      {sprite && !spell && <ellipse cx={111} cy={205} rx={Math.round(width * 0.42)} ry={Math.max(1, Math.round(width * 0.21))} fill="#0e0a16" fillOpacity=".45" />}
      {particle ? (
        <svg x={left} y={top} width={width} height={height} viewBox="0 0 1 1">
          <image filter={`url(#${id}-effect)`} xlinkHref={particle.src} width={particle.cols} height={particle.rows} preserveAspectRatio="none" />
        </svg>
      ) : (
        sprite && <image data-card-portrait="true" x={left} y={top} width={width} height={height} xlinkHref={sprite} />
      )}
      {layers
        .slice(4)
        .filter((layer) => stats || (layer.name !== "Attack" && layer.name !== "Health"))
        .map((layer) => prefabLayer(layer, id))}
      <Lettering text={name} x={25.5} y={12} width={148.5} height={40} size={26} tracking={0.75} maxLines={2} lineHeight={1.06} alignMiddle />
      <Lettering text={mana} x={179} y={23} width={26} height={18} size={13} numeric center />
      <Lettering text={rules} x={25.5} y={230.5} width={177} height={tribe ? 64.6 : 71} size={17} tracking={0.9} lineHeight={1.37} color={bodyColor} />
      {stats && (
        <>
          <Lettering text={String(stats[0])} x={24} y={311} width={28} height={17} size={13} numeric center color="#ff7086" />
          <Lettering text={String(stats[1])} x={182} y={311} width={26} height={17} size={13} numeric center color="#b3e6c9" />
        </>
      )}
      {tribe && <Lettering text={tribe} x={62} y={291.4} width={104} height={12} size={10.5} center maxLines={1} color={bodyColor} />}
      <IconTray card={card} />
    </svg>
  );
}
