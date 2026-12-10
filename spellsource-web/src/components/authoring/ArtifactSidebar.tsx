import React, {useCallback, useEffect, useRef, useState} from "react";
import Link from "next/link";
import {useRouter} from "next/router";
import {FiImage} from "@react-icons/all-files/fi/FiImage";
import {FiLayers} from "@react-icons/all-files/fi/FiLayers";
import {FiZap} from "@react-icons/all-files/fi/FiZap";
import {FiSquare} from "@react-icons/all-files/fi/FiSquare";
import {FiDroplet} from "@react-icons/all-files/fi/FiDroplet";
import {FiX} from "@react-icons/all-files/fi/FiX";
import type {WorkshopArtifact} from "../../lib/authoring-artifacts";
import {conversationHref} from "./ConversationSwitcherBar";
import styles from "./artifact-sidebar.module.css";

const icons = {Artwork: FiImage, Card: FiSquare, Effect: FiZap, Deck: FiLayers, Palette: FiDroplet};

function revealArtifact(call: string, item?: string) {
  const result = document.querySelector<HTMLElement>(`[data-tool-call-id="${CSS.escape(call)}"]`);
  if (!result) return false;
  const image = item && Array.from(result.querySelectorAll("img"))
    .find(img => img.getAttribute("src") === item || img.dataset.cardFace === item);
  (image || result).scrollIntoView({block:"center"});
  return true;
}

export function useArtifactNavigation() {
  const router = useRouter();
  const call = router.query.artifact;
  const item = typeof router.query.item === "string" ? router.query.item : undefined;
  useEffect(() => {
    if (typeof call !== "string" || revealArtifact(call, item)) return;
    const observer = new MutationObserver(() => { if (revealArtifact(call, item)) observer.disconnect(); });
    observer.observe(document.body, {childList:true, subtree:true});
    return () => observer.disconnect();
  }, [router.asPath, call, item]);
}

export default function ArtifactSidebar({onClose, buildId}: {onClose: () => void; buildId?: string}) {
  const router = useRouter();
  const [items, setItems] = useState<WorkshopArtifact[]>([]);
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
        const query = cursor ? "?" + new URLSearchParams({after:cursor}) : "";
        const res = await fetch("/api/authoring/artifacts" + query, {signal:current.signal});
        if (!res.ok) throw Error();
        const page = await res.json() as {items:WorkshopArtifact[]; after:string | null};
        pageItems.push(...page.items);
        if (page.after && cursor === page.after) throw Error();
        cursor = page.after;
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
  }, []);
  useEffect(() => {
    closeButton.current?.focus();
    const refresh = () => { void load(null); };
    refresh();
    window.addEventListener("spellsource-artifacts-updated", refresh);
    return () => {
      window.removeEventListener("spellsource-artifacts-updated", refresh);
      pending.current?.abort();
    };
  }, [load]);
  return <aside aria-label="Artifacts" className={styles.drawer} onKeyDown={e=>{if(e.key==="Escape") onClose();}}>
    <header><h2>Artifacts</h2><button ref={closeButton} type="button" aria-label="Close artifacts" title="Close artifacts" onClick={onClose}><FiX /></button></header>
    <ul>{items.map(item => {
      const Icon = icons[item.kind];
      const params = new URLSearchParams({artifact:item.toolCallId});
      if (item.cardKey || item.thumbnail) params.set("item",item.cardKey || item.thumbnail!);
      const href = conversationHref(item.projectId,item.threadId,buildId)+"&"+params;
      return <li key={item.id}><Link href={href} scroll={false} onClick={e=>{
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        onClose();
        if (router.asPath === href) {
          e.preventDefault();
          requestAnimationFrame(()=>revealArtifact(item.toolCallId, item.cardKey || item.thumbnail));
        }
      }}>
        {item.thumbnail ? <img src={item.thumbnail} alt="" loading="lazy"/> : <Icon aria-hidden="true"/>}
        <span>{item.title}<small>{item.kind}</small></span>
      </Link></li>;
    })}</ul>
    {busy && <p role="status">Loading artifacts…</p>}
    {error && <p role="alert">Could not load artifacts. <button onClick={()=>void load(after)}>Retry</button></p>}
    {!busy && !error && !items.length && <p>No generated artifacts yet.</p>}
    {after && !error && !busy && <button onClick={()=>void load(after)}>Show more</button>}
  </aside>;
}
