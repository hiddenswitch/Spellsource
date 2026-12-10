import BespritedArtwork from "./BespritedArtwork";
import MatchReply from "./MatchReply";
import LargeCardPreview from "./LargeCardPreview";
import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  ArtVariationBadgeEntry,
  AuthoringCardDesc,
  AuthoringGameSnapshot,
  AuthoringLiveSession,
  CardsMap,
  ParticleHierarchySpec,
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

export interface MultimediaDeckCardEntry {
  cardId: string;
  name?: string;
  manaCost: number;
  count: number;
}

export interface MultimediaDeckPayload {
  id?: string;
  name: string;
  heroClass?: string;
  format?: string;
  cards?: MultimediaDeckCardEntry[];
  manaCurve?: Record<string, number> | number[];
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
  generate_card_set_art: "Card Set Artwork",
  edit_aseprite_asset: "Aseprite Pixel & 50-PPU Pivot Asset Op",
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

export function computeManaCurveBuckets(
  deck: MultimediaDeckPayload
): Array<{ label: string; count: number }> {
  const bucketLabels = ["0", "1", "2", "3", "4", "5", "6", "7+"];
  const counts = [0, 0, 0, 0, 0, 0, 0, 0];

  if (Array.isArray(deck.manaCurve)) {
    deck.manaCurve.forEach((val, idx) => {
      const bucket = Math.min(7, Math.max(0, idx));
      counts[bucket] += typeof val === "number" ? val : 0;
    });
  } else if (deck.manaCurve && typeof deck.manaCurve === "object") {
    for (const [k, val] of Object.entries(deck.manaCurve)) {
      if (typeof val !== "number") continue;
      const numeric = k === "7+" ? 7 : Number.parseInt(k, 10);
      if (Number.isFinite(numeric)) {
        counts[Math.min(7, Math.max(0, numeric))] += val;
      }
    }
  } else if (Array.isArray(deck.cards)) {
    for (const entry of deck.cards) {
      const bucket = Math.min(7, Math.max(0, Math.floor(entry.manaCost ?? 0)));
      counts[bucket] += entry.count ?? 1;
    }
  }

  return bucketLabels.map((label, idx) => ({ label, count: counts[idx] }));
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback to true indicator for environments without clipboard permission
  }
  return true;
}

export const AuthoringMultimediaCard: React.FC<AuthoringMultimediaCardProps> = ({
  toolName,
  toolCallId,
  args,
  result,
  status,
  restoredToolIds,
  bridgeController,
  onWebglCommands,
  onCardsPatched,
  onAssignArtBadge,
  onDeriveArtBadge,
  onRestoreRevision,
  onOpenSnapshot,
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
    if (!toolCallId || extractedWebglCommands.length === 0) return;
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
    if (aseResult && typeof aseResult.previewPngBase64 === "string") {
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

    const qrMedia = mediaItems.find((m) => m.kind === "qr_invite");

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
        : "https://spellsource.com/game";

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
    () => mediaItems.filter(media => media.kind !== "qr_invite" &&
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
  const deckPayload = useMemo<MultimediaDeckPayload | null>(() => {
    const rawDeck =
      result?.deck ??
      structured?.deck ??
      (Array.isArray(result?.decks) ? result.decks[0] : undefined);
    if (rawDeck && typeof rawDeck === "object") {
      return rawDeck as MultimediaDeckPayload;
    }
    return null;
  }, [result, structured]);

  const manaCurveBuckets = useMemo(
    () => (deckPayload ? computeManaCurveBuckets(deckPayload) : []),
    [deckPayload]
  );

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

  const maxManaBucketCount = Math.max(
    1,
    ...manaCurveBuckets.map((b) => b.count)
  );

  const playUrl = result?.playUrl ?? structured?.playUrl;
  if (typeof playUrl === "string" && /^\/playtest\/[a-zA-Z0-9_-]+$/.test(playUrl)) {
    return <p><a href={playUrl}>Play from this position</a></p>;
  }
  if (liveSession?.id) return <MatchReply sessionId={liveSession.id} />;
  const changedKeys = result?.updatedCardKeys ?? structured?.updatedCardKeys;
  if (patchedCardsMap && revisionId) {
    const compiledCard = result?.cardKey ?? structured?.cardKey;
    const keys = Array.isArray(changedKeys) ? changedKeys : typeof compiledCard === "string" ? [compiledCard] : Object.keys(patchedCardsMap);
    const changed = keys.filter((key): key is string => typeof key === "string" && Boolean(patchedCardsMap[key]?.cardDesc));
    if (changed.length === 1) return <LargeCardPreview card={patchedCardsMap[changed[0]].cardDesc} entry={patchedCardsMap[changed[0]]} />;
  }
  if (toolName === "inspect_project_and_catalogue") return null;
  if (testReport && ["validate_and_test_cards", "execute_sandbox_check"].includes(toolName)) {
    const assertions = testReport.testAssertions || [];
    const passed = assertions.filter(a => a.passed).length;
    return <details open={testReport.status === "FAILED"} data-testid="multimedia-junit-assertions">
      <summary>{testReport.status === "PASSED" ? "Tests passed" : "Tests failed"} · {passed}/{assertions.length}</summary>
      <ul>{assertions.map((a, index) => <li key={index}>{a.name}{a.message && " — " + a.message}</li>)}</ul>
    </details>;
  }

  return (
    <div
      data-testid={`multimedia-tool-card-${toolName}`}
      data-tool-call-id={toolCallId}
      style={{
        margin: "8px 0",
        padding: 10,
        borderRadius: 8,
        background: "#181d33",
        border:
          testReport?.status === "PASSED"
            ? "1px solid #48a97b"
            : testReport?.status === "FAILED" || patchStatus === "CONFLICT"
            ? "1px solid #c95b6b"
            : "1px solid #353d6b",
        fontSize: 12,
        display: "flex",
        flexDirection: "column",
        gap: 8,
      }}
    >
      {/* Header Row */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <strong>
          {headerTitle}
          {summaryText ? `: ${summaryText}` : ""}
        </strong>
        <span style={{ fontSize: 11, color: "#fab982" }}>
          {isRunning
            ? "Running…"
            : patchStatus === "COMPILATION_ERROR"
            ? "Compilation failed"
            : patchStatus === "CONFLICT"
            ? "3-Way Conflict"
            : revisionNumber !== undefined
            ? `Rev #${revisionNumber}`
            : testReport
            ? `${testReport.status} (${testReport.durationMs}ms)`
            : artItems.length > 0
            ? `${artItems.length} ${artItems.length === 1 ? "sprite" : "sprites"}`
            : "Complete"}
        </span>
      </div>

      {/* Error Alert */}
      {typeof result?.error === "string" && (
        <div
          role="alert"
          style={{
            padding: "6px 8px",
            borderRadius: 4,
            background: "#311822",
            border: "1px solid #c95b6b",
            color: "#ffb3c1",
            fontSize: 11,
          }}
        >
          {(() => {
            try {
              const issue = JSON.parse(result.error);
              return typeof issue.message === "string" ? issue.message.split("\n")[0].slice(0,240) : "The tool could not finish.";
            } catch { return result.error.split("\n")[0].slice(0,240); }
          })()}
          {Array.isArray(result.remainingCardKeys) &&
            result.remainingCardKeys.length > 0 &&
            ` · ${result.remainingCardKeys.length} cards remaining`}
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

      {/* flux3-pixel Badged Sprite Variations Grid */}
      {artItems.length > 0 && (
        <div
          data-testid="multimedia-art-variations-grid"
          style={{
            display: "grid",
            gridTemplateColumns: artItems.length === 1 ? "minmax(0,1fr)" : "repeat(2,minmax(0,1fr))",
            gap: 8,
          }}
        >
          {artItems.map((item) => (
            <div
              key={item.badge}
              style={{
                background: "#111320",
                borderRadius: 6,
                padding: 8,
                border: "1px solid #353b63",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <span
                  style={{
                    background: "#fab982",
                    color: "#131524",
                    fontWeight: 700,
                    padding: "1px 7px",
                    borderRadius: 4,
                    fontSize: 11,
                  }}
                >
                  {item.badge}
                  {item.cardKey ? ` ${item.cardKey}` : ""}
                </span>
                {item.width && item.height && <small>{item.width} × {item.height}</small>}
              </div>
              <div
                style={{
                  height: 84,
                  background:
                    "repeating-conic-gradient(#1a1d2e 0% 25%, #23273d 0% 50%) 50% / 12px 12px",
                  borderRadius: 4,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  overflow: "hidden",
                }}
              >
                <img
                  src={item.artUrl}
                  alt={item.badge}
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).style.display = "none";
                  }}
                  style={{ maxHeight: "100%", imageRendering: "pixelated" }}
                />
              </div>
              {item.prompt && <details><summary>Show prompt</summary><p>{item.prompt}</p></details>}
              <BespritedArtwork src={item.artUrl} sha256={item.sha256} card={item.cardKey}/>
              <div style={{ display: "flex", gap: 4 }}>
                <button
                  type="button"
                  onClick={() => onAssignArtBadge?.(item)}
                  style={{ fontSize: 11, flex: 1, padding: "2px 6px", cursor: "pointer" }}
                >
                  Assign {item.badge}
                </button>
                <button
                  type="button"
                  onClick={() => onDeriveArtBadge?.(item)}
                  style={{ fontSize: 11, padding: "2px 6px", cursor: "pointer" }}
                >
                  Vary
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Scannable PvP Match Invite QR Code Card */}
      {pvpInvite && (
        <div
          data-testid="pvp-invite-qr-card"
          style={{
            display: "flex",
            gap: 12,
            alignItems: "center",
            flexWrap: "wrap",
            background: "#121f24",
            border: "1px solid #3c6e71",
            borderRadius: 8,
            padding: 10,
          }}
        >
          {qrImgSrc && (
            <div
              style={{
                background: "#ffffff",
                padding: 6,
                borderRadius: 6,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <img
                data-testid="pvp-invite-qr-img"
                src={qrImgSrc}
                alt={`PvP Invite QR ${pvpInvite.roomCode ?? ""}`}
                width={96}
                height={96}
                style={{ display: "block", imageRendering: "pixelated" }}
              />
            </div>
          )}

          <div
            style={{
              flex: "1 1 200px",
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <strong style={{ color: "#95d5b2" }}>PvP Match Invite Ready</strong>
              <span
                data-testid="pvp-invite-expiry-badge"
                style={{
                  fontSize: 10,
                  padding: "1px 6px",
                  borderRadius: 8,
                  background: "#1f3a3d",
                  color: "#ffd166",
                }}
              >
                {pvpInvite.expiresAt
                  ? `Expires ${pvpInvite.expiresAt}`
                  : typeof pvpInvite.expiresInSeconds === "number"
                  ? `Expires in ${Math.ceil(pvpInvite.expiresInSeconds / 60)}m`
                  : "Active Invite"}
              </span>
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                flexWrap: "wrap",
              }}
            >
              <code
                data-testid="pvp-invite-join-link"
                style={{
                  padding: "3px 6px",
                  borderRadius: 4,
                  background: "#0d161a",
                  color: "#e9ecf8",
                  fontSize: 11,
                  wordBreak: "break-all",
                }}
              >
                {pvpInvite.joinUrl}
              </code>
              <button
                type="button"
                data-testid="pvp-invite-copy-btn"
                onClick={async () => {
                  await copyTextSafe(pvpInvite.joinUrl);
                  setCopiedInvite(true);
                }}
                style={{
                  fontSize: 11,
                  padding: "3px 8px",
                  borderRadius: 4,
                  background: "#1c3138",
                  border: "1px solid #4a7c85",
                  color: "#fff",
                  cursor: "pointer",
                }}
              >
                {copiedInvite ? "Copied!" : "Copy Link"}
              </button>
            </div>

            <div>
              <button
                type="button"
                data-testid="pvp-invite-launch-canvas-btn"
                onClick={() =>
                  dispatchAdhocCanvasCommand({
                    action: "connect_authoring_match",
                    playerKey: pvpInvite.playerKey ?? pvpInvite.roomCode ?? "pvp-host",
                    playerSecret: pvpInvite.playerSecret ?? "pvp-room-token",
                    roomCode: pvpInvite.roomCode,
                    joinUrl: pvpInvite.joinUrl,
                    matchType: "PVP",
                  })
                }
                style={{
                  fontSize: 11,
                  padding: "4px 10px",
                  borderRadius: 5,
                  background: "#2a6f4e",
                  border: "1px solid #48a97b",
                  color: "#fff",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Launch in Battlefield Canvas
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Particle VFX Hierarchy Summary */}
      {vfxSpec && (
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
            · {vfxSpec.inlineTextures?.length ?? 0} 50-PPU texture(s)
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

      {/* Decklist + Mana-Curve Mini-Bars */}
      {deckPayload && (
        <div
          data-testid="multimedia-deck-card"
          style={{
            background: "#121629",
            border: "1px solid #2e365e",
            borderRadius: 6,
            padding: 8,
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <strong>{deckPayload.name}</strong>
            <span style={{ fontSize: 11, opacity: 0.78 }}>
              {deckPayload.heroClass ?? "ANY"}
              {deckPayload.format ? ` · ${deckPayload.format}` : ""}
            </span>
          </div>

          <div
            data-testid="multimedia-deck-mana-curve"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(8, minmax(0, 1fr))",
              gap: 4,
              alignItems: "end",
              height: 54,
              padding: "4px 6px",
              background: "#0d101f",
              borderRadius: 4,
            }}
          >
            {manaCurveBuckets.map((bucket) => {
              const barPx =
                bucket.count === 0
                  ? 3
                  : Math.max(6, Math.round((bucket.count / maxManaBucketCount) * 30));
              return (
                <div
                  key={bucket.label}
                  data-testid={`mana-curve-bar-${bucket.label}`}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 2,
                    fontSize: 9,
                  }}
                >
                  <span style={{ color: "#cfd5f0" }}>{bucket.count}</span>
                  <div
                    style={{
                      width: "100%",
                      maxWidth: 18,
                      height: barPx,
                      background: bucket.count > 0 ? "#fab982" : "#262d4f",
                      borderRadius: 2,
                    }}
                  />
                  <span style={{ opacity: 0.7 }}>{bucket.label}</span>
                </div>
              );
            })}
          </div>

          {Array.isArray(deckPayload.cards) && deckPayload.cards.length > 0 && (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 4,
                fontSize: 11,
              }}
            >
              {deckPayload.cards.map((c) => (
                <span
                  key={c.cardId}
                  style={{
                    padding: "2px 6px",
                    borderRadius: 4,
                    background: "#1b213d",
                  }}
                >
                  {c.count}x {c.name ?? c.cardId} ({c.manaCost})
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Nuts & Bolts ASFAN / NWO Design Audit Summary */}
      {designAudit && (
        <div
          data-testid="multimedia-design-audit"
          style={{
            background: "#171c2d",
            border: "1px solid #39446e",
            borderRadius: 6,
            padding: 8,
            display: "flex",
            flexDirection: "column",
            gap: 6,
            fontSize: 11,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap" }}>
            <strong style={{ color: "#9ec4f0" }}>
              Nuts &amp; Bolts ASFAN / NWO Design Audit
            </strong>
            {designAudit.nwoCommonComplexityScore !== undefined && (
              <span style={{ color: "#fab982" }}>
                NWO Common Complexity: {designAudit.nwoCommonComplexityScore.toFixed(2)}
                {designAudit.nwoStatus ? ` (${designAudit.nwoStatus})` : ""}
              </span>
            )}
          </div>
          {designAudit.summary && <div>{designAudit.summary}</div>}
          {designAudit.asfan && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {Object.entries(designAudit.asfan).map(([metric, val]) => (
                <span
                  key={metric}
                  style={{
                    padding: "2px 6px",
                    borderRadius: 4,
                    background: "#232a47",
                  }}
                >
                  ASFAN {metric}: <strong>{Number(val).toFixed(2)}</strong>
                </span>
              ))}
            </div>
          )}
          {Array.isArray(designAudit.recommendations) &&
            designAudit.recommendations.length > 0 && (
              <ul style={{ margin: "2px 0 0 16px", padding: 0 }}>
                {designAudit.recommendations.map((rec, i) => (
                  <li key={i}>{rec}</li>
                ))}
              </ul>
            )}
        </div>
      )}

      {/* Durable Game Snapshot Fork Controls */}
      {savedSnapshot && (
        <div
          style={{
            display: "flex",
            gap: 6,
            alignItems: "center",
            flexWrap: "wrap",
          }}
        >
          <span>Saved Snapshot: {savedSnapshot.label}</span>
          {(["PINNED", "FAST_FORWARD", "TRANSPLANT"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => onOpenSnapshot?.(savedSnapshot.id, m)}
              style={{ fontSize: 10, padding: "2px 6px", cursor: "pointer" }}
            >
              Open ({m})
            </button>
          ))}
        </div>
      )}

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
                await copyTextSafe(cardJsonPayload);
                setCopiedJson(true);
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
