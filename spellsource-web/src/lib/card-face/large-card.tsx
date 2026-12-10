import React from "react";
import { cardStats } from "../card-stats";
import art from "./art.json";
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
  description?: string;
  baseManaCost?: number;
  baseAttack?: number;
  baseHp?: number;
  damage?: number;
  durability?: number;
  art?: { particleHierarchyJson?: string; primary?: Color; secondary?: Color; shadow?: Color; sprite?: { named?: string } };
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

// Rules sit on the tinted frame. Choose ink by luminance so pale class
// colors, including 0..255 legacy colours, keep their text legible.
function ruleColor(primary?: Color) {
  if (!primary) return "#fffdf2";
  const linear = (v = 0) => {
    const channel = Math.min(1, Math.max(0, v > 1 ? v / 255 : v));
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(primary.r) + 0.7152 * linear(primary.g) + 0.0722 * linear(primary.b) > 0.179 ? "#131322" : "#fffdf2";
}

type FaceFont = { units: number; glyphs: Record<string, (string | number)[]> };
const letter = (font: FaceFont, char: string) => font.glyphs[char] ?? font.glyphs["?"];
const advance = (font: FaceFont, char: string) => Number(letter(font, char)[0]) / font.units;

function wrap(text: string, font: FaceFont, size: number, width: number) {
  const lines: string[] = [];
  let line = "";
  let current = 0;
  const flush = () => {
    lines.push(line);
    line = "";
    current = 0;
  };
  for (const word of text.split(/\s+/u)) {
    const wordWidth = Array.from(word).reduce((w, c) => w + advance(font, c) * size, 0);
    if (line && current + advance(font, " ") * size + wordWidth > width) flush();
    if (line) {
      line += " ";
      current += advance(font, " ") * size;
    }
    for (const char of word) {
      const w = advance(font, char) * size;
      if (line && current + w > width) flush();
      line += char;
      current += w;
    }
  }
  if (line) flush();
  return lines;
}

function Lettering({ text, x, y, width, height, size, numeric = false, color = "#fffdf2", center = false }: { text: string; x: number; y: number; width: number; height: number; size: number; numeric?: boolean; color?: string; center?: boolean }) {
  // Trenco digits occupy 320 of the 1024 em units in the source font.
  const font: FaceFont = numeric ? { ...numberFont, units: 400 } : bodyFont;
  let lines = wrap(text, font, size, width);
  while (lines.length * size > height && size > 2) {
    size -= 0.25;
    lines = wrap(text, font, size, width);
  }
  const capacity = Math.max(1, Math.floor(height / size));
  if (lines.length > capacity) {
    lines = lines.slice(0, capacity);
    lines[capacity - 1] = lines[capacity - 1].slice(0, -1) + "…";
  }
  const scale = size / font.units;
  return (
    <g fill={color}>
      {lines.map((line, index) => {
        const chars = Array.from(line);
        const baseline = y + (index + 0.82) * size;
        let left = center ? x + (width - chars.reduce((w, c) => w + advance(font, c) * size, 0)) / 2 : x;
        return (
          <g key={index}>
            {chars.map((char, i) => {
              const [step, path] = letter(font, char);
              const position = left;
              left += Number(step) * scale;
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
  );
}

// Native 102×158 artwork exported from the authored CompactCard large-card layers.
// The shared face also renders to a standalone SVG for the PNG image and tool providers.
export function LargeCardFace({ card, portrait, scale = 2 }: { card: FaceCard; portrait?: string | null; scale?: number }) {
  const stats = cardStats(card as Parameters<typeof cardStats>[0]);
  const name = card.name || card.id || "";
  const rules = (card.description ?? "").replace(/<[^>]+>|[$#\[\]]/g, "");
  const tintId = React.useId();
  const particle = particleFrame(card);
  const sprite = portrait === undefined ? spriteSource(card) : portrait;
  return (
    <svg xmlns="http://www.w3.org/2000/svg" xmlnsXlink="http://www.w3.org/1999/xlink" width={CARD_WIDTH * scale} height={CARD_HEIGHT * scale} viewBox="0 0 102 158" role="img" aria-label={name} data-card-face={card.id || name} style={{ maxWidth: "100%", height: "auto", verticalAlign: "middle" }}>
      <title>{name}</title>
      <desc>{[card.type, card.baseManaCost != null && `${card.baseManaCost} mana`, rules, stats?.join("/")].filter(Boolean).join(". ")}</desc>
      <path fill={toRgbaString(card.art?.primary) ?? "#6d627e"} d={art.primary} />
      <path fill={toRgbaString(card.art?.shadow) ?? "#403653"} d={art.shade} />
      <image xlinkHref={art.glass} width="102" height="158" imageRendering="pixelated" />
      <path fill="#1d1e5f" d={art.stroke} />
      {particle ? (
        <svg x="12" y="26" width="78" height="79" viewBox="0 0 1 1">
          <defs>
            <filter id={tintId} colorInterpolationFilters="sRGB">
              <feComponentTransfer>
                <feFuncR type="linear" slope={particle.tint.r} />
                <feFuncG type="linear" slope={particle.tint.g} />
                <feFuncB type="linear" slope={particle.tint.b} />
                <feFuncA type="linear" slope={particle.tint.a} />
              </feComponentTransfer>
            </filter>
          </defs>
          <image filter={`url(#${tintId})`} xlinkHref={particle.src} width={particle.cols} height={particle.rows} preserveAspectRatio="none" imageRendering="pixelated" />
        </svg>
      ) : (
        sprite && <image xlinkHref={sprite} x="12" y="26" width="78" height="79" preserveAspectRatio="xMidYMid meet" imageRendering="pixelated" />
      )}
      <Lettering text={name} x={6} y={3.5} width={75} height={15} size={8.5} />
      {card.baseManaCost != null && (
        <>
          <image xlinkHref={art.mana} x="83" y="4" width="14" height="14" imageRendering="pixelated" />
          <Lettering text={String(card.baseManaCost)} x={83} y={6.5} width={14} height={10} size={9} numeric center color="#b1f8ff" />
        </>
      )}
      <Lettering color={ruleColor(card.art?.primary)} text={rules} x={8.5} y={118} width={85} height={26} size={7} />
      {stats && (
        <>
          <image xlinkHref={art.attack} x="4" y="145" width="15" height="12.7" imageRendering="pixelated" />
          <Lettering text={String(stats[0])} x={4} y={147} width={15} height={10} size={9} numeric center color="#ff899c" />
          <image xlinkHref={art.health} x="85" y="143" width="12" height="14" imageRendering="pixelated" />
          <Lettering text={String(stats[1])} x={85} y={146} width={12} height={10} size={9} numeric center color="#a7f1cb" />
        </>
      )}
      {card.race && card.race !== "NONE" && <Lettering text={card.race} x={23} y={147} width={57} height={9} size={7} center />}
    </svg>
  );
}
