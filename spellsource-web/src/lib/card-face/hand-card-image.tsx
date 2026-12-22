import pendingArt from "./pending-art.module.css";
import React from "react";
import type { AuthoringCardDesc } from "../authoring-types";

// A draft can submit its own pixels and built-in sprite names. Resolve an
// uploaded reference through the viewer's existing same-origin asset access.
async function draftBody(payload: string, signal: AbortSignal) {
  const card = JSON.parse(payload) as AuthoringCardDesc;
  const named = card.art?.sprite?.named;
  if (!named) return payload;
  const hash = named.match(/^(?:\/art\/|\/api\/art\/(?:generated\/)?)?([a-f0-9]{64})(?:\.(?:png|aseprite|ase|webp))?$/i)?.[1];
  if (!hash) return payload;
  const result = await fetch("/art/" + hash + ".png", { credentials: "same-origin", signal });
  if (!result.ok) throw new Error("Card artwork is unavailable.");
  const blob = await result.blob();
  if (blob.size > 2_000_000) throw new Error("The sprite exceeds the image limit.");
  const src = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not open the sprite."));
    reader.readAsDataURL(new Blob([blob], { type: "image/png" }));
  });
  return JSON.stringify({ ...card, art: { ...card.art, sprite: { named: src } } });
}

function useDraftImage(payload: string | undefined, portraitOnly = false) {
  const [image, setImage] = React.useState<{ payload: string; url: string }>();
  const [failure, setFailure] = React.useState<string>();
  const [retry, setRetry] = React.useState(0);
  React.useEffect(() => {
    if (!payload) return;
    const controller = new AbortController();
    let url: string | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let prepared: string | undefined;
    const load = async (attempt: number) => {
      try {
        prepared ??= await draftBody(payload, controller.signal);
        const response = await fetch("/api/authoring/card-image" + (portraitOnly ? "?view=portrait" : ""), { method: "POST", headers: { "content-type": "application/json" }, body: prepared, signal: controller.signal });
        if (!response.ok) {
          if (response.status >= 500 && attempt < 2) {
            timer = setTimeout(() => load(attempt + 1), 500 * (attempt + 1));
            return;
          }
          throw new Error("Preview unavailable");
        }
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setImage({ url, payload });
        setFailure(undefined);
      } catch {
        if (!controller.signal.aborted) setFailure(payload);
      }
    };
    // Text and spreadsheet editors can deliver several prop changes in one keystroke.
    timer = setTimeout(() => load(0), 80);
    return () => {
      controller.abort();
      clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, [payload, retry, portraitOnly]);
  return {
    url: image?.payload === payload ? image?.url : undefined,
    failed: !!payload && failure === payload,
    retry: () => {
      setFailure(undefined);
      setRetry((n) => n + 1);
    },
  };
}

export function PendingArt({variant, label}: {variant?: "portrait" | "face"; label: string}) {
  return <span className={[pendingArt.mark, variant && pendingArt[variant]].filter(Boolean).join(" ")}
    data-pending-card={variant} role="status" aria-label={label} />;
}

export function DeckPortrait({card, draft}: {card: AuthoringCardDesc; draft?: boolean}) {
  const rendered = useDraftImage(draft ? JSON.stringify(card) : undefined, true);
  const src = draft ? rendered.url : "/api/try/card-image?view=portrait&cardId=" + encodeURIComponent(card.id || "");
  if (!src) return <PendingArt variant="portrait" label="Loading card artwork" />;
  return <img width={36} height={36} src={src} alt="" loading="lazy" data-deck-portrait="" />;
}

export function HandCardImage({ card, draft, imageUrl }: { card: AuthoringCardDesc; draft?: boolean; imageUrl?: string }) {
  const payload = draft || (!imageUrl && !card.id) ? JSON.stringify(card) : undefined;
  const rendered = useDraftImage(payload);
  const face = React.useRef<HTMLImageElement>(null);
  const publicUrl = imageUrl || (!payload && card.id ? "/api/try/card-image?cardId=" + encodeURIComponent(card.id) : undefined);
  const [retry, setRetry] = React.useState(0);
  const [failed, setFailed] = React.useState(false);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => {
    setFailed(false);
    setRetry(0);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [publicUrl]);
  const src = publicUrl ? publicUrl + (retry ? (publicUrl.includes("?") ? "&" : "?") + "retry=" + retry : "") : rendered.url;
  React.useEffect(() => {
    const image = face.current;
    const container = image?.parentElement;
    if (!image || !container || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const fit = () => {
      // The canonical hand capture is 124 UI units wide, two per frame texel.
      const ratio = window.devicePixelRatio || 1;
      const width = Math.min(container.clientWidth, 204);
      const pitch = Math.floor(width * ratio / 62);
      if (pitch) image.style.width = (pitch * 62 / ratio) + "px";
    };
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    observer.observe(container);
    window.addEventListener("resize",fit);
    fit();
    return () => {observer.disconnect();cancelAnimationFrame(frame);window.removeEventListener("resize",fit);};
  },[src,failed]);
  const label = [card.name || card.id, card.type, (card.baseManaCost ?? 0) + " mana", card.description].filter(Boolean).join(". ");
  if (rendered.failed || failed)
    return (
      <button
        type="button"
        onClick={() => {
          if (publicUrl) {
            setRetry((n) => n + 1);
            setFailed(false);
          } else rendered.retry();
        }}
      >
        Retry card preview
      </button>
    );
  if (!src) return <PendingArt variant="face" label={`Loading ${card.name || "card"} preview`} />;
  return (
    <img
      ref={face}
      data-card-face={card.id || card.name}
      data-renderer="unity-hand"
      alt={label}
      aria-busy={!src}
      width={204}
      height={316}
      loading="lazy"
      src={src}
      style={{ maxWidth: "100%", height: "auto", verticalAlign: "middle", imageRendering: "pixelated" }}
      onError={() => {
        if (!publicUrl) return;
        if (retry < 2) timer.current = setTimeout(() => setRetry((n) => n + 1), 500 * (retry + 1));
        else setFailed(true);
      }}
    />
  );
}
