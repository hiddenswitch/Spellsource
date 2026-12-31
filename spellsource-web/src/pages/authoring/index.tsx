import {actionFailure} from "../../lib/workshop-client-error";
import {sanitizeWorkshopErrorText} from "../../lib/authoring-error-display";
import {FiArrowUp} from "@react-icons/all-files/fi/FiArrowUp";
import {FiFileText} from "@react-icons/all-files/fi/FiFileText";
import {FiImage} from "@react-icons/all-files/fi/FiImage";
import {FiX} from "@react-icons/all-files/fi/FiX";
import {uploadChatFile, uploadLimit, acceptedUploads, chatFileType, uploadMediaTypes} from "../../lib/authoring-uploads";
import navigation from "../../components/authoring/AuthoringNavigation.module.css";
import { useRouter } from "next/router";
import React, { useEffect, useState } from "react";
import {useConversationHistory} from "../../components/authoring/ConversationWorkspace";
import {WORKSHOP_COMPOSER_PLACEHOLDER} from "../../components/authoring/ChatPane";
import { useApolloClient } from "@apollo/client/react";
import {
  AcceptAuthoringShareLinkDocument,
  AuthoringConversationsDocument,
  AuthoringSharedCardPreviewDocument,
  CreateAuthoringProjectDocument,
} from "../../__generated__/client";
import { revisionCards } from "../../lib/revision-cards";
import type { CardsMap } from "../../lib/authoring-types";
import { signIn, useSession } from "next-auth/react";
import studio from "../../components/authoring/Studio.module.css";
import Seo from "../../components/seo";
const AuthoringHubPage: React.FC = () => {
  const router = useRouter();
  const apolloClient = useApolloClient();
  const { data: session, status } = useSession();
  const sessionExpired = session?.token?.error === "RefreshAccessTokenError";
  const isAuthenticatedSession = status === "authenticated" && !sessionExpired;
  const isFullAuthenticatedUser = isAuthenticatedSession && !session?.token?.isGuest;
  const history = useConversationHistory();
  const references = history?.references ?? [];
  const [title, setTitle] = useState("");
  const appliedStarterRef = React.useRef<string | null>(null);
  const composer = React.useRef<HTMLTextAreaElement>(null);
  const picker = React.useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  useEffect(() => {
    const urls = files.map(file => uploadMediaTypes.includes(file.type) ? URL.createObjectURL(file) : "");
    setPreviews(urls);
    return () => urls.filter(Boolean).forEach(url => URL.revokeObjectURL(url));
  }, [files]);
  function addImages(selected: File[]) {
    if (selected.some(file => !chatFileType(file) || file.size > uploadLimit)) {
      setErrorMsg("Choose a PNG, JPEG, GIF, WebP, TXT, Markdown, JSON or CSV file under 8 MB.");
      return;
    }
    setErrorMsg(null);
    setFiles(current => [...current, ...selected]);
  }
  const [creating, setCreating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      window.crossOriginIsolated ||
      /jsdom/i.test(window.navigator?.userAgent ?? "")
    ) {
      return;
    }
    try {
      const key = "ss-coi-reload";
      if (window.sessionStorage.getItem(key) === window.location.pathname) return;
      window.sessionStorage.setItem(key, window.location.pathname);
    } catch {
      return;
    }
    window.location.reload();
  }, []);

  useEffect(() => {
    if (history?.newChatRequest) { setTitle(""); setFiles([]); setErrorMsg(null); composer.current?.focus(); }
  }, [history?.newChatRequest]);

  const fromShareInviteId = typeof router.query.fromShare === "string" ? router.query.fromShare.trim() : "";
  const starterQuery = typeof router.query.starter === "string" ? router.query.starter.trim() : "";

  useEffect(() => {
    if (!starterQuery || appliedStarterRef.current === starterQuery) return;
    appliedStarterRef.current = starterQuery;
    setTitle(starterQuery);
    composer.current?.focus();
  }, [starterQuery]);

  const triggerSignIn = () =>
    signIn("keycloak", {
      callbackUrl: typeof window !== "undefined" ? window.location.href : "/authoring",
    });

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((!title.trim() && !files.length && !references.length) || creating) return;
    if (!isFullAuthenticatedUser) {
      void triggerSignIn();
      return;
    }
    setCreating(true);
    setErrorMsg(null);
    try {
      let initialCardsMap: CardsMap | undefined;
      if (fromShareInviteId) {
        const redeemed = await apolloClient
          .mutate({
            mutation: AcceptAuthoringShareLinkDocument,
            variables: { inviteId: fromShareInviteId },
          })
          .catch(() => null);
        const link = redeemed?.data?.acceptAuthoringShareLink;
        if (link?.projectId) {
          const previewRes = await apolloClient
            .query({
              query: AuthoringSharedCardPreviewDocument,
              variables: {
                projectId: link.projectId,
                cardKey: link.artifactKey ?? null,
              },
              fetchPolicy: "network-only",
            })
            .catch(() => null);
          const rawPreview = previewRes?.data?.authoringSharedCardPreview;
          if (rawPreview) {
            const parsedPreview = JSON.parse(rawPreview) as { cardsMap?: CardsMap };
            const cards = revisionCards(parsedPreview.cardsMap, true);
            if (Object.keys(cards).length > 0) {
              initialCardsMap =
                link.scope === "ARTIFACT" && link.artifactKey && cards[link.artifactKey]
                  ? { [link.artifactKey]: cards[link.artifactKey] }
                  : cards;
            }
          }
        }
      }
      const images = await Promise.all(files.map(file => uploadChatFile(file)));
      const createdRes = await apolloClient.mutate({
        mutation: CreateAuthoringProjectDocument,
        variables: {
          title: (title.trim() || files[0]?.name || references[0]?.title || "New chat").slice(0, 80),
          scope: "SINGLE_CARD",
          ...(initialCardsMap
            ? { initialCardsMapJson: JSON.stringify(initialCardsMap) }
            : {}),
        },
        update: (cache, { data }) => {
          const createdThread = data?.createAuthoringProject?.chatThread;
          if (!createdThread) return;
          cache.updateQuery({ query: AuthoringConversationsDocument }, (prev) => ({
            authoringConversations: [
              createdThread,
              ...(prev?.authoringConversations ?? []).filter(
                (t) => t.id !== createdThread.id
              ),
            ],
          }));
        },
      });
      const createdProject = createdRes.data?.createAuthoringProject;
      if (!createdProject) {
        setErrorMsg("Failed to create project");
        return;
      }
      if (!createdProject.chatThread && typeof history?.refresh === "function") {
        await history.refresh();
      }
      const key = "authoring-first-message:" + createdProject.id;
      sessionStorage.setItem(key, title.trim());
      if (references.length) sessionStorage.setItem(key + ":references",JSON.stringify(references));
      if (images.length) sessionStorage.setItem(key + ":images", JSON.stringify(images));
      await router.push(`/authoring/${createdProject.id}`);
    } catch (err) {
      if (
        err instanceof TypeError ||
        err instanceof SyntaxError ||
        err instanceof RangeError
      ) {
        setErrorMsg(actionFailure(err, "Could not create the project. Please try again."));
      } else {
        setErrorMsg(sanitizeWorkshopErrorText(err));
      }
    } finally {
      setCreating(false);
    }
  };

  return <main className={navigation.column}>
    <Seo title="Spellsource" />
      <section className={studio.welcome+" "+navigation.welcome}><h1 className={navigation.greeting}>What shall we make?</h1>
        <form className={studio.composer} onSubmit={handleCreateProject}
          onDragOver={e=>{if (e.dataTransfer.types.includes("Files")) e.preventDefault();}}
          onDrop={e=>{e.preventDefault(); if (!creating && isFullAuthenticatedUser) addImages(Array.from(e.dataTransfer.files));}}>
          {references.map(ref=><span key={ref.artifactId} className={studio.attachment}>{ref.title}
            <button type="button" aria-label={`Remove ${ref.title}`} disabled={creating} onClick={()=>history?.removeReference(ref.artifactId)}><FiX /></button>
          </span>)}
          {files.map((file,index)=><span className={studio.attachment} key={index}>
            {previews[index] ? <img src={previews[index]} alt={file.name}/> : <><FiFileText aria-hidden/>{file.name}</>}
            <button type="button" className={navigation.iconButton} aria-label={"Remove "+file.name} title="Remove file" disabled={creating}
              onClick={()=>setFiles(current=>current.filter((_,i)=>i!==index))}><FiX /></button>
          </span>)}
          <textarea
            data-workshop-composer
            ref={composer}
            value={title}
            enterKeyHint="send"
            onChange={e => setTitle(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!isAuthenticatedSession) {
                  void triggerSignIn();
                } else {
                  e.currentTarget.form?.requestSubmit();
                }
              }
            }}
            placeholder={WORKSHOP_COMPOSER_PLACEHOLDER}
            aria-label="Message Spellsource"
          />
          <div className={navigation.composerActions}>
            {isAuthenticatedSession && <>
              <input hidden tabIndex={-1} type="file" multiple ref={picker} accept={acceptedUploads.join(",")} onChange={e=>{
                addImages(Array.from(e.target.files || [])); e.target.value="";
              }}/>
              <button type="button" aria-label="Attach file" title="Attach image or document" disabled={creating} onClick={()=>picker.current?.click()}><FiImage /></button>
            </>}
            {!isAuthenticatedSession ? <button type="button" className={navigation.signIn} onClick={()=>void triggerSignIn()}>Sign in</button> : <button disabled={creating || (!title.trim() && !files.length && !references.length)} className={navigation.send} aria-label="Start chat" title="Start chat"><FiArrowUp /></button>}</div>
        </form>
        <div className={studio.examples}><small>Suggested</small>{["Make a two-mana spell that discovers a card.", "Play my card against an aggressive deck.", "Design a dusk palette for my set."].map(t=><button key={t} onClick={()=>setTitle(t)}>{t}</button>)}</div>
        {errorMsg && <p role="alert">{errorMsg}</p>}
      </section>
    </main>;
};
export default AuthoringHubPage;
