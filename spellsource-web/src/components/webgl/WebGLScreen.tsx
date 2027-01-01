import React, { useLayoutEffect, useRef, type ComponentPropsWithoutRef } from "react";
import styles from "./WebGLScreen.module.scss";

// Measure the player's own bounds. A Workshop preview can resize independently
// of its page, and the page can move between displays during boot.
export function WebGLScreen({
  children,
  emblem,
  ...props
}: ComponentPropsWithoutRef<"div"> & { emblem?: boolean }) {
  const screen = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = screen.current!;
    const fit = () => {
      const { width, height } = node.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      // Match PixelPerfectCameraAspectController's desktop limit above 1080p.
      // Fit the 354px title with a gutter and keep Compass Pro at least 16 CSS px.
      const limit = Math.max(4, Math.round(Math.min(width / 480, height / 270) * dpr));
      const fitPitch = Math.floor(Math.min(width / 378, height / 220) * dpr);
      const pitch = Math.max(Math.ceil(dpr), Math.min(limit, fitPitch));
      const pixel = pitch / dpr;
      node.style.setProperty("--pixel", pixel + "px");
      node.dataset.mark =
        width >= 378 * pixel && height >= 202 * pixel ? "title" : height >= 142 * pixel ? "emblem" : "none";
    };
    fit();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : undefined;
    observer?.observe(node);
    window.addEventListener("resize", fit);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, []);

  return (
    <div {...props} className={styles.screen} ref={screen}>
      <div className={styles.stack}>
        {emblem && <img className={styles.emblem} src="/static/game-ui/gold-emblem.png" alt="Spellsource" />}
        {children}
      </div>
    </div>
  );
}

export function WebGLLoading({
  progress,
  status,
  version,
}: {
  progress: number;
  status: string;
  version?: string;
}) {
  const percent = Math.round(Math.min(1, Math.max(0, progress)) * 100);
  return (
    <WebGLScreen>
      <div className={styles.mark} role="img" aria-label="Spellsource" />
      <div className={styles.caption}>
        {status}
        {status === "Downloading" ? " " + percent + "%" : "..."}
      </div>
      <div
        className={styles.track}
        role="progressbar"
        aria-label={status}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div className={styles.fill} style={{ "--progress": percent + "%" } as React.CSSProperties} />
      </div>
      {version && <span className={styles.version}>v{version}</span>}
    </WebGLScreen>
  );
}
