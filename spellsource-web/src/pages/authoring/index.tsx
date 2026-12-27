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
import { signIn, useSession } from "next-auth/react";
import studio from "../../components/authoring/Studio.module.css";
import Seo from "../../components/seo";
const AuthoringHubPage: React.FC = () => {
  const router = useRouter();
  const {status} = useSession();
  const history = useConversationHistory();
  const references = history?.references ?? [];
  const [title, setTitle] = useState("");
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

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((!title.trim() && !files.length && !references.length) || creating) return;
    setCreating(true);
    setErrorMsg(null);
    try {
      const images = await Promise.all(files.map(file => uploadChatFile(file)));
      const res = await fetch("/api/authoring/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "create_project",
          title: (title.trim() || files[0]?.name || references[0]?.title || "New chat").slice(0, 80),
          scope: "SINGLE_CARD",
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setErrorMsg(sanitizeWorkshopErrorText(json.error || "Failed to create project"));
        return;
      }
      const key = "authoring-first-message:" + json.project.id;
      sessionStorage.setItem(key, title.trim());
      if (references.length) sessionStorage.setItem(key + ":references",JSON.stringify(references));
      if (images.length) sessionStorage.setItem(key + ":images", JSON.stringify(images));
      await history?.refresh();
      await router.push(`/authoring/${json.project.id}`);
    } catch (err) {
      setErrorMsg(actionFailure(err, "Could not create the project. Please try again."));
    } finally {
      setCreating(false);
    }
  };

  return <main className={navigation.column}>
    <Seo title="Spellsource" />
      <section className={studio.welcome+" "+navigation.welcome}><h1 className={navigation.greeting}>What shall we make?</h1>
        <form className={studio.composer} onSubmit={handleCreateProject}
          onDragOver={e=>{if (e.dataTransfer.types.includes("Files")) e.preventDefault();}}
          onDrop={e=>{e.preventDefault(); if (!creating && status==="authenticated") addImages(Array.from(e.dataTransfer.files));}}>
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
                if (status === "unauthenticated") {
                  void signIn("keycloak");
                } else {
                  e.currentTarget.form?.requestSubmit();
                }
              }
            }}
            placeholder={WORKSHOP_COMPOSER_PLACEHOLDER}
            aria-label="Message Spellsource"
          />
          <div className={navigation.composerActions}>
            {status==="authenticated" && <>
              <input hidden tabIndex={-1} type="file" multiple ref={picker} accept={acceptedUploads.join(",")} onChange={e=>{
                addImages(Array.from(e.target.files || [])); e.target.value="";
              }}/>
              <button type="button" aria-label="Attach file" title="Attach image or document" disabled={creating} onClick={()=>picker.current?.click()}><FiImage /></button>
            </>}
            {status==="unauthenticated" ? <button type="button" className={navigation.signIn} onClick={()=>signIn("keycloak")}>Sign in</button> : <button disabled={creating || (!title.trim() && !files.length && !references.length)} className={navigation.send} aria-label="Start chat" title="Start chat"><FiArrowUp /></button>}</div>
        </form>
        <div className={studio.examples}><small>Suggested</small>{["Make a two-mana spell that discovers a card.", "Play my card against an aggressive deck.", "Design a dusk palette for my set."].map(t=><button key={t} onClick={()=>setTitle(t)}>{t}</button>)}</div>
        {errorMsg && <p role="alert">{errorMsg}</p>}
      </section>
    </main>;
};
export default AuthoringHubPage;
