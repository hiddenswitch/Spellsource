import React, {useEffect, useRef, useState} from "react";
import type {WorkshopArtifact} from "../../lib/authoring-artifacts";

// Legacy messages may have only a layered document path or inline tool media.
// Resolve visible rows on demand so neither the index nor the chat needs to
// carry the original image bytes.
export function ArtworkFallback({projectId, filePath, cardKey, item, children}: {
  projectId?: string; filePath?: string; cardKey?: string; item?: WorkshopArtifact;
  children: (url?: string) => React.ReactNode;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [url,setUrl] = useState<string>();
  useEffect(() => {
    if (!projectId || !anchor.current) return;
    const controller = new AbortController();
    const {signal} = controller;
    setUrl(undefined);
    async function resolve() {
      if (filePath || cardKey) {
        const q = new URLSearchParams({projectId:projectId!, kind:"Artwork"});
        if (filePath) q.set("filePath",filePath);
        if (cardKey) q.set("cardKey",cardKey);
        const response = await fetch("/api/authoring/artifact-history?" + q, {signal});
        if (response.ok) {
          const history = await response.json();
          const preview = history.versions?.find((v:{thumbnailUrl?:string})=>v.thumbnailUrl)?.thumbnailUrl;
          if (preview && !signal.aborted) { setUrl(preview); return; }
        }
      }
      if (!item || signal.aborted) return;
      const response = await fetch("/api/authoring/artifact-preview", {
        method:"POST", signal, headers:{"Content-Type":"application/json"},
        body:JSON.stringify({projectId,messageId:item.messageId,toolCallId:item.toolCallId,artifactId:item.id})
      });
      if (!response.ok) return;
      const data = await response.json();
      if (!signal.aborted && typeof data.url === "string" && /^(?:\/(?:art\/|api\/authoring\/uploads\?)|data:image\/(?:png|webp);base64,)/.test(data.url))
        setUrl(data.url);
    }
    const start = () => void resolve().catch(()=>undefined);
    if (typeof IntersectionObserver === "undefined") {start(); return ()=>controller.abort();}
    const observer = new IntersectionObserver(entries=>{
      if (entries.some(e=>e.isIntersecting)) { observer.disconnect(); start(); }
    });
    observer.observe(anchor.current);
    return ()=>{observer.disconnect();controller.abort();};
  },[projectId,filePath,cardKey,item]);
  return <span ref={anchor} style={{display:"inline-flex",flexShrink:0,minWidth:1,minHeight:1}}>{children(url)}</span>;
}
