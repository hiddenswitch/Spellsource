import {SearchControl, useSearchMatches} from "./WorkshopSearch";
import React, {useEffect, useMemo, useRef, useState} from "react";
import Link from "next/link";
import Dropdown from "react-bootstrap/Dropdown";
import {FiSidebar} from "@react-icons/all-files/fi/FiSidebar";
import {FiEdit2} from "@react-icons/all-files/fi/FiEdit2";
import {FiArchive} from "@react-icons/all-files/fi/FiArchive";
import {FiFolder} from "@react-icons/all-files/fi/FiFolder";
import {FiChevronRight} from "@react-icons/all-files/fi/FiChevronRight";
import {FiCheck} from "@react-icons/all-files/fi/FiCheck";
import {FiMoreHorizontal} from "@react-icons/all-files/fi/FiMoreHorizontal";
import styles from "./AuthoringNavigation.module.css";

export interface AuthoringChatThreadSummary {
  id: string;
  projectId?: string;
  projectTitle?: string;
  title: string;
  isArchived?: boolean;
  createdAt?: string;
  updatedAt?: string;
}
export const conversationHref = (projectId: string, threadId: string, buildId?: string) =>
  `/authoring/${encodeURIComponent(projectId)}?${new URLSearchParams({threadId, ...(buildId ? {buildId} : {})})}`;
export interface ConversationSwitcherBarProps {
  threads: AuthoringChatThreadSummary[];
  activeThreadId: string;
  onSelectThread?: (id: string) => void | Promise<void>;
  onCreateThread?: (title?: string) => void | Promise<void>;
  onRenameThread?: (id: string, title: string) => void | Promise<void>;
  onArchiveThread?: (id: string) => void | Promise<void>;
  onNavigate?: () => void;
  buildId?: string;
  owner?: string;
  artifactAction?: React.ReactNode;
  onNewInFolder?: (projectId: string) => void;
  sidebarOpen?: boolean;
  onToggle?: () => void;
}

export function useConversationSidebar() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const breakpoint = window.matchMedia?.("(max-width: 760px)");
    const update = () => {
      const saved = localStorage.getItem("spellsource-conversations-open");
      setOpen(window.innerWidth > 760 && (saved === null ? window.innerWidth >= 900 : saved === "true"));
    };
    update();
    breakpoint?.addEventListener?.("change", update);
    return () => breakpoint?.removeEventListener?.("change", update);
  }, []);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape" && window.innerWidth <= 760) setOpen(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);
  const toggle = () => {
    if (window.innerWidth > 760) localStorage.setItem("spellsource-conversations-open", String(!open));
    setOpen(!open);
  };
  return {open, toggle, dismissMobile: () => { if (window.innerWidth < 761) setOpen(false); }};
}

export default function ConversationSwitcherBar({
  threads, activeThreadId, onSelectThread, onCreateThread, onRenameThread, onArchiveThread,
  onNavigate, buildId, owner, artifactAction, onNewInFolder, sidebarOpen = true, onToggle,
}: ConversationSwitcherBarProps) {
  const [editing, setEditing] = useState<string>();
  const [title, setTitle] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const folderKey = owner ? "spellsource.conversation-folders." + owner : "";
  const [closed, setClosed] = useState<Set<string>>(() => {
    try {
      const saved = folderKey && typeof window !== "undefined" ? JSON.parse(localStorage.getItem(folderKey) || "[]") : [];
      return new Set(Array.isArray(saved) ? saved.filter(id => typeof id === "string") : []);
    } catch { return new Set(); }
  });
  const toggleFolder = (id: string) => {
    const next = new Set(closed);
    if (next.has(id)) next.delete(id); else next.add(id);
    setClosed(next);
    try { if (folderKey) localStorage.setItem(folderKey, JSON.stringify(Array.from(next))); } catch { /* Per-tab state still works. */ }
  };
  const [query,setQuery] = useState("");
  const entries = useMemo(()=>threads.map(t=>({id:"thread/"+t.id,threadId:t.id,title:t.title,text:t.projectTitle || ""})),[threads]);
  const matches = useSearchMatches(query,entries);
  const groups = useMemo(() => {
    const byId = new Map<string, {id: string; title: string; threads: AuthoringChatThreadSummary[]}>();
    const found = matches && new Set(matches.map(hit=>hit.threadId));
    for (const thread of threads) {
      if (found && !found.has(thread.id)) continue;
      const id = thread.projectId ?? "";
      const group = byId.get(id) ?? {id, title: thread.projectTitle ?? "", threads: []};
      if (showArchived || !thread.isArchived) group.threads.push(thread);
      byId.set(id, group);
    }
    const result = Array.from(byId.values()).sort((a,b) => a.title.localeCompare(b.title,"en") || a.id.localeCompare(b.id,"en"));
    for (const group of result) group.threads.sort((a,b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || a.id.localeCompare(b.id,"en"));
    return result;
  }, [threads, showArchived, matches]);
  const renameInput = useRef<HTMLInputElement>(null);
  const archivedCount = threads.filter(t => t.isArchived).length;
  useEffect(() => {
    if (editing) {renameInput.current?.focus(); renameInput.current?.select();}
  }, [editing]);
  const saveName = () => {
    if (editing && title.trim()) void onRenameThread?.(editing, title.trim());
    setEditing(undefined);
  };
  return <aside className={styles.sidebar} data-expanded={sidebarOpen} aria-label="Chat sidebar" data-testid="conversation-switcher-bar">
    <div className={styles.sidebarHeader}>
      {sidebarOpen && <Link className={styles.brand} href="/authoring"><img src="/static/assets/spellsource.png" alt="" />Spellsource</Link>}
      {onToggle && <button className={styles.iconButton} aria-label={sidebarOpen ? "Close sidebar" : "Open sidebar"} title={sidebarOpen ? "Close sidebar" : "Open sidebar"}
        aria-expanded={sidebarOpen} onClick={onToggle}><FiSidebar /></button>}
    </div>
    <div className={styles.sidebarTools}>{onCreateThread && <button type="button" className={styles.iconButton} data-testid="conversation-new-btn" aria-label="New chat" title="New chat"
      onClick={()=>void onCreateThread("New chat")}><FiEdit2 /></button>}{artifactAction}</div>
    {sidebarOpen && <nav aria-label="Chats" className={styles.chatList}>
      <SearchControl label="Search chats" value={query} onChange={setQuery}/>
      <h2>{groups.some(group=>group.title) ? "Folders" : "Chats"}</h2>
      {groups.map(group => <section key={group.id} data-project-id={group.id} className={group.title ? styles.folder : undefined}>
        {group.title && <div className={styles.folderHeader}>
          <h3><button className={styles.disclosure} type="button"
            aria-expanded={!!matches || !closed.has(group.id)} aria-controls={`project-chats-${group.id}`} onClick={() => toggleFolder(group.id)}>
            <span className={styles.folderSymbol}><FiFolder className={styles.folderIcon} aria-hidden="true" /><FiChevronRight className={styles.chevron} aria-hidden="true" /></span>
            <span className={styles.folderTitle}>{group.title}</span>
          </button></h3>
          {onNewInFolder && <Dropdown align="end" className={styles.actions}>
            <Dropdown.Toggle variant="link" className={styles.iconButton} aria-label={`Folder actions for ${group.title}`}><FiMoreHorizontal /></Dropdown.Toggle>
            <Dropdown.Menu variant="dark" className={styles.menu}><Dropdown.Item as="button" onClick={()=>onNewInFolder(group.id)}><FiEdit2 />New chat</Dropdown.Item></Dropdown.Menu>
          </Dropdown>}
        </div>}
        <div id={`project-chats-${group.id}`} hidden={!matches && Boolean(group.title) && closed.has(group.id)}>
        {group.threads.map(thread =>
        <div key={thread.id} className={styles.row} data-selected={thread.id === activeThreadId}>
          {editing === thread.id ?
            <form className={styles.rename} onSubmit={e=>{e.preventDefault();saveName();}}>
              <input ref={renameInput} aria-label="Conversation title" data-testid="conversation-rename-input" value={title} onChange={e=>setTitle(e.target.value)}
                onKeyDown={e=>{if(e.key==="Escape")setEditing(undefined);}} />
              <button className={styles.iconButton} aria-label="Save name" type="submit" data-testid="conversation-rename-save-btn"><FiCheck /></button>
            </form> : <>
            {thread.projectId && !onSelectThread
              ? <Link className={styles.chatLink} href={conversationHref(thread.projectId, thread.id, buildId)} scroll={false}
                  aria-current={thread.id === activeThreadId ? "page" : undefined} data-testid={`conversation-tab-${thread.id}`}
                  onClick={onNavigate}>{thread.title}{thread.isArchived && " (Archived)"}</Link>
              : <button type="button" className={styles.chatLink} aria-current={thread.id === activeThreadId ? "page" : undefined}
                  data-testid={`conversation-tab-${thread.id}`} onClick={()=>void onSelectThread?.(thread.id)}>{thread.title}{thread.isArchived && " (Archived)"}</button>}
            {(onRenameThread || (onArchiveThread && !thread.isArchived)) && <Dropdown align="end" className={styles.actions}>
              <Dropdown.Toggle variant="link" className={styles.iconButton} aria-label={`Actions for ${thread.title}`}><FiMoreHorizontal /></Dropdown.Toggle>
              <Dropdown.Menu variant="dark" className={styles.menu}>
                {onRenameThread && <Dropdown.Item as="button" data-testid="conversation-rename-btn" onClick={()=>{setEditing(thread.id);setTitle(thread.title);}}><FiEdit2 />Rename</Dropdown.Item>}
                {onArchiveThread && !thread.isArchived && <Dropdown.Item as="button" data-testid="conversation-archive-btn" onClick={()=>void onArchiveThread(thread.id)}><FiArchive />Archive</Dropdown.Item>}
              </Dropdown.Menu>
            </Dropdown>}
          </>}
        </div>)}
        </div></section>)}
      {archivedCount>0 && <button className={styles.newChat} data-testid="conversation-toggle-archived-btn" onClick={()=>setShowArchived(!showArchived)}><FiArchive />{showArchived?"Hide archived":`Archived (${archivedCount})`}</button>}
    </nav>}
  </aside>;
}
