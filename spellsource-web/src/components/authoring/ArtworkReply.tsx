import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ArtworkInspector, type ArtZoom } from "./ArtworkInspector";
import { FiChevronLeft } from "@react-icons/all-files/fi/FiChevronLeft";
import { FiChevronRight } from "@react-icons/all-files/fi/FiChevronRight";
import { FiDownload } from "@react-icons/all-files/fi/FiDownload";
import { FiEdit2 } from "@react-icons/all-files/fi/FiEdit2";
import { FiFileText } from "@react-icons/all-files/fi/FiFileText";
import { FiGrid } from "@react-icons/all-files/fi/FiGrid";
import { FiList } from "@react-icons/all-files/fi/FiList";
import { FiRotateCcw } from "@react-icons/all-files/fi/FiRotateCcw";
import ArtifactHistoryList from "./ArtifactHistoryList";
import BespritedArtwork from "./BespritedArtwork";
import styles from "./ArtworkReply.module.css";

export interface ArtworkReplyItem {
  key?: string;
  src: string;
  width?: number;
  height?: number;
  prompt?: string;
  alt: string;
  title?: string;
  sha256?: string;
  card?: string;
  nativeSource?: string;
  nativeCard?: boolean;
  /** Full-resolution art rather than pixel art. */
  painted?: boolean;
}

export const ArtworkReply = React.memo(function ArtworkReply({
  src,
  prompt,
  alt,
  title,
  sha256,
  card,
  nativeSource,
  nativeCard,
  painted,
}: Omit<ArtworkReplyItem, "key">) {
  const edit = React.useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [inspectOpen, setInspectOpen] = useState(false);
  const [inspectZoom, setInspectZoom] = useState<ArtZoom>("fit");
  const [editingInPlace, setEditingInPlace] = useState(false);
  const [error, setError] = useState("");
  const promptId = useId();
  const [intrinsic, setIntrinsic] = useState<{ src: string; width: number; height: number }>();
  const routeProjectId =
    typeof window !== "undefined"
      ? window.location.pathname.match(/^\/authoring\/([a-f\d-]{36})\/?$/i)?.[1] ?? ""
      : "";

  async function download() {
    setError("");
    try {
      const response = await fetch(src);
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      if (!blob.size) throw new Error();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download =
        (alt.replace(/[^a-z0-9-]+/gi, "-").slice(0, 80) || "artwork") + ".png";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch {
      setError("Download failed. Please try again.");
    }
  }

  const image = (
      <img
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        data-grid-sprite={painted ? undefined : ""}
        className={painted ? styles.painting : styles.image}
        style={
          !painted && intrinsic?.src === src
            ? ({
                "--pixel-width": intrinsic.width + "px",
                "--four-times": intrinsic.width * 4 + "px",
              } as React.CSSProperties)
            : undefined
        }
        onLoad={(e) =>
          setIntrinsic({
            src,
            width: e.currentTarget.naturalWidth,
            height: e.currentTarget.naturalHeight,
          })
        }
      />
  );

  const zoomModal = inspectOpen && (
    <ArtworkInspector
      title={title || alt}
      size={intrinsic?.src === src ? intrinsic : undefined}
      zoom={inspectZoom}
      onZoom={painted ? undefined : setInspectZoom}
      onDownload={download}
      onClose={() => setInspectOpen(false)}
      action={!painted && (
        <button type="button" className={styles.zoomActionBtn} aria-label="Edit in Besprited" onClick={() => {
          setInspectOpen(false);
          edit.current?.click();
        }}>
          <FiEdit2 aria-hidden />
          <span>Edit</span>
        </button>
      )}
      footer={prompt && <p className={styles.zoomPrompt}>{prompt}</p>}
    >
      <div className={styles.zoomStage}>
        <img
          src={src}
          alt={alt}
          className={painted ? styles.zoomPainting : styles.zoomPixelArt}
          style={!painted && inspectZoom !== "fit" && intrinsic?.src === src && intrinsic.width > 0
            ? {width: intrinsic.width * inspectZoom, height: intrinsic.height * inspectZoom, maxWidth: "none", maxHeight: "none"}
            : undefined}
        />
      </div>
    </ArtworkInspector>
  );

  return (
    <figure className={styles.figure} data-editing={editingInPlace ? "true" : undefined}>
      {!editingInPlace && (
        <button
          type="button"
          className={styles.imageToggle}
          aria-label={`Inspect ${title || alt}`}
          onClick={() => {
            setInspectZoom("fit");
            setInspectOpen(true);
          }}
        >
          {image}
        </button>
      )}
      <div className={editingInPlace ? styles.editorHost : styles.actions}>
        {!editingInPlace && title && (
          <span className={styles.badgeLabel} title={title}>
            {title}
          </span>
        )}
        {!editingInPlace && prompt && (
          <button
            type="button"
            aria-label={expanded ? "Hide prompt" : "Show prompt"}
            aria-expanded={expanded}
            aria-controls={promptId}
            onClick={() => setExpanded(!expanded)}
          >
            <FiFileText aria-hidden />
          </button>
        )}
        {!painted && (
          <BespritedArtwork
            src={src}
            title={title || alt}
            card={card}
            sha256={sha256}
            triggerRef={edit}
            nativeCard={nativeCard}
            nativeSource={nativeSource}
            iconOnly
            onOpenChange={setEditingInPlace}
          />
        )}
        {!editingInPlace && card && routeProjectId && (
          <button
            type="button"
            aria-label={showHistory ? "Hide history" : "History"}
            aria-expanded={showHistory}
            onClick={() => setShowHistory(!showHistory)}
          >
            <FiRotateCcw aria-hidden />
          </button>
        )}
        {!editingInPlace && (
          <button type="button" aria-label="Download" onClick={download}>
            <FiDownload aria-hidden />
          </button>
        )}
      </div>
      {!editingInPlace && expanded && <figcaption id={promptId}>{prompt}</figcaption>}
      {!editingInPlace && showHistory && card && routeProjectId && (
        <ArtifactHistoryList projectId={routeProjectId} kind="Artwork" cardKey={card} />
      )}
      {error && <p role="alert">{error}</p>}
      {zoomModal}
    </figure>
  );
});

const ARTWORK_GRID_THRESHOLD = 1;
const ARTWORK_PAGE_SIZE = 8;

// Share one physical pixel pitch across rows and pages. Older replies may only
// have dimensions after the browser loads a sprite, so keep those by source.
function fitGridSprites(
  grid: HTMLDivElement,
  items: ArtworkReplyItem[],
  measured: Map<string, {width: number; height: number}>
) {
  const images = grid.querySelectorAll<HTMLImageElement>("img[data-grid-sprite]");
  if (!images.length) return;
  let cellWidth = Infinity;
  for (const image of images) {
    const src = image.getAttribute("src");
    if (src && image.naturalWidth && image.naturalHeight) {
      measured.set(src, {width: image.naturalWidth, height: image.naturalHeight});
    }
    const width = image.parentElement!.getBoundingClientRect().width;
    if (width > 0) cellWidth = Math.min(cellWidth, width);
  }
  let widest = 0, tallest = 0;
  for (const item of items) {
    if (item.painted) continue;
    const {width, height} = measured.get(item.src) ?? item;
    if (width && width > widest) widest = width;
    if (height && height > tallest) tallest = height;
  }
  if (!widest || !tallest || !Number.isFinite(cellWidth)) return;
  const cellHeight = parseFloat(getComputedStyle(images[0]).maxHeight) || Infinity;
  const dpr = window.devicePixelRatio || 1;
  const fit = Math.min(4, cellWidth / widest, cellHeight / tallest) * dpr;
  // Only downsample when even one physical pixel per source pixel won't fit.
  const scale = (Math.floor(fit) || fit) / dpr;
  grid.style.setProperty("--sprite-scale", String(scale));
}

export const ArtworkResults = React.memo(function ArtworkResults({
  items,
  pageSize = ARTWORK_PAGE_SIZE,
}: {
  items: ArtworkReplyItem[];
  pageSize?: number;
}) {
  const [selectedLayout, setSelectedLayout] = useState<"grid" | "individual">();
  const [page, setPage] = useState(0);
  const gridRef = useRef<HTMLDivElement>(null);
  const measured = useRef(new Map<string, {width: number; height: number}>());
  const [lockedGridHeight, setLockedGridHeight] = useState<number | undefined>();
  const lastGridWidthRef = useRef<number>(0);

  const total = items.length;
  const defaultLayout: "grid" | "individual" =
    total > ARTWORK_GRID_THRESHOLD ? "grid" : "individual";
  const layout = total === 1 ? "individual" : selectedLayout ?? defaultLayout;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const clampedPage = Math.min(page, totalPages - 1);

  useEffect(() => {
    if (page !== clampedPage) setPage(clampedPage);
  }, [page, clampedPage]);

  const isPagedGrid = layout === "grid" && total > pageSize;
  const start = isPagedGrid ? clampedPage * pageSize : 0;
  const visibleItems = isPagedGrid ? items.slice(start, start + pageSize) : items;
  const isFullPage = isPagedGrid && visibleItems.length === pageSize;

  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!isPagedGrid) setLockedGridHeight(undefined);
    if (layout !== "grid" || !el) return;
    const measure = () => {
      fitGridSprites(el, items, measured.current);
      if (!isPagedGrid) return;
      const width = Math.round(el.getBoundingClientRect().width);
      if (lastGridWidthRef.current && Math.abs(width - lastGridWidthRef.current) > 2) {
        lastGridWidthRef.current = width;
        if (!isFullPage) {
          setLockedGridHeight(undefined);
          return;
        }
      }
      if (width > 0) lastGridWidthRef.current = width;
      if (isFullPage && !el.querySelector('figcaption, [data-editing="true"]')) {
        const height = Math.ceil(el.getBoundingClientRect().height);
        if (height > 0) setLockedGridHeight((prev) => (prev === height ? prev : height));
      }
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(el);
    el.addEventListener("load", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      el.removeEventListener("load", measure, true);
      window.removeEventListener("resize", measure);
      el.style.removeProperty("--sprite-scale");
    };
  }, [layout, items, isPagedGrid, isFullPage, clampedPage, pageSize]);

  if (total === 0) return null;
  if (total === 1) {
    const { key: _k, ...single } = items[0];
    return (
      <div data-testid="multimedia-art-variations-grid" data-layout="individual" data-paged="false">
        <ArtworkReply {...single} />
      </div>
    );
  }

  const trailingPlaceholders = isPagedGrid ? Math.max(0, pageSize - visibleItems.length) : 0;

  return (
    <div
      data-testid="multimedia-art-variations-grid"
      data-layout={layout}
      data-paged={isPagedGrid ? "true" : "false"}
    >
      {total > ARTWORK_GRID_THRESHOLD && (
        <div
          role="group"
          aria-label="Artwork display"
          className={styles.replyToolbar}
          data-testid="artwork-results-toolbar"
        >
          {isPagedGrid && (
            <div className={styles.replyPager} data-testid="artwork-results-pager">
              <button
                type="button"
                className={styles.pagerBtn}
                aria-label="Previous page"
                title="Previous page"
                disabled={clampedPage === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                <FiChevronLeft aria-hidden />
              </button>
              <span className={styles.pagerLabel} aria-live="polite">
                {start + 1}–{start + visibleItems.length} of {total}
              </span>
              <button
                type="button"
                className={styles.pagerBtn}
                aria-label="Next page"
                title="Next page"
                disabled={start + pageSize >= total}
                onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              >
                <FiChevronRight aria-hidden />
              </button>
            </div>
          )}
          <button
            type="button"
            aria-label="Grid view"
            title="Grid view"
            aria-pressed={layout === "grid"}
            onClick={() => setSelectedLayout("grid")}
          >
            <FiGrid aria-hidden />
          </button>
          <button
            type="button"
            aria-label="Individual view"
            title="Individual view"
            aria-pressed={layout === "individual"}
            onClick={() => setSelectedLayout("individual")}
          >
            <FiList aria-hidden />
          </button>
        </div>
      )}
      <div
        ref={gridRef}
        className={layout === "grid" ? styles.artworkGrid : undefined}
        style={
          isPagedGrid && lockedGridHeight
            ? { minHeight: `${lockedGridHeight}px` }
            : undefined
        }
      >
        {visibleItems.map((item, idx) => {
          const { key, ...props } = item;
          return <ArtworkReply key={key ?? `${props.src}-${start + idx}`} {...props} />;
        })}
        {Array.from({ length: trailingPlaceholders }, (_, idx) => (
          <div
            key={`placeholder-${idx}`}
            className={styles.gridSlotPlaceholder}
            aria-hidden="true"
            data-testid="artwork-grid-placeholder"
          />
        ))}
      </div>
    </div>
  );
});
