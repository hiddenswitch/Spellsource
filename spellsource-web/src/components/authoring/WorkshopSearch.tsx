import React, {createContext, useContext, useEffect, useMemo, useRef, useState} from "react";
import {FiSearch} from "@react-icons/all-files/fi/FiSearch";
import { WorkshopSearchDocument } from "../../__generated__/client";
import { useAuthoringApolloClient } from "../../lib/apollo";
import {buildIndex, decodeIndex, findEntries, type SearchEntry} from "../../lib/workshop-search";
import styles from "./artifact-sidebar.module.css";

type Page = ReturnType<typeof decodeIndex>;
type Cache = {pages: Page[]; loading: boolean; failed: boolean};
const Context = createContext<Cache & {start?: () => void}>({pages:[],loading:false,failed:false});

// Mounted inside the account-keyed workspace. The private cache is discarded
// on logout. No query text or user documents go into browser storage.
export function WorkshopSearchProvider({children}: React.PropsWithChildren) {
  const apolloClient = useAuthoringApolloClient();
  const apolloClientRef = useRef(apolloClient);
  apolloClientRef.current = apolloClient;
  const [cache,setCache] = useState<Cache>({pages:[],loading:false,failed:false});
  const [generation,setGeneration] = useState(0);
  useEffect(() => {
    if (!generation) return;
    const controller = new AbortController();
    const refresh = () => setGeneration(n => n+1);
    window.addEventListener("spellsource-artifacts-updated",refresh);
    async function load() {
      setCache({pages:[],loading:true,failed:false});
      let after: string | null = null;
      do {
        const res: {
          data?: {
            workshopSearch?: { gzipBase64: string; after?: string | null } | null;
          };
        } = await apolloClientRef.current.query({
          query: WorkshopSearchDocument,
          variables: { after },
          fetchPolicy: "network-only",
          context: { fetchOptions: { signal: controller.signal } },
        });
        const page = res.data?.workshopSearch;
        if (!page) throw Error();
        if (controller.signal.aborted) return;
        const nextAfter: string | null = page.after ?? null;
        if (nextAfter && nextAfter === after) throw Error();
        const index = decodeIndex(Uint8Array.from(atob(page.gzipBase64), c=>c.charCodeAt(0)));
        after = nextAfter;
        setCache(previous => ({...previous,pages:[...previous.pages,index],loading:!!nextAfter}));
      } while (after);
    }
    load().catch(() => { if (!controller.signal.aborted) setCache(c=>({...c,loading:false,failed:true})); });
    return () => {controller.abort(); window.removeEventListener("spellsource-artifacts-updated",refresh);};
  },[generation]);
  return <Context.Provider value={{...cache,start:()=>setGeneration(n=>!n || cache.failed ? n+1 : n)}}>{children}</Context.Provider>;
}

export function useSearchMatches(query: string, entries: SearchEntry[], localOnly=false) {
  const {pages} = useContext(Context);
  const local = useMemo(()=>buildIndex(entries),[entries]);
  return useMemo(()=>query.trim() ? [local,...(localOnly ? [] : pages)].flatMap(index=>findEntries(index,query)) : null,
    [local,localOnly,pages,query]);
}

export function SearchControl({label,value,onChange,localOnly=false}: {
  label:string; value:string; onChange:(text:string)=>void; localOnly?:boolean;
}) {
  const [open,setOpen] = useState(false);
  const {start,loading,failed} = useContext(Context);
  return <div className={styles.search}>
    <button type="button" aria-label={label} title={label} aria-expanded={open}
      onClick={()=>{if (!open && !localOnly) start?.(); setOpen(!open); onChange("");}}><FiSearch/></button>
    {open && <input autoFocus type="search" aria-label={label} placeholder={label} value={value}
      onChange={event=>onChange(event.target.value)} onKeyDown={event=>{
        if(event.key==="Escape"){event.stopPropagation();setOpen(false);onChange("");}
      }} />}
    {open && !localOnly && (failed ? <button type="button" onClick={start}>Retry search</button> :
      loading && <small role="status">Indexing…</small>)}
  </div>;
}
