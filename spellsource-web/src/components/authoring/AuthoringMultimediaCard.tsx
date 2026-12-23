import {FiCopy} from "@react-icons/all-files/fi/FiCopy";
import {FiCheck} from "@react-icons/all-files/fi/FiCheck";
import {FiPlay} from "@react-icons/all-files/fi/FiPlay";
import {FiAlertCircle} from "@react-icons/all-files/fi/FiAlertCircle";
import replyStyle from "./ToolReply.module.css";
import inviteStyle from "./InviteReply.module.css";
import {humanizeArtifactTitle} from "../../lib/authoring-artifact-title";
import {toolActivity} from "../../lib/authoring-activity";
import {sanitizeWorkshopErrorText} from "../../lib/authoring-error-display";
import {ArtworkResults, type ArtworkReplyItem} from "./ArtworkReply";
import DeckReplies, {CardResults, type ReplyDeck} from "./DeckReply";
import BespritedArtwork, {
  BespritedArtifactCard,
  ReopenArtwork,
  type BespritedStrokeDiffPayload,
  type SharedWidgetDescriptor,
} from "./BespritedArtwork";
import MatchReply, {type MatchSetup} from "./MatchReply";
import TestReply from "./TestReply";
import LargeCardPreview from "./LargeCardPreview";
import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  ArtVariationBadgeEntry,
  AuthoringCardDesc,
  AuthoringGameSnapshot,
  AuthoringLiveSession,
  CardsMap,
  ParticleHierarchySpec,
  PlayableMatchSnapshot,
  SandboxValidationReport,
  SnapshotCompatibilityMode,
} from "../../lib/authoring-types";
import {
  UnityBridgeController,
  getSharedUnityBridgeController,
  normalizeUnityBridgeCommand,
  type NormalizedUnityBridgeCommand,
} from "./UnityBridgeController";

export const AUTHORING_MULTIMEDIA_TOOL_NAMES = [
  "upsert_cards",
  "patch_project_state",
  "compile_card_script",
  "inspect_project_and_catalogue",
  "validate_and_test_cards",
  "execute_sandbox_check",
  "generate_card_art_variations",
  "generate_card_set_art",
  "run_comfy_workflow",
  "search_reference_art",
  "edit_aseprite_asset",
  "build_spell_vfx",
  "author_art_and_vfx",
  "manage_game_session",
  "manage_collection_decks_and_invites",
] as const;

export type AuthoringMultimediaToolName =
  | (typeof AUTHORING_MULTIMEDIA_TOOL_NAMES)[number]
  | (string & {});

export interface MultimediaImageItem {
  id?: string;
  kind?:
    | "card_preview"
    | "pixel_art"
    | "aseprite_sheet"
    | "vfx_preview"
    | "qr_invite"
    | (string & {});
  mimeType?: string;
  url?: string;
  dataUrl?: string;
  base64?: string;
  title?: string;
  alt?: string;
  metadata?: {joinUrl?: string};
  cardKey?: string;
  badge?: string;
  seed?: number;
  width?: number;
  height?: number;
}

export interface MultimediaResourceItem {
  uri?: string;
  title?: string;
  mimeType?: string;
  kind?: "card_desc" | "groovy_test" | "decklist" | "design_audit" | (string & {});
  text?: string;
  data?: unknown;
}

export interface MultimediaPvpInvitePayload {
  roomCode?: string;
  joinUrl: string;
  qrCodeDataUrl?: string;
  qrPngBase64?: string;
  qrUrl?: string;
  expiresAt?: string;
  expiresInSeconds?: number;
  playerKey?: string;
  playerSecret?: string;
}

export interface MultimediaDesignAuditPayload {
  summary?: string;
  asfan?: Record<string, number>;
  nwoCommonComplexityScore?: number;
  nwoStatus?: "PASS" | "WARN" | "EXCEEDED" | (string & {});
  commonFlags?: string[];
  skeletonGaps?: string[];
  recommendations?: string[];
}

export interface AuthoringMultimediaCallbacks {
  restoredToolIds?: ReadonlySet<string>;
  bridgeController?: UnityBridgeController;
  onWebglCommands?: (
    commands: NormalizedUnityBridgeCommand[],
    toolCallId: string
  ) => void;
  onCardsPatched?: (revisionId: string, cardsMap: CardsMap) => void;
  onAssignArtBadge?: (badge: ArtVariationBadgeEntry) => void;
  onDeriveArtBadge?: (badge: ArtVariationBadgeEntry) => void;
  onRestoreRevision?: (revisionId: string) => void;
  onOpenSnapshot?: (snapshotId: string, mode: SnapshotCompatibilityMode) => void;
  onLiveSessionStarted?: (session: AuthoringLiveSession) => void;
  onArtGridReceived?: (items: ArtVariationBadgeEntry[]) => void;
}

export interface AuthoringMultimediaCardProps extends AuthoringMultimediaCallbacks {
  toolName: AuthoringMultimediaToolName;
  toolCallId: string;
  args?: Record<string, unknown>;
  result?: Record<string, unknown> | null;
  status?: { type: string };
}

const TOOL_TITLES: Record<string, string> = {
  upsert_cards: "Card Patch",
  compile_card_script: "Card script",
  patch_project_state: "Project State Patch",
  inspect_project_and_catalogue: "Project & Catalogue Inspection",
  validate_and_test_cards: "Isolated Sandbox JUnit 6 & JIT Verification",
  execute_sandbox_check: "Sandbox Verification & Design Check",
  generate_card_art_variations: "Artwork",
  run_comfy_workflow: "Artwork",
  search_reference_art: "Reference Art Grounding",
  generate_card_set_art: "Card Set Artwork",
  edit_aseprite_asset: "Besprited Pixel & 50-PPU Pivot",
  build_spell_vfx: "Spell VFX Hierarchy (10 FPS Stepped)",
  author_art_and_vfx: "Pixel Art & Spell VFX Studio",
  manage_game_session: "Live Battlefield Session & Snapshots",
  manage_collection_decks_and_invites: "Collection Decks & PvP Match Invite",
};

const dispatchedToolCallRegistry = new Set<string>();

export function resetDispatchedMultimediaToolCalls(): void {
  dispatchedToolCallRegistry.clear();
}

export function resolveMultimediaImageSrc(item: {
  url?: string;
  dataUrl?: string;
  base64?: string;
  mimeType?: string;
}): string | null {
  if (typeof item.dataUrl === "string" && item.dataUrl.length > 0) {
    return item.dataUrl;
  }
  if (typeof item.url === "string" && item.url.length > 0) {
    return item.url;
  }
  if (typeof item.base64 === "string" && item.base64.length > 0) {
    if (item.base64.startsWith("data:")) {
      return item.base64;
    }
    const mime = item.mimeType || "image/png";
    return `data:${mime};base64,${item.base64}`;
  }
  return null;
}

export function extractWebglCommandsFromToolResult(
  result: Record<string, unknown> | null | undefined
): NormalizedUnityBridgeCommand[] {
  if (!result || typeof result !== "object") return [];
  const rawList: Record<string, unknown>[] = [];

  if (Array.isArray(result.webglCommands)) {
    for (const cmd of result.webglCommands) {
      if (cmd && typeof cmd === "object") {
        rawList.push(cmd as Record<string, unknown>);
      }
    }
  }

  if (result.webglCommand && typeof result.webglCommand === "object") {
    rawList.push(result.webglCommand as Record<string, unknown>);
  }

  const structured =
    result.structured && typeof result.structured === "object"
      ? (result.structured as Record<string, unknown>)
      : null;

  if (structured) {
    if (Array.isArray(structured.webglCommands)) {
      for (const cmd of structured.webglCommands) {
        if (cmd && typeof cmd === "object") {
          rawList.push(cmd as Record<string, unknown>);
        }
      }
    }
    if (structured.webglCommand && typeof structured.webglCommand === "object") {
      rawList.push(structured.webglCommand as Record<string, unknown>);
    }
  }

  return rawList.map((cmd) => normalizeUnityBridgeCommand(cmd));
}



async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function formatArtBadgeTitle(
  badge: string | undefined,
  cardKey: string | undefined,
  showCardName: boolean
): string | undefined {
  const cleanBadge = badge?.trim();
  if (!cleanBadge) return undefined;
  if (showCardName && cardKey && cardKey !== "active") {
    return `${cleanBadge} · ${humanizeArtifactTitle(cardKey)}`;
  }
  return cleanBadge;
}

/**
 * Extracts completed, batchable user-facing ArtworkReplyItem entries from a
 * generation tool result (`generate_card_art_variations`, `generate_card_set_art`,
 * `run_comfy_workflow`) so multiple calls in one assistant turn can be batched
 * together into a single grid without thinking/working steps splitting them up.
 */
export function extractBatchableArtReplyItems(
  toolName: string,
  args: Record<string, unknown> | undefined,
  rawResult: unknown
): ArtworkReplyItem[] | null {
  if (
    toolName !== "generate_card_art_variations" &&
    toolName !== "generate_card_set_art" &&
    toolName !== "run_comfy_workflow"
  ) {
    return null;
  }
  if (toolActivity(toolName, args)) return null;
  if (!rawResult || typeof rawResult !== "object") return null;
  const result = rawResult as Record<string, unknown>;
  const structured =
    result.structured && typeof result.structured === "object"
      ? (result.structured as Record<string, unknown>)
      : null;
  const content = structured ?? result;
  if (typeof content.error === "string" || typeof result.error === "string") return null;

  const rawItems = result.items ?? structured?.items;
  const artItems = Array.isArray(rawItems) ? (rawItems as ArtVariationBadgeEntry[]) : [];
  if (artItems.length > 0) {
    const distinctCards = new Set(artItems.map((i) => i.cardKey).filter(Boolean)).size;
    return artItems.map((item, idx) => ({
      key: `${item.badge || "art"}-${item.sha256 || idx}`,
      src: item.artUrl,
      card: item.cardKey,
      sha256: item.sha256,
      title: formatArtBadgeTitle(item.badge, item.cardKey, distinctCards > 1),
      alt:
        (typeof args?.brief === "string" && args.brief) ||
        item.cardKey ||
        item.prompt ||
        "Generated artwork",
      prompt: item.prompt,
    }));
  }

  if (content.kind === "data-comfyArt") {
    const urls = Array.isArray(content.urls)
      ? content.urls.filter((u): u is string => typeof u === "string")
      : [];
    const prompt = typeof content.prompt === "string" ? content.prompt : undefined;
    if (urls.length > 0) {
      return urls.map((src, i) => ({
        key: `${src}-${i}`,
        src,
        alt: prompt || "Concept art",
        prompt,
        painted: true,
      }));
    }
  }
  return null;
}

export interface VfxPreviewPayload {
  renderer?: string;
  filmstripUrl?: string;
  animatedUrl?: string;
  width?: number;
  height?: number;
  panelWidth?: number;
  panelHeight?: number;
  metrics?: {
    effectToActorSizeRatio?: number;
    peakActiveParticles?: number;
    visibleFlightFrames?: number;
    apparentVelocityPxPerSec?: number;
    afterEndOccupiedPixels?: number;
    warnings?: string[];
  };
}

function VfxFilmstripPreview({
  title,
  preview,
  fallbackSrc,
  onOpenWebgl,
}: {
  title: string;
  preview: VfxPreviewPayload;
  fallbackSrc?: string | null;
  onOpenWebgl?: () => void;
}) {
  const animatedSrc = preview.animatedUrl || null;
  const filmstripSrc = preview.filmstripUrl || fallbackSrc || null;
  const [mode, setMode] = useState<"animated" | "filmstrip">(animatedSrc ? "animated" : "filmstrip");
  const activeSrc = mode === "animated" && animatedSrc ? animatedSrc : filmstripSrc;
  const canToggle = Boolean(animatedSrc && filmstripSrc);
  const m = preview.metrics;
  const warnings = m?.warnings ?? [];
  if (!activeSrc) return null;
  return (
    <div
      data-testid="vfx-filmstrip-preview"
      data-view-mode={mode}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        padding: 8,
        borderRadius: 6,
        background: "#141726",
        border: "1px solid #353c61",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: "#e8ecf8" }}>{title}</span>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {canToggle && (
            <button
              type="button"
              data-testid="vfx-preview-toggle"
              onClick={() => setMode((prev) => (prev === "animated" ? "filmstrip" : "animated"))}
              style={{
                fontSize: 11,
                padding: "2px 7px",
                borderRadius: 4,
                background: "#222844",
                border: "1px solid #485386",
                color: "#dce3f9",
                cursor: "pointer",
              }}
            >
              {mode === "animated" ? "Filmstrip" : "Animated"}
            </button>
          )}
          {onOpenWebgl && (
            <button
              type="button"
              data-testid="multimedia-preview-vfx-btn"
              onClick={onOpenWebgl}
              style={{
                fontSize: 11,
                padding: "2px 7px",
                borderRadius: 4,
                background: "#312454",
                border: "1px solid #7c5cd6",
                color: "#fff",
                cursor: "pointer",
              }}
            >
              WebGL
            </button>
          )}
        </div>
      </div>
      <button
        type="button"
        onClick={() => canToggle && setMode((prev) => (prev === "animated" ? "filmstrip" : "animated"))}
        aria-label={canToggle ? `Toggle ${title} between animated and filmstrip view` : title}
        style={{
          padding: 0,
          border: 0,
          background: "transparent",
          cursor: canToggle ? "pointer" : "default",
          textAlign: "left",
        }}
      >
        <img
          src={activeSrc}
          alt={`${title} (${mode})`}
          loading="lazy"
          decoding="async"
          style={{
            display: "block",
            width: "100%",
            maxWidth: mode === "filmstrip" ? 768 : 384,
            height: "auto",
            borderRadius: 4,
            imageRendering: "pixelated",
          }}
        />
      </button>
      {m && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 10px", fontSize: 11, color: "#a9b4d6" }}>
          {typeof m.effectToActorSizeRatio === "number" && <span>Scale {m.effectToActorSizeRatio}× actor</span>}
          {typeof m.peakActiveParticles === "number" && <span>Peak {m.peakActiveParticles} particles</span>}
          {typeof m.visibleFlightFrames === "number" && m.visibleFlightFrames > 0 && (
            <span>{m.visibleFlightFrames} flight frames</span>
          )}
          {typeof m.apparentVelocityPxPerSec === "number" && m.apparentVelocityPxPerSec > 0 && (
            <span>{Math.round(m.apparentVelocityPxPerSec)} px/s</span>
          )}
          {warnings.length > 0 && (
            <span style={{ color: "#f6b88e" }}>Check: {warnings.join(", ")}</span>
          )}
        </div>
      )}
    </div>
  );
}

const AuthoringMultimediaCard: React.FC<AuthoringMultimediaCardProps> = ({
  toolName,
  toolCallId,
  args,
  result,
  status,
  restoredToolIds,
  bridgeController,
  onWebglCommands,
  onCardsPatched,
  onAssignArtBadge: _onAssignArtBadge,
  onDeriveArtBadge: _onDeriveArtBadge,
  onRestoreRevision,
  onOpenSnapshot: _onOpenSnapshot,
  onLiveSessionStarted,
  onArtGridReceived,
}) => {
  const [jsonExpanded, setJsonExpanded] = useState(false);
  const [copiedJson, setCopiedJson] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);

  const structured = useMemo<Record<string, unknown> | null>(
    () =>
      result && typeof result.structured === "object" && result.structured !== null
        ? (result.structured as Record<string, unknown>)
        : null,
    [result]
  );

  // Extract WebGL bridge commands and dispatch once per live toolCallId
  const extractedWebglCommands = useMemo(
    () => extractWebglCommandsFromToolResult(result),
    [result]
  );

  useEffect(() => {
    if (toolName === "build_spell_vfx" || !toolCallId || extractedWebglCommands.length === 0) return;
    if (restoredToolIds?.has(toolCallId)) return;
    if (dispatchedToolCallRegistry.has(toolCallId)) return;

    dispatchedToolCallRegistry.add(toolCallId);
    if (onWebglCommands) {
      onWebglCommands(extractedWebglCommands, toolCallId);
    } else {
      const controller = bridgeController ?? getSharedUnityBridgeController();
      controller.dispatchToolCallCommandsOnce(toolCallId, extractedWebglCommands);
    }
  }, [
    bridgeController,
    extractedWebglCommands,
    toolName,
    onWebglCommands,
    restoredToolIds,
    toolCallId,
  ]);

  // Card patch revision callback
  const patchStatus = (result?.status ?? structured?.status) as string | undefined;
  const revisionId = (result?.revisionId ?? structured?.revisionId) as string | undefined;
  const revisionNumber = (result?.revisionNumber ?? structured?.revisionNumber) as
    | number
    | undefined;
  const patchedCardsMap = (result?.cardsMap ?? structured?.cardsMap) as
    | CardsMap
    | undefined;

  const notifiedPatchRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      !restoredToolIds?.has(toolCallId) &&
      (patchStatus === "COMMITTED" || (toolName === "compile_card_script" && patchStatus === "COMPILED")) &&
      revisionId &&
      patchedCardsMap &&
      notifiedPatchRef.current !== revisionId
    ) {
      notifiedPatchRef.current = revisionId;
      onCardsPatched?.(revisionId, patchedCardsMap);
    }
  }, [onCardsPatched, patchStatus, patchedCardsMap, restoredToolIds, revisionId, toolCallId, toolName]);

  // Art variations items callback
  const artItems = useMemo<ArtVariationBadgeEntry[]>(() => {
    const raw = result?.items ?? structured?.items;
    return Array.isArray(raw) ? (raw as ArtVariationBadgeEntry[]) : [];
  }, [result?.items, structured?.items]);

  const notifiedArtCountRef = useRef(0);
  useEffect(() => {
    if (artItems.length > 0 && notifiedArtCountRef.current !== artItems.length) {
      notifiedArtCountRef.current = artItems.length;
      onArtGridReceived?.(artItems);
    }
  }, [artItems, onArtGridReceived]);

  // Live session callback
  const liveSession = (result?.session ?? structured?.session) as
    | AuthoringLiveSession
    | undefined;
  const notifiedSessionRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      liveSession?.id &&
      !restoredToolIds?.has(toolCallId) &&
      notifiedSessionRef.current !== liveSession.id
    ) {
      notifiedSessionRef.current = liveSession.id;
      onLiveSessionStarted?.(liveSession);
    }
  }, [liveSession, onLiveSessionStarted, restoredToolIds, toolCallId]);

  // Media items (Card Preview PNGs, Aseprite zoom sheets, VFX previews, QR images)
  const mediaItems = useMemo<MultimediaImageItem[]>(() => {
    const list: MultimediaImageItem[] = [];
    const rawMedia = result?.media ?? structured?.media;
    if (Array.isArray(rawMedia)) {
      for (const m of rawMedia) {
        if (m && typeof m === "object") {
          const item = m as MultimediaImageItem & {base64Data?: string; label?: string; metadata?: {cardKey?: string}};
          list.push({...item, base64: item.base64 ?? item.base64Data, title: item.title ?? item.label,
            cardKey: item.cardKey ?? item.metadata?.cardKey});
        }
      }
    }
    const cardPreviews = result?.cardPreviews ?? structured?.cardPreviews;
    if (Array.isArray(cardPreviews)) {
      for (const cp of cardPreviews) {
        if (cp && typeof cp === "object") {
          const item = cp as Record<string, unknown>;
          list.push({
            kind: "card_preview",
            cardKey: typeof item.cardKey === "string" ? item.cardKey : undefined,
            title: typeof item.title === "string" ? item.title : undefined,
            url: typeof item.url === "string" ? item.url : undefined,
            dataUrl: typeof item.dataUrl === "string" ? item.dataUrl : undefined,
            base64: typeof item.pngBase64 === "string" ? item.pngBase64 : undefined,
            mimeType: "image/png",
          });
        }
      }
    }
    const aseResult =
      result?.result && typeof result.result === "object"
        ? (result.result as Record<string, unknown>)
        : null;
    if (aseResult && typeof aseResult.previewPngBase64 === "string" && !list.some(item => item.kind === "aseprite_sheet")) {
      list.push({
        kind: "aseprite_sheet",
        cardKey: typeof result?.cardKey === "string" ? result.cardKey : undefined,
        title: `Aseprite Sheet (${String(result?.operation ?? "50 PPU")})`,
        base64: aseResult.previewPngBase64,
        mimeType: "image/png",
      });
    }
    return list;
  }, [result, structured]);

  // PvP Invite / QR Code extraction
  const pvpInvite = useMemo<MultimediaPvpInvitePayload | null>(() => {
    const rawInvite =
      (result?.invite as Record<string, unknown> | undefined) ??
      (result?.pvpInvite as Record<string, unknown> | undefined) ??
      (structured?.invite as Record<string, unknown> | undefined) ??
      (typeof result?.joinUrl === "string" ? result : null);

    const qrMedia = mediaItems.find(m => m.kind === "qr_invite" || m.kind === "qr_code");

    if (!rawInvite && !qrMedia) return null;

    const roomCode =
      typeof rawInvite?.roomCode === "string"
        ? rawInvite.roomCode
        : typeof result?.roomCode === "string"
        ? result.roomCode
        : undefined;

    const joinUrl =
      typeof rawInvite?.joinUrl === "string"
        ? rawInvite.joinUrl
        : typeof rawInvite?.inviteUrl === "string"
        ? rawInvite.inviteUrl
        : roomCode
        ? `https://spellsource.com/game?room=${encodeURIComponent(roomCode)}`
        : qrMedia?.metadata?.joinUrl;
    if (!joinUrl || !/^(?:https?:\/\/|\/(?!\/))/i.test(joinUrl)) return null;

    const qrSrcFromMedia = qrMedia ? resolveMultimediaImageSrc(qrMedia) : undefined;

    return {
      roomCode,
      joinUrl,
      qrCodeDataUrl:
        typeof rawInvite?.qrCodeDataUrl === "string"
          ? rawInvite.qrCodeDataUrl
          : qrSrcFromMedia ?? undefined,
      qrPngBase64:
        typeof rawInvite?.qrPngBase64 === "string" ? rawInvite.qrPngBase64 : undefined,
      qrUrl: typeof rawInvite?.qrUrl === "string" ? rawInvite.qrUrl : undefined,
      expiresAt:
        typeof rawInvite?.expiresAt === "string" ? rawInvite.expiresAt : undefined,
      expiresInSeconds:
        typeof rawInvite?.expiresInSeconds === "number"
          ? rawInvite.expiresInSeconds
          : undefined,
      playerKey:
        typeof rawInvite?.playerKey === "string" ? rawInvite.playerKey : undefined,
      playerSecret:
        typeof rawInvite?.playerSecret === "string" ? rawInvite.playerSecret : undefined,
    };
  }, [mediaItems, result, structured]);

  const nonQrMediaItems = useMemo(
    () => mediaItems.filter(media => media.kind !== "qr_invite" && media.kind !== "qr_code" &&
      !(media.kind === "pixel_art" && media.url && artItems.some(item => item.artUrl === media.url))),
    [mediaItems, artItems]
  );

  // CardDesc JSON resources extraction
  const cardJsonPayload = useMemo<string | null>(() => {
    const rawResources = (result?.resources ?? structured?.resources) as
      | MultimediaResourceItem[]
      | undefined;
    if (Array.isArray(rawResources)) {
      const jsonRes = rawResources.find(
        (r) => r.kind === "card_desc" || r.mimeType === "application/json"
      );
      if (jsonRes) {
        if (typeof jsonRes.text === "string") return jsonRes.text;
        if (jsonRes.data !== undefined) return JSON.stringify(jsonRes.data, null, 2);
      }
    }
    if (result?.cardDesc && typeof result.cardDesc === "object") {
      return JSON.stringify(result.cardDesc as AuthoringCardDesc, null, 2);
    }
    if (patchedCardsMap && Object.keys(patchedCardsMap).length > 0) {
      const updatedKeys = Array.isArray(result?.updatedCardKeys)
        ? (result.updatedCardKeys as string[])
        : Object.keys(patchedCardsMap);
      const subset: Record<string, AuthoringCardDesc> = {};
      for (const k of updatedKeys) {
        if (patchedCardsMap[k]) {
          subset[k] = patchedCardsMap[k].cardDesc;
        }
      }
      if (Object.keys(subset).length > 0) {
        return JSON.stringify(
          Object.keys(subset).length === 1 ? subset[Object.keys(subset)[0]] : subset,
          null,
          2
        );
      }
    }
    return null;
  }, [patchedCardsMap, result, structured]);

  // JUnit 6 / Sandbox Validation Report
  const testReport = (result?.report ?? structured?.report) as
    | SandboxValidationReport
    | undefined;

  // Decklist & Mana Curve
  const decks = useMemo<ReplyDeck[]>(() => {
    const singleton = result?.deck ?? structured?.deck;
    const payload = singleton ? [singleton] : result?.decks ?? structured?.decks;
    return Array.isArray(payload) ? payload.filter(deck => deck && typeof deck.name === "string") : [];
  }, [result, structured]);

  // Nuts & Bolts ASFAN / NWO Design Audit
  const designAudit = useMemo<MultimediaDesignAuditPayload | null>(() => {
    const rawAudit =
      result?.designAudit ??
      structured?.designAudit ??
      result?.audit ??
      structured?.audit;
    if (rawAudit && typeof rawAudit === "object") {
      return rawAudit as MultimediaDesignAuditPayload;
    }
    if (result?.asfan && typeof result.asfan === "object") {
      return {
        asfan: result.asfan as Record<string, number>,
        nwoCommonComplexityScore:
          typeof result.nwoCommonComplexityScore === "number"
            ? result.nwoCommonComplexityScore
            : undefined,
      };
    }
    return null;
  }, [result, structured]);

  // VFX Hierarchy summary
  const vfxSpec = (result?.particleHierarchySpec ??
    structured?.particleHierarchySpec) as ParticleHierarchySpec | undefined;

  // Durable snapshot
  const savedSnapshot = (result?.snapshot ?? structured?.snapshot) as
    | AuthoringGameSnapshot
    | undefined;

  const updatedCardKeys = Array.isArray(result?.updatedCardKeys)
    ? (result.updatedCardKeys as string[])
    : Array.isArray(structured?.updatedCardKeys)
    ? (structured.updatedCardKeys as string[])
    : [];

  const dispatchAdhocCanvasCommand = (cmd: Record<string, unknown>) => {
    const normalized = normalizeUnityBridgeCommand(cmd);
    if (onWebglCommands) {
      onWebglCommands([normalized], `${toolCallId}-action-${Date.now()}`);
    } else {
      (bridgeController ?? getSharedUnityBridgeController()).dispatchCommand(normalized);
    }
  };

  const isRunning = status?.type === "running";
  const headerTitle =
    TOOL_TITLES[toolName] ?? `Authoring Tool (${toolName})`;
  const summaryText =
    toolName === "compile_card_script" && typeof result?.summaryText === "string"
      ? result.summaryText
      : typeof result?.summary === "string"
      ? result.summary
      : typeof args?.summary === "string"
      ? args.summary
      : typeof (result?.outcome as { summary?: string } | undefined)?.summary === "string"
      ? (result!.outcome as { summary: string }).summary
      : null;

  const qrImgSrc = pvpInvite
    ? resolveMultimediaImageSrc({
        dataUrl: pvpInvite.qrCodeDataUrl,
        url: pvpInvite.qrUrl,
        base64: pvpInvite.qrPngBase64,
        mimeType: "image/png",
      })
    : null;

  const proposed = structured ?? result;
  if (proposed?.kind === "data-bespritedCapture" || (toolName === "edit_aseprite_asset" &&
      /Open the artwork in Besprited/i.test(String(proposed?.error ?? result?.error ?? result?.summaryText ?? "")))) {
    const frame = mediaItems.find(item => item.kind === "editor_capture");
    const op = args?.opArguments as Record<string,unknown> | undefined;
    const asset = proposed?.asset ?? op?.asset;
    const key = proposed?.cardKey ?? args?.cardKey;
    return <div data-tool-call-id={toolCallId}><ReopenArtwork slotId={toolCallId}
      cardKey={typeof key === "string" ? key : undefined}
      asset={typeof asset === "string" && /^[0-9a-f]{64}$/i.test(asset) ? asset : undefined}
      filePath={typeof proposed?.workspacePath === "string" ? proposed.workspacePath :
        typeof proposed?.filePath === "string" ? proposed.filePath :
        typeof op?.filePath === "string" ? op.filePath : undefined}
      src={frame && resolveMultimediaImageSrc(frame)}/></div>;
  }
  if (toolName === "build_spell_vfx" && vfxSpec && !isRunning && !proposed?.error) {
    const primaryTexture =
      vfxSpec.inlineTextures && vfxSpec.inlineTextures.length > 0
        ? {
            name: vfxSpec.inlineTextures[0].name,
            base64Png: vfxSpec.inlineTextures[0].base64Png,
          }
        : undefined;
    const referenceMedia = nonQrMediaItems.flatMap((item) => {
      const src = resolveMultimediaImageSrc(item);
      return src ? [{ src, title: item.title || item.kind || "Reference frame" }] : [];
    });
    const historyNotes = [
      typeof result?.summaryText === "string" ? result.summaryText : summaryText,
      revisionId ? `Revision ${revisionId}` : undefined,
    ].filter((entry): entry is string => Boolean(entry));
    const hasDisclosureContent =
      (typeof proposed?.cardKey === "string" &&
        proposed.kind !== "data-effectProposal" &&
        (vfxSpec.inlineTextures?.length ?? 0) > 0) ||
      referenceMedia.length > 0 ||
      historyNotes.length > 0;

    const effectCardDesc = (
      (proposed?.cardDesc && typeof proposed.cardDesc === "object" ? proposed.cardDesc : undefined) ??
      (result?.cardDesc && typeof result.cardDesc === "object" ? result.cardDesc : undefined)
    ) as AuthoringCardDesc | undefined;

    return <div data-tool-call-id={toolCallId}>
      {proposed?.kind === "data-effectProposal" && proposed.cardDesc != null &&
        <LargeCardPreview card={proposed.cardDesc as AuthoringCardDesc}/>}
      <MatchReply
        replyId={toolCallId}
        label="Preview effect on the battlefield"
        restored={Boolean(restoredToolIds?.has(toolCallId))}
        setup={{
          kind: "effect",
          hierarchy: JSON.stringify(vfxSpec),
          cardKey: typeof proposed?.cardKey === "string" ? proposed.cardKey : undefined,
          cardName:
            effectCardDesc?.name ||
            (typeof proposed?.cardKey === "string"
              ? humanizeArtifactTitle(proposed.cardKey)
              : undefined),
          cardDescription: effectCardDesc?.description,
          manaCost:
            typeof effectCardDesc?.baseManaCost === "number"
              ? effectCardDesc.baseManaCost
              : undefined,
          previous: typeof proposed?.previousHierarchy === "string" ? proposed.previousHierarchy : undefined,
          primaryTexture:
            typeof proposed?.cardKey === "string" && proposed.kind !== "data-effectProposal"
              ? primaryTexture
              : undefined,
        }}
      />
      {hasDisclosureContent && <details data-testid="effect-reference-disclosure">
        <summary>Reference frames &amp; tool history</summary>
        {historyNotes.length > 0 && <p>{historyNotes.join(" — ")}</p>}
        {referenceMedia.map((frame, i) => (
          <figure key={`${frame.title}-${i}`} style={{ margin: "6px 0" }}>
            <figcaption style={{ fontSize: 11 }}>{frame.title}</figcaption>
            <img
              src={frame.src}
              alt={frame.title}
              style={{ maxWidth: "100%", height: "auto", imageRendering: "pixelated" }}
            />
          </figure>
        ))}
        {typeof proposed?.cardKey === "string" &&
          proposed.kind !== "data-effectProposal" &&
          vfxSpec.inlineTextures?.map((texture) => (
            <div key={texture.name}>
              <span>{texture.name} ({texture.gridCols} × {texture.gridRows} frames) </span>
              <BespritedArtwork
                card={String(proposed.cardKey)}
                texture={texture.name}
                src={"data:image/png;base64," + texture.base64Png}
              />
            </div>
          ))}
      </details>}
    </div>;
  }
  const vfxPreviewData = ((structured ?? result)?.vfxPreview ?? undefined) as
    | VfxPreviewPayload
    | undefined;
  const primaryVfxFallback = nonQrMediaItems.find((m) => m.kind === "vfx_preview");
  const primaryVfxFallbackSrc = primaryVfxFallback ? resolveMultimediaImageSrc(primaryVfxFallback) : null;
  if (proposed?.kind === "data-vfxPreview" && vfxPreviewData) {
    const label = humanizeArtifactTitle(
      typeof proposed.cardKey === "string" ? proposed.cardKey : "Spell VFX"
    );
    return (
      <div data-tool-call-id={toolCallId}>
        <VfxFilmstripPreview
          title={label}
          preview={vfxPreviewData}
          fallbackSrc={primaryVfxFallbackSrc}
          onOpenWebgl={
            vfxSpec
              ? () =>
                  dispatchAdhocCanvasCommand({
                    action: "set_authoring_mode",
                    mode: "vfx_preview",
                    hierarchyJson: JSON.stringify(vfxSpec),
                  })
              : undefined
          }
        />
      </div>
    );
  }
  if (proposed?.kind === "data-effectProposal" && proposed.cardDesc) return <div data-tool-call-id={toolCallId}>
    {vfxPreviewData && (
      <VfxFilmstripPreview
        title={humanizeArtifactTitle(typeof proposed.cardKey === "string" ? proposed.cardKey : "Spell VFX")}
        preview={vfxPreviewData}
        fallbackSrc={primaryVfxFallbackSrc}
      />
    )}
    <LargeCardPreview card={proposed.cardDesc as AuthoringCardDesc}/></div>;
  if (proposed?.kind === "data-artworkConfirmation") return null;
  if (toolName === "save_generated_art") {
    const saved = structured ?? result;
    if (typeof saved?.error === "string") return <p role="alert">{sanitizeWorkshopErrorText(saved.error)}</p>;
    return typeof saved?.filename === "string" ? <p data-tool-call-id={toolCallId}>Saved {saved.filename}</p> : null;
  }
  const distinctArtCards = new Set(artItems.map(item => item.cardKey).filter(Boolean)).size;
  const artReplyItems: ArtworkReplyItem[] = artItems.map(item => ({
    key: item.badge,
    src: item.artUrl,
    card: item.cardKey,
    sha256: item.sha256,
    title: formatArtBadgeTitle(item.badge, item.cardKey, distinctArtCards > 1),
    alt: (typeof args?.brief === "string" && args.brief) || item.cardKey || item.prompt || "Generated artwork",
    prompt: item.prompt,
  }));
  const artReplies = artReplyItems.length > 0 && <ArtworkResults items={artReplyItems} />;
  const content = structured ?? result;
  const widgetSessionRaw = (content?.widgetSession ?? result?.widgetSession) as
    | SharedWidgetDescriptor
    | undefined;
  const validWidget =
    widgetSessionRaw &&
    typeof widgetSessionRaw === "object" &&
    typeof widgetSessionRaw.widgetSessionId === "string"
      ? widgetSessionRaw
      : undefined;
  const isBespritedToolResult =
    content?.kind === "data-bespritedWidget" ||
    content?.kind === "data-bespritedMcp" ||
    Boolean(validWidget);
  if (isBespritedToolResult) {
    const strokeDiffRaw = (content?.strokeDiff ?? result?.strokeDiff) as
      | BespritedStrokeDiffPayload
      | undefined;
    const captureFrame =
      nonQrMediaItems.find(
        (item) =>
          item.kind === "editor_capture" &&
          Number((item as unknown as { metadata?: { zoom?: number } }).metadata?.zoom ?? 8) >= 4
      ) ??
      nonQrMediaItems.find((item) => item.kind === "editor_capture") ??
      nonQrMediaItems[0];
    const captureSrc = (captureFrame && resolveMultimediaImageSrc(captureFrame)) ||
      (typeof content?.thumbnailUrl === "string" && /^\/(art\/|api\/authoring\/uploads\?)/.test(content.thumbnailUrl) ? content.thumbnailUrl : null);
    const captureZoom = Number(
      (captureFrame as unknown as { metadata?: { zoom?: number } } | undefined)?.metadata?.zoom ??
        (content?.result as { zoom?: number } | undefined)?.zoom ??
        8
    );
    const artifactTitle =
      (typeof content?.artifactTitle === "string" && content.artifactTitle.trim()) ||
      (typeof content?.cardKey === "string" &&
        content.cardKey !== "active" &&
        humanizeArtifactTitle(content.cardKey)) ||
      (validWidget?.cardKey && humanizeArtifactTitle(validWidget.cardKey)) ||
      (validWidget?.name && humanizeArtifactTitle(validWidget.name)) ||
      "Sprite";
    const cardKey =
      typeof content?.cardKey === "string" && content.cardKey !== "active"
        ? content.cardKey
        : validWidget?.cardKey;
    const filePath =
      typeof content?.workspacePath === "string"
        ? content.workspacePath
        : validWidget?.filePath;
    const operationName =
      typeof content?.operation === "string"
        ? content.operation
        : typeof args?.operation === "string"
        ? args.operation
        : undefined;
    const multipleFrontends = content?.multipleFrontends === true;
    if (!captureSrc && !strokeDiffRaw && !validWidget && !cardKey && !filePath) return null;
    return (
      <div data-tool-call-id={toolCallId}>
        <BespritedArtifactCard
          slotId={toolCallId}
          artifactTitle={artifactTitle}
          captureSrc={captureSrc}
          captureZoom={captureZoom}
          strokeDiff={strokeDiffRaw}
          widget={validWidget}
          cardKey={cardKey}
          filePath={filePath}
          operation={operationName}
          multipleFrontends={multipleFrontends}
        />
      </div>
    );
  }
  if (["generate_card_art_variations", "generate_card_set_art", "run_comfy_workflow", "search_reference_art"].includes(toolName) ||
      content?.kind === "data-proceduralSprite" || content?.kind === "data-effectStudy" || content?.kind === "data-asepriteOp" || content?.kind === "data-groundedReferences") {
    const prompt = typeof content?.prompt === "string" ? content.prompt :
      content?.kind === "data-effectConcept" && typeof args?.brief === "string" && !args.paletteName ? args.brief : undefined;
    const source = content?.result as {asepriteBase64?: string} | undefined;
    const urls = Array.isArray(content?.urls) ? content.urls.filter((url): url is string => typeof url === "string") : [];
    const media = nonQrMediaItems.flatMap(item => {
      const src = resolveMultimediaImageSrc(item);
      return src ? [{src, alt: item.title || item.cardKey || "Generated artwork", title: item.title, painted: item.kind === "reference_art" && !(item as unknown as {metadata?: {isPixelSprite?: boolean}}).metadata?.isPixelSprite}] : [];
    });
    const extraReplyItems: ArtworkReplyItem[] = artReplyItems.length > 0
      ? []
      : content?.kind === "data-comfyArt"
      ? urls.map((src, i) => ({
          key: src + i,
          src,
          alt: prompt || "Concept art",
          prompt,
          painted: true,
        }))
      : (media.length ? media : urls.map(src => ({src, alt: "Generated artwork", title: undefined, painted: false}))).map(({src, alt, title, painted}, i) => ({
          key: src + i,
          src,
          alt,
          title: (media.length > 1 || urls.length > 1) ? title : undefined,
          prompt,
          nativeSource: source?.asepriteBase64,
          nativeCard: content?.kind === "data-asepriteOp",
          card: typeof content?.cardKey === "string" ? content.cardKey : undefined,
          painted,
        }));
    const combinedReplyItems = [...artReplyItems, ...extraReplyItems];
    if (combinedReplyItems.length > 0 || typeof content?.error === "string") return <div data-tool-call-id={toolCallId}>
      {combinedReplyItems.length > 0 && <ArtworkResults items={combinedReplyItems} />}
      {typeof content?.error === "string" && <p role="alert">{sanitizeWorkshopErrorText(content.error, toolName)}</p>}
    </div>;
    if (!result && ["generate_card_art_variations", "generate_card_set_art", "run_comfy_workflow"].includes(toolName)) {
      return null;
    }
  }
  const playUrl = result?.playUrl ?? structured?.playUrl;
  if (typeof playUrl === "string" && /^\/playtest\/[a-zA-Z0-9_-]+$/.test(playUrl)) {
    return <p><a href={playUrl}>Play from this position</a></p>;
  }
  const title = result?.playLabel ?? structured?.playLabel ?? args?.playLabel;
  const playLabel = typeof title === "string" ? title.trim() || undefined : undefined;
  const setup = result?.matchSetup ?? structured?.matchSetup;
  const sourceMessageId = typeof result?.sourceMessageId === "string" ? result.sourceMessageId : undefined;
  if (setup && typeof setup === "object" && ("projectId" in setup || "kind" in setup)) {
    return <MatchReply replyId={toolCallId} label={playLabel} setup={(sourceMessageId ? {...setup, sourceMessageId} : setup) as MatchSetup} />;
  }
  const snapshotReply = savedSnapshot?.projectId && savedSnapshot.pinnedRevisionId ? <MatchReply replyId={toolCallId} setup={{
    sourceMessageId, projectId: savedSnapshot.projectId, expectedBaseRevisionId: savedSnapshot.pinnedRevisionId,
    mode: "BOT", fromSnapshotId: savedSnapshot.id, compatibilityMode: "PINNED",
  }} label={`Play from ${savedSnapshot.label || "snapshot"}`} /> : null;
  if (toolName === "manage_game_session" && snapshotReply) return snapshotReply;
  if (liveSession?.projectId && liveSession.activeRevisionId) return <MatchReply label={playLabel} replyId={toolCallId} setup={{
    sourceMessageId, projectId:liveSession.projectId, expectedBaseRevisionId:liveSession.activeRevisionId, mode:liveSession.mode,
    fromSnapshotId:liveSession.originSnapshotId ?? undefined, scenario:args?.scenario,
  }} />;
  if (toolName === "manage_game_session") {
    const game = structured ?? result;
    const operation = game?.operation ?? args?.operation;
    if (!game) return null;
    if (typeof game.error === "string") return <p role="alert">{sanitizeWorkshopErrorText(game.error, toolName)}</p>;
    if (operation === "list_snapshots" && Array.isArray(game.snapshots)) {
      const snapshots = [...new Map((game.snapshots as AuthoringGameSnapshot[]).map(snapshot => [snapshot.id,snapshot])).values()];
      return snapshots.length ? <>{snapshots.map(snapshot => <MatchReply key={snapshot.id} toolCallId={toolCallId} replyId={toolCallId + ":" + snapshot.id} setup={{
        sourceMessageId, projectId: snapshot.projectId, expectedBaseRevisionId: snapshot.pinnedRevisionId, mode: "BOT",
        fromSnapshotId: snapshot.id, compatibilityMode: "PINNED",
      }} label={`Play from ${snapshot.label || "snapshot"}`} />)}</> : <p>No saved positions.</p>;
    }
    const outcome = game.outcome as { state?: PlayableMatchSnapshot; summary?: string } | undefined;
    const state = (game.matchState ?? outcome?.state) as PlayableMatchSnapshot | undefined;
    if (typeof state?.turnNumber === "number") {
      const active = state.gameState?.isLocalPlayerTurn;
      const position = state.gameOver ? (state.gameOver.localPlayerWon ? "Victory" : "Defeat")
        : active === true ? "Your turn" : active === false ? "Opponent’s turn" : undefined;
      return <p>Turn {state.turnNumber}{position ? ` (${position})` : ""}</p>;
    }
    if (operation === "inspect_state") return <p>No active playtest.</p>;
    const summary = outcome?.summary ?? game.summaryText ?? result?.summaryText;
    return typeof summary === "string" ? <p>{summary}</p> : null;
  }
  const changedKeys = result?.updatedCardKeys ?? structured?.updatedCardKeys;
  if (patchedCardsMap && revisionId && ["patch_project_state", "upsert_cards", "compile_card_script"].includes(toolName)) {
    const compiledCard = result?.cardKey ?? structured?.cardKey;
    const keys = Array.isArray(changedKeys) ? changedKeys : typeof compiledCard === "string" ? [compiledCard] : Object.keys(patchedCardsMap);
    const changed = keys.filter((key): key is string => typeof key === "string" && Boolean(patchedCardsMap[key]?.cardDesc));
    if (changed.length === 1 || (Array.isArray(changedKeys) && changed.length > 1)) return <div data-tool-call-id={toolCallId}><CardResults entries={Object.fromEntries(changed.map(key => [key, patchedCardsMap[key]]))}/></div>;
  }
  if (toolName === "inspect_project_and_catalogue") return null;
  if (testReport && ["validate_and_test_cards", "execute_sandbox_check"].includes(toolName)) {
    return <TestReply report={testReport} />;
  }

  const error = result?.error ?? structured?.error;
  const failed = typeof error === "string" || patchStatus === "FAILED" || result?.ok === false ||
    result?.isError === true || status?.type === "error";
  const inviteTitle = content?.inviteTarget === "shared_card" ? "Shared card invitation" : "Match invitation";
  const inviteReply = pvpInvite && <section className={inviteStyle.invitation}
    data-testid="pvp-invite-qr-card" aria-label={inviteTitle}>
    {qrImgSrc && <img src={qrImgSrc} data-testid="pvp-invite-qr-img" alt={inviteTitle + " QR code"}/>}
    <div className={inviteStyle.details}>
      <strong>{inviteTitle}</strong>
      {(pvpInvite.expiresAt || typeof pvpInvite.expiresInSeconds === "number") &&
        <small data-testid="pvp-invite-expiry-badge">{pvpInvite.expiresAt ? "Expires " + pvpInvite.expiresAt :
          "Expires in " + Math.ceil(pvpInvite.expiresInSeconds! / 60) + "m"}</small>}
      <div className={inviteStyle.linkRow}>
        <a data-testid="pvp-invite-join-link" href={pvpInvite.joinUrl}>{pvpInvite.joinUrl}</a>
        <button type="button" data-testid="pvp-invite-copy-btn" title={copiedInvite ? "Copied" : "Copy invitation link"}
          aria-label={copiedInvite ? "Copied" : "Copy invitation link"} onClick={async () => {
            if (await copyTextSafe(pvpInvite.joinUrl)) setCopiedInvite(true);
          }}>{copiedInvite ? <FiCheck aria-hidden/> : <FiCopy aria-hidden/>}</button>
        {pvpInvite.playerKey && pvpInvite.playerSecret && <button type="button" data-testid="pvp-invite-launch-canvas-btn"
          title="Play in battlefield" aria-label="Play in battlefield" onClick={() => dispatchAdhocCanvasCommand({
            action:"connect_authoring_match", playerKey:pvpInvite.playerKey, playerSecret:pvpInvite.playerSecret,
            roomCode:pvpInvite.roomCode, joinUrl:pvpInvite.joinUrl, matchType:"PVP",
          })}><FiPlay aria-hidden/></button>}
      </div>
    </div>
  </section>;
  if (inviteReply && toolName === "manage_collection_decks_and_invites" && !failed && !testReport && !designAudit) {
    return <div data-tool-call-id={toolCallId}>{inviteReply}{decks.length > 0 && <DeckReplies decks={decks}/>}</div>;
  }
  if (decks.length && !pvpInvite && !testReport && !designAudit && toolName === "manage_collection_decks_and_invites") {
    return <div data-tool-call-id={toolCallId}><DeckReplies decks={decks}/></div>;
  }
  return (
    <div
      data-testid={`multimedia-tool-card-${toolName}`}
      data-tool-call-id={toolCallId}
      className={replyStyle.reply}
    >
      {(!designAudit || failed || isRunning) && <div className={replyStyle.heading}>
        {failed && <FiAlertCircle className={replyStyle.errorIcon} aria-hidden="true"/>}
        <strong>
          {headerTitle}
          {summaryText ? `: ${summaryText}` : ""}
        </strong>
        <span className={replyStyle.status}>
          {isRunning
            ? "Running…"
            : patchStatus === "COMPILATION_ERROR"
            ? "Compilation failed"
            : patchStatus === "CONFLICT"
            ? "3-Way Conflict"
            : failed
            ? "Failed"
            : revisionNumber !== undefined
            ? `Rev #${revisionNumber}`
            : testReport
            ? `${testReport.status} (${testReport.durationMs}ms)`
            : artItems.length > 0
            ? `${artItems.length} ${artItems.length === 1 ? "sprite" : "sprites"}`
            : "Complete"}
        </span>
      </div>}

      {/* Error Alert */}
      {typeof error === "string" && (
        <div
          role="alert"
          className={replyStyle.errorMessage}
        >
          {sanitizeWorkshopErrorText(error, toolName)}
          {Array.isArray(result?.remainingCardKeys) &&
            result.remainingCardKeys.length > 0 &&
            ` (${result.remainingCardKeys.length} cards remaining)`}
        </div>
      )}

      {/* Updated Card Keys + Restore Revision */}
      {(updatedCardKeys.length > 0 || (revisionId && onRestoreRevision)) && (
        <div
          style={{
            display: "flex",
            gap: 6,
            flexWrap: "wrap",
            alignItems: "center",
          }}
        >
          {updatedCardKeys.map((k) => (
            <span
              key={k}
              style={{
                padding: "2px 7px",
                borderRadius: 4,
                background: "#262d4f",
                fontFamily: "monospace",
                fontSize: 11,
              }}
            >
              {k}
            </span>
          ))}
          {revisionId && onRestoreRevision && (
            <button
              type="button"
              data-testid="multimedia-restore-revision-btn"
              onClick={() => onRestoreRevision(revisionId)}
              style={{
                marginLeft: "auto",
                fontSize: 11,
                padding: "2px 8px",
                borderRadius: 4,
                background: "#23294a",
                border: "1px solid #3c4473",
                color: "#fff",
                cursor: "pointer",
              }}
            >
              Restore Point (Rev #{revisionNumber ?? "HEAD"})
            </button>
          )}
        </div>
      )}

      <style>{`[data-testid="multimedia-inline-images"] > div:has(iframe), [data-testid="multimedia-art-variations-grid"] > div:has(iframe) { grid-column: 1 / -1; }`}</style>
      {/* Inline Media Images (Card Preview PNGs, Aseprite Sheets, VFX Frames) */}
      {nonQrMediaItems.length > 0 && (
        <div
          data-testid="multimedia-inline-images"
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
            gap: 8,
          }}
        >
          {nonQrMediaItems.map((media, idx) => {
            if (media.kind === "card_render" || media.kind === "card_preview") {
              const key = media.cardKey;
              const entry = key ? patchedCardsMap?.[key] : undefined;
              const matches = (structured?.matchingProjectCards ?? result?.matchingProjectCards) as Array<{cardKey: string; cardDesc: AuthoringCardDesc}> | undefined;
              const resources = (structured?.resources ?? result?.resources) as MultimediaResourceItem[] | undefined;
              const cardResource = key ? resources?.find(r => r.uri?.endsWith("/cards/" + encodeURIComponent(key) + ".json")) : undefined;
              let card = entry?.cardDesc ?? matches?.find(m => key === m.cardKey)?.cardDesc;
              if (!card && cardResource?.text) {
                try {
                  card = JSON.parse(cardResource.text) as AuthoringCardDesc;
                } catch {
                  // Ignore malformed resource preview JSON
                }
              }
              if (!card && result?.cardDesc && typeof result.cardDesc === "object") card = result.cardDesc as AuthoringCardDesc;
              return card ? <LargeCardPreview key={key ?? idx} card={card} entry={entry}/> : <span key={key ?? idx}>{media.title ?? key ?? "Card preview"}</span>;
            }
            if (
              media.kind === "vfx_preview" &&
              vfxPreviewData &&
              (vfxPreviewData.animatedUrl || vfxPreviewData.filmstripUrl)
            ) {
              return null;
            }
            const src = resolveMultimediaImageSrc(media);
            if (!src) return null;
            const isPixelated =
              media.kind === "pixel_art" || media.kind === "aseprite_sheet";
            return (
              <div
                key={media.id ?? `${media.kind ?? "img"}-${idx}`}
                style={{
                  background: "#111320",
                  border: "1px solid #323861",
                  borderRadius: 6,
                  padding: 8,
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                {(media.title || media.cardKey) && (
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      fontSize: 11,
                    }}
                  >
                    <strong>{media.title ?? media.cardKey}</strong>
                    {media.kind && (
                      <span style={{ opacity: 0.7, fontSize: 10 }}>{media.kind}</span>
                    )}
                  </div>
                )}
                <div
                  style={{
                    minHeight: 96,
                    background:
                      "repeating-conic-gradient(#1a1d2e 0% 25%, #23273d 0% 50%) 50% / 12px 12px",
                    borderRadius: 4,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    padding: 4,
                  }}
                >
                  <img
                    data-testid={`multimedia-image-${media.kind ?? idx}`}
                    src={src}
                    alt={media.alt ?? media.title ?? media.cardKey ?? "Authoring media"}
                    style={{
                      maxWidth: "100%",
                      maxHeight: 160,
                      imageRendering: isPixelated ? "pixelated" : "auto",
                    }}
                  />
                </div>
                {isPixelated && !artItems.some(item => item.artUrl === src) &&
                  <BespritedArtwork src={src} card={media.cardKey} nativeCard={media.kind === "aseprite_sheet"}
                    nativeSource={typeof (structured?.result as {asepriteBase64?: string})?.asepriteBase64 === "string"
                      ? (structured!.result as {asepriteBase64: string}).asepriteBase64 : undefined}/>}
                {media.cardKey && !isPixelated && (
                  <button
                    type="button"
                    data-testid={`multimedia-stage-card-${media.cardKey}`}
                    onClick={() =>
                      dispatchAdhocCanvasCommand({
                        action: "set_authoring_mode",
                        mode: "card_preview",
                        selectedCardId: media.cardKey,
                      })
                    }
                    style={{
                      fontSize: 11,
                      padding: "3px 6px",
                      borderRadius: 4,
                      background: "#1f2747",
                      border: "1px solid #3c4473",
                      color: "#e9ecf8",
                      cursor: "pointer",
                    }}
                  >
                    Stage in Battlefield Canvas
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {artReplies}

      {inviteReply}

      {/* Particle VFX Filmstrip / Animated Preview + Summary */}
      {vfxPreviewData && (vfxPreviewData.animatedUrl || vfxPreviewData.filmstripUrl) ? (
        <VfxFilmstripPreview
          title={humanizeArtifactTitle(
            typeof (structured ?? result)?.cardKey === "string"
              ? String((structured ?? result)?.cardKey)
              : vfxSpec?.root?.name || "Spell VFX"
          )}
          preview={vfxPreviewData}
          fallbackSrc={primaryVfxFallbackSrc}
          onOpenWebgl={
            vfxSpec
              ? () =>
                  dispatchAdhocCanvasCommand({
                    action: "set_authoring_mode",
                    mode: "vfx_preview",
                    hierarchyJson: JSON.stringify(vfxSpec),
                  })
              : undefined
          }
        />
      ) : vfxSpec && (
        <div
          data-testid="multimedia-vfx-summary"
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
            padding: 8,
            borderRadius: 6,
            background: "#1a152e",
            border: "1px solid #554385",
            fontSize: 11,
          }}
        >
          <div>
            <strong style={{ color: "#d8b4f8" }}>
              ParticleHierarchySpec v{vfxSpec.schemaVersion} ({vfxSpec.effectCategory})
            </strong>{" "}
            ({vfxSpec.inlineTextures?.length ?? 0} 50-PPU texture(s))
          </div>
          <button
            type="button"
            data-testid="multimedia-preview-vfx-btn"
            onClick={() =>
              dispatchAdhocCanvasCommand({
                action: "set_authoring_mode",
                mode: "vfx_preview",
                hierarchyJson: JSON.stringify(vfxSpec),
              })
            }
            style={{
              fontSize: 11,
              padding: "3px 8px",
              borderRadius: 4,
              background: "#312454",
              border: "1px solid #7c5cd6",
              color: "#fff",
              cursor: "pointer",
            }}
          >
            Preview VFX in Canvas
          </button>
        </div>
      )}

      {/* Sandbox JUnit 6 & JIT Test Assertions */}
      {testReport && (
        <div
          data-testid="multimedia-junit-assertions"
          style={{ display: "flex", flexDirection: "column", gap: 4 }}
        >
          {testReport.testAssertions?.map((a, idx) => (
            <div
              key={idx}
              style={{
                fontSize: 11,
                color: a.passed ? "#81b29a" : "#e07a5f",
              }}
            >
              {a.passed ? "✓" : "✗"} {a.name}
              {a.message ? `: ${a.message}` : ""}
            </div>
          ))}
        </div>
      )}

      {decks.length > 0 && <DeckReplies decks={decks}/>}

      {designAudit && <section className={replyStyle.audit} data-testid="multimedia-design-audit" aria-label="Design audit">
        <h3>Design audit</h3>
        {designAudit.summary && <p>{designAudit.summary}</p>}
        <dl>
          {designAudit.nwoCommonComplexityScore !== undefined && <div>
            <dt>Common complexity</dt><dd>{designAudit.nwoCommonComplexityScore.toFixed(2)}{designAudit.nwoStatus && <small>{designAudit.nwoStatus}</small>}</dd>
          </div>}
          {Object.entries(designAudit.asfan || {}).map(([metric,value])=><div key={metric}>
            <dt>ASFAN {metric}<span className="visually-hidden">:</span></dt><dd>{Number(value).toFixed(2)}</dd>
          </div>)}
        </dl>
        {!!designAudit.recommendations?.length && <ul>{designAudit.recommendations.map((rec,i)=><li key={i}>{rec}</li>)}</ul>}
      </section>}

      {snapshotReply}

      {/* Collapsible & Copyable CardDesc JSON Script */}
      {cardJsonPayload && (
        <div
          data-testid="multimedia-card-json-block"
          style={{
            background: "#0f1221",
            border: "1px solid #2b3154",
            borderRadius: 6,
            padding: "6px 8px",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <button
              type="button"
              data-testid="multimedia-toggle-json-btn"
              onClick={() => setJsonExpanded((prev) => !prev)}
              style={{
                background: "transparent",
                border: "none",
                color: "#9ec4f0",
                fontSize: 11,
                fontWeight: 600,
                padding: 0,
                cursor: "pointer",
              }}
            >
              {jsonExpanded ? "▾ Hide CardDesc JSON" : "▸ Show CardDesc JSON"}
            </button>
            <button
              type="button"
              data-testid="multimedia-copy-json-btn"
              onClick={async () => {
                setCopiedJson(await copyTextSafe(cardJsonPayload));
              }}
              style={{
                fontSize: 10,
                padding: "2px 7px",
                borderRadius: 4,
                background: "#1c223d",
                border: "1px solid #353d6b",
                color: "#cfd5f0",
                cursor: "pointer",
              }}
            >
              {copiedJson ? "Copied JSON!" : "Copy JSON"}
            </button>
          </div>
          {jsonExpanded && (
            <pre
              data-testid="multimedia-card-json-code"
              style={{
                marginTop: 6,
                marginBottom: 0,
                maxHeight: 220,
                overflow: "auto",
                fontSize: 11,
                color: "#e9ecf8",
                fontFamily: "monospace",
              }}
            >
              <code>{cardJsonPayload}</code>
            </pre>
          )}
        </div>
      )}
    </div>
  );
};

export default AuthoringMultimediaCard;
