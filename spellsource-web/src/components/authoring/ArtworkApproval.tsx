import {sanitizeWorkshopErrorText} from "../../lib/authoring-error-display";
import {useArtReview} from "./ArtReview";
import {CurrentCards} from "./DeckReply";
import React, {useContext, useMemo, useState} from "react";
import {createPortal} from "react-dom";
import {useAui, useAuiState} from "@assistant-ui/react";
import {approvalReply, pendingArtworkProposal, proposedEffect} from "../../lib/authoring-artwork-proposal";
import {uploadUrl, uploadedFile} from "../../lib/authoring-uploads";
import type {AuthoringMessageMetadata} from "../../lib/authoring-chat-stream";
import type {AuthoringCardEntry} from "../../lib/authoring-types";
import studio from "./Studio.module.css";

const HEX_HASH_RE = /^[0-9a-f]{64}$/i;
const ART_HASH_URL_RE = /^\/art\/([0-9a-f]{64})\.png$/i;
const BARE_UPLOAD_NAME_RE = /\b([0-9a-f]{64}-[a-zA-Z0-9._-]+\.(?:png|webp|gif|jpg))\b/gi;

function extractHash(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (HEX_HASH_RE.test(trimmed)) return trimmed.toLowerCase();
  const match = ART_HASH_URL_RE.exec(trimmed);
  if (match) return match[1].toLowerCase();
  const file = uploadedFile(trimmed);
  if (file) return file.name.slice(0, 64).toLowerCase();
  return undefined;
}

function collectPrivateUploadsByHash(
  value: unknown,
  out: Map<string, string>,
  bareNames: Map<string, string>,
  ownerRef: { owner?: string },
  depth = 0
): void {
  if (depth > 8 || value === null || value === undefined) return;
  if (typeof value === "string") {
    const file = uploadedFile(value);
    if (file) {
      if (!ownerRef.owner) ownerRef.owner = file.owner;
      const hash = file.name.slice(0, 64).toLowerCase();
      if (!out.has(hash)) out.set(hash, value);
      return;
    }
    BARE_UPLOAD_NAME_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = BARE_UPLOAD_NAME_RE.exec(value)) !== null) {
      const name = match[1];
      const hash = name.slice(0, 64).toLowerCase();
      if (!bareNames.has(hash)) bareNames.set(hash, name);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPrivateUploadsByHash(item, out, bareNames, ownerRef, depth + 1);
    return;
  }
  if (typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectPrivateUploadsByHash(v, out, bareNames, ownerRef, depth + 1);
    }
  }
}

function resolveSpriteUrl(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (
    trimmed.startsWith("/art/") ||
    trimmed.startsWith("/api/") ||
    trimmed.startsWith("data:image/") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://")
  ) {
    return trimmed;
  }
  if (HEX_HASH_RE.test(trimmed)) {
    return `/art/${encodeURIComponent(trimmed)}.png`;
  }
  return undefined;
}

function resolveCardArtUrl(entry?: AuthoringCardEntry): string | undefined {
  if (!entry) return undefined;
  const artHash = entry.artHash?.trim();
  if (artHash) {
    return resolveSpriteUrl(artHash) ?? `/art/${encodeURIComponent(artHash)}.png`;
  }
  return resolveSpriteUrl(entry.cardDesc?.art?.sprite?.named);
}

function formatTargetLabel(cardKey: string, entry?: AuthoringCardEntry): string {
  const named = entry?.cardDesc?.name?.trim();
  if (named) return named;
  return cardKey
    .replace(/^(?:minion|spell|weapon|hero|hero_power|class|token|secret)_/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

interface HoverZoomState {
  url: string;
  label: string;
  left: number;
  top: number;
}

function extractVfxPreviewUrl(resultObj: Record<string, unknown>): string | undefined {
  const structured =
    resultObj.structured && typeof resultObj.structured === "object"
      ? (resultObj.structured as Record<string, unknown>)
      : resultObj;
  const vfxPreview =
    structured.vfxPreview && typeof structured.vfxPreview === "object"
      ? (structured.vfxPreview as Record<string, unknown>)
      : resultObj.vfxPreview && typeof resultObj.vfxPreview === "object"
      ? (resultObj.vfxPreview as Record<string, unknown>)
      : undefined;
  const fromPreview =
    resolveSpriteUrl(typeof vfxPreview?.animatedUrl === "string" ? vfxPreview.animatedUrl : undefined) ??
    resolveSpriteUrl(typeof vfxPreview?.filmstripUrl === "string" ? vfxPreview.filmstripUrl : undefined);
  if (fromPreview) return fromPreview;
  const media = Array.isArray(resultObj.media) ? resultObj.media : [];
  for (const item of media) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (rec.kind === "vfx_preview") {
      const u =
        resolveSpriteUrl(typeof rec.url === "string" ? rec.url : undefined) ??
        resolveSpriteUrl(typeof rec.dataUrl === "string" ? rec.dataUrl : undefined);
      if (u) return u;
    }
  }
  return undefined;
}

function ApprovalThumb({
  url,
  alt,
  emptyLabel,
  onHover,
  onLeave,
}: {
  url?: string;
  alt: string;
  emptyLabel: string;
  onHover: (state: HoverZoomState) => void;
  onLeave: () => void;
}) {
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const effectiveUrl = fallbackUrl ?? url;
  if (!effectiveUrl) {
    return (
      <span
        className={studio.artworkEmptyBox}
        role="img"
        aria-label={emptyLabel}
        title={emptyLabel}
      />
    );
  }
  const showPreview = (target: HTMLElement) => {
    const rect = target.getBoundingClientRect();
    const previewSize = 192;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
    const left = Math.max(
      12,
      Math.min(vw - previewSize - 24, rect.left + rect.width / 2 - previewSize / 2)
    );
    const preferAbove = rect.top > previewSize + 28;
    const top = preferAbove ? rect.top - previewSize - 24 : rect.bottom + 10;
    onHover({url: effectiveUrl, label: alt, left, top});
  };
  return (
    <span
      className={studio.artworkThumbFrame}
      tabIndex={0}
      aria-label={alt}
      onMouseEnter={(e) => showPreview(e.currentTarget)}
      onMouseLeave={onLeave}
      onFocus={(e) => showPreview(e.currentTarget)}
      onBlur={onLeave}
    >
      <img
        src={effectiveUrl}
        alt={alt}
        loading="lazy"
        decoding="async"
        className={studio.artworkThumbImg}
        onError={() => {
          if (fallbackUrl) return;
          const hash = extractHash(url);
          if (hash && url && ART_HASH_URL_RE.test(url.trim())) {
            setFallbackUrl(`/api/authoring/uploads?hash=${hash}`);
          }
        }}
      />
    </span>
  );
}

/** Outer gate prevents historical messages from subscribing to `thread.messages` during streaming. */
export const ArtworkApproval = React.memo(function ArtworkApproval() {
  const current = useAuiState(s => s.message.isLast && !s.thread.isRunning &&
    !(s.message.metadata?.custom as AuthoringMessageMetadata | undefined)?.outcome);
  if (!current) return null;
  return <ArtworkApprovalContent />;
});

function ArtworkApprovalContent() {
  const session = useArtReview();
  const currentCards = useContext(CurrentCards);
  const aui = useAui();
  const [hovered, setHovered] = useState<HoverZoomState | null>(null);
  const content = useAuiState(s => s.message.content);
  const threadMessages = useAuiState(s => s.thread.messages);

  const {badgeUrls, hashUrls, effectUrlsBySource, effectUrlsByCardKey} = useMemo(() => {
    const badges = new Map<string, string>();
    const hashes = new Map<string, string>();
    const effectBySource = new Map<string, string>();
    const effectByCardKey = new Map<string, string>();
    const bareNames = new Map<string, string>();
    const ownerRef: { owner?: string } = {};

    const collectToolResult = (result: unknown) => {
      if (!result || typeof result !== "object") return;
      collectPrivateUploadsByHash(result, hashes, bareNames, ownerRef);
      const rec = result as Record<string, unknown>;
      const structured =
        rec.structured && typeof rec.structured === "object"
          ? (rec.structured as Record<string, unknown>)
          : rec;
      const items = Array.isArray(structured.items) ? structured.items : [];
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const entry = item as Record<string, unknown>;
        const badge = typeof entry.badge === "string" ? entry.badge.trim().toUpperCase() : "";
        const url =
          resolveSpriteUrl(typeof entry.artUrl === "string" ? entry.artUrl : undefined) ??
          resolveSpriteUrl(typeof entry.url === "string" ? entry.url : undefined) ??
          resolveSpriteUrl(typeof entry.sha256 === "string" ? entry.sha256 : undefined);
        if (badge && url && !badges.has(badge)) badges.set(badge, url);
      }

      if (structured.effectPreviewUrls && typeof structured.effectPreviewUrls === "object") {
        for (const [srcKey, rawUrl] of Object.entries(structured.effectPreviewUrls as Record<string, unknown>)) {
          const resolved = resolveSpriteUrl(typeof rawUrl === "string" ? rawUrl : undefined);
          if (srcKey && resolved && !effectBySource.has(srcKey)) {
            effectBySource.set(srcKey, resolved);
          }
        }
      }

      const vfxUrl = extractVfxPreviewUrl(rec);
      if (vfxUrl) {
        const effectSource =
          typeof structured.effectSource === "string" ? structured.effectSource.trim() : "";
        if (effectSource && !effectBySource.has(effectSource)) {
          effectBySource.set(effectSource, vfxUrl);
        }
        const changeObj =
          structured.change && typeof structured.change === "object"
            ? (structured.change as Record<string, unknown>)
            : undefined;
        const assignments = Array.isArray(changeObj?.assignments) ? changeObj.assignments : [];
        for (const assignment of assignments) {
          if (!assignment || typeof assignment !== "object") continue;
          const a = assignment as Record<string, unknown>;
          const aSrc = typeof a.source === "string" ? a.source.trim() : "";
          const aKey = typeof a.cardKey === "string" ? a.cardKey.trim() : "";
          if (aSrc.startsWith("particle effect ") && !effectBySource.has(aSrc)) {
            effectBySource.set(aSrc, vfxUrl);
          }
          if (aKey && !effectByCardKey.has(aKey)) {
            effectByCardKey.set(aKey, vfxUrl);
          }
        }
        const cardKey = typeof structured.cardKey === "string" ? structured.cardKey.trim() : "";
        if (cardKey && !effectByCardKey.has(cardKey)) {
          effectByCardKey.set(cardKey, vfxUrl);
        }
      }
    };

    const currentParts = Array.isArray(content) ? content : [];
    for (let pIdx = currentParts.length - 1; pIdx >= 0; pIdx--) {
      const part = currentParts[pIdx];
      if (!part || typeof part !== "object" || part.type !== "tool-call") continue;
      collectToolResult((part as {result?: unknown}).result);
    }

    const msgs = threadMessages ?? [];
    for (let mIdx = msgs.length - 1; mIdx >= 0; mIdx--) {
      const msg = msgs[mIdx];
      const msgContent = Array.isArray(msg.content) ? msg.content : [];
      for (let pIdx = msgContent.length - 1; pIdx >= 0; pIdx--) {
        const part = msgContent[pIdx];
        if (!part || typeof part !== "object" || part.type !== "tool-call") continue;
        collectToolResult((part as {result?: unknown}).result);
      }
    }
    if (ownerRef.owner) {
      for (const [hash, name] of bareNames) {
        if (!hashes.has(hash)) hashes.set(hash, uploadUrl(ownerRef.owner, name));
      }
    }
    return {
      badgeUrls: badges,
      hashUrls: hashes,
      effectUrlsBySource: effectBySource,
      effectUrlsByCardKey: effectByCardKey,
    };
  }, [content, threadMessages]);

  const proposal = pendingArtworkProposal(content);
  if (!proposal) return null;
  const reply = approvalReply(proposal);
  const alreadyAppliedInSessionOrCache = Boolean(
    proposal.toolCallId &&
      (session?.saved === proposal.toolCallId ||
        session?.appliedProposalIds?.has(proposal.toolCallId))
  );
  if (
    !reply ||
    alreadyAppliedInSessionOrCache ||
    (proposal.baseRevisionId && session?.revision && proposal.baseRevisionId !== session.revision)
  ) {
    return null;
  }
  const change = proposal.change;
  const items = change.operation === "save" ? [{source:change.source, cardKey:change.filename}] : change.assignments;
  const isAssign = change.operation === "assign";
  const result = content.find(part => part.type === "tool-call" && part.toolCallId === proposal.toolCallId);
  const effect = result?.type === "tool-call" && result.toolName === "build_spell_vfx" && proposedEffect(result.result, change);
  if (session && proposal.baseRevisionId && effect && extractVfxPreviewUrl(result.result as Record<string, unknown>)) {
    return <div className={studio.artworkApprovalActions} data-testid="artwork-approval-review">
      <button type="button" className={studio.artAction} disabled={session.busy || !!session.review}
        onClick={() => {
          if (!aui.thread().getState().isRunning && aui.message().getState().isLast) session.apply(proposal.toolCallId!);
        }}>
        Apply effect to {formatTargetLabel(effect.cardKey, currentCards[effect.cardKey])}
      </button>
      {!session.review && session.error && <p role="alert" className={studio.widgetError}>{sanitizeWorkshopErrorText(session.error)}</p>}
    </div>;
  }
  const direct = session && !!proposal.baseRevisionId && isAssign && items.length <= 100 &&
    new Set(items.map(item => item.cardKey)).size === items.length &&
    items.every(item => currentCards[item.cardKey]?.cardDesc && !item.source.startsWith("particle effect "));
  const resolveSourceUrl = (source: string) => {
    const hash = extractHash(source);
    if (hash && hashUrls.has(hash)) return hashUrls.get(hash);
    return resolveSpriteUrl(source) ?? badgeUrls.get(source.trim().toUpperCase());
  };

  return (
    <details open className={studio.artworkApproval} data-testid="artwork-approval-review">
      <summary>
        {change.operation === "save"
          ? "Review artwork save"
          : items.length === 1
          ? "Review artwork assignment"
          : `Review ${items.length} artwork assignments`}
      </summary>
      <div className={studio.artworkCompareList} role="list">
        {isAssign && (
          <div className={studio.artworkCompareHeader} aria-hidden="true">
            <span>Card</span>
            <span>Old</span>
            <span>New</span>
          </div>
        )}
        {items.map(({source, cardKey}, i) => {
          const cardEntry = isAssign ? currentCards[cardKey] : undefined;
          const oldUrl = isAssign ? resolveCardArtUrl(cardEntry) : undefined;
          const newUrl = resolveSourceUrl(source);
          const isEffect = source.startsWith("particle effect ");
          const effectUrl = isEffect
            ? effectUrlsBySource.get(source) ?? effectUrlsByCardKey.get(cardKey) ?? newUrl
            : undefined;
          const label = isAssign ? formatTargetLabel(cardKey, cardEntry) : cardKey;
          return (
            <div
              key={`${cardKey}-${i}`}
              role="listitem"
              className={
                isAssign ? studio.artworkCompareRow : studio.artworkSaveRow
              }
            >
              <span className={studio.artworkCompareCard} title={cardKey}>
                {label}
              </span>
              {isAssign && (
                <div className={studio.artworkCompareCell}>
                  <ApprovalThumb
                    url={oldUrl}
                    alt={`${label} current artwork`}
                    emptyLabel={`No current artwork for ${label}`}
                    onHover={setHovered}
                    onLeave={() => setHovered(null)}
                  />
                </div>
              )}
              <div className={studio.artworkCompareCell}>
                {isEffect ? (
                  effectUrl ? (
                    <ApprovalThumb
                      url={effectUrl}
                      alt={`${label} proposed particle effect`}
                      emptyLabel={`Particle effect preview unavailable for ${label}`}
                      onHover={setHovered}
                      onLeave={() => setHovered(null)}
                    />
                  ) : (
                    <span className={studio.artworkEffectBadge}>Particle effect</span>
                  )
                ) : (
                  <ApprovalThumb
                    url={newUrl}
                    alt={`${label} proposed artwork`}
                    emptyLabel={`Artwork preview unavailable for ${label}`}
                    onHover={setHovered}
                    onLeave={() => setHovered(null)}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
      <div className={studio.artworkApprovalActions}>
        {session && isAssign && !items.some(item => item.source.startsWith("particle effect ")) && (
          <button
            type="button"
            className={studio.artAction}
            disabled={session.busy || session.review?.proposal === proposal.toolCallId}
            onClick={() => session.stage(proposal.toolCallId!)}
          >
            {session.review?.proposal === proposal.toolCallId
              ? "Preview staged"
              : "Preview in game"}
          </button>
        )}
        {session?.review?.proposal !== proposal.toolCallId && (
          <button
            type="button"
            className={studio.artAction}
            disabled={!!direct && (session.busy || !!session.review)}
            onClick={() => {
              if (!aui.thread().getState().isRunning && aui.message().getState().isLast) {
                if (direct) return session.apply(proposal.toolCallId!);
                aui.thread().append({role: "user", content: [{type: "text", text: reply}]});
              }
            }}
          >
            {change.operation === "save"
              ? "Save artwork"
              : items.length === 1
              ? "Apply assignment"
              : `Apply all ${items.length}`}
          </button>
        )}
      </div>
      {session && !session.review && session.error && (
        <p role="alert" className={studio.widgetError}>{sanitizeWorkshopErrorText(session.error)}</p>
      )}
      {hovered &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className={studio.artworkHoverZoom}
            data-testid="artwork-approval-hover-zoom"
            style={{left: hovered.left, top: hovered.top}}
            aria-hidden="true"
          >
            <img
              src={hovered.url}
              alt={hovered.label}
              className={studio.artworkHoverZoomImg}
            />
          </div>,
          document.body
        )}
    </details>
  );
}
