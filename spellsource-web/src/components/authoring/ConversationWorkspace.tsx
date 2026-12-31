import {actionFailure} from "../../lib/workshop-client-error";
import {getWorkshopViewportScrollController} from "../../lib/authoring-chat-scroll";
import {WorkshopSearchProvider} from "./WorkshopSearch";
import React, {createContext, useCallback, useContext, useEffect, useRef, useState} from "react";
import {useRouter} from "next/router";
import {useSession} from "next-auth/react";
import ConversationSwitcherBar, {type AuthoringChatThreadSummary, conversationHref, useConversationSidebar} from "./ConversationSwitcherBar";
import navigation from "./AuthoringNavigation.module.css";
import {FiCheckCircle} from "@react-icons/all-files/fi/FiCheckCircle";
import {FiLayers} from "@react-icons/all-files/fi/FiLayers";
import {FiUsers} from "@react-icons/all-files/fi/FiUsers";
import ArtifactSidebar, {useArtifactNavigation} from "./ArtifactSidebar";
import ManageSharingSidebar from "./ManageSharingSidebar";
import PendingChangesSidebar, {usePendingChangesCount} from "./PendingChangesSidebar";
import Footer from "../footer";
import studio from "./Studio.module.css";

import type {ChatArtifactReference} from "../../lib/authoring-artifact-reference";

type Conversation = AuthoringChatThreadSummary & {projectId: string};
const Context = createContext<{threads: Conversation[]; ready: boolean; newChatRequest: number; references: ChatArtifactReference[]; removeReference: (id: string) => void; refresh: () => Promise<void>} | null>(null);
export const useConversationHistory = () => useContext(Context);

export default function ConversationWorkspace({children}: React.PropsWithChildren) {
  const {data: session} = useSession();
  const owner = session?.token?.sub;
  return <WorkshopSearchProvider key={owner ?? ""}><OwnerWorkspace owner={owner}>{children}</OwnerWorkspace></WorkshopSearchProvider>;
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
      // Preserve native two-finger pinch-zoom & panning when the user zooms in.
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

      // When keyboard opens and the chat thread was pinned to the bottom, keep the latest message visible.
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

function OwnerWorkspace({owner, children}: React.PropsWithChildren<{owner?: string}>) {
  const router = useRouter();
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
  const [threads, setThreads] = useState<Conversation[]>([]);
  const [ready, setReady] = useState(false);
  const [newChatRequest, setNewChatRequest] = useState(0);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const currentRoute = useRef(router.asPath);
  currentRoute.current = router.asPath;
  const projectId = typeof router.query.projectId === "string" ? router.query.projectId : "";
  const currentId = typeof router.query.threadId === "string" ? router.query.threadId : "";
  const buildId = typeof router.query.buildId === "string" ? router.query.buildId : undefined;
  const pendingCount = usePendingChangesCount(owner ? projectId : "", currentId);

  const routeKey = projectId + "/" + currentId;
  const [draft, setDraft] = useState<{key: string; references: ChatArtifactReference[]}>({key: routeKey, references: []});
  const references = draft.key === routeKey ? draft.references : [];
  const removeReference = useCallback((id: string) => setDraft(old => ({...old, references: old.references.filter(ref => ref.artifactId !== id)})), []);
  function reference(data: ChatArtifactReference) {
    setDraft(old => {
      const items = old.key === routeKey ? old.references : [];
      return {key:routeKey, references:items.some(item=>item.artifactId === data.artifactId) ? items : [...items,data]};
    });
    setShowArtifacts(false);
    requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>("textarea[data-workshop-composer]")?.focus());
  }

  const refresh = useCallback(async () => {
    if (!owner) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    try {
      const res = await fetch("/api/authoring/projects?view=conversations", {signal: controller.signal});
      if (!res.ok) throw Error("Could not load conversations.");
      const data = await res.json();
      if (!controller.signal.aborted) {setThreads(data.threads); setReady(true); setError("");}
    } catch {
      if (!controller.signal.aborted) setError("Could not load conversations.");
    }
  }, [owner]);
  useEffect(() => {void refresh(); return () => pending.current?.abort();}, [refresh]);

  const mutate = async (operation: string, project: string, id?: string, title?: string) => {
    const route = router.asPath;
    try {
      const res = await fetch("/api/authoring/projects", {method: "POST", headers: {"Content-Type":"application/json"},
        body: JSON.stringify({operation, projectId:project, threadId:id, title})});
      const data = await res.json();
      if (!res.ok || !data.thread?.id) throw Error(data.error || "Could not save the conversation.");
      await refresh();
      if (currentRoute.current !== route) return;
      if (operation === "create_thread") await router.push(conversationHref(project, data.thread.id, buildId));
      if (operation === "archive_thread" && id === currentId) {
        const next = threads.find(t => t.id !== id && !t.isArchived);
        await router.push(next ? conversationHref(next.projectId, next.id, buildId) : "/authoring");
      }
    } catch (cause) {
      if (!(cause as {cancelled?: boolean}).cancelled) setError(actionFailure(cause, "Could not save the conversation."));
    }
  };
  return <Context.Provider value={{threads, ready, newChatRequest, references, removeReference, refresh}}>
    <div ref={workspaceRef} className={studio.workspace}><div className={navigation.frame}>
      {sidebar.open && <button className={navigation.scrim} aria-label="Dismiss sidebar" onClick={sidebar.dismissMobile} />}
      <ConversationSwitcherBar owner={owner} threads={threads} activeThreadId={currentId} sidebarOpen={sidebar.open} onToggle={sidebar.toggle}
        artifactAction={owner && <>
          <button
            ref={pendingToggle}
            type="button"
            className={navigation.iconButton}
            data-testid="pending-changes-toggle"
            aria-label={pendingCount > 0 ? `Pending changes (${pendingCount})` : "Pending changes"}
            aria-expanded={showPendingChanges}
            title={pendingCount > 0 ? `Pending changes (${pendingCount})` : "Pending changes"}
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
        </>}
        onNavigate={sidebar.dismissMobile} buildId={buildId}
        onNewInFolder={id=>{ sidebar.dismissMobile(); void mutate("create_thread", id, undefined, "New chat"); }}
        onCreateThread={async () => {
          sidebar.dismissMobile();
          setDraft({key:routeKey, references:[]});
          if (projectId) await mutate("create_thread", projectId, undefined, "New chat");
          else setNewChatRequest(value => value + 1);
        }}
        onRenameThread={(id,title) => {const t=threads.find(t=>t.id===id); if(t) return mutate("rename_thread",t.projectId,id,title);}}
        onArchiveThread={id => {const t=threads.find(t=>t.id===id); if(t) return mutate("archive_thread",t.projectId,id);}} />
      <section className={navigation.column}>
        {error && <div role="alert">{error} <button onClick={()=>void refresh()}>Retry</button></div>}
        {children}
      </section>
      {showArtifacts && <ArtifactSidebar onReference={reference} onClose={closeArtifacts} buildId={buildId}/>}
      {showPendingChanges && <PendingChangesSidebar projectId={projectId} threadId={currentId} onClose={closePendingChanges}/>}
      {showSharing && <ManageSharingSidebar open={showSharing} onClose={closeSharing} currentThreadId={currentId}/>}
    </div>
    <Footer compact />
    </div>
  </Context.Provider>;
}
