import { useMutation, useQuery } from "@apollo/client/react";
import { Buffer } from "buffer";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AuthoringArtReviewDocument,
  MutateAuthoringArtReviewDocument,
} from "../../__generated__/client";
import { useAuthoringApolloClient } from "../../lib/apollo";
import type { ArtReview } from "../../lib/authoring-art-review";
import { hydrateAuthoringRevisionFromGql } from "../../lib/authoring-graphql-workspace";
import type { AuthoringRevision } from "../../lib/authoring-types";
import { actionFailure } from "../../lib/workshop-client-error";
import styles from "./art-review.module.css";

export type ReviewSprites = Array<{ cardKey: string; hash: string; base64ArtPng?: string }>;

const Context = createContext<{
  revision?: string;
  saved?: string;
  appliedProposalIds: ReadonlySet<string>;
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
  const apolloClient = useAuthoringApolloClient();
  const [sprites, setSprites] = useState<ReviewSprites>();
  const [show, setShow] = useState(true);
  const [localSaved, setLocalSaved] = useState<{ revision: string; proposal?: string }>();
  const [error, setError] = useState("");
  const spriteAbortRef = useRef<AbortController | null>(null);

  const canQuery = Boolean(enabled && projectId && threadId && revision);
  const { data, refetch } = useQuery(AuthoringArtReviewDocument, {
    client: apolloClient,
    variables: {
      projectId,
      threadId,
      revisionId: revision,
    },
    skip: !canQuery,
    fetchPolicy: "cache-and-network",
  });

  const [mutateArtReview, { loading: mutating }] = useMutation(
    MutateAuthoringArtReviewDocument,
    { client: apolloClient }
  );

  const state = data?.authoringArtReview;
  const effectiveRevision =
    state?.revisionId && state.revisionId !== revision ? state.revisionId : revision;

  const parsedReview = useMemo<ArtReview | undefined>(() => {
    if (!state?.activeReviewJson) return undefined;
    try {
      const candidate = JSON.parse(state.activeReviewJson) as ArtReview;
      if (candidate.expires <= Date.now()) return undefined;
      return candidate;
    } catch {
      return undefined;
    }
  }, [state?.activeReviewJson]);

  const appliedProposalIds = useMemo<ReadonlySet<string>>(
    () => new Set(state?.appliedProposalIds ?? []),
    [state?.appliedProposalIds]
  );

  // Clear any stale error banner automatically whenever the revision or synced review advances
  useEffect(() => {
    setError("");
  }, [effectiveRevision, state?.activeReviewJson, state?.appliedProposalIds]);

  useEffect(() => {
    if (!canQuery) return;
    const refresh = () => {
      void refetch();
    };
    window.addEventListener("spellsource-art-review", refresh);
    return () => {
      window.removeEventListener("spellsource-art-review", refresh);
    };
  }, [canQuery, refetch]);

  const active = parsedReview?.revision === effectiveRevision ? parsedReview : undefined;

  useEffect(() => {
    spriteAbortRef.current?.abort();
    setSprites(undefined);
    if (!active) return;
    const controller = new AbortController();
    spriteAbortRef.current = controller;
    void loadSprites(active, controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted && active.expires > Date.now()) {
          setSprites(loaded);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setError(actionFailure(e, "Preview failed."));
        }
      });
    const timer = setTimeout(
      () => {
        setSprites(undefined);
        void refetch();
      },
      Math.max(0, active.expires - Date.now())
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [active, refetch]);

  const run = useCallback(
    async (
      action: "apply" | "stage" | "discard" | "finalize",
      id?: string,
      proposal?: string
    ) => {
      if (!enabled || !projectId || !threadId || !effectiveRevision) return;
      setError("");
      setShow(true);
      try {
        const res = await mutateArtReview({
          variables: {
            input: {
              projectId,
              threadId,
              revision: effectiveRevision,
              action,
              ...(id ? { id } : {}),
              ...(proposal ? { proposal } : {}),
            },
          },
        });
        const payload = res.data?.mutateAuthoringArtReview;
        if (!payload) {
          throw new Error("Unable to load the artwork preview.");
        }
        const hydratedRev = hydrateAuthoringRevisionFromGql(
          payload.revision ?? payload.project?.headRevision
        );
        if (hydratedRev && (action === "apply" || action === "finalize")) {
          setLocalSaved({ revision: hydratedRev.id, proposal });
          onSaved(hydratedRev);
        }
      } catch (e) {
        // Re-sync from server so if another tab/session already applied or updated the project,
        // our Apollo cache updates and the stale Apply button disappears immediately.
        void refetch();
        setError(
          actionFailure(
            e,
            action === "apply" ? "Could not assign artwork." : "Preview failed."
          )
        );
      }
    },
    [effectiveRevision, enabled, mutateArtReview, onSaved, projectId, refetch, threadId]
  );

  const latestAppliedProposal =
    (localSaved && localSaved.revision === effectiveRevision
      ? localSaved.proposal
      : undefined) ?? state?.appliedProposalIds?.[0];

  return (
    <Context.Provider
      value={{
        revision: effectiveRevision,
        saved: latestAppliedProposal,
        appliedProposalIds,
        review: active,
        sprites: active && show ? sprites : undefined,
        busy: mutating,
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
  const { review, ready, busy, error, sprites, toggle, finalize, discard } = state;
  const count = review.items.length;
  return (
    <section aria-label="Artwork preview" className={styles.bar}>
      <div className={styles.summary}>
        <strong>
          {ready ? "Previewing" : "Loading preview for"} {count}{" "}
          {count === 1 ? "illustration" : "illustrations"}
        </strong>
        <span>
          {review.items
            .slice(0, 3)
            .map((item) => item.name)
            .join(", ")}
          {count > 3 ? ` +${count - 3} more` : ""}
        </span>
      </div>
      <div className={styles.actions}>
        <button type="button" disabled={!ready || busy} onClick={toggle}>
          {sprites ? "Show saved art" : "Show new art"}
        </button>
        <button type="button" disabled={busy} onClick={discard}>
          Discard
        </button>
        <button
          type="button"
          className={styles.primary}
          disabled={!ready || busy}
          onClick={finalize}
        >
          Finalize
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
