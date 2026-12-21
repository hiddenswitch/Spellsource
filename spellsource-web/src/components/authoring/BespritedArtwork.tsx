import {
  type BespritedIframeConnection,
  connectBespritedIframe,
  connectSharedIframe,
} from "@hiddenswitch/besprited-mcp/browser";
import {FiEdit2} from "@react-icons/all-files/fi/FiEdit2";
import MatchReply from "./MatchReply";
import studio from "./Studio.module.css";
import {connectEditorOperations} from "./besprited-session";
import React, { useEffect, useRef, useState } from "react";
import { broadcastAuthoringProjectUpdate } from "./useAuthoringProjectSync";
import { compositeFrameToRgba, readAsepriteDocument, createBlankAsepriteDocument, writeAsepriteDocument } from "../../lib/aseprite-codec";

export interface ArtworkRef {
  project: string;
  asset: string;
  card?: string;
  texture?: string;
}

function endpoint(reference: ArtworkRef, copy: boolean) {
  const query = new URLSearchParams({project: reference.project, asset: reference.asset});
  if (reference.card) query.set("card", reference.card);
  if (reference.texture) query.set("texture",reference.texture);
  if (copy) query.set("copy", "1");
  return "/api/authoring/layered-art?" + query;
}

async function readSource(reference: ArtworkRef, copy: boolean) {
  const response = await fetch(endpoint(reference, copy), {cache: "no-store"});
  if (response.status === 204) return null;
  if (!response.ok) throw new Error("Could not load the project artwork");
  return response.arrayBuffer();
}

async function importImage(src: string) {
  const url = new URL(src, location.href);
  if (url.origin !== location.origin && !/^data:image\/png;base64,/i.test(src))
    throw new Error("The source image needs a project art URL");
  const response = await fetch(src);
  if (!response.ok) throw new Error("Could not load the source image");
  const bitmap = await createImageBitmap(await response.blob());
  try {
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 4194304)
      throw new Error("This image exceeds the editor’s four-megapixel import limit");
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    const doc = createBlankAsepriteDocument({width: bitmap.width, height: bitmap.height, withFootPivotSlice: false});
    doc.frames[0].cels[0].rgba.set(context.getImageData(0, 0, bitmap.width, bitmap.height).data);
    return new Uint8Array(writeAsepriteDocument(doc)).buffer;
  } finally { bitmap.close(); }
}

// Keep the file off the URL while navigating to an isolated top-level page.
async function transferFile(key: string, operation: "put" | "get" | "delete", bytes?: ArrayBuffer) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("spellsource-editor-transfers", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("files");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise<ArrayBuffer | undefined>((resolve, reject) => {
      const transaction = db.transaction("files", operation === "get" ? "readonly" : "readwrite");
      const store = transaction.objectStore("files");
      const request = operation === "get" ? store.get(key)
        : operation === "put" ? store.put(bytes, key) : store.delete(key);
      transaction.oncomplete = () => resolve(operation === "get" ? request.result : undefined);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}

function savedSprite(bytes: ArrayBuffer) {
  const header = new DataView(bytes);
  const width = header.getUint16(8,true), height = header.getUint16(10,true);
  if (!width || !height || width * height > 4194304 || width * height * header.getUint16(6,true) > 16777216)
    throw new Error("Saved document is too large to preview");
  const pixels = compositeFrameToRgba(readAsepriteDocument(bytes),0);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(pixels),width,height),0,0);
  return canvas.toDataURL("image/png");
}

export function BespritedFrame({reference, initial, converted = false}: {
  reference: ArtworkRef; initial: ArrayBuffer; converted?: boolean
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const connection = useRef<BespritedIframeConnection | null>(null);
  const [status, setStatus] = useState("Opening Besprited…");
  const [saved,setSaved] = useState<{png:string; head:string; bytes:ArrayBuffer; copy:boolean}>();
  const [effect,setEffect] = useState<{hierarchy:string;previous:string;revisionId:string}>();
  const [assigning,setAssigning] = useState(false);
  async function assign() {
    if (!saved || !reference.card) return;
    setAssigning(true);
    setStatus("Assigning…");
    try {
      const {project,card} = reference;
      const head = saved.head;
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",saved.bytes)),
        b=>b.toString(16).padStart(2,"0")).join("");
      const query = new URLSearchParams({action:"assign",head,digest});
      let body:Blob | undefined;
      if (reference.texture) {
        body = await (await fetch(saved.png)).blob();
      } else {
        const upload = await fetch("/api/authoring/art", {method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({projectId:project,cardKey:card,pngBase64:saved.png})});
        if (!upload.ok) throw new Error("Could not upload the sprite");
        query.set("hash",(await upload.json()).sha256);
      }
      const response = await fetch(endpoint(reference,saved.copy)+"&"+query,{method:"POST",body});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not assign this sprite");
      broadcastAuthoringProjectUpdate(project,result.revisionId);
      if (result.hierarchy) setEffect(result);
      setStatus(reference.texture ? "Updated the draft effect on "+card : "Assigned the saved first frame to "+card);
      setSaved(previous=>previous === saved ? undefined : previous);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not assign this sprite");
    } finally { setAssigning(false); }
  }
  const operations = useRef<ReturnType<typeof connectEditorOperations> | null>(null);
  useEffect(() => () => { operations.current?.close(); connection.current?.close(); }, []);
  function connect() {
    operations.current?.close();
    connection.current?.close();
    if (!frame.current) return;
    const conn = connectBespritedIframe(frame.current, {
      initial,
      origin: location.origin,
      onReady() {
        operations.current = connectEditorOperations(conn, reference, setStatus);
        setStatus("");
      },
      onConversionRequired() {
        setStatus("Saving will create a converted copy of this asset.");
      },
      onOpenFailed(msg) {
        setStatus(msg || "This file could not be opened.");
      },
      async onSave({ kind, bytes }) {
        const copy = converted || kind === "save-copy";
        const id = crypto.randomUUID();
        setSaved(undefined);
        setStatus("Saving…");
        const save = () => fetch(endpoint(reference,copy), {method:"POST", body:bytes,
          headers: {"Content-Type":"application/octet-stream", "Idempotency-Key":id}});
        let response: Response;
        try { response = await save(); } catch { response = await save(); }
        if (!response.ok) throw new Error((await response.json()).error || "Could not save artwork");
        const {revision,head} = await response.json();
        operations.current?.saved(revision);
        setStatus(`${copy ? "Converted copy saved" : "Saved"} · Revision ${revision}`);
        if (reference.card && head) {
          try { setSaved({head,png:savedSprite(bytes),bytes,copy}); }
          catch { setStatus("Saved revision "+revision+". First frame preview unavailable."); }
        }
        return { revision };
      },
      onSaveError(error) {
        setStatus(error.message || "Could not save artwork");
      },
    });
    connection.current = conn;
  }
  return <section aria-label="Artwork editor" style={{width:"100%", minWidth:0, maxWidth:"none", margin:0}}>
    <iframe title="Besprited artwork editor" ref={frame} onLoad={connect} src="/static/besprited/besprited.html"
      style={{width:"100%",height:"min(75vh, 780px)",minHeight:400,border:0,display:"block"}} />
    {saved && <div>
      <img src={saved.png} alt="Saved first frame" style={{imageRendering:"pixelated",maxWidth:"100%"}}/>
      <button className={studio.artAction} type="button" disabled={assigning} onClick={assign}>
        {reference.texture ? "Apply saved sheet to draft effect on "+reference.card
          : "Publish first frame and assign to "+reference.card}
      </button>
    </div>}
    <small role="status">{status}</small>
    {effect && <MatchReply replyId={effect.revisionId} label="Preview edited effect on the battlefield"
      setup={{kind:"effect",cardKey:reference.card,hierarchy:effect.hierarchy,previous:effect.previous}}/>}
  </section>;
}

export default function BespritedArtwork({src, sha256, card, texture, nativeCard=false, nativeSource, iconOnly=false}: {
  src: string; sha256?: string; card?: string; texture?: string; nativeCard?: boolean; nativeSource?: string; iconOnly?: boolean
}) {
  const [open, setOpen] = useState<{reference: ArtworkRef; initial: ArrayBuffer; converted: boolean} | null>(null);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  async function edit() {
    setPending(true);
    setMessage("");
    try {
      const project = location.pathname.match(/^\/authoring\/([a-f\d-]{36})\/?$/i)?.[1];
      if (!project) throw new Error("Open this artwork in its project to edit it.");
      const digestSource = texture ? JSON.stringify([card,texture,src.split(",")[1]]) : nativeCard && card ? "card:" + card : src;
      const hash = sha256 || Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
        new TextEncoder().encode(digestSource))), b => b.toString(16).padStart(2, "0")).join("");
      const reference = {project, asset:hash, card, texture};
      const image = src;
      const copy = await readSource(reference, true);
      const source = copy ?? await readSource(reference, false) ??
        (nativeSource ? Uint8Array.from(atob(nativeSource), c=>c.charCodeAt(0)).buffer : await importImage(image));
      if (!window.crossOriginIsolated) {
        const key = crypto.randomUUID();
        await transferFile(key, "put", source);
        const query = new URLSearchParams({project, asset:hash, seed:key});
        if (copy) query.set("copy","1");
        if (card) query.set("card",card);
        if (texture) query.set("texture",texture);
        location.assign("/artwork-editor?" + query);
      } else {
        setOpen({reference, initial:source, converted:!!copy});
      }
    } catch (e) { setMessage(e instanceof Error ? e.message : "Could not open artwork"); }
    finally { setPending(false); }
  }
  return open ? <BespritedFrame {...open}/> : <>
    <button type="button" className={studio.artAction} disabled={pending} aria-label="Edit in Besprited" onClick={edit}>{iconOnly ? <FiEdit2 aria-hidden/> : pending ? "Opening…" : "Edit in Besprited"}</button>
    {message && <small className={studio.artError} role="alert">{message}</small>}
  </>;
}

export function IsolatedArtworkEditor() {
  const [widgetSessionId, setWidgetSessionId] = useState<string | null>(null);
  const [state, setState] = useState<{reference: ArtworkRef, initial: ArrayBuffer, converted: boolean}>();
  const [error, setError] = useState("");
  useEffect(() => {
    const query = new URLSearchParams(location.search);
    const wsSession = query.get("widgetSession");
    if (wsSession) {
      if (!crossOriginIsolated) {
        setError("This page requires cross-origin isolation.");
        return;
      }
      setWidgetSessionId(wsSession);
      return;
    }
    const project = query.get("project"), asset = query.get("asset"), seed = query.get("seed");
    if (!project || !asset || !crossOriginIsolated) {
      setError("This page requires a project asset and cross-origin isolation."); return;
    }
    const reference = {project, asset, card:query.get("card") || undefined,texture:query.get("texture") || undefined};
    const converted = query.get("copy") === "1";
    (async () => {
      const source = await readSource(reference, converted);
      const initial = source || (seed && await transferFile(seed, "get"));
      if (!initial) throw new Error("Reopen the source image from its conversation.");
      setState({reference, initial, converted});
    })().catch(e => setError(e.message));
    const clear = () => { if (seed) void transferFile(seed, "delete").catch(() => undefined); };
    window.addEventListener("pagehide",clear);
    return () => window.removeEventListener("pagehide",clear);
  }, []);
  if (widgetSessionId) {
    return <BespritedSharedWidget widget={{ widgetSessionId }} />;
  }
  return state ? <BespritedFrame {...state}/> : <p role="status">{error || "Opening artwork…"}</p>;
}

export interface SharedWidgetDescriptor {
  widgetSessionId: string;
  projectId?: string;
  document?: string;
  name?: string;
  filePath?: string;
  cardKey?: string;
  readOnly?: boolean;
  wsPath?: string;
}

interface ResolvedSharedGrant {
  widgetSessionId: string;
  projectId: string;
  document: string;
  token: string;
  name: string;
  filePath: string;
  cardKey?: string;
  readOnly: boolean;
  wsPath: string;
}

export function BespritedSharedWidget({ widget }: { widget: SharedWidgetDescriptor }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [grant, setGrant] = useState<ResolvedSharedGrant | null>(null);
  const [online, setOnline] = useState(false);
  const [progress, setProgress] = useState<{ revision: number; saved: number; pending: number } | null>(null);
  const [status, setStatus] = useState("Connecting to sandbox Besprited backend…");
  const [publishing, setPublishing] = useState(false);
  const [isolated, setIsolated] = useState(true);

  useEffect(() => {
    if (typeof window !== "undefined" && !window.crossOriginIsolated) {
      setIsolated(false);
      setStatus("Open in full editor tab for cross-origin isolated WebAssembly sync.");
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/authoring/besprited-widget?session=${encodeURIComponent(widget.widgetSessionId)}`,
          { cache: "no-store" }
        );
        const data = await res.json();
        if (!res.ok || !data?.session) {
          throw new Error(data?.error || "Could not load Besprited widget session.");
        }
        if (!cancelled) {
          setGrant(data.session as ResolvedSharedGrant);
        }
      } catch (err) {
        if (!cancelled) {
          setStatus(err instanceof Error ? err.message : "Could not connect Besprited widget.");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [widget.widgetSessionId]);

  useEffect(() => {
    if (!isolated || !iframeLoaded || !grant || !frame.current) return;
    let active = true;
    let handle: Awaited<ReturnType<typeof connectSharedIframe>> | null = null;
    const proto = location.protocol === "https:" ? "wss://" : "ws://";
    const wsUrl = `${proto}${location.host}${grant.wsPath}`;

    setStatus(`Syncing ${grant.name}…`);
    connectSharedIframe(
      frame.current,
      {
        url: wsUrl,
        document: grant.document,
        token: grant.token,
        onConnection(state) {
          if (!active) return;
          setOnline(state === "online");
          setStatus(
            state === "online"
              ? `Live sandbox sync · ${grant.name}${grant.readOnly ? " (read-only)" : ""}`
              : "Reconnecting to sandbox Besprited backend…"
          );
        },
        onProgress(next) {
          if (!active) return;
          setProgress(next);
        },
      },
      (err) => {
        if (!active) return;
        setStatus(err.message || "Besprited document error");
      }
    )
      .then((connected) => {
        if (!active) {
          connected.close();
          return;
        }
        handle = connected;
      })
      .catch((err) => {
        if (!active) return;
        setStatus(err instanceof Error ? err.message : "Could not synchronize Besprited document");
      });

    return () => {
      active = false;
      handle?.close();
    };
  }, [isolated, iframeLoaded, grant]);

  async function publishToCard() {
    const targetCard = grant?.cardKey || widget.cardKey;
    if (!targetCard || targetCard === "active") return;
    setPublishing(true);
    setStatus(`Publishing & assigning to ${targetCard}…`);
    try {
      const res = await fetch("/api/authoring/besprited-widget", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          session: widget.widgetSessionId,
          action: "publish_to_card",
          cardKey: targetCard,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error || "Could not assign sprite to card.");
      }
      if (grant?.projectId && json?.revisionId) {
        broadcastAuthoringProjectUpdate(grant.projectId, json.revisionId);
      }
      setStatus(`Published and assigned first frame to ${targetCard}.`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Could not publish sprite.");
    } finally {
      setPublishing(false);
    }
  }

  const popoutHref = `/artwork-editor?widgetSession=${encodeURIComponent(widget.widgetSessionId)}`;
  const targetCard = grant?.cardKey || widget.cardKey;
  const isReadOnly = grant?.readOnly ?? widget.readOnly ?? false;

  return (
    <section
      aria-label="Live Besprited sandbox workspace"
      data-testid="besprited-shared-widget"
      data-online={online ? "true" : "false"}
      style={{ width: "100%", minWidth: 0, maxWidth: "none", margin: 0 }}
    >
      {isolated ? (
        <iframe
          title="Besprited shared artwork editor"
          ref={frame}
          onLoad={() => setIframeLoaded(true)}
          src="/static/besprited/besprited.html"
          style={{
            width: "100%",
            height: "min(75vh, 720px)",
            minHeight: 420,
            border: "1px solid #323861",
            borderRadius: 6,
            display: "block",
          }}
        />
      ) : null}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          marginTop: 6,
          fontSize: 12,
        }}
      >
        <small role="status" data-testid="besprited-shared-widget-status">
          {status}
          {progress
            ? ` · Rev ${progress.revision} · Saved ${progress.saved}${
                progress.pending > 0 ? ` · ${progress.pending} pending` : ""
              }`
            : ""}
        </small>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {targetCard && targetCard !== "active" && !isReadOnly && (
            <button
              type="button"
              className={studio.artAction}
              disabled={publishing}
              onClick={publishToCard}
            >
              {publishing ? "Publishing…" : `Publish & assign to ${targetCard}`}
            </button>
          )}
          <a
            href={popoutHref}
            target="_blank"
            rel="noreferrer"
            style={{ fontSize: 11, color: "#9ec4f0" }}
          >
            Open in tab
          </a>
        </div>
      </div>
    </section>
  );
}
