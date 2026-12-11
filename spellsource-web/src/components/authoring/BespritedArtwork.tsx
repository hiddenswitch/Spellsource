import {FiEdit2} from "@react-icons/all-files/fi/FiEdit2";
import studio from "./Studio.module.css";
import {connectEditorOperations} from "./besprited-session";
import React, { useEffect, useRef, useState } from "react";
import { createBlankAsepriteDocument, writeAsepriteDocument } from "../../lib/aseprite-codec";

export interface ArtworkRef {
  project: string;
  asset: string;
  card?: string;
}

function endpoint(reference: ArtworkRef, copy: boolean) {
  const query = new URLSearchParams({project: reference.project, asset: reference.asset});
  if (reference.card) query.set("card", reference.card);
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

export function BespritedFrame({reference, initial, converted = false}: {
  reference: ArtworkRef; initial: ArrayBuffer; converted?: boolean
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const port = useRef<MessagePort | null>(null);
  const [status, setStatus] = useState("Opening Besprited…");
  const operations = useRef<ReturnType<typeof connectEditorOperations> | null>(null);
  useEffect(() => () => { operations.current?.close(); port.current?.close(); }, []);
  function connect() {
    operations.current?.close();
    port.current?.close();
    const channel = new MessageChannel();
    port.current = channel.port1;
    channel.port1.onmessage = async ({data}) => {
      if (data?.type === "ready") {
        const bytes = initial.slice(0);
        channel.port1.postMessage({type:"open", bytes}, [bytes]);
        operations.current = connectEditorOperations(channel.port1, reference, setStatus);
        setStatus("");
      } else if (data?.type === "conversion-required") {
        setStatus("Saving will create a converted copy of this asset.");
      } else if (data?.type === "open-failed") {
        setStatus(data.message || "This file could not be opened.");
      } else if ((data?.type === "save" || data?.type === "save-copy") && data.bytes instanceof ArrayBuffer) {
        const copy = converted || data.type === "save-copy";
        const id = crypto.randomUUID();
        setStatus("Saving…");
        try {
          const save = () => fetch(endpoint(reference,copy), {method:"POST", body:data.bytes,
            headers: {"Content-Type":"application/octet-stream", "Idempotency-Key":id}});
          let response: Response;
          try { response = await save(); } catch { response = await save(); }
          if (!response.ok) throw new Error((await response.json()).error || "Could not save artwork");
          const {revision} = await response.json();
          operations.current?.saved(revision);
          channel.port1.postMessage({type:"saved", id:data.id});
          setStatus(`${copy ? "Converted copy saved" : "Saved"} · Revision ${revision}`);
        } catch (error) {
          channel.port1.postMessage({type:"save-failed", id:data.id});
          setStatus(error instanceof Error ? error.message : "Could not save artwork");
        }
      }
    };
    frame.current?.contentWindow?.postMessage({type:"besprited:connect"}, location.origin, [channel.port2]);
  }
  return <section aria-label="Artwork editor" style={{width:"100%", minWidth:0, maxWidth:"none", margin:0}}>
    <iframe title="Besprited artwork editor" ref={frame} onLoad={connect} src="/static/besprited/besprited.html"
      style={{width:"100%",height:"min(75vh, 780px)",minHeight:400,border:0,display:"block"}} />
    <small role="status">{status}</small>
  </section>;
}

export default function BespritedArtwork({src, sha256, card, nativeCard=false, nativeSource, iconOnly=false}: {
  src: string; sha256?: string; card?: string; nativeCard?: boolean; nativeSource?: string; iconOnly?: boolean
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
      const digestSource = nativeCard && card ? "card:" + card : src;
      const hash = sha256 || Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
        new TextEncoder().encode(digestSource))), b => b.toString(16).padStart(2, "0")).join("");
      const reference = {project, asset:hash, card};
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
  const [state, setState] = useState<{reference: ArtworkRef, initial: ArrayBuffer, converted: boolean}>();
  const [error, setError] = useState("");
  useEffect(() => {
    const query = new URLSearchParams(location.search);
    const project = query.get("project"), asset = query.get("asset"), seed = query.get("seed");
    if (!project || !asset || !crossOriginIsolated) {
      setError("This page requires a project asset and cross-origin isolation."); return;
    }
    const reference = {project, asset, card:query.get("card") || undefined};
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
  return state ? <BespritedFrame {...state}/> : <p role="status">{error || "Opening artwork…"}</p>;
}
