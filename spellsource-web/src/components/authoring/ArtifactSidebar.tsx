import { AuthoringArtifactsDocument } from "../../__generated__/client";
import { useAuthoringApolloClient } from "../../lib/apollo";
import {ArtworkFallback} from "./ArtworkFallback";
import {SearchControl, useSearchMatches} from "./WorkshopSearch";
import ArtifactPreview from "./ArtifactPreview";
import React, {useCallback, useEffect, useRef, useState} from "react";
import Link from "next/link";
import {useRouter} from "next/router";
import {FiFileText} from "@react-icons/all-files/fi/FiFileText";
import {FiImage} from "@react-icons/all-files/fi/FiImage";
import {FiCode} from "@react-icons/all-files/fi/FiCode";
import {FiCamera} from "@react-icons/all-files/fi/FiCamera";
import {FiShield} from "@react-icons/all-files/fi/FiShield";
import {FiPlus} from "@react-icons/all-files/fi/FiPlus";
import type {ChatArtifactReference} from "../../lib/authoring-artifact-reference";
import {FiLayers} from "@react-icons/all-files/fi/FiLayers";
import {FiZap} from "@react-icons/all-files/fi/FiZap";
import {FiSquare} from "@react-icons/all-files/fi/FiSquare";
import {FiDroplet} from "@react-icons/all-files/fi/FiDroplet";
import {FiCheck} from "@react-icons/all-files/fi/FiCheck";
import {FiFilter} from "@react-icons/all-files/fi/FiFilter";
import {FiX} from "@react-icons/all-files/fi/FiX";
import {artifactKinds, type ArtifactKind, type WorkshopArtifact} from "../../lib/authoring-artifacts";
import {conversationHref} from "./ConversationSwitcherBar";
import styles from "./artifact-sidebar.module.css";

const icons = {Match: FiLayers, Class: FiShield, Script: FiCode, Snapshot: FiCamera, Upload: FiImage, Artwork: FiImage, Card: FiSquare, Effect: FiZap, Deck: FiLayers, Palette: FiDroplet};

const typeLabels: Record<ArtifactKind, string> = {
  Artwork:"Artwork", Card:"Cards", Class:"Classes", Deck:"Decks", Effect:"Effects", Match:"Matches",
  Palette:"Palettes", Script:"Scripts", Snapshot:"Snapshots",
};

function ArtifactTypeFilter({selected, onChange}: {selected: ArtifactKind[]; onChange: (next: ArtifactKind[]) => void}) {
  const [open, setOpen] = useState(false);
  const control = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = React.useId();
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!control.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {document.removeEventListener("pointerdown", outside);document.removeEventListener("focusin", outside);};
  }, [open]);
  return <div className={styles.typeFilter} ref={control} onBlur={event=>{
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false);
  }} onKeyDown={event=>{
    if (event.key === "Escape" && open) {event.stopPropagation(); setOpen(false); trigger.current?.focus();}
  }}>
    <button ref={trigger} type="button" className={styles.typeTrigger} aria-label="Filter by artifact type"
      title={selected.length ? selected.map(kind => typeLabels[kind]).join(", ") : "Filter by artifact type"}
      aria-expanded={open} aria-controls={id} onClick={()=>setOpen(value=>!value)}>
      <FiFilter aria-hidden="true"/>{selected.length > 0 && <span>{selected.length}</span>}
    </button>
    {open && <fieldset id={id} className={styles.typeMenu}>
      <legend>Artifact types</legend>
      <label><input type="checkbox" checked={selected.length === 0} onChange={()=>onChange([])}/>All types{!selected.length && <FiCheck aria-hidden="true"/>}</label>
      {artifactKinds.map(kind=><label key={kind}><input type="checkbox" checked={selected.includes(kind)}
        onChange={()=>{
          const next = selected.includes(kind) ? selected.filter(value=>value!==kind) : [...selected,kind];
          onChange(next.length === artifactKinds.length ? [] : next);
        }}/>{typeLabels[kind]}{selected.includes(kind) && <FiCheck aria-hidden="true"/>}</label>)}
    </fieldset>}
  </div>;
}

function SidebarThumbnail({item}: {item:WorkshopArtifact}) {
  const [src,setSrc] = useState(item.thumbnail);
  if (!src) return item.kind === "Artwork" ? <ArtworkFallback {...item} item={item}>
    {url=>url ? <img src={url} alt=""/> : <FiImage aria-hidden="true"/>}
  </ArtworkFallback> : <FiImage aria-hidden="true"/>;
  return <img src={src} alt="" loading="lazy" onError={()=>{
    const hash = /^\/art\/([a-f0-9]{64})\.(?:png|webp)$/i.exec(src)?.[1];
    setSrc(hash ? "/api/authoring/uploads?hash=" + hash : undefined);
  }}/>;
}

function revealArtifact(call: string, item?: string, message?:string) {
  const result = document.querySelector<HTMLElement>(`[data-tool-call-id="${CSS.escape(call)}"]`) ||
    (message && document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(message)}"]`));
  if (!result) return false;
  const image = item && Array.from(result.querySelectorAll("img"))
    .find(img => img.getAttribute("src") === item || img.dataset.cardFace === item);
  (image || result).scrollIntoView({block:"center"});
  return true;
}

export function useArtifactNavigation() {
  const router = useRouter();
  const call = router.query.artifact;
  const message = typeof router.query.message === "string" ? router.query.message : undefined;
  const item = typeof router.query.item === "string" ? router.query.item : undefined;
  useEffect(() => {
    if (typeof call !== "string" || revealArtifact(call, item, message)) return;
    const observer = new MutationObserver(() => { if (revealArtifact(call, item, message)) observer.disconnect(); });
    observer.observe(document.body, {childList:true, subtree:true});
    return () => observer.disconnect();
  }, [router.asPath, call, item, message]);
}

export default function ArtifactSidebar({onClose, buildId, onReference}: {onReference?: (item:ChatArtifactReference) => void; onClose: () => void; buildId?: string}) {
  const apolloClient = useAuthoringApolloClient();
  const apolloClientRef = useRef(apolloClient);
  apolloClientRef.current = apolloClient;
  const router = useRouter();
  const [tab, setTab] = useState<"artifacts"|"uploads">("artifacts");
  const [kinds, setKinds] = useState<ArtifactKind[]>([]);
  const [preview,setPreview] = useState<{item:WorkshopArtifact;href:string}>();
  const [items, setItems] = useState<WorkshopArtifact[]>([]);
  const [query,setQuery] = useState("");
  const entries = React.useMemo(()=>items.map(artifact=>({id:artifact.id,title:artifact.title,
    text:[artifact.kind,artifact.cardKey,artifact.filePath].join(" "),artifact})),[items]);
  const matches = useSearchMatches(query,entries);
  const visible = matches ? [...new Map(matches.flatMap(({artifact}) => {
    if (!artifact || (tab === "uploads" ? artifact.kind !== "Upload" :
      artifact.kind === "Upload" || (kinds.length && !kinds.includes(artifact.kind)))) return [];
    return [[artifact.id,artifact] as const];
  })).values()] : items;
  const [after, setAfter] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const load = useCallback(async (start: string | null) => {
    pending.current?.abort();
    const current = new AbortController();
    pending.current = current;
    setError(false); setBusy(true);
    try {
      let cursor = start;
      const pageItems: WorkshopArtifact[] = [];
      do {
        const res = await apolloClientRef.current.query({
          query: AuthoringArtifactsDocument,
          variables: {
            tab,
            kinds: tab === "artifacts" && kinds.length ? kinds : null,
            after: cursor,
          },
          fetchPolicy: "network-only",
          context: { fetchOptions: { signal: current.signal } },
        });
        const page = res.data?.authoringArtifacts;
        if (!page) throw Error();
        const normalizedItems: WorkshopArtifact[] = page.items.map((it) => ({
          id: it.id,
          kind: it.kind as WorkshopArtifact["kind"],
          title: it.title,
          projectId: it.projectId,
          threadId: it.threadId,
          messageId: it.messageId,
          toolCallId: it.toolCallId,
          ...(it.thumbnail ? { thumbnail: it.thumbnail } : {}),
          ...(it.cardKey ? { cardKey: it.cardKey } : {}),
          ...(it.filePath ? { filePath: it.filePath } : {}),
        }));
        pageItems.push(...normalizedItems);
        const nextAfter = page.after ?? null;
        if (nextAfter && cursor === nextAfter) throw Error();
        cursor = nextAfter;
      } while (cursor && pageItems.length === 0);
      if (current.signal.aborted) return;
      setItems(old => {
        const all = new Map<string, WorkshopArtifact>();
        for (const item of [...(start ? old : []), ...pageItems]) if (!all.has(item.id)) all.set(item.id, item);
        return [...all.values()];
      });
      setAfter(cursor);
    } catch { if (!current.signal.aborted) setError(true); }
    finally { if (!current.signal.aborted) setBusy(false); }
  }, [tab, kinds]);
  useEffect(() => { closeButton.current?.focus(); }, []);
  useEffect(() => {
    setItems([]); setAfter(null);
    const refresh = () => { void load(null); };
    refresh();
    window.addEventListener("spellsource-artifacts-updated", refresh);
    return () => {
      window.removeEventListener("spellsource-artifacts-updated", refresh);
      pending.current?.abort();
    };
  }, [load]);
  return <><aside aria-label="Artifacts" className={styles.drawer} onKeyDown={e=>{if(e.key==="Escape") onClose();}}>
    <header><h2>Artifacts</h2><button ref={closeButton} type="button" aria-label="Close artifacts" title="Close artifacts" onClick={onClose}><FiX /></button></header>
    <div className={styles.browseRow}><div className={styles.filters} aria-label="Browse files" role="tablist" onKeyDown={event=>{
      if (!["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === "Home" ? "artifacts" : event.key === "End" ? "uploads" : tab === "artifacts" ? "uploads" : "artifacts";
      setTab(next);
      event.currentTarget.querySelector<HTMLElement>(`#workshop-${next}-tab`)?.focus();
    }}>
      {(["artifacts","uploads"] as const).map(value=><button type="button" key={value} role="tab" id={`workshop-${value}-tab`} aria-controls="workshop-files-panel" aria-selected={value===tab} tabIndex={value===tab ? 0 : -1} onClick={()=>setTab(value)}>{value==="uploads"?"Uploads":"Artifacts"}</button>)}
    </div>
    {tab === "artifacts" && <ArtifactTypeFilter selected={kinds} onChange={setKinds}/>}</div>
    <SearchControl label={tab === "uploads" ? "Search uploads" : "Search artifacts"} value={query} onChange={setQuery} />
    <div role="tabpanel" id="workshop-files-panel" aria-labelledby={`workshop-${tab}-tab`}>
    <ul>{visible.map(item => {
      const Icon = item.kind === "Upload" && !item.thumbnail ? FiFileText : icons[item.kind];
      const params = new URLSearchParams({artifact:item.toolCallId,message:item.messageId});
      if (item.cardKey || item.thumbnail) params.set("item",item.cardKey || item.thumbnail!);
      const href = conversationHref(item.projectId,item.threadId,buildId)+"&"+params;
      return <li key={item.id}><Link title={`Preview ${item.title}`} aria-haspopup="dialog" href={href} scroll={false} onClick={e=>{
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        setPreview({item,href});
      }}>
        {item.thumbnail || item.kind === "Artwork" ? <SidebarThumbnail key={item.thumbnail} item={item}/> : <Icon aria-hidden="true"/>}
        <span>{item.title}<small>{item.kind}</small></span>
      </Link>{onReference && <button type="button" aria-label={`Reference ${item.title} in chat`} title="Reference in chat" onClick={()=>onReference({
        messageId:item.messageId, toolCallId:item.toolCallId, artifactId:item.id, title:item.title, kind:item.kind
      })}><FiPlus /></button>}</li>;
    })}</ul>
    {busy && <p role="status">Loading {tab}…</p>}
    {error && <p role="alert">Could not load {tab}. <button onClick={()=>void load(after)}>Retry</button></p>}
    {!busy && !error && !visible.length && <p>{matches ? "No matching items." : tab === "uploads" ? "No uploaded files yet." : kinds.length ? <>No matching artifacts. <button type="button" onClick={()=>setKinds([])}>Clear filters</button></> : "No generated artifacts yet."}</p>}
    {!matches && after && !error && !busy && <button onClick={()=>void load(after)}>Show more</button>}
    </div>
  </aside>
  {preview && <ArtifactPreview {...preview} staged={onClose} close={()=>setPreview(undefined)} original={()=>{
    const {href,item}=preview;
    onClose();
    if(router.asPath!==href) void router.push(href,undefined,{scroll:false});
    else requestAnimationFrame(()=>revealArtifact(item.toolCallId,item.cardKey || item.thumbnail,item.messageId));
  }} reference={onReference && (()=>{
    const {item}=preview;
    onReference({messageId:item.messageId,toolCallId:item.toolCallId,artifactId:item.id,title:item.title,kind:item.kind});
  })}/>}</>;
}
