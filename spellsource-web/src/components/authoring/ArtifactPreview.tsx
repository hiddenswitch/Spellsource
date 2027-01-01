import {
  AuthoringArtifactPreviewDocument,
  MutateAuthoringArtReviewDocument,
} from "../../__generated__/client";
import { useAuthoringApolloClient } from "../../lib/apollo";
import {actionFailure} from "../../lib/workshop-client-error";
import { useRouter } from "next/router";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { FiX } from "@react-icons/all-files/fi/FiX";
import type { WorkshopArtifact } from "../../lib/authoring-artifacts";
import type { AuthoringCardDesc } from "../../lib/authoring-types";
import ArtifactHistoryList from "./ArtifactHistoryList";
import LargeCardPreview from "./LargeCardPreview";
import styles from "./artifact-preview.module.css";

type Detail = {
  revision?: string;
  cards?: { key: string; name: string }[];
  assigned?: { key: string; name: string }[];
  project?: string;
  url?: string;
  prompt?: string;
  artHash?: string;
  colors?: string[];
  cardIds?: string[];
  source?: string;
  language?: string;
};
export default function ArtifactPreview({
  item,
  href,
  close,
  original,
  reference,
  staged,
}: {
  item: WorkshopArtifact;
  href: string;
  staged: () => void;
  close: () => void;
  original: () => void;
  reference?: () => void;
}) {
  const apolloClient = useAuthoringApolloClient();
  const apolloClientRef = useRef(apolloClient);
  apolloClientRef.current = apolloClient;
  const router = useRouter();
  const { projectId, threadId } = router.query;
  const [target, setTarget] = useState("");
  const [staging, setStaging] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const [detail, setDetail] = useState<Detail>();
  const picture = useRef<HTMLImageElement>(null);
  const [size, setSize] = useState("");
  const [failed, setFailed] = useState(false);
  const [documentText, setDocument] = useState<string>();
  const [imageError, setImageError] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    setFailed(false);
    void (async () => {
      const res = await apolloClientRef.current.query({
        query: AuthoringArtifactPreviewDocument,
        variables: {
          projectId: typeof projectId === "string" ? projectId : null,
          messageId: item.messageId,
          toolCallId: item.toolCallId,
          artifactId: item.id,
        },
        fetchPolicy: "network-only",
        context: { fetchOptions: { signal } },
      });
      const rawJson = res.data?.authoringArtifactPreview?.json;
      if (!rawJson) throw Error();
      const data: Detail = JSON.parse(rawJson) as Detail;
      if (!signal.aborted) setDetail(data);
      if (item.kind === "Upload" && !item.thumbnail && data.url) {
        const file = await fetch(data.url, { signal });
        if (!file.ok) throw Error();
        const text = await file.text();
        if (!signal.aborted) setDocument(text.length > 32000 ? text.slice(0, 32000) + "…" : text);
      }
    })().catch(() => {
      if (!signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [item, attempt, projectId]);
  async function stage() {
    setError("");
    setStaging(true);
    try {
      const response = await apolloClient.mutate({
        mutation: MutateAuthoringArtReviewDocument,
        variables: {
          input: {
            action: "stage",
            projectId: String(projectId ?? ""),
            threadId: String(threadId ?? ""),
            revision: String(detail?.revision ?? ""),
            cardKey: target,
            artifact: {
              messageId: item.messageId,
              toolCallId: item.toolCallId,
              artifactId: item.id,
            },
          },
        },
      });
      const activeReviewJson = response.data?.mutateAuthoringArtReview?.state?.activeReviewJson;
      if (!activeReviewJson) throw Error("Could not start a preview.");
      window.dispatchEvent(new Event("spellsource-art-review"));
      staged();
    } catch (e) {
      setError(actionFailure(e, "Could not start a preview."));
    } finally {
      setStaging(false);
    }
  }
  const src = item.thumbnail || (item.kind === "Artwork" ? detail?.url : undefined);
  useEffect(() => {
    const image = picture.current;
    const frame = image?.parentElement;
    if (!image || !frame || !size) return;
    // Choose a whole number of physical pixels per source pixel when enlarging.
    const resize = () => {
      const ratio = window.devicePixelRatio;
      const fit =
        Math.min(frame.clientWidth / image.naturalWidth, frame.clientHeight / image.naturalHeight) * ratio;
      const scale = (Math.floor(fit) || fit) / ratio;
      image.style.width = image.naturalWidth * scale + "px";
      image.style.height = image.naturalHeight * scale + "px";
    };
    let pending = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(resize);
    });
    observer.observe(frame);
    resize();
    return () => { observer.disconnect(); cancelAnimationFrame(pending); };
  }, [size]);
  const card = item.kind === "Card" || item.kind === "Class";
  return (
    <dialog
      ref={dialog}
      className={styles.preview}
      aria-labelledby="preview-title"
      onCancel={close}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className={styles.layout}>
        <header>
          <div>
            <small>
              {item.kind}
              {size && ` (${size})`}
            </small>
            <h2 id="preview-title">{item.title}</h2>
          </div>
          <button type="button" aria-label="Close preview" onClick={close}>
            <FiX aria-hidden="true" />
          </button>
        </header>
        <section>
          {src && !imageError && (
            <div className={styles.stage}>
              <img
                ref={picture}
                src={src}
                alt={item.title}
                onError={() => setImageError(true)}
                onLoad={({ currentTarget: i }) => setSize(i.naturalWidth + " × " + i.naturalHeight + " px")}
              />
            </div>
          )}
          {(imageError || (detail && !src && item.kind === "Artwork")) && (
            <p>Image unavailable. Open the original chat to inspect this result.</p>
          )}
          {failed ? (
            <p role="alert">
              Could not load preview details. <button onClick={() => retry((n) => n + 1)}>Retry</button>
            </p>
          ) : (
            !detail && <p role="status">Loading details…</p>
          )}
          {detail && (
            <>
              {src && (
                <>
                  <h3>Assigned cards{detail.project && ` (${detail.project})`}</h3>
                  {!detail.assigned ? (
                    <p>Assignment information unavailable.</p>
                  ) : !detail.assigned.length ? (
                    <p>No saved assignments in this project.</p>
                  ) : (
                    detail.assigned.map(({ key, name }) => (
                      <div key={key} className={styles.assignment}>
                        <strong>{name}</strong> <code>{key}</code>
                      </div>
                    ))
                  )}
                  {projectId === item.projectId && threadId && detail.revision && !!detail.cards?.length && (
                    <div className={styles.picker}>
                      <select
                        aria-label="Preview on card"
                        value={target}
                        onChange={(e) => setTarget(e.target.value)}
                      >
                        <option value="">Choose a card…</option>
                        {detail.cards.map(({ key, name }) => (
                          <option key={key} value={key}>
                            {name} ({key})
                          </option>
                        ))}
                      </select>
                      <button type="button" disabled={!target || staging} onClick={() => void stage()}>
                        Preview in game
                      </button>
                    </div>
                  )}
                  {error && <p role="alert">{error}</p>}
                  {detail.prompt && detail.prompt !== item.title && (
                    <details>
                      <summary>Image prompt</summary>
                      {detail.prompt}
                    </details>
                  )}
                </>
              )}
              {card && (
                <div className={styles.card}>
                  <LargeCardPreview
                    card={
                      {
                        ...detail,
                        ...(detail.artHash
                          ? { art: { sprite: { named: "/art/" + detail.artHash + ".png" } } }
                          : {}),
                      } as AuthoringCardDesc
                    }
                  />
                </div>
              )}
              {detail.colors && (
                <div className={styles.palette}>
                  {detail.colors.map((color, i) => (
                    <span key={i}>
                      <i style={{ backgroundColor: color }} />
                      {color}
                    </span>
                  ))}
                </div>
              )}
              {detail.cardIds?.map((id, i) => (
                <div key={i}>{id}</div>
              ))}
              {detail.source && <pre>{detail.source}</pre>}
              {documentText !== undefined && <pre>{documentText}</pre>}
              {item.fileUrl && (
                <a href={item.fileUrl} download>
                  Download original
                </a>
              )}
              {item.projectId && item.kind !== "Upload" && (
                <section aria-label="Version history">
                  <h3>Version history</h3>
                  <ArtifactHistoryList
                    projectId={item.projectId}
                    kind={item.kind}
                    cardKey={item.cardKey}
                    filePath={item.filePath}
                    onReverted={() => retry((n) => n + 1)}
                  />
                </section>
              )}
              {!src &&
                !card &&
                !item.fileUrl &&
                !detail.source &&
                !detail.colors &&
                !detail.cardIds?.length && (
                  <dl>
                    {Object.entries(detail).map(([key, value]) => (
                      <div key={key}>
                        <dt>{key.replace(/[A-Z]/g, (c) => " " + c.toLowerCase())}</dt>
                        <dd>
                          {Array.isArray(value)
                            ? value
                                .map((entry) =>
                                  entry && typeof entry === "object"
                                    ? [
                                        (entry as Record<string, unknown>).name,
                                        (entry as Record<string, unknown>).role,
                                        (entry as Record<string, unknown>).anchor,
                                      ]
                                        .filter(Boolean)
                                        .join(" · ") || JSON.stringify(entry)
                                    : String(entry)
                                )
                                .join(", ")
                            : typeof value === "object" && value !== null
                              ? JSON.stringify(value, null, 2)
                              : String(value)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
            </>
          )}
        </section>
        <div className={styles.actions}>
          <Link
            href={href}
            scroll={false}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              original();
            }}
          >
            Open original chat
          </Link>
          {reference && (
            <button type="button" onClick={reference}>
              Reference in chat
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}
