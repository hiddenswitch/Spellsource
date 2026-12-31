import { useAuthoringApolloClient } from "../../lib/apollo";
import { executeProjectActionGql } from "../../lib/authoring-graphql-workspace";
import { summarizeLuauValidation, type LuauValidation } from "../../lib/luau-validation";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CEL_FPS, MOTION_FPS } from "../../lib/vfx-time";
import type { InlineSpriteSheetSpec } from "../../lib/authoring-types";
import { dispatchUnityBridgeCommand, VfxAuthoring } from "./UnityAuthoringEmbed";

export type VfxEmitterRole = "Cast" | "Missile" | "Hit";
export type VfxEmitterShape = "Circle" | "Cone" | "Box" | "Edge";

export interface SteppedColorStop {
  hex: string;
  alpha: number; // 0..1
}

export interface UnityRgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface UnityMinMaxCurveSpec {
  mode: "Constant" | "TwoConstants" | "Curve";
  constant: number;
  constantMin: number;
  constantMax: number;
  curveKeys: { time: number; value: number; inTangent: number; outTangent: number }[];
}

export interface UnityMinMaxGradientSpec {
  mode: "Color" | "TwoColors" | "Gradient" | "RandomColor";
  gradientMode: "Fixed";
  color: UnityRgbaColor;
  colorMin: UnityRgbaColor;
  colorMax: UnityRgbaColor;
  colorKeys: { time: number; color: UnityRgbaColor }[];
  alphaKeys: { time: number; alpha: number }[];
}

export interface UnitySpriteRefSpec {
  assetPath: string;
  spriteName: string;
  frameIndex: number;
  base64Png: string;
  gridCols: number;
  gridRows: number;
}

export interface UnityInlineTextureEntry {
  name: string;
  textureId: string;
  base64Png: string;
  gridCols: number;
  gridRows: number;
  pixelsPerUnit: 50;
  framesPerSecond: number;
}

export interface UnityParticleNodeSpec {
  name: string;
  active: boolean;
  layer: number;
  isRectTransform: boolean;
  localPosition: { x: number; y: number; z: number };
  localEulerAngles: { x: number; y: number; z: number };
  localScale: { x: number; y: number; z: number };
  anchoredPosition: { x: number; y: number };
  sizeDelta: { x: number; y: number };
  spriteRenderer: {
    enabled: boolean;
    sprite: UnitySpriteRefSpec;
    animatedSprites: UnitySpriteRefSpec[];
    color: UnityRgbaColor;
    sortingOrder: number;
    flipX: boolean;
    flipY: boolean;
    facingDirection: "Right" | "Left";
    materialPath: string;
  } | null;
  particleSystem: {
    main: {
      duration: number;
      loop: boolean;
      prewarm: boolean;
      playOnAwake: boolean;
      simulationSpace: "Local" | "World";
      simulationSpeed: number;
      scalingMode: "Local";
      maxParticles: number;
      startDelay: UnityMinMaxCurveSpec;
      startLifetime: UnityMinMaxCurveSpec;
      startSpeed: UnityMinMaxCurveSpec;
      startSize: UnityMinMaxCurveSpec;
      startRotationZ: UnityMinMaxCurveSpec;
      startColor: UnityMinMaxGradientSpec;
      gravityModifier: UnityMinMaxCurveSpec;
    };
    emission: {
      enabled: boolean;
      rateOverTime: UnityMinMaxCurveSpec;
      rateOverDistance: UnityMinMaxCurveSpec;
      bursts: {
        time: number;
        minCount: number;
        maxCount: number;
        cycleCount: number;
        repeatInterval: number;
        probability: number;
      }[];
    };
    shape: {
      enabled: boolean;
      shapeType: VfxEmitterShape;
      radius: number;
      radiusThickness: number;
      angle: number;
      arc: number;
      position: { x: number; y: number; z: number };
      rotation: { x: number; y: number; z: number };
      scale: { x: number; y: number; z: number };
      alignToDirection: boolean;
      randomDirectionAmount: number;
    };
    velocityOverLifetime: {
      enabled: boolean;
      space: "Local" | "World";
      x: UnityMinMaxCurveSpec;
      y: UnityMinMaxCurveSpec;
      z: UnityMinMaxCurveSpec;
      orbitalX: UnityMinMaxCurveSpec;
      orbitalY: UnityMinMaxCurveSpec;
      orbitalZ: UnityMinMaxCurveSpec;
      radial: UnityMinMaxCurveSpec;
      speedModifier: UnityMinMaxCurveSpec;
    };
    colorOverLifetime: {
      enabled: boolean;
      color: UnityMinMaxGradientSpec;
    };
    sizeOverLifetime: {
      enabled: boolean;
      separateAxes: boolean;
      size: UnityMinMaxCurveSpec;
      x: UnityMinMaxCurveSpec;
      y: UnityMinMaxCurveSpec;
      z: UnityMinMaxCurveSpec;
    };
    rotationOverLifetime: {
      enabled: boolean;
      z: UnityMinMaxCurveSpec;
    };
    noise: {
      enabled: boolean;
      strength: UnityMinMaxCurveSpec;
      frequency: number;
      scrollSpeed: UnityMinMaxCurveSpec;
      damping: boolean;
      octaveCount: number;
    };
    textureSheetAnimation: {
      enabled: boolean;
      mode: "Sprites";
      timeMode: "Lifetime" | "FPS";
      fps: number;
      framesPerSecond: number;
      frameOverTime: UnityMinMaxCurveSpec;
      cycleCount: number;
      sprites: UnitySpriteRefSpec[];
    };
    renderer: {
      enabled: boolean;
      renderMode: "Billboard";
      materialPath: string;
      sortingOrder: number;
      minParticleSize: number;
      maxParticleSize: number;
      useUIParticle: boolean;
      uiParticleScale: number;
    };
  } | null;
  missileView: {
    enabled: boolean;
    role: VfxEmitterRole;
    m_Height: number;
    m_Speed: number;
    m_Curviness: number;
    m_Ease: string;
  } | null;
  children: UnityParticleNodeSpec[];
}

export interface AuthoredParticleHierarchyDocument {
  schemaVersion: "1.0";
  effectCategory: "SpellVfx" | "OngoingStatus";
  author: string;
  description: string;
  stepperFps: typeof CEL_FPS;
  luauScript?: { apiVersion?: number; source?: string };
  inlineTextures: UnityInlineTextureEntry[];
  root: UnityParticleNodeSpec;
}

export interface ParticleTimelineEditorProps {
  value: string;
  exportedSpriteSheets?: InlineSpriteSheetSpec[];
  onChange: (nextJson: string) => void;
  onSaveToCard: (nextJson: string) => Promise<void> | void;
  embedUnity?: boolean;
  spellCardId?: string;
  onScrubInWebGL?: (nextJson: string, timestampSec: number) => void;
}

export type SpellVfxPresetId =
  | "ember_fireball"
  | "frost_lance"
  | "arcane_volley"
  | "shadow_lifedrain"
  | "divine_aegis_glow";

export interface SpellVfxPresetMeta {
  id: SpellVfxPresetId;
  label: string;
  effectCategory: "SpellVfx" | "OngoingStatus";
  description: string;
  roles: VfxEmitterRole[];
  stops: SteppedColorStop[];
}

// 4x4 crisp white pixel spark PNG (`FilterMode.Point`, 50 PPU safe)
const DEFAULT_PIXEL_SPARK_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFklEQVR42mP8////fwYkwMjIyAAjAAA8pAb8W68Z5AAAAABJRU5ErkJggg==";

export const SPELL_VFX_PRESETS: SpellVfxPresetMeta[] = [
  {
    id: "ember_fireball",
    label: "Ember Fireball (Cast + Missile + Hit)",
    effectCategory: "SpellVfx",
    description: "Blazing ember launch, parabolic fireball trail, and cinder burst.",
    roles: ["Cast", "Missile", "Hit"],
    stops: [
      { hex: "#fff3b0", alpha: 1.0 },
      { hex: "#ff9e2c", alpha: 1.0 },
      { hex: "#d64527", alpha: 0.9 },
      { hex: "#21215c", alpha: 0.0 },
    ],
  },
  {
    id: "frost_lance",
    label: "Frost Lance",
    effectCategory: "SpellVfx",
    description: "Crystalline ice shards with fast glacial spear trajectory and frost shatter.",
    roles: ["Cast", "Missile", "Hit"],
    stops: [
      { hex: "#ffffff", alpha: 1.0 },
      { hex: "#9ec4f0", alpha: 1.0 },
      { hex: "#4377c2", alpha: 0.9 },
      { hex: "#21215c", alpha: 0.0 },
    ],
  },
  {
    id: "arcane_volley",
    label: "Arcane Volley",
    effectCategory: "SpellVfx",
    description: "Violet and cyan bolts follow a high arc with a tapered wake.",
    roles: ["Cast", "Missile", "Hit"],
    stops: [
      { hex: "#f4e6ff", alpha: 1.0 },
      { hex: "#c77dff", alpha: 1.0 },
      { hex: "#5a189a", alpha: 0.85 },
      { hex: "#21215c", alpha: 0.0 },
    ],
  },
  {
    id: "shadow_lifedrain",
    label: "Shadow Lifedrain",
    effectCategory: "SpellVfx",
    description: "Siphoning void-crimson wisps with lingering necrotic impact.",
    roles: ["Cast", "Missile", "Hit"],
    stops: [
      { hex: "#ffccd5", alpha: 1.0 },
      { hex: "#9e2a2b", alpha: 1.0 },
      { hex: "#3b3272", alpha: 0.85 },
      { hex: "#21215c", alpha: 0.0 },
    ],
  },
  {
    id: "divine_aegis_glow",
    label: "Divine Aegis Glow",
    effectCategory: "OngoingStatus",
    description: "Golden sanctuary ward aura with crisp upward pixel motes.",
    roles: ["Cast", "Hit"],
    stops: [
      { hex: "#fffbe6", alpha: 1.0 },
      { hex: "#f2cc8f", alpha: 1.0 },
      { hex: "#e09f3e", alpha: 0.85 },
      { hex: "#21215c", alpha: 0.0 },
    ],
  },
];

export function quantizeMotionTime(timeSec: number): number {
  const clamped = Math.max(0, Math.min(6, Number.isFinite(timeSec) ? timeSec : 0));
  return Math.round(clamped * MOTION_FPS) / MOTION_FPS;
}

export function hexToUnityColor(hex: string, alpha = 1.0): UnityRgbaColor {
  const clean = hex.trim().replace(/^#/, "");
  const r = clean.length === 6 ? parseInt(clean.slice(0, 2), 16) || 0 : 255;
  const g = clean.length === 6 ? parseInt(clean.slice(2, 4), 16) || 0 : 255;
  const b = clean.length === 6 ? parseInt(clean.slice(4, 6), 16) || 0 : 255;
  return {
    r: Math.round((r / 255) * 100000) / 100000,
    g: Math.round((g / 255) * 100000) / 100000,
    b: Math.round((b / 255) * 100000) / 100000,
    a: Math.round(Math.max(0, Math.min(1, alpha)) * 100000) / 100000,
  };
}

export function unityColorToHex(c?: Partial<UnityRgbaColor> | null): string {
  const toByte = (v: number | undefined) =>
    Math.max(0, Math.min(255, Math.round((v ?? 1) * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${toByte(c?.r)}${toByte(c?.g)}${toByte(c?.b)}`;
}

function constantCurve(val: number): UnityMinMaxCurveSpec {
  return {
    mode: "Constant",
    constant: val,
    constantMin: 0,
    constantMax: val,
    curveKeys: [],
  };
}

function linear01Curve(): UnityMinMaxCurveSpec {
  return {
    mode: "Curve",
    constant: 1,
    constantMin: 0,
    constantMax: 1,
    curveKeys: [
      { time: 0, value: 0, inTangent: 1, outTangent: 1 },
      { time: 1, value: 1, inTangent: 1, outTangent: 1 },
    ],
  };
}

export function buildFixedSteppedGradient(stops: SteppedColorStop[]): UnityMinMaxGradientSpec {
  const safeStops: SteppedColorStop[] =
    stops.length > 0
      ? stops.slice(0, 8)
      : [
          { hex: "#fff3b0", alpha: 1.0 },
          { hex: "#ff9e2c", alpha: 1.0 },
          { hex: "#d64527", alpha: 0.0 },
        ];
  const n = safeStops.length;
  const colorKeys = safeStops.map((s, idx) => ({
    time: n > 1 ? Math.round(((idx + 1) / n) * 10000) / 10000 : 1.0,
    color: hexToUnityColor(s.hex, 1.0),
  }));
  const alphaKeys = safeStops.map((s, idx) => ({
    time: n > 1 ? Math.round((idx / (n - 1)) * 10000) / 10000 : 1.0,
    alpha: Math.max(0, Math.min(1, s.alpha)),
  }));
  const first = hexToUnityColor(safeStops[0].hex, safeStops[0].alpha);
  const last = hexToUnityColor(safeStops[n - 1].hex, safeStops[n - 1].alpha);
  return {
    mode: "Gradient",
    gradientMode: "Fixed",
    color: first,
    colorMin: first,
    colorMax: last,
    colorKeys,
    alphaKeys,
  };
}

export function extractStopsFromGradient(grad?: Partial<UnityMinMaxGradientSpec> | null): SteppedColorStop[] {
  const cKeys = grad?.colorKeys ?? [];
  const aKeys = grad?.alphaKeys ?? [];
  if (cKeys.length === 0) {
    return [
      {
        hex: unityColorToHex(grad?.color),
        alpha: grad?.color?.a ?? 1.0,
      },
    ];
  }
  return cKeys.map((ck, idx) => {
    const matchingAlpha =
      aKeys[idx]?.alpha ?? (aKeys.length > 0 ? aKeys[aKeys.length - 1].alpha : 1.0);
    return {
      hex: unityColorToHex(ck.color),
      alpha: Math.round(matchingAlpha * 100) / 100,
    };
  });
}

function buildSpriteRefsForTexture(tex: UnityInlineTextureEntry): UnitySpriteRefSpec[] {
  const totalFrames = Math.max(1, tex.gridCols * tex.gridRows);
  return Array.from({ length: totalFrames }, (_, idx) => ({
    assetPath: `inline://${tex.textureId || tex.name}`,
    spriteName: `${tex.name}_${idx}`,
    frameIndex: idx,
    base64Png: "",
    gridCols: tex.gridCols,
    gridRows: tex.gridRows,
  }));
}

export function buildEmitterNodeSpec(params: {
  role: VfxEmitterRole;
  texture: UnityInlineTextureEntry;
  stops: SteppedColorStop[];
  duration?: number;
  looping?: boolean;
  startLifetime?: number;
  startSpeed?: number;
  startSize?: number;
  emissionRateOverTime?: number;
  burstCount?: number;
  shape?: VfxEmitterShape;
  missileSpeed?: number;
  missileHeight?: number;
  missileCurviness?: number;
}): UnityParticleNodeSpec {
  const {
    role,
    texture,
    stops,
    shape = role === "Missile" ? "Cone" : "Circle",
    missileSpeed = 7.0,
    missileHeight = 0.9,
    missileCurviness = 0.35,
  } = params;

  const isMissile = role === "Missile";
  const looping = params.looping ?? isMissile;
  const startLifetime =
    params.startLifetime ?? (role === "Cast" ? 0.4 : role === "Missile" ? 0.35 : 0.45);
  const duration = Math.max(0.2, params.duration ?? (isMissile ? 0.8 : startLifetime));
  const startSpeed =
    params.startSpeed ?? (role === "Cast" ? 0.45 : role === "Missile" ? 0.15 : 0.85);
  const startSize = params.startSize ?? 1.0;
  const rateOverTime = params.emissionRateOverTime ?? (isMissile ? 16 : 0);
  const burstCount = params.burstCount ?? (role === "Cast" ? 8 : role === "Hit" ? 12 : 0);
  const sprites = buildSpriteRefsForTexture(texture);
  const white = hexToUnityColor("#ffffff", 1.0);

  return {
    name: role,
    active: true,
    layer: 0,
    isRectTransform: false,
    localPosition: { x: 0, y: 0, z: 0 },
    localEulerAngles: { x: 0, y: 0, z: 0 },
    localScale: { x: 1, y: 1, z: 1 },
    anchoredPosition: { x: 0, y: 0 },
    sizeDelta: { x: 80, y: 80 },
    spriteRenderer: {
      enabled: false,
      sprite: sprites[0],
      animatedSprites: [],
      color: white,
      sortingOrder: 8,
      flipX: false,
      flipY: false,
      facingDirection: "Right",
      materialPath: "",
    },
    particleSystem: {
      main: {
        duration,
        loop: looping,
        prewarm: looping,
        playOnAwake: true,
        simulationSpace: isMissile ? "World" : "Local",
        simulationSpeed: 1.0,
        scalingMode: "Local",
        maxParticles: 64,
        startDelay: constantCurve(0),
        startLifetime: constantCurve(startLifetime),
        startSpeed: constantCurve(startSpeed),
        startSize: constantCurve(startSize),
        startRotationZ: constantCurve(0),
        startColor: {
          mode: "Color",
          gradientMode: "Fixed",
          color: white,
          colorMin: white,
          colorMax: white,
          colorKeys: [],
          alphaKeys: [],
        },
        gravityModifier: constantCurve(0),
      },
      emission: {
        enabled: true,
        rateOverTime: constantCurve(rateOverTime),
        rateOverDistance: constantCurve(isMissile ? 6.0 : 0.0),
        bursts:
          burstCount > 0
            ? [
                {
                  time: 0,
                  minCount: burstCount,
                  maxCount: burstCount,
                  cycleCount: 1,
                  repeatInterval: 0.01,
                  probability: 1.0,
                },
              ]
            : [],
      },
      shape: {
        enabled: true,
        shapeType: shape,
        radius: role === "Hit" ? 0.22 : role === "Cast" ? 0.18 : 0.1,
        radiusThickness: 1.0,
        angle: 15.0,
        arc: 360.0,
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
        alignToDirection: false,
        randomDirectionAmount: 0,
      },
      velocityOverLifetime: {
        enabled: false,
        space: "Local",
        x: constantCurve(0),
        y: constantCurve(0.12),
        z: constantCurve(0),
        orbitalX: constantCurve(0),
        orbitalY: constantCurve(0),
        orbitalZ: constantCurve(0),
        radial: constantCurve(0),
        speedModifier: constantCurve(1.0),
      },
      colorOverLifetime: {
        enabled: true,
        color: buildFixedSteppedGradient(stops),
      },
      sizeOverLifetime: {
        enabled: false,
        separateAxes: false,
        size: constantCurve(1.0),
        x: constantCurve(1.0),
        y: constantCurve(1.0),
        z: constantCurve(1.0),
      },
      rotationOverLifetime: {
        enabled: false,
        z: constantCurve(0),
      },
      noise: {
        enabled: false,
        strength: constantCurve(0),
        frequency: 0.5,
        scrollSpeed: constantCurve(0),
        damping: true,
        octaveCount: 1,
      },
      textureSheetAnimation: {
        enabled: true,
        mode: "Sprites",
        timeMode: "Lifetime",
        fps: CEL_FPS,
        framesPerSecond: CEL_FPS,
        frameOverTime: linear01Curve(),
        cycleCount: 1,
        sprites,
      },
      renderer: {
        enabled: true,
        renderMode: "Billboard",
        materialPath: "",
        sortingOrder: 8,
        minParticleSize: 0,
        maxParticleSize: 1.0,
        useUIParticle: false,
        uiParticleScale: 1.0,
      },
    },
    missileView: {
      enabled: true,
      role,
      m_Height: missileHeight,
      m_Speed: missileSpeed,
      m_Curviness: missileCurviness,
      m_Ease: "InSine",
    },
    children: [],
  };
}

export function buildPresetParticleHierarchy(
  presetId: SpellVfxPresetId,
  customSheet?: InlineSpriteSheetSpec
): AuthoredParticleHierarchyDocument {
  const meta = SPELL_VFX_PRESETS.find((p) => p.id === presetId) ?? SPELL_VFX_PRESETS[0];
  const textureId = customSheet?.name || `${presetId}_spark_50ppu`;
  const defaultTex: UnityInlineTextureEntry = {
    name: textureId,
    textureId,
    base64Png: customSheet?.base64Png || DEFAULT_PIXEL_SPARK_PNG_BASE64,
    gridCols: Math.max(1, customSheet?.gridCols ?? 1),
    gridRows: Math.max(1, customSheet?.gridRows ?? 1),
    pixelsPerUnit: 50,
    framesPerSecond: CEL_FPS,
  };

  const missileSpeed = presetId === "frost_lance" ? 9.5 : presetId === "arcane_volley" ? 8.0 : 7.0;
  const missileHeight =
    presetId === "arcane_volley" ? 1.35 : presetId === "frost_lance" ? 0.35 : 0.9;

  const children = meta.roles.map((role) =>
    buildEmitterNodeSpec({
      role,
      texture: defaultTex,
      stops: meta.stops,
      shape:
        presetId === "frost_lance" && role === "Missile"
          ? "Cone"
          : presetId === "divine_aegis_glow"
          ? "Edge"
          : role === "Hit"
          ? "Circle"
          : "Circle",
      looping: meta.effectCategory === "OngoingStatus" ? true : role === "Missile",
      emissionRateOverTime:
        meta.effectCategory === "OngoingStatus" ? 10 : role === "Missile" ? 18 : 0,
      burstCount:
        meta.effectCategory === "OngoingStatus" && role === "Cast"
          ? 6
          : role === "Cast"
          ? 8
          : role === "Hit"
          ? 14
          : 0,
      missileSpeed,
      missileHeight,
    })
  );

  const hasMissile = children.some((c) => c.missileView?.role === "Missile");

  return {
    schemaVersion: "1.0",
    effectCategory: meta.effectCategory,
    author: "spellsource-web-vfx-editor",
    description: meta.description,
    stepperFps: CEL_FPS,
    inlineTextures: [defaultTex],
    root: {
      name: presetId,
      active: true,
      layer: 0,
      isRectTransform: false,
      localPosition: { x: 0, y: 0, z: 0 },
      localEulerAngles: { x: 0, y: 0, z: 0 },
      localScale: { x: 1, y: 1, z: 1 },
      anchoredPosition: { x: 0, y: 0 },
      sizeDelta: { x: 80, y: 80 },
      spriteRenderer: null,
      particleSystem: null,
      missileView: {
        enabled: hasMissile,
        role: "Missile",
        m_Height: missileHeight,
        m_Speed: missileSpeed,
        m_Curviness: 0.35,
        m_Ease: "InSine",
      },
      children,
    },
  };
}

export function bindInlineSpriteSheetToHierarchy(
  doc: AuthoredParticleHierarchyDocument,
  sheet: InlineSpriteSheetSpec,
  targetNodeIndex?: number
): AuthoredParticleHierarchyDocument {
  const textureId = sheet.name || "inline_sheet_50ppu";
  const texEntry: UnityInlineTextureEntry = {
    name: textureId,
    textureId,
    base64Png: sheet.base64Png || DEFAULT_PIXEL_SPARK_PNG_BASE64,
    gridCols: Math.max(1, sheet.gridCols || 1),
    gridRows: Math.max(1, sheet.gridRows || 1),
    pixelsPerUnit: 50,
    framesPerSecond: CEL_FPS,
  };

  const existingIdx = doc.inlineTextures.findIndex(
    (t) => t.name === textureId || t.textureId === textureId
  );
  const nextTextures =
    existingIdx >= 0
      ? doc.inlineTextures.map((t, i) => (i === existingIdx ? texEntry : t))
      : [...doc.inlineTextures, texEntry];

  const sprites = buildSpriteRefsForTexture(texEntry);
  const updateNode = (node: UnityParticleNodeSpec): UnityParticleNodeSpec => {
    if (!node.particleSystem) return node;
    return {
      ...node,
      spriteRenderer: node.spriteRenderer
        ? {
            ...node.spriteRenderer,
            sprite: sprites[0],
          }
        : null,
      particleSystem: {
        ...node.particleSystem,
        textureSheetAnimation: {
          ...node.particleSystem.textureSheetAnimation,
          enabled: true,
          mode: "Sprites",
          fps: CEL_FPS,
          framesPerSecond: CEL_FPS,
          sprites,
        },
      },
    };
  };

  const nextChildren = (doc.root.children ?? []).map((child, idx) =>
    targetNodeIndex === undefined || targetNodeIndex === idx ? updateNode(child) : child
  );

  return {
    ...doc,
    inlineTextures: nextTextures,
    root: {
      ...doc.root,
      children: nextChildren,
    },
  };
}

export function validateParticleHierarchyJson(rawJson: string): {
  valid: boolean;
  errors: string[];
  parsed?: AuthoredParticleHierarchyDocument;
} {
  if (!rawJson.trim()) {
    return { valid: false, errors: ["ParticleHierarchySpec JSON is empty."] };
  }
  let obj: unknown;
  try {
    obj = JSON.parse(rawJson);
  } catch {
    return {
      valid: false,
      errors: [`Check the JSON syntax and try again.`],
    };
  }
  if (!obj || typeof obj !== "object") {
    return { valid: false, errors: ["Root value must be a JSON object."] };
  }
  const rec = obj as Record<string, unknown>;
  const errors: string[] = [];

  if (rec.schemaVersion !== "1.0") {
    errors.push(`schemaVersion must be "1.0" (received ${JSON.stringify(rec.schemaVersion)}).`);
  }
  if (rec.effectCategory !== "SpellVfx" && rec.effectCategory !== "OngoingStatus") {
    errors.push(
      `effectCategory must be "SpellVfx" or "OngoingStatus" (received ${JSON.stringify(
        rec.effectCategory
      )}).`
    );
  }
  if (!Array.isArray(rec.inlineTextures)) {
    errors.push("inlineTextures must be an array of 50 PPU InlineSpriteSheetSpec items.");
  } else {
    rec.inlineTextures.forEach((tex, idx) => {
      const t = tex as Record<string, unknown>;
      if (Number(t?.pixelsPerUnit) !== 50) {
        errors.push(`inlineTextures[${idx}] ("${String(t?.name ?? "")}") must use pixelsPerUnit: 50.`);
      }
      if (!t?.name || typeof t.name !== "string") {
        errors.push(`inlineTextures[${idx}] is missing a valid string "name".`);
      }
    });
  }

  const walkNode = (node: unknown, path: string) => {
    if (!node || typeof node !== "object") {
      errors.push(`${path} must be an object.`);
      return;
    }
    const n = node as Record<string, unknown>;
    if (!n.name || typeof n.name !== "string") {
      errors.push(`${path} is missing a string "name".`);
    }
    const ps = n.particleSystem as Record<string, unknown> | null | undefined;
    if (ps && typeof ps === "object") {
      const main = ps.main as Record<string, unknown> | undefined;
      const startColor = main?.startColor as Record<string, unknown> | undefined;
      if (startColor && startColor.gradientMode && startColor.gradientMode !== "Fixed") {
        errors.push(
          `${path}.particleSystem.main.startColor.gradientMode must be "Fixed" (got "${String(
            startColor.gradientMode
          )}").`
        );
      }
      const col = ps.colorOverLifetime as Record<string, unknown> | undefined;
      const colGrad = col?.color as Record<string, unknown> | undefined;
      if (colGrad && colGrad.gradientMode !== "Fixed") {
        errors.push(
          `${path}.particleSystem.colorOverLifetime.color.gradientMode must be "Fixed" (got "${String(
            colGrad.gradientMode
          )}").`
        );
      }
    }
    if (Array.isArray(n.children)) {
      n.children.forEach((c, idx) => walkNode(c, `${path}.children[${idx}]`));
    }
  };

  if (!rec.root || typeof rec.root !== "object") {
    errors.push("Missing required root ParticleNodeSpec object.");
  } else {
    walkNode(rec.root, "root");
  }

  return {
    valid: errors.length === 0,
    errors,
    ...(errors.length === 0 ? { parsed: obj as AuthoredParticleHierarchyDocument } : {}),
  };
}

export interface SimulatedPreviewParticle {
  x: number;
  y: number;
  sizePx: number;
  hex: string;
  alpha: number;
  role: VfxEmitterRole;
}

/**
 * Local motion sketch. Unity evaluates actual sheets, scripts and Shuriken emission.
 * for inline 2D `<canvas>` rendering and unit testing.
 */
export function simulateParticlePreviewAtTime(
  doc: AuthoredParticleHierarchyDocument,
  timestampSec: number,
  canvasWidth = 320,
  canvasHeight = 120
): SimulatedPreviewParticle[] {
  const time = quantizeMotionTime(timestampSec);
  const casterX = 44;
  const casterY = canvasHeight - 32;
  const targetX = canvasWidth - 44;
  const targetY = canvasHeight - 32;
  const particles: SimulatedPreviewParticle[] = [];

  const nodes =
    doc.root.children && doc.root.children.length > 0 ? doc.root.children : [doc.root];

  const bolt = nodes.find((n) => (n.missileView?.role ?? n.name) === "Missile");
  const launch = nodes.some((n) => (n.missileView?.role ?? n.name) === "Cast") ? 1 / CEL_FPS : 0;
  const speed = Math.max(0.01, bolt?.missileView?.m_Speed || 6);
  // Match the renderer's standard lane of 150 px at 50 PPU.
  const flightDuration = Math.max(3, Math.round(3 * CEL_FPS / speed)) / CEL_FPS;
  const contact = bolt ? launch + flightDuration : 0;

  for (const node of nodes) {
    if (!node.active || !node.particleSystem) continue;
    const role: VfxEmitterRole =
      node.missileView?.role ??
      (node.name.toLowerCase().includes("cast")
        ? "Cast"
        : node.name.toLowerCase().includes("hit")
        ? "Hit"
        : "Missile");
    const stops = extractStopsFromGradient(node.particleSystem.colorOverLifetime?.color);
    const lifetime = Math.max(0.15, node.particleSystem.main.startLifetime.constant || 0.4);
    const speed = node.particleSystem.main.startSpeed.constant || 0.4;
    const baseSize = Math.max(2, Math.round((node.particleSystem.main.startSize.constant || 1) * 4));
    const burst = node.particleSystem.emission.bursts[0]?.maxCount ?? 0;
    const rate = node.particleSystem.emission.rateOverTime.constant || 0;

    const sampleSteppedStop = (normAge: number): SteppedColorStop => {
      const idx = Math.min(stops.length - 1, Math.max(0, Math.floor(normAge * stops.length)));
      return stops[idx] ?? { hex: "#fff3b0", alpha: 1 };
    };

    if (role === "Cast") {
      if (time < lifetime || node.particleSystem.main.loop) {
        const localT = node.particleSystem.main.loop ? time % lifetime : time;
        const normAge = Math.min(0.999, Math.max(0, localT / lifetime));
        const count = Math.max(4, Math.min(16, burst || Math.round(rate * 0.5) || 6));
        const stop = sampleSteppedStop(normAge);
        for (let i = 0; i < count; i++) {
          const angle = (i / count) * Math.PI * 2;
          const dist = Math.round(localT * speed * 36);
          particles.push({
            x: Math.round(casterX + Math.cos(angle) * dist),
            y: Math.round(casterY + Math.sin(angle) * dist - localT * 10),
            sizePx: baseSize,
            hex: stop.hex,
            alpha: stop.alpha,
            role: "Cast",
          });
        }
      }
    } else if (role === "Missile") {
      if (time >= launch && time < contact) {
        const u = (time - launch) / flightDuration;
        const arcHeight = (node.missileView?.m_Height ?? 0.9) * 38;
        const trailSteps = Math.max(3, Math.min(10, Math.round((rate || 12) * 0.35)));
        for (let s = 0; s < trailSteps; s++) {
          const lagU = Math.max(0, u - s * 0.06);
          const tx = Math.round(casterX + (targetX - casterX) * lagU);
          const ty = Math.round(
            casterY + (targetY - casterY) * lagU - Math.sin(lagU * Math.PI) * arcHeight
          );
          const stop = sampleSteppedStop(s / trailSteps);
          particles.push({
            x: tx,
            y: ty,
            sizePx: Math.max(2, baseSize - Math.floor(s / 3)),
            hex: stop.hex,
            alpha: stop.alpha,
            role: "Missile",
          });
        }
      }
    } else if (role === "Hit") {
      if (time >= contact && time < contact + lifetime) {
        const localT = time - contact;
        const normAge = Math.min(0.999, localT / lifetime);
        const count = Math.max(6, Math.min(18, burst || 10));
        const stop = sampleSteppedStop(normAge);
        for (let i = 0; i < count; i++) {
          const angle = (i / count) * Math.PI * 2 + 0.25;
          const dist = Math.round(localT * speed * 42);
          particles.push({
            x: Math.round(targetX + Math.cos(angle) * dist),
            y: Math.round(targetY + Math.sin(angle) * dist),
            sizePx: baseSize,
            hex: stop.hex,
            alpha: stop.alpha,
            role: "Hit",
          });
        }
      }
    }
  }

  return particles;
}

const QUICK_SCRUB_TIMES = [0.0, 0.25, 0.5, 0.8] as const;

export const ParticleTimelineEditor: React.FC<ParticleTimelineEditorProps> = ({
  value,
  exportedSpriteSheets = [],
  onChange,
  onSaveToCard,
  embedUnity = false,
  spellCardId,
  onScrubInWebGL,
}) => {
  const apolloClient = useAuthoringApolloClient();
  const initialDoc = useMemo<AuthoredParticleHierarchyDocument>(() => {
    const check = validateParticleHierarchyJson(value);
    if (check.valid && check.parsed) {
      return check.parsed;
    }
    return buildPresetParticleHierarchy("ember_fireball", exportedSpriteSheets[0]);
  }, []);

  const [hierarchy, setHierarchy] = useState<AuthoredParticleHierarchyDocument>(initialDoc);
  const [selectedNodeIdx, setSelectedNodeIdx] = useState<number>(0);
  const [scrubTime, setScrubTime] = useState<number>(0.25);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [rawDrawerOpen, setRawDrawerOpen] = useState<boolean>(false);
  const [rawJsonDraft, setRawJsonDraft] = useState<string>(() =>
    value.trim() ? value : JSON.stringify(initialDoc, null, 2)
  );
  const [saving, setSaving] = useState<boolean>(false);

  const [checking, setChecking] = useState(false);
  const [preflight, setPreflight] = useState<{
    draft: string; spellCardId?: string; hierarchyJson?: string; validation?: LuauValidation; error?: string;
  }>();
  const [target, setTarget] = useState("Dreadnaught");
  const [spanSeconds, setSpanSeconds] = useState(2);
  const [showPlayer, setShowPlayer] = useState(false);
  // The studio shares a scrollable space with the sprite editor. Reveal the
  // stage on mount so a seek or target change never pulls it back into view.
  const revealStage = useCallback((stage: HTMLDivElement | null) => {
    stage?.scrollIntoView?.({ block: "start", inline: "nearest" });
  }, []);
  const draft = useRef({json: rawJsonDraft, spellCardId});
  draft.current = {json: rawJsonDraft, spellCardId};
  const checked = preflight?.draft === rawJsonDraft && preflight.spellCardId === spellCardId ? preflight : undefined;
  const scripted = Boolean(hierarchy.luauScript);
  const playerJson = scripted ? checked?.hierarchyJson : rawJsonDraft;
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);

  // Synchronize external `value` changes when valid
  useEffect(() => {
    if (!value.trim()) return;
    setRawJsonDraft(value);
    const check = validateParticleHierarchyJson(value);
    if (check.valid && check.parsed) {
      setHierarchy(check.parsed);
    }
  }, [value]);

  const rawValidation = useMemo(
    () => validateParticleHierarchyJson(rawJsonDraft),
    [rawJsonDraft]
  );

  const commitHierarchyChange = useCallback(
    (nextDoc: AuthoredParticleHierarchyDocument) => {
      setHierarchy(nextDoc);
      const serialized = JSON.stringify(nextDoc, null, 2);
      setRawJsonDraft(serialized);
      onChange(serialized);
      if (!embedUnity && !nextDoc.luauScript) dispatchUnityBridgeCommand({
        action: "load_hierarchy_json",
        hierarchyJson: serialized,
      });
    },
    [embedUnity, onChange]
  );

  const triggerScrubAt = useCallback(
    (nextTimeSec: number, jsonOverride?: string) => {
      const clamped = quantizeMotionTime(Math.min(spanSeconds, nextTimeSec));
      setScrubTime(clamped);
      if (embedUnity || (scripted && !checked?.hierarchyJson)) return;
      const activeJson = checked?.hierarchyJson ?? jsonOverride ?? JSON.stringify(hierarchy, null, 2);
      dispatchUnityBridgeCommand({
        action: "control_particles",
        playbackAction: "simulate",
        simulationTime: clamped,
        time: clamped,
      });
      onScrubInWebGL?.(activeJson, clamped);
    },
    [hierarchy, onScrubInWebGL, embedUnity, scripted, checked, spanSeconds]
  );

  // Use elapsed time so a dropped browser frame never stretches the cast.
  const playhead = useRef(scrubTime);
  useEffect(() => {
    playhead.current = scrubTime;
  }, [scrubTime]);

  useEffect(() => {
    if (!isPlaying) return;
    const start = performance.now() - playhead.current * 1000;
    const activeJson = JSON.stringify(hierarchy);
    let frame = 0;
    let previous = -1;
    const sample = (now: number) => {
      const next = quantizeMotionTime(((now - start) / 1000) % spanSeconds);
      if (previous !== next) {
        previous = next;
        triggerScrubAt(next, activeJson);
      }
      frame = requestAnimationFrame(sample);
    };
    frame = requestAnimationFrame(sample);
    return () => cancelAnimationFrame(frame);
  }, [isPlaying, hierarchy, triggerScrubAt, spanSeconds]);

  // Render crisp 2D pixel preview canvas at `scrubTime`
  const simulatedParticles = useMemo(
    () => hierarchy.luauScript?.source ? [] : simulateParticlePreviewAtTime(hierarchy, scrubTime, 340, 124),
    [hierarchy, scrubTime]
  );

  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) return;

    const w = 340;
    const h = 124;
    canvas.width = w;
    canvas.height = h;
    ctx.imageSmoothingEnabled = false;

    ctx.fillStyle = "#0b0d17";
    ctx.fillRect(0, 0, w, h);

    // Subtle 8px pixel lattice lines
    ctx.strokeStyle = "rgba(255, 255, 255, 0.04)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 16) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, h);
    }
    for (let y = 0; y <= h; y += 16) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(w, y + 0.5);
    }
    ctx.stroke();

    // Caster & Target 2:1 dimetric foot pads
    const drawPad = (cx: number, cy: number, color: string) => {
      ctx!.strokeStyle = color;
      ctx!.lineWidth = 1.5;
      ctx!.beginPath();
      ctx!.moveTo(cx, cy - 8);
      ctx!.lineTo(cx + 16, cy);
      ctx!.lineTo(cx, cy + 8);
      ctx!.lineTo(cx - 16, cy);
      ctx!.closePath();
      ctx!.stroke();
    };
    drawPad(44, h - 32, "#4e5694");
    drawPad(w - 44, h - 32, "#fab982");

    // Draw quantized pixel particles with `#21215c` 1px dark outline
    for (const p of simulatedParticles) {
      if (p.alpha <= 0.01) continue;
      const s = Math.max(2, p.sizePx);
      const px = Math.round(p.x - s / 2);
      const py = Math.round(p.y - s / 2);
      ctx.globalAlpha = Math.max(0.15, p.alpha);
      ctx.fillStyle = "#21215c";
      ctx.fillRect(px - 1, py - 1, s + 2, s + 2);
      ctx.fillStyle = p.hex;
      ctx.fillRect(px, py, s, s);
    }
    ctx.globalAlpha = 1.0;
  }, [simulatedParticles]);

  const emitterNodes = hierarchy.root.children ?? [];
  const activeNode: UnityParticleNodeSpec | undefined =
    emitterNodes[selectedNodeIdx] ?? emitterNodes[0];

  const mutateActiveNode = (updater: (node: UnityParticleNodeSpec) => UnityParticleNodeSpec) => {
    if (!activeNode) return;
    const idx = emitterNodes[selectedNodeIdx] ? selectedNodeIdx : 0;
    const nextChildren = emitterNodes.map((n, i) => (i === idx ? updater(n) : n));
    const hasMissile = nextChildren.some((c) => c.missileView?.role === "Missile");
    commitHierarchyChange({
      ...hierarchy,
      root: {
        ...hierarchy.root,
        missileView: hierarchy.root.missileView
          ? { ...hierarchy.root.missileView, enabled: hasMissile }
          : null,
        children: nextChildren,
      },
    });
  };

  const handleApplyPreset = (presetId: SpellVfxPresetId) => {
    const built = buildPresetParticleHierarchy(presetId, exportedSpriteSheets[0]);
    setSelectedNodeIdx(0);
    commitHierarchyChange(built);
    triggerScrubAt(scrubTime, JSON.stringify(built, null, 2));
  };

  const handleAddRoleNode = (role: VfxEmitterRole) => {
    const defaultTex: UnityInlineTextureEntry = hierarchy.inlineTextures[0] ?? {
      name: "default_spark_50ppu",
      textureId: "default_spark_50ppu",
      base64Png: DEFAULT_PIXEL_SPARK_PNG_BASE64,
      gridCols: 1,
      gridRows: 1,
      pixelsPerUnit: 50,
      framesPerSecond: CEL_FPS,
    };
    const existingStops = activeNode?.particleSystem
      ? extractStopsFromGradient(activeNode.particleSystem.colorOverLifetime.color)
      : SPELL_VFX_PRESETS[0].stops;
    const newNode = buildEmitterNodeSpec({
      role,
      texture: defaultTex,
      stops: existingStops,
    });
    const nextChildren = [...emitterNodes, newNode];
    const nextDoc: AuthoredParticleHierarchyDocument = {
      ...hierarchy,
      inlineTextures: hierarchy.inlineTextures.length ? hierarchy.inlineTextures : [defaultTex],
      root: {
        ...hierarchy.root,
        children: nextChildren,
      },
    };
    commitHierarchyChange(nextDoc);
    setSelectedNodeIdx(nextChildren.length - 1);
  };

  const handleRemoveNode = (idx: number) => {
    if (emitterNodes.length <= 1) return;
    const nextChildren = emitterNodes.filter((_, i) => i !== idx);
    commitHierarchyChange({
      ...hierarchy,
      root: {
        ...hierarchy.root,
        children: nextChildren,
      },
    });
    setSelectedNodeIdx(Math.max(0, Math.min(selectedNodeIdx, nextChildren.length - 1)));
  };

  const activeStops = useMemo(
    () =>
      activeNode?.particleSystem
        ? extractStopsFromGradient(activeNode.particleSystem.colorOverLifetime.color)
        : [{ hex: "#fff3b0", alpha: 1 }],
    [activeNode]
  );

  const updateActiveStops = (nextStops: SteppedColorStop[]) => {
    mutateActiveNode((node) => {
      if (!node.particleSystem) return node;
      return {
        ...node,
        particleSystem: {
          ...node.particleSystem,
          colorOverLifetime: {
            enabled: true,
            color: buildFixedSteppedGradient(nextStops),
          },
        },
      };
    });
  };

  const validateDraft = async () => {
    if (!rawValidation.valid) return;
    if (!scripted) return rawJsonDraft;
    if (checked?.hierarchyJson) return checked.hierarchyJson;
    setChecking(true);
    try {
      const result = await executeProjectActionGql<{
        validation?: LuauValidation;
        hierarchyJson?: string;
      }>(apolloClient, "validate_vfx", {
        hierarchyJson: rawJsonDraft,
        cardKey: spellCardId,
      });
      if (draft.current.json !== rawJsonDraft || draft.current.spellCardId !== spellCardId) return;
      if (result.status >= 400 || !result.validation || !result.hierarchyJson) {
        throw new Error(result.error || "Luau validation failed.");
      }
      setPreflight({ draft: rawJsonDraft, spellCardId, hierarchyJson: result.hierarchyJson, validation: result.validation });
      return result.hierarchyJson;
    } catch (error) {
      setPreflight({ draft: rawJsonDraft, spellCardId, error: error instanceof Error ? error.message : "Could not validate Luau." });
    } finally {
      setChecking(false);
    }
  };

  const openPlayer = async () => {
    if (showPlayer && playerJson) {
      setShowPlayer(false);
      return;
    }
    const json = await validateDraft();
    if (!json) return;
    if (embedUnity) setShowPlayer(true);
    else {
      dispatchUnityBridgeCommand({action: "set_authoring_mode", mode: "vfx_preview", hierarchyJson: json});
      dispatchUnityBridgeCommand({action: "control_particles", playbackAction: "simulate", simulationTime: scrubTime});
      onScrubInWebGL?.(json, scrubTime);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const serialized = await validateDraft();
      if (serialized) await onSaveToCard(serialized);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid="particle-timeline-editor"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 12,
        background: "#15182b",
        color: "#e9ecf8",
        padding: 12,
        borderRadius: 8,
        border: "1px solid #2b3154",
      }}
    >
      {/* Header & Save / WebGL Actions */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <strong style={{ fontSize: 13 }}>
          Spell VFX · 12 FPS cels · 60 FPS motion · 50 PPU
        </strong>
        <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
          <button
            type="button"
            data-testid="vfx-scrub-webgl-btn"
            disabled={checking || !rawValidation.valid}
            onClick={() => void openPlayer()}
            style={{
              fontSize: 12,
              padding: "4px 10px",
              borderRadius: 5,
              border: "1px solid #4e5694",
              background: "#1c2036",
              color: "#fff",
              cursor: "pointer",
            }}
          >
            {showPlayer && playerJson ? "Close Unity" : "Scrub in Unity WebGL"} ({scrubTime.toFixed(2)}s)
          </button>
          <button
            type="button"
            data-testid="vfx-save-to-card-btn"
            disabled={saving || checking || !rawValidation.valid}
            onClick={() => void handleSave()}
            style={{
              fontSize: 12,
              padding: "4px 12px",
              borderRadius: 5,
              border: "1px solid #48a97b",
              background: "#2a6f4e",
              color: "#fff",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {saving ? "Saving…" : "Save VFX to Card"}
          </button>
        </div>
      </div>

      {/* One-Click Authored Spell Presets */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
        <span style={{ fontSize: 11, opacity: 0.85 }}>Presets:</span>
        {SPELL_VFX_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            data-testid={`vfx-preset-${preset.id}`}
            onClick={() => handleApplyPreset(preset.id)}
            style={{
              fontSize: 11,
              padding: "3px 9px",
              borderRadius: 4,
              border:
                hierarchy.root.name === preset.id ? "1px solid #fab982" : "1px solid #343a63",
              background: hierarchy.root.name === preset.id ? "#2f2547" : "#1a1e33",
              color: "#fff",
              cursor: "pointer",
            }}
          >
            {preset.label}
          </button>
        ))}
      </div>

      {scripted && <div style={{display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8}}>
        <button type="button" data-testid="vfx-check-luau" disabled={checking || !rawValidation.valid}
          onClick={() => void validateDraft()}>{checking ? "Checking…" : "Check Luau"}</button>
        {checked?.error ? <span role="alert" style={{color:"#ffb88b"}}>{checked.error}</span> :
          <span role="status">{checked?.validation
            ? "Luau probes · " + summarizeLuauValidation(checked.validation)
            : "Check the script before previewing. Saving repeats this check."}</span>}
      </div>}
      {embedUnity && showPlayer && playerJson && rawValidation.valid &&
        <div ref={revealStage} style={{display: "grid", gap: 6}}>
          <label style={{display: "flex", gap: 8, alignItems: "center"}}>Review target{" "}
            <select style={{width: "auto"}} value={target} onChange={e => setTarget(e.target.value)}>
              {["Floating Eye", "Bogling", "Cat", "Dryad", "Dreadnaught", "Tank Demon"].map(actor =>
                <option key={actor}>{actor}</option>)}
            </select>
          </label>
          <VfxAuthoring hierarchyJson={playerJson} spellCardId={spellCardId} target={target} simulationTime={scrubTime} height={360} />
        </div>}

      {/* 60 FPS timeline + Live 2D Pixel Preview Canvas */}
      <div
        style={{
          display: "flex",
          gap: 12,
          flexWrap: "wrap",
          background: "#0f1221",
          padding: 10,
          borderRadius: 6,
          border: "1px solid #262b47",
        }}
      >
        <div hidden={Boolean(hierarchy.luauScript?.source || (showPlayer && playerJson))}>
          <canvas
            ref={previewCanvasRef}
            data-testid="vfx-preview-canvas"
            width={340}
            height={124}
            style={{
              width: 340,
              height: 124,
              borderRadius: 5,
              border: "1px solid #2c3152",
              imageRendering: "pixelated",
              background: "#0b0d17",
            }}
          />
          <div style={{ fontSize: 11, opacity: 0.78 }}>
            Motion sketch ·{" "}
            <strong data-testid="vfx-preview-particle-count">{simulatedParticles.length}</strong>{" "}
            particles · Cel {Math.floor(scrubTime * CEL_FPS + 1e-6) + 1}
          </div>
        </div>

        <div style={{ flex: "1 1 250px", display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <button
              type="button"
              data-testid="vfx-play-pause-btn"
              onClick={() => setIsPlaying((p) => !p)}
              style={{
                fontSize: 12,
                padding: "3px 10px",
                borderRadius: 4,
                background: isPlaying ? "#6b3e26" : "#222845",
                border: "1px solid #4e5694",
                color: "#fff",
                cursor: "pointer",
              }}
            >
              {isPlaying ? "Pause" : "Play"}
            </button>
            {[-1, 1].map((direction) => (
              <button
                key={direction}
                type="button"
                aria-label={direction < 0 ? "Previous cel" : "Next cel"}
                style={{ color: "#fff", background: "#15182b", border: "1px solid #353b63", padding: "2px 6px", cursor: "pointer" }}
                onClick={() => {
                  setIsPlaying(false);
                  const cel = Math.floor(scrubTime * CEL_FPS + 1e-6);
                  triggerScrubAt((cel + direction) / CEL_FPS);
                }}
              >
                {direction < 0 ? "− Cel" : "+ Cel"}
              </button>
            ))}
            <span style={{ fontSize: 12 }}>Quick preview</span>
            {QUICK_SCRUB_TIMES.map((qt) => (
              <button
                key={qt}
                type="button"
                data-testid={`vfx-quick-scrub-${qt}`}
                onClick={() => {
                  setIsPlaying(false);
                  triggerScrubAt(qt);
                }}
                style={{
                  fontSize: 11,
                  padding: "2px 7px",
                  borderRadius: 4,
                  border:
                    Math.abs(scrubTime - qt) < 0.01 ? "1px solid #fab982" : "1px solid #353b63",
                  background: Math.abs(scrubTime - qt) < 0.01 ? "#2e2444" : "#15182b",
                  color: "#fff",
                  cursor: "pointer",
                }}
              >
                [{qt.toFixed(qt === 0.25 ? 2 : 1)}s]
              </button>
            ))}
          </div>

          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
            <span style={{whiteSpace: "nowrap"}}>Time (1/60 s)</span>
            <input
              type="range"
              data-testid="vfx-timeline-slider"
              min={0}
              max={spanSeconds}
              step={1 / MOTION_FPS}
              value={quantizeMotionTime(scrubTime)}
              onChange={(e) => {
                setIsPlaying(false);
                triggerScrubAt(quantizeMotionTime(Number(e.target.value)));
              }}
              style={{ flex: 1, minWidth: 0 }}
            />
            <code style={{ minWidth: 44 }}>{scrubTime.toFixed(3)}s</code>
            <select aria-label="Timeline duration" style={{width: "auto"}} value={spanSeconds}
              onChange={e => {
                const next = Number(e.target.value);
                setSpanSeconds(next);
                if (scrubTime > next) triggerScrubAt(next);
              }}>
              {[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n}s</option>)}
            </select>
          </label>

          {/* 50 PPU Inline Sprite Sheet Binding */}
          <div
            style={{
              background: "#15182b",
              padding: 8,
              borderRadius: 5,
              border: "1px solid #2b3154",
              fontSize: 11,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>Sprite sheets · 50 PPU</strong>
              <span>{hierarchy.inlineTextures.length} bound</span>
            </div>
            {exportedSpriteSheets.length > 0 ? (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                {exportedSpriteSheets.map((sheet, idx) => (
                  <button
                    key={`${sheet.name}-${idx}`}
                    type="button"
                    data-testid={`bind-sprite-sheet-${idx}`}
                    onClick={() => {
                      const nextDoc = bindInlineSpriteSheetToHierarchy(
                        hierarchy,
                        sheet,
                        selectedNodeIdx
                      );
                      commitHierarchyChange(nextDoc);
                    }}
                    style={{
                      fontSize: 11,
                      padding: "3px 8px",
                      borderRadius: 4,
                      background: "#1c3b3a",
                      border: "1px solid #00f5d4",
                      color: "#d4fff8",
                      cursor: "pointer",
                    }}
                  >
                    Bind &quot;{sheet.name}&quot; ({sheet.gridCols}x{sheet.gridRows} @ 50 PPU, 12 FPS)
                  </button>
                ))}
              </div>
            ) : (
              <div style={{ marginTop: 4, opacity: 0.72 }}>
                Export a 50-PPU sheet from the Pixel Canvas Editor above to bind custom multi-frame
                sprites into `inlineTextures`.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Visual Node & Emitter Inspector */}
      <div
        style={{
          display: "flex",
          gap: 12,
          flexWrap: "wrap",
          background: "#0f1221",
          padding: 10,
          borderRadius: 6,
          border: "1px solid #262b47",
        }}
      >
        {/* Emitter Node List */}
        <div style={{ flex: "0 0 200px", display: "flex", flexDirection: "column", gap: 6 }}>
          <strong style={{ fontSize: 12 }}>Emitter Nodes</strong>
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
            {(["Cast", "Missile", "Hit"] as const).map((role) => (
              <button
                key={role}
                type="button"
                data-testid={`add-vfx-node-${role.toLowerCase()}`}
                onClick={() => handleAddRoleNode(role)}
                style={{ fontSize: 11, padding: "2px 7px" }}
              >
                + {role}
              </button>
            ))}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {emitterNodes.map((node, idx) => (
              <div
                key={`${node.name}-${idx}`}
                onClick={() => setSelectedNodeIdx(idx)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "4px 8px",
                  borderRadius: 4,
                  background: idx === selectedNodeIdx ? "#2c335c" : "#15182b",
                  border: idx === selectedNodeIdx ? "1px solid #fab982" : "1px solid #2b3154",
                  cursor: "pointer",
                  fontSize: 12,
                }}
              >
                <span>
                  {node.name} ({node.missileView?.role ?? "Node"})
                </span>
                {emitterNodes.length > 1 && (
                  <button
                    type="button"
                    data-testid={`remove-vfx-node-${idx}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRemoveNode(idx);
                    }}
                    style={{ fontSize: 10, padding: "0 5px" }}
                  >
                    ✕
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Selected Node Parameter Inspector */}
        {activeNode?.particleSystem && (
          <div style={{ flex: "1 1 360px", display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10, fontSize: 12 }}>
              <label>
                Duration (s):
                <input
                  type="number"
                  step={0.1}
                  min={0.2}
                  max={10}
                  value={activeNode.particleSystem.main.duration}
                  onChange={(e) => {
                    const val = Math.max(0.2, Number(e.target.value) || 0.2);
                    mutateActiveNode((n) => ({
                      ...n,
                      particleSystem: n.particleSystem
                        ? {
                            ...n.particleSystem,
                            main: { ...n.particleSystem.main, duration: val },
                          }
                        : null,
                    }));
                  }}
                  style={{ width: 60, marginLeft: 4 }}
                />
              </label>

              <label style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <input
                  type="checkbox"
                  checked={activeNode.particleSystem.main.loop}
                  onChange={(e) => {
                    const loop = e.target.checked;
                    mutateActiveNode((n) => ({
                      ...n,
                      particleSystem: n.particleSystem
                        ? {
                            ...n.particleSystem,
                            main: { ...n.particleSystem.main, loop, prewarm: loop },
                          }
                        : null,
                    }));
                  }}
                />
                Looping
              </label>

              <label>
                Lifetime (s):
                <input
                  type="number"
                  step={0.05}
                  min={0.1}
                  max={5}
                  value={activeNode.particleSystem.main.startLifetime.constant}
                  onChange={(e) => {
                    const val = Math.max(0.1, Number(e.target.value) || 0.4);
                    mutateActiveNode((n) => ({
                      ...n,
                      particleSystem: n.particleSystem
                        ? {
                            ...n.particleSystem,
                            main: {
                              ...n.particleSystem.main,
                              startLifetime: constantCurve(val),
                            },
                          }
                        : null,
                    }));
                  }}
                  style={{ width: 60, marginLeft: 4 }}
                />
              </label>

              <label>
                Speed:
                <input
                  type="number"
                  step={0.1}
                  min={0}
                  max={20}
                  value={activeNode.particleSystem.main.startSpeed.constant}
                  onChange={(e) => {
                    const val = Math.max(0, Number(e.target.value) || 0);
                    mutateActiveNode((n) => ({
                      ...n,
                      particleSystem: n.particleSystem
                        ? {
                            ...n.particleSystem,
                            main: { ...n.particleSystem.main, startSpeed: constantCurve(val) },
                          }
                        : null,
                    }));
                  }}
                  style={{ width: 56, marginLeft: 4 }}
                />
              </label>

              <label>
                Size:
                <input
                  type="number"
                  step={0.1}
                  min={0.1}
                  max={10}
                  value={activeNode.particleSystem.main.startSize.constant}
                  onChange={(e) => {
                    const val = Math.max(0.1, Number(e.target.value) || 1);
                    mutateActiveNode((n) => ({
                      ...n,
                      particleSystem: n.particleSystem
                        ? {
                            ...n.particleSystem,
                            main: { ...n.particleSystem.main, startSize: constantCurve(val) },
                          }
                        : null,
                    }));
                  }}
                  style={{ width: 56, marginLeft: 4 }}
                />
              </label>

              <label>
                Rate/s:
                <input
                  type="number"
                  step={1}
                  min={0}
                  max={128}
                  value={activeNode.particleSystem.emission.rateOverTime.constant}
                  onChange={(e) => {
                    const val = Math.max(0, Number(e.target.value) || 0);
                    mutateActiveNode((n) => ({
                      ...n,
                      particleSystem: n.particleSystem
                        ? {
                            ...n.particleSystem,
                            emission: {
                              ...n.particleSystem.emission,
                              rateOverTime: constantCurve(val),
                            },
                          }
                        : null,
                    }));
                  }}
                  style={{ width: 56, marginLeft: 4 }}
                />
              </label>

              <label>
                Burst:
                <input
                  type="number"
                  step={1}
                  min={0}
                  max={128}
                  value={activeNode.particleSystem.emission.bursts[0]?.maxCount ?? 0}
                  onChange={(e) => {
                    const count = Math.max(0, Math.round(Number(e.target.value) || 0));
                    mutateActiveNode((n) => ({
                      ...n,
                      particleSystem: n.particleSystem
                        ? {
                            ...n.particleSystem,
                            emission: {
                              ...n.particleSystem.emission,
                              bursts:
                                count > 0
                                  ? [
                                      {
                                        time: 0,
                                        minCount: count,
                                        maxCount: count,
                                        cycleCount: 1,
                                        repeatInterval: 0.01,
                                        probability: 1.0,
                                      },
                                    ]
                                  : [],
                            },
                          }
                        : null,
                    }));
                  }}
                  style={{ width: 56, marginLeft: 4 }}
                />
              </label>

              <label>
                Shape:
                <select
                  data-testid="vfx-shape-select"
                  value={activeNode.particleSystem.shape.shapeType}
                  onChange={(e) => {
                    const shapeType = e.target.value as VfxEmitterShape;
                    mutateActiveNode((n) => ({
                      ...n,
                      particleSystem: n.particleSystem
                        ? {
                            ...n.particleSystem,
                            shape: { ...n.particleSystem.shape, shapeType },
                          }
                        : null,
                    }));
                  }}
                  style={{ marginLeft: 4, background: "#15182b", color: "#fff" }}
                >
                  <option value="Circle">Circle</option>
                  <option value="Cone">Cone</option>
                  <option value="Box">Box</option>
                  <option value="Edge">Edge</option>
                </select>
              </label>
            </div>

            {/* Stepped Color Stops (`gradientMode: "Fixed"` enforced) */}
            <div
              style={{
                background: "#15182b",
                padding: 8,
                borderRadius: 5,
                border: "1px solid #2b3154",
                fontSize: 12,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong>Stepped palette</strong>
                <button
                  type="button"
                  data-testid="add-color-stop-btn"
                  disabled={activeStops.length >= 8}
                  onClick={() =>
                    updateActiveStops([...activeStops, { hex: "#fab982", alpha: 1.0 }])
                  }
                  style={{ fontSize: 11, padding: "2px 8px" }}
                >
                  + Color Stop
                </button>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 6 }}>
                {activeStops.map((stop, sIdx) => (
                  <div
                    key={sIdx}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 4,
                      padding: "3px 6px",
                      background: "#0e101d",
                      borderRadius: 4,
                      border: "1px solid #323861",
                    }}
                  >
                    <input
                      type="color"
                      aria-label={`Color stop ${sIdx + 1}`}
                      value={stop.hex}
                      onChange={(e) => {
                        const next = activeStops.map((s, i) =>
                          i === sIdx ? { ...s, hex: e.target.value } : s
                        );
                        updateActiveStops(next);
                      }}
                    />
                    <input
                      type="number"
                      step={0.05}
                      min={0}
                      max={1}
                      title="Alpha (0..1)"
                      aria-label={`Opacity for color stop ${sIdx + 1}`}
                      value={stop.alpha}
                      onChange={(e) => {
                        const alpha = Math.max(0, Math.min(1, Number(e.target.value)));
                        const next = activeStops.map((s, i) =>
                          i === sIdx ? { ...s, alpha } : s
                        );
                        updateActiveStops(next);
                      }}
                      style={{ width: 48, fontSize: 11 }}
                    />
                    {activeStops.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          updateActiveStops(activeStops.filter((_, i) => i !== sIdx))
                        }
                        style={{ fontSize: 10, padding: "0 4px" }}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Collapsible Raw JSON Drawer + Instant Schema Validation */}
      <div
        style={{
          background: "#0f1221",
          padding: 8,
          borderRadius: 6,
          border: "1px solid #262b47",
        }}
      >
        <button
          type="button"
          data-testid="toggle-raw-vfx-json-btn"
          onClick={() => setRawDrawerOpen((o) => !o)}
          style={{
            background: "transparent",
            border: "none",
            color: "#fab982",
            fontSize: 12,
            cursor: "pointer",
            padding: 0,
            fontWeight: 600,
          }}
        >
          {rawDrawerOpen ? "▼ Hide" : "▶ Show"} hierarchy JSON{" "}
          {rawValidation.valid ? "(Schema v1.0)" : `(${rawValidation.errors.length} Schema Error)`}
        </button>

        {!rawValidation.valid && (
          <div
            role="alert"
            data-testid="vfx-json-validation-errors"
            style={{
              marginTop: 6,
              padding: "6px 8px",
              background: "#361822",
              border: "1px solid #b5485d",
              borderRadius: 4,
              color: "#ffb4c0",
              fontSize: 11,
            }}
          >
            {rawValidation.errors.map((err, i) => (
              <div key={i}>• {err}</div>
            ))}
          </div>
        )}

        {rawDrawerOpen && (
          <textarea
            data-testid="vfx-raw-json-textarea"
            rows={10}
            value={rawJsonDraft}
            onChange={(e) => {
              const nextRaw = e.target.value;
              setRawJsonDraft(nextRaw);
              const check = validateParticleHierarchyJson(nextRaw);
              if (check.valid && check.parsed) {
                setHierarchy(check.parsed);
                onChange(nextRaw);
              }
            }}
            style={{
              marginTop: 8,
              width: "100%",
              fontFamily: "monospace",
              fontSize: 11,
              background: "#0b0d17",
              color: "#d9e2ff",
              border: "1px solid #2b3154",
              borderRadius: 5,
              padding: 8,
            }}
          />
        )}
      </div>
    </div>
  );
};

export default ParticleTimelineEditor;
