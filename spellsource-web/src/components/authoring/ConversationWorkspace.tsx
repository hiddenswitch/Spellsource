import { useApolloClient, useMutation, useQuery, useSubscription } from "@apollo/client/react";
import { FiCheckCircle } from "@react-icons/all-files/fi/FiCheckCircle";
import { FiLayers } from "@react-icons/all-files/fi/FiLayers";
import { FiUsers } from "@react-icons/all-files/fi/FiUsers";
import { signIn, useSession } from "next-auth/react";
import { useRouter } from "next/router";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArchiveAuthoringThreadDocument,
  AuthoringConversationsDocument,
  AuthoringConversationsUpdatedDocument,
  CreateAuthoringThreadDocument,
  RenameAuthoringThreadDocument,
} from "../../__generated__/client";
import { syncApolloAuthSession } from "../../lib/apollo";
import type { ChatArtifactReference } from "../../lib/authoring-artifact-reference";
import { getWorkshopViewportScrollController } from "../../lib/authoring-chat-scroll";
import { hydrateAuthoringThreadFromGql } from "../../lib/authoring-graphql-workspace";
import { actionFailure } from "../../lib/workshop-client-error";
import Footer from "../footer";
import ArtifactSidebar, { useArtifactNavigation } from "./ArtifactSidebar";
import navigation from "./AuthoringNavigation.module.css";
import ConversationSwitcherBar, {
  conversationHref,
  useConversationSidebar,
  type AuthoringChatThreadSummary,
} from "./ConversationSwitcherBar";
import ManageSharingSidebar from "./ManageSharingSidebar";
import PendingChangesSidebar, { usePendingChangesCount } from "./PendingChangesSidebar";
import studio from "./Studio.module.css";
import { WorkshopSearchProvider } from "./WorkshopSearch";

type Conversation = AuthoringChatThreadSummary & { projectId: string };
const Context = createContext<{
  threads: Conversation[];
  ready: boolean;
  newChatRequest: number;
  references: ChatArtifactReference[];
  removeReference: (id: string) => void;
  refresh: () => Promise<void>;
} | null>(null);
export const useConversationHistory = () => useContext(Context);

export default function ConversationWorkspace({ children }: React.PropsWithChildren) {
  const { data: session, update: updateSession } = useSession();
  const sessionExpired = session?.token?.error === "RefreshAccessTokenError";
  const owner = sessionExpired ? undefined : session?.token?.sub;
  return (
    <WorkshopSearchProvider key={owner ?? ""}>
      <OwnerWorkspace
        owner={owner}
        sessionExpired={sessionExpired}
        updateSession={updateSession}
      >
        {children}
      </OwnerWorkspace>
    </WorkshopSearchProvider>
  );
}

function useAuthoringVisualViewport(workspaceRef: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const html = document.documentElement;
    html.setAttribute("data-authoring-workspace", "true");
    let baselineHeight = window.innerHeight;
    let wasKeyboardOpen = false;

    const sync = () => {
      const el = workspaceRef.current;
      if (!el) return;
      const vv = window.visualViewport;
      if (!vv) {
        el.style.removeProperty("--vvh");
        el.style.removeProperty("--vvt");
        el.removeAttribute("data-keyboard-open");
        return;
      }

      const scale = vv.scale ?? 1;
      if (scale > 1.02) {
        el.style.setProperty("--vvt", "0px");
        el.style.removeProperty("--vvh");
        el.removeAttribute("data-keyboard-open");
        return;
      }

      if (window.innerHeight > baselineHeight || Math.abs(window.innerHeight - vv.height) < 60) {
        baselineHeight = Math.max(window.innerHeight, vv.height);
      }

      const heightPx = Math.max(200, Math.round(vv.height));
      const topPx = Math.max(0, Math.round(vv.offsetTop));
      const keyboardLikelyOpen =
        baselineHeight - vv.height > 120 ||
        (window.innerHeight - vv.height > 120 &&
          Boolean(
            document.activeElement &&
              /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)
          ));

      el.style.setProperty("--vvh", `${heightPx}px`);
      el.style.setProperty("--vvt", `${topPx}px`);
      if (keyboardLikelyOpen) {
        el.setAttribute("data-keyboard-open", "true");
      } else {
        el.removeAttribute("data-keyboard-open");
        if (wasKeyboardOpen && window.scrollY !== 0) {
          window.scrollTo(0, 0);
        }
      }

      if (keyboardLikelyOpen && !wasKeyboardOpen) {
        const vp = el.querySelector<HTMLElement>("[data-workshop-viewport]");
        const scrollController = getWorkshopViewportScrollController(vp);
        if (scrollController) {
          requestAnimationFrame(() => {
            scrollController.scrollIfFollowing("instant");
          });
        } else if (vp && vp.scrollHeight - (vp.scrollTop + vp.clientHeight) < 160) {
          requestAnimationFrame(() => {
            vp.scrollTop = vp.scrollHeight;
          });
        }
      }
      wasKeyboardOpen = keyboardLikelyOpen;
    };

    const onOrientationChange = () => {
      baselineHeight = window.innerHeight;
      requestAnimationFrame(sync);
      setTimeout(sync, 250);
    };

    const onFocusOut = () => {
      setTimeout(() => {
        sync();
        const scale = window.visualViewport?.scale ?? 1;
        if (scale <= 1.02 && window.scrollY !== 0) {
          window.scrollTo(0, 0);
        }
      }, 60);
    };

    sync();
    window.visualViewport?.addEventListener("resize", sync);
    window.visualViewport?.addEventListener("scroll", sync);
    window.addEventListener("resize", sync);
    window.addEventListener("orientationchange", onOrientationChange);
    document.addEventListener("focusout", onFocusOut);

    return () => {
      html.removeAttribute("data-authoring-workspace");
      window.visualViewport?.removeEventListener("resize", sync);
      window.visualViewport?.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
      window.removeEventListener("orientationchange", onOrientationChange);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, [workspaceRef]);
}

function OwnerWorkspace({
  owner,
  sessionExpired = false,
  updateSession,
  children,
}: React.PropsWithChildren<{
  owner?: string;
  sessionExpired?: boolean;
  updateSession?: () => Promise<unknown>;
}>) {
  const router = useRouter();
  const apolloClient = useApolloClient();
  const apolloClientRef = useRef(apolloClient);
  apolloClientRef.current = apolloClient;
  const updateSessionRef = useRef(updateSession);
  updateSessionRef.current = updateSession;
  const sidebar = useConversationSidebar();
  const workspaceRef = useRef<HTMLDivElement>(null);
  useAuthoringVisualViewport(workspaceRef);
  const [showArtifacts, setShowArtifacts] = useState(false);
  const [showPendingChanges, setShowPendingChanges] = useState(false);
  const [showSharing, setShowSharing] = useState(false);
  const artifactToggle = useRef<HTMLButtonElement>(null);
  const pendingToggle = useRef<HTMLButtonElement>(null);
  const sharingToggle = useRef<HTMLButtonElement>(null);
  useArtifactNavigation();

  const closeArtifacts = () => {
    setShowArtifacts(false);
    artifactToggle.current?.focus();
  };
  const closePendingChanges = () => {
    setShowPendingChanges(false);
    pendingToggle.current?.focus();
  };
  const closeSharing = () => {
    setShowSharing(false);
    sharingToggle.current?.focus();
  };

  const [newChatRequest, setNewChatRequest] = useState(0);
  const [mutationError, setMutationError] = useState("");
  const [clearedQueryError, setClearedQueryError] = useState<unknown>(null);
  const currentRoute = useRef(router.asPath);
  currentRoute.current = router.asPath;

  const projectId =
    typeof router.query.projectId === "string" ? router.query.projectId : "";
  const currentId =
    typeof router.query.threadId === "string" ? router.query.threadId : "";
  const buildId =
    typeof router.query.buildId === "string" ? router.query.buildId : undefined;
  const pendingCount = usePendingChangesCount(owner ? projectId : "", currentId);

  const {
    data: convData,
    loading: convLoading,
    error: convQueryError,
    refetch: refetchConversations,
  } = useQuery(AuthoringConversationsDocument, {
    skip: !owner,
    fetchPolicy: "cache-and-network",
  });

  useSubscription(AuthoringConversationsUpdatedDocument, {
    skip: !owner,
    onData: ({ client, data }) => {
      const evt = data.data?.authoringConversationsUpdated;
      if (!evt) return;
      client.cache.updateQuery({ query: AuthoringConversationsDocument }, (prev) => {
        const list = prev?.authoringConversations ?? [];
        if (evt.type === "ARCHIVED" || evt.thread?.isArchived) {
          const removeId = evt.removedThreadId ?? evt.thread?.id;
          if (!removeId) return prev;
          return {
            authoringConversations: list.filter((t) => t.id !== removeId),
          };
        }
        if (evt.thread) {
          const next = [
            evt.thread,
            ...list.filter((t) => t.id !== evt.thread!.id),
          ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
          return { authoringConversations: next };
        }
        return prev;
      });
    },
  });

  const [createThreadMut] = useMutation(CreateAuthoringThreadDocument);
  const [renameThreadMut] = useMutation(RenameAuthoringThreadDocument);
  const [archiveThreadMut] = useMutation(ArchiveAuthoringThreadDocument);

  const threads = useMemo<Conversation[]>(() => {
    const nodes = convData?.authoringConversations ?? [];
    return nodes
      .map(hydrateAuthoringThreadFromGql)
      .filter(
        (t): t is NonNullable<ReturnType<typeof hydrateAuthoringThreadFromGql>> =>
          Boolean(t && !t.isArchived)
      );
  }, [convData?.authoringConversations]);

  const ready = !owner || Boolean(convData) || (!convLoading && !convQueryError);
  const activeQueryError =
    convQueryError && convQueryError !== clearedQueryError ? convQueryError : undefined;
  const error =
    mutationError || (activeQueryError && !convData ? "Could not load conversations." : "");

  const routeKey = projectId + "/" + currentId;
  const [draft, setDraft] = useState<{
    key: string;
    references: ChatArtifactReference[];
  }>({ key: routeKey, references: [] });
  const references = draft.key === routeKey ? draft.references : [];
  const removeReference = useCallback(
    (id: string) =>
      setDraft((old) => ({
        ...old,
        references: old.references.filter((ref) => ref.artifactId !== id),
      })),
    []
  );
  function reference(data: ChatArtifactReference) {
    setDraft((old) => {
      const items = old.key === routeKey ? old.references : [];
      return {
        key: routeKey,
        references: items.some((item) => item.artifactId === data.artifactId)
          ? items
          : [...items, data],
      };
    });
    setShowArtifacts(false);
    requestAnimationFrame(() =>
      document.querySelector<HTMLTextAreaElement>("textarea[data-workshop-composer]")?.focus()
    );
  }

  const triggerReSignIn = useCallback(() => {
    void signIn("keycloak", {
      callbackUrl: typeof window !== "undefined" ? window.location.href : "/authoring",
    });
  }, []);

  const refresh = useCallback(async () => {
    setMutationError("");
    try {
      const synced = await syncApolloAuthSession(
        apolloClientRef.current,
        updateSessionRef.current
      );
      if (synced.sessionExpired) {
        return;
      }
      if (!owner) return;
      const fresh = await apolloClientRef.current.query({
        query: AuthoringConversationsDocument,
        fetchPolicy: "network-only",
      });
      if (!fresh.data?.authoringConversations) {
        throw new Error("Could not load conversations.");
      }
      apolloClientRef.current.cache.writeQuery({
        query: AuthoringConversationsDocument,
        data: { authoringConversations: fresh.data.authoringConversations },
      });
      setClearedQueryError(convQueryError ?? null);
      await refetchConversations().catch(() => undefined);
    } catch {
      setClearedQueryError(null);
      setMutationError("Could not load conversations.");
    }
  }, [convQueryError, owner, refetchConversations]);

  const mutate = async (
    operation: "create_thread" | "rename_thread" | "archive_thread",
    project: string,
    id?: string,
    title?: string
  ) => {
    const route = router.asPath;
    setMutationError("");
    try {
      if (operation === "create_thread") {
        const res = await createThreadMut({
          variables: { projectId: project, title: title ?? "New chat" },
          update: (cache, { data }) => {
            const created = data?.createAuthoringThread;
            if (!created) return;
            cache.updateQuery({ query: AuthoringConversationsDocument }, (prev) => ({
              authoringConversations: [
                created,
                ...(prev?.authoringConversations ?? []).filter(
                  (t) => t.id !== created.id
                ),
              ],
            }));
          },
        });
        const createdId = res.data?.createAuthoringThread?.id;
        if (!createdId) throw new Error("Could not save the conversation.");
        if (currentRoute.current === route) {
          await router.push(conversationHref(project, createdId, buildId));
        }
        return;
      }

      if (operation === "rename_thread" && id && title) {
        await renameThreadMut({
          variables: { threadId: id, title },
        });
        return;
      }

      if (operation === "archive_thread" && id) {
        await archiveThreadMut({
          variables: { threadId: id, projectId: project },
          update: (cache) => {
            cache.updateQuery({ query: AuthoringConversationsDocument }, (prev) => ({
              authoringConversations: (prev?.authoringConversations ?? []).filter(
                (t) => t.id !== id
              ),
            }));
          },
        });
        if (currentRoute.current === route && id === currentId) {
          const next = threads.find((t) => t.id !== id && !t.isArchived);
          await router.push(
            next ? conversationHref(next.projectId, next.id, buildId) : "/authoring"
          );
        }
      }
    } catch (cause) {
      if (!(cause as { cancelled?: boolean }).cancelled) {
        setMutationError(actionFailure(cause, "Could not save the conversation."));
      }
    }
  };

  return (
    <Context.Provider
      value={{
        threads,
        ready,
        newChatRequest,
        references,
        removeReference,
        refresh,
      }}
    >
      <div ref={workspaceRef} className={studio.workspace}>
        <div className={navigation.frame}>
          {sidebar.open && (
            <button
              className={navigation.scrim}
              aria-label="Dismiss sidebar"
              onClick={sidebar.dismissMobile}
            />
          )}
          <ConversationSwitcherBar
            owner={owner}
            threads={threads}
            activeThreadId={currentId}
            sidebarOpen={sidebar.open}
            onToggle={sidebar.toggle}
            artifactAction={
              owner && (
                <>
                  <button
                    ref={pendingToggle}
                    type="button"
                    className={navigation.iconButton}
                    data-testid="pending-changes-toggle"
                    aria-label={
                      pendingCount > 0
                        ? `Pending changes (${pendingCount})`
                        : "Pending changes"
                    }
                    aria-expanded={showPendingChanges}
                    title={
                      pendingCount > 0
                        ? `Pending changes (${pendingCount})`
                        : "Pending changes"
                    }
                    onClick={() => {
                      setShowPendingChanges((open) => !open);
                      setShowArtifacts(false);
                      setShowSharing(false);
                      sidebar.dismissMobile();
                    }}
                  >
                    <FiCheckCircle />
                  </button>
                  <button
                    ref={sharingToggle}
                    type="button"
                    className={navigation.iconButton}
                    data-testid="manage-sharing-toggle"
                    aria-label="Manage sharing"
                    aria-expanded={showSharing}
                    title="Manage sharing"
                    onClick={() => {
                      setShowSharing((open) => !open);
                      setShowArtifacts(false);
                      setShowPendingChanges(false);
                      sidebar.dismissMobile();
                    }}
                  >
                    <FiUsers />
                  </button>
                  <button
                    ref={artifactToggle}
                    type="button"
                    className={navigation.iconButton}
                    aria-label="Artifacts"
                    aria-expanded={showArtifacts}
                    title="Artifacts"
                    onClick={() => {
                      setShowArtifacts((open) => !open);
                      setShowPendingChanges(false);
                      setShowSharing(false);
                      sidebar.dismissMobile();
                    }}
                  >
                    <FiLayers />
                  </button>
                </>
              )
            }
            onNavigate={sidebar.dismissMobile}
            buildId={buildId}
            onNewInFolder={(id) => {
              sidebar.dismissMobile();
              void mutate("create_thread", id, undefined, "New chat");
            }}
            onCreateThread={async () => {
              sidebar.dismissMobile();
              setDraft({ key: routeKey, references: [] });
              if (projectId) await mutate("create_thread", projectId, undefined, "New chat");
              else setNewChatRequest((value) => value + 1);
            }}
            onRenameThread={(id, title) => {
              const t = threads.find((item) => item.id === id);
              if (t) return mutate("rename_thread", t.projectId, id, title);
            }}
            onArchiveThread={(id) => {
              const t = threads.find((item) => item.id === id);
              if (t) return mutate("archive_thread", t.projectId, id);
            }}
          />
          <section className={navigation.column}>
            {sessionExpired ? (
              <div role="alert">
                Your session expired.{" "}
                <button type="button" onClick={triggerReSignIn}>
                  Sign in
                </button>
              </div>
            ) : (
              error && (
                <div role="alert">
                  {error}{" "}
                  <button type="button" onClick={() => void refresh()}>
                    Retry
                  </button>
                </div>
              )
            )}
            {children}
          </section>
          {showArtifacts && (
            <ArtifactSidebar
              onReference={reference}
              onClose={closeArtifacts}
              buildId={buildId}
            />
          )}
          {showPendingChanges && (
            <PendingChangesSidebar
              projectId={projectId}
              threadId={currentId}
              onClose={closePendingChanges}
            />
          )}
          {showSharing && (
            <ManageSharingSidebar
              open={showSharing}
              onClose={closeSharing}
              currentThreadId={currentId}
            />
          )}
        </div>
        <Footer compact />
      </div>
    </Context.Provider>
  );
}
