import { getServerConfig } from "./config";

export interface UnityVfxFrameMetrics {
  ms: number;
  phase: string;
  activeParticles: number;
  occupiedPixels: number;
  headPixels?: number;
  headCel?: number;
  headCenterPx?: [number, number] | null;
  targetOffsetPx?: [number, number];
  occupiedPixelPct: number;
  effectToActorSizeRatio: number;
  compositeToActorSizeRatio?: number;
  effectBoundsPx?: { x: number; y: number; w: number; h: number };
  centroidPx?: [number, number];
  inFilmstrip?: boolean;
  actorCoveragePct?: number;
  opaqueActorPct?: number;
  clipped?: boolean;
  base64Png?: string;
}

export interface UnityVfxMetrics {
  effectToActorSizeRatio: number;
  texelToScreenRatio: number;
  caster?: string;
  target?: string;
  actorSizePx?: number;
  maxFlightStepPx?: number;
  playback?: "hierarchy" | "events" | "plan";
  scriptApi?: number;
  nativeAbi?: number;
  motionFps?: number;
  celFps?: number;
  contacts?: number;
  planHooks?: number;
  cues?: Array<{kind: string; name: string; tick: number; ticks: number; ms: number; slot: number; delivered: boolean}>;
  eventTrace?: Array<{phase: string; tick: number; progress: number; commands: number}>;
  staticReferenceActors?: boolean;
  minHeadPixels?: number;
  peakHeadPixels?: number;
  castPixels?: number;
  peakImpactPixels?: number;
  clippedFrames?: number;
  peakActorCoveragePct?: number;
  peakOpaqueActorPct?: number;
  loopSeamChangedPixels?: number;
  emptyLoopFrames?: number;
  peakActiveParticles: number;
  peakOccupiedPixels: number;
  peakOccupiedPixelPct: number;
  visibleFrames: number;
  visibleFlightFrames: number;
  apparentVelocityPxPerSec: number;
  totalFlightTravelPx: number;
  afterEndOccupiedPixels: number;
  warnings: string[];
}

export interface UnityVfxFilmstripResponse {
  ok: boolean;
  renderer?: string;
  effectCategory?: string;
  durationSeconds?: number;
  width: number;
  height: number;
  panelWidth: number;
  panelHeight: number;
  columns?: number;
  rows?: number;
  fps?: number;
  filmstripBase64Png: string;
  animatedWebpBase64?: string;
  filmstripPath?: string | null;
  animatedWebpPath?: string | null;
  metricsPath?: string | null;
  frames?: UnityVfxFrameMetrics[];
  metrics: UnityVfxMetrics;
}

export async function requestHandPng(payload: string): Promise<Buffer> {
  const endpoint = getServerConfig().authoring.handCardRendererUrl;
  const response = await fetch(endpoint.replace(/\/$/, "") + "/render", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: payload,
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error("The hand renderer is temporarily unavailable.");
  if (!response.headers.get("content-type")?.startsWith("image/png")) {
    throw new Error("Invalid hand renderer response.");
  }
  return Buffer.from(await response.arrayBuffer());
}

export async function requestVfxFilmstrip(payload: {
  spellCardId?: string;
  hierarchyJson: string;
  caster?: string;
  target?: string;
  effectCategory: string;
  durationSeconds: number;
  frameCount?: number;
  fps?: number;
  panelWidth?: number;
  panelHeight?: number;
  columns?: number;
  includeFrames?: boolean;
}): Promise<UnityVfxFilmstripResponse> {
  const endpoint = getServerConfig().authoring.handCardRendererUrl;
  const response = await fetch(endpoint.replace(/\/$/, "") + "/render-vfx", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`Unity VFX filmstrip renderer unavailable (${response.status}).`);
  const parsed = (await response.json()) as UnityVfxFilmstripResponse;
  if (!parsed?.ok || !parsed.filmstripBase64Png) {
    throw new Error("Unity VFX renderer returned an empty filmstrip.");
  }
  return parsed;
}
