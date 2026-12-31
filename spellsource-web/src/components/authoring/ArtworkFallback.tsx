import React, {useEffect, useRef, useState} from "react";
import {
  AuthoringArtifactHistoryDocument,
  AuthoringArtifactPreviewDocument,
} from "../../__generated__/client";
import { useAuthoringApolloClient } from "../../lib/apollo";
import type {WorkshopArtifact} from "../../lib/authoring-artifacts";

// Legacy messages may have only a layered document path or inline tool media.
// Resolve visible rows on demand so neither the index nor the chat needs to
// carry the original image bytes.
export function ArtworkFallback({projectId, filePath, cardKey, item, children}: {
  projectId?: string; filePath?: string; cardKey?: string; item?: WorkshopArtifact;
  children: (url?: string) => React.ReactNode;
}) {
  const apolloClient = useAuthoringApolloClient();
  const apolloClientRef = useRef(apolloClient);
  apolloClientRef.current = apolloClient;
  const anchor = useRef<HTMLSpanElement>(null);
  const [url,setUrl] = useState<string>();
  useEffect(() => {
    if (!projectId || !anchor.current) return;
    const controller = new AbortController();
    const {signal} = controller;
    setUrl(undefined);
    async function resolve() {
      if (filePath || cardKey) {
        const historyRes = await apolloClientRef.current
          .query({
            query: AuthoringArtifactHistoryDocument,
            variables: {
              projectId: projectId!,
              kind: "Artwork",
              filePath: filePath ?? null,
              cardKey: cardKey ?? null,
            },
            fetchPolicy: "network-only",
            context: { fetchOptions: { signal } },
          })
          .catch(() => null);
        const preview = historyRes?.data?.authoringArtifactHistory?.find(
          (v) => v.thumbnailUrl
        )?.thumbnailUrl;
        if (preview && !signal.aborted) {
          setUrl(preview);
          return;
        }
      }
      if (!item || signal.aborted) return;
      const previewRes = await apolloClientRef.current
        .query({
          query: AuthoringArtifactPreviewDocument,
          variables: {
            projectId,
            messageId: item.messageId,
            toolCallId: item.toolCallId,
            artifactId: item.id,
          },
          fetchPolicy: "network-only",
          context: { fetchOptions: { signal } },
        })
        .catch(() => null);
      const rawJson = previewRes?.data?.authoringArtifactPreview?.json;
      if (!rawJson || signal.aborted) return;
      const data = JSON.parse(rawJson) as { url?: unknown };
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
