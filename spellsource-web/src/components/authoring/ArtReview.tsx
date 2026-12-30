import {actionFailure} from "../../lib/workshop-client-error";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Buffer } from "buffer";
import type { ArtReview } from "../../lib/authoring-art-review";
import type { AuthoringRevision } from "../../lib/authoring-types";
import styles from "./art-review.module.css";

export type ReviewSprites = Array<{ cardKey: string; hash: string; base64ArtPng?: string }>;
const Context = createContext<{
  revision?: string;
  saved?: string;
  review?: ArtReview;
  sprites?: ReviewSprites;
  busy: boolean;
  error: string;
  stage: (proposal: string) => void;
  apply: (proposal: string) => void;
  toggle: () => void;
  discard: () => void;
  finalize: () => void;
  ready: boolean;
} | null>(null);
export const useArtReview = () => useContext(Context);

async function loadSprites(review: ArtReview, signal: AbortSignal) {
  const sprites: ReviewSprites = [];
  for (const { url, cardKey, hash } of review.items) {
    if (url.startsWith("/art/")) {
      sprites.push({ cardKey, hash });
      continue;
    }
    const response = await fetch(url, { signal });
    if (!response.ok) throw Error("An illustration is no longer available.");
    const bytes = await response.arrayBuffer();
    const digest = Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
    if (digest !== hash) throw Error("The artwork changed. Refresh before previewing.");
    sprites.push({ cardKey, hash, base64ArtPng: Buffer.from(bytes).toString("base64") });
  }
  return sprites;
}

export function ArtReviewProvider({
  projectId,
  threadId,
  revision,
  onSaved,
  enabled = true,
  children,
}: {
  projectId: string;
  threadId: string;
  revision: string;
  onSaved: (revision: AuthoringRevision) => void;
  enabled?: boolean;
  children: ReactNode;
}) {
  const [review, setReview] = useState<ArtReview>();
  const [sprites, setSprites] = useState<ReviewSprites>();
  const [show, setShow] = useState(true);
  const [saved, setSaved] = useState<{ revision: string; proposal?: string }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const run = useCallback(
    async (action: "apply" | "stage" | "read" | "discard" | "finalize", id?: string, proposal?: string) => {
      if (!enabled || !threadId || !revision) return;
      pending.current?.abort();
      const controller = new AbortController();
      pending.current = controller;
      const signal = controller.signal;
      setBusy(true);
      setError("");
      try {
        const res = await fetch("/api/authoring/art-review", {
          method: "POST",
          signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, id, proposal, projectId, threadId, revision }),
        });
        const data = (await res.json().catch(() => null)) as {
          review?: ArtReview;
          revision?: AuthoringRevision;
          error?: string;
        } | null;
        if (signal.aborted) return;
        if (!res.ok || !data) throw Error(data?.error || "Unable to load the artwork preview.");
        setReview(data.review || undefined);
        setSprites(undefined);
        setShow(true);
        if (data.revision) {
          setSaved({ revision: data.revision.id, proposal });
          onSaved(data.revision);
        }
        if (data.review) {
          const images = await loadSprites(data.review, signal);
          if (!signal.aborted && data.review.expires > Date.now()) setSprites(images);
        }
      } catch (e) {
        if (!signal.aborted) setError(actionFailure(e, action === "apply" ? "Could not assign artwork." : "Preview failed."));
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    },
    [enabled, projectId, threadId, revision, onSaved]
  );
  useEffect(() => {
    setReview(undefined);
    setSprites(undefined);
    setError("");
    if (!enabled) return;
    void run("read");
    const refresh = () => void run("read");
    window.addEventListener("spellsource-art-review", refresh);
    return () => {
      window.removeEventListener("spellsource-art-review", refresh);
      pending.current?.abort();
    };
  }, [enabled, run]);
  useEffect(() => {
    if (!review) return;
    const timer = setTimeout(
      () => {
        setReview(undefined);
        setSprites(undefined);
      },
      Math.max(0, review.expires - Date.now())
    );
    return () => clearTimeout(timer);
  }, [review]);
  const active = review?.revision === revision ? review : undefined;
  return (
    <Context.Provider
      value={{
        revision,
        saved: saved && saved.revision === revision ? saved.proposal : undefined,
        review: active,
        sprites: active && show ? sprites : undefined,
        busy,
        error,
        ready: Boolean(sprites),
        toggle: () => setShow((s) => !s),
        discard: () => void run("discard", active?.id),
        finalize: () => void run("finalize", active?.id, active?.proposal),
        apply: (proposal) => void run("apply", undefined, proposal),
        stage: (proposal) => void run("stage", active?.id, proposal),
      }}
    >
      {children}
    </Context.Provider>
  );
}

export function ArtReviewBar() {
  const state = useArtReview();
  if (state?.saved && !state.review)
    return (
      <div role="status" className={styles.bar}>
        Artwork assigned to the saved cards.
      </div>
    );
  if (!state?.review) return null;
  const { review, busy, error } = state;
  return (
    <div className={styles.bar}>
      <details>
        <summary>
          {review.items.length} {review.items.length === 1 ? "illustration" : "illustrations"} (unsaved preview)
        </summary>
        <p>
          Only draft matches in this chat use these illustrations. The preview expires at{" "}
          {new Date(review.expires).toLocaleTimeString()}.
        </p>
        <div className={styles.items}>
          {review.items.map((item) => (
            <div key={item.cardKey}>
              <img src={item.url} alt="" />
              <span>
                {item.name}
                <small>{item.cardKey}</small>
              </span>
            </div>
          ))}
        </div>
      </details>
      <span>{busy ? "Loading…" : state.sprites ? "Draft matches in this chat" : "Showing saved art"}</span>
      <div className={styles.actions}>
        <button disabled={busy || !state.ready} onClick={state.toggle}>
          {state.sprites ? "Show saved" : "Show preview"}
        </button>
        <button disabled={busy} onClick={state.discard}>
          Discard
        </button>
        <button disabled={busy || !state.ready} onClick={state.finalize}>
          Finalize {review.items.length}
        </button>
      </div>
      {error && <p role="alert" style={{ flexBasis: "100%", width: "100%", margin: "6px 0 0", color: "#ffbcc5" }}>{error}</p>}
    </div>
  );
}
