import React, {useEffect, useRef} from "react";
import {createPortal} from "react-dom";
import {FiDownload} from "@react-icons/all-files/fi/FiDownload";
import {FiX} from "@react-icons/all-files/fi/FiX";
import styles from "./ArtworkReply.module.css";

export type ArtZoom = "fit" | 2 | 4 | 8;

// The same inspector is used for generated illustrations, sandbox artwork and animated casts.
export function ArtworkInspector({title, size, zoom, onZoom, onClose, onDownload, action, children, footer}: {
  title: string;
  size?: {width: number; height: number};
  zoom: ArtZoom;
  onZoom?: (zoom: ArtZoom) => void;
  onClose: () => void;
  onDownload: () => void;
  action?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    close.current?.focus({preventScroll: true});
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({preventScroll: true});
    };
  }, []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return createPortal(
    <div className={styles.zoomBackdrop} role="dialog" aria-modal="true" aria-label={`Inspect ${title}`}
      data-testid="artwork-zoom-modal" onClick={e => { if (e.target === e.currentTarget) onClose(); }}
      onKeyDown={e => {
        if (e.key !== "Tab") return;
        const buttons = e.currentTarget.querySelectorAll<HTMLElement>("button:enabled, input:enabled, a[href]");
        const first = buttons[0], last = buttons[buttons.length - 1];
        if (e.shiftKey ? e.target === first : e.target === last) {
          e.preventDefault();
          (e.shiftKey ? last : first)?.focus();
        }
      }}>
      <div className={styles.zoomDialog}>
        <div className={styles.zoomHeader}>
          <div className={styles.zoomMeta}>
            <strong>{title}</strong>
            {size && size.width > 0 && <span>{size.width}×{size.height}</span>}
          </div>
          <div className={styles.zoomControls}>
            {onZoom && <div className={styles.zoomScaleGroup} role="group" aria-label="Zoom scale">
              {(["fit", 2, 4, 8] as const).map(level => (
                <button key={level} type="button" aria-pressed={zoom === level} onClick={() => onZoom(level)}>
                  {level === "fit" ? "Fit" : `${level}×`}
                </button>
              ))}
            </div>}
            {action}
            <button type="button" className={styles.zoomIconBtn} aria-label="Download" title="Download" onClick={onDownload}>
              <FiDownload aria-hidden />
            </button>
            <button ref={close} type="button" className={styles.zoomIconBtn} aria-label="Close inspector" title="Close inspector" onClick={onClose}>
              <FiX aria-hidden />
            </button>
          </div>
        </div>
        {children}
        {footer}
      </div>
    </div>, document.body
  );
}
