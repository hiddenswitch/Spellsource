import React, { useEffect, useId, useState } from "react";
import { FiDownload } from "@react-icons/all-files/fi/FiDownload";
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
  const [error, setError] = useState("");
  const promptId = useId();
  const [intrinsic, setIntrinsic] = useState<{ src: string; width: number }>();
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
        className={painted ? styles.painting : styles.image}
        style={
          !painted && intrinsic?.src === src
            ? ({
                "--pixel-width": intrinsic.width + "px",
                "--four-times": intrinsic.width * 4 + "px",
              } as React.CSSProperties)
            : undefined
        }
        onLoad={(e) => setIntrinsic({ src, width: e.currentTarget.naturalWidth })}
      />
  );
  return (
    <figure className={styles.figure}>
      {painted ? image : <button type="button" className={styles.imageToggle}
        aria-label={`Open ${title || alt} in Besprited`} onClick={()=>edit.current?.click()}>{image}</button>}
      <div className={styles.actions}>
        {title && (
          <span className={styles.badgeLabel} title={title}>
            {title}
          </span>
        )}
        {prompt && (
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
            card={card}
            sha256={sha256}
            triggerRef={edit}
            nativeCard={nativeCard}
            nativeSource={nativeSource}
            iconOnly
          />
        )}
        {card && routeProjectId && (
          <button
            type="button"
            aria-label={showHistory ? "Hide history" : "History"}
            aria-expanded={showHistory}
            onClick={() => setShowHistory(!showHistory)}
          >
            <FiRotateCcw aria-hidden />
          </button>
        )}
        <button type="button" aria-label="Download" onClick={download}>
          <FiDownload aria-hidden />
        </button>
      </div>
      {expanded && <figcaption id={promptId}>{prompt}</figcaption>}
      {showHistory && card && routeProjectId && (
        <ArtifactHistoryList projectId={routeProjectId} kind="Artwork" cardKey={card} />
      )}
      {error && <p role="alert">{error}</p>}
    </figure>
  );
});

const ARTWORK_GRID_THRESHOLD = 1;
const ARTWORK_PAGE_SIZE = 8;

export const ArtworkResults = React.memo(function ArtworkResults({
  items,
  pageSize = ARTWORK_PAGE_SIZE,
}: {
  items: ArtworkReplyItem[];
  pageSize?: number;
}) {
  const [selectedLayout, setSelectedLayout] = useState<"grid" | "individual">();
  const [page, setPage] = useState(0);

  const total = items.length;
  const defaultLayout: "grid" | "individual" =
    total > ARTWORK_GRID_THRESHOLD ? "grid" : "individual";
  const layout = total === 1 ? "individual" : selectedLayout ?? defaultLayout;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const clampedPage = Math.min(page, totalPages - 1);

  useEffect(() => {
    if (page !== clampedPage) setPage(clampedPage);
  }, [page, clampedPage]);

  if (total === 0) return null;
  if (total === 1) {
    const { key: _k, ...single } = items[0];
    return (
      <div data-testid="multimedia-art-variations-grid" data-layout="individual" data-paged="false">
        <ArtworkReply {...single} />
      </div>
    );
  }

  const isPagedGrid = layout === "grid" && total > pageSize;
  const start = isPagedGrid ? clampedPage * pageSize : 0;
  const visibleItems = isPagedGrid ? items.slice(start, start + pageSize) : items;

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
                aria-label="Previous page"
                disabled={clampedPage === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                ‹
              </button>
              <span aria-live="polite">
                {start + 1}–{start + visibleItems.length} of {total}
              </span>
              <button
                type="button"
                aria-label="Next page"
                disabled={start + pageSize >= total}
                onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              >
                ›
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
      <div className={layout === "grid" ? styles.artworkGrid : undefined}>
        {visibleItems.map((item, idx) => {
          const { key, ...props } = item;
          return <ArtworkReply key={key ?? `${props.src}-${start + idx}`} {...props} />;
        })}
      </div>
    </div>
  );
});
