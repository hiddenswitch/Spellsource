import {
  type BespritedIframeConnection,
  type WorkspaceChrome,
  type WorkspaceSave,
  type WorkspaceTab,
  connectBespritedIframe,
  connectSharedIframe,
  connectSharedWorkspaceIframe,
} from "@hiddenswitch/besprited-mcp/browser";
import { FiCheck } from "@react-icons/all-files/fi/FiCheck";
import { FiDownload } from "@react-icons/all-files/fi/FiDownload";
import { FiEdit2 } from "@react-icons/all-files/fi/FiEdit2";
import { FiRotateCcw } from "@react-icons/all-files/fi/FiRotateCcw";
import { FiX } from "@react-icons/all-files/fi/FiX";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  compositeFrameToRgba,
  createBlankAsepriteDocument,
  readAsepriteDocument,
  writeAsepriteDocument,
} from "../../lib/aseprite-codec";
import {
  activeResponseStorage,
} from "../../lib/authoring-chat-connection";
import ArtifactHistoryList from "./ArtifactHistoryList";
import artworkStyles from "./ArtworkReply.module.css";
import { connectEditorOperations } from "./besprited-session";
import MatchReply from "./MatchReply";
import studio from "./Studio.module.css";
import { broadcastAuthoringProjectUpdate } from "./useAuthoringProjectSync";

export interface ArtworkRef {
  project: string;
  asset: string;
  card?: string;
  texture?: string;
}

export interface BespritedStrokeDiffPayload {
  diffUrl: string;
  beforeUrl: string;
  afterUrl: string;
  frameCount?: number;
  width?: number;
  height?: number;
  zoom?: number;
}

function endpoint(reference: ArtworkRef, copy: boolean) {
  const query = new URLSearchParams({ project: reference.project, asset: reference.asset });
  if (reference.card) query.set("card", reference.card);
  if (reference.texture) query.set("texture", reference.texture);
  if (copy) query.set("copy", "1");
  return "/api/authoring/layered-art?" + query;
}

async function readSource(reference: ArtworkRef, copy: boolean) {
  const response = await fetch(endpoint(reference, copy), { cache: "no-store" });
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
    const doc = createBlankAsepriteDocument({
      width: bitmap.width,
      height: bitmap.height,
      withFootPivotSlice: false,
    });
    doc.frames[0].cels[0].rgba.set(
      context.getImageData(0, 0, bitmap.width, bitmap.height).data
    );
    return new Uint8Array(writeAsepriteDocument(doc)).buffer;
  } finally {
    bitmap.close();
  }
}

async function transferFile(
  key: string,
  operation: "put" | "get" | "delete",
  bytes?: ArrayBuffer
) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("spellsource-editor-transfers", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("files");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise<ArrayBuffer | undefined>((resolve, reject) => {
      const transaction = db.transaction(
        "files",
        operation === "get" ? "readonly" : "readwrite"
      );
      const store = transaction.objectStore("files");
      const request =
        operation === "get"
          ? store.get(key)
          : operation === "put"
          ? store.put(bytes, key)
          : store.delete(key);
      transaction.oncomplete = () =>
        resolve(operation === "get" ? request.result : undefined);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

function savedSprite(bytes: ArrayBuffer) {
  const header = new DataView(bytes);
  const width = header.getUint16(8, true),
    height = header.getUint16(10, true);
  if (
    !width ||
    !height ||
    width * height > 4194304 ||
    width * height * header.getUint16(6, true) > 16777216
  )
    throw new Error("Saved document is too large to preview");
  const pixels = compositeFrameToRgba(readAsepriteDocument(bytes), 0);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas
    .getContext("2d")!
    .putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
  return canvas.toDataURL("image/png");
}

export function BespritedFrame({
  reference,
  initial,
  converted = false,
}: {
  reference: ArtworkRef;
  initial: ArrayBuffer;
  converted?: boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const connection = useRef<BespritedIframeConnection | null>(null);
  const [status, setStatus] = useState("Opening Besprited…");
  const [saved, setSaved] = useState<{
    png: string;
    head: string;
    bytes: ArrayBuffer;
    copy: boolean;
  }>();
  const [effect, setEffect] = useState<{
    hierarchy: string;
    previous: string;
    revisionId: string;
  }>();
  const [assigning, setAssigning] = useState(false);

  async function assign() {
    if (!saved || !reference.card) return;
    setAssigning(true);
    setStatus("Assigning…");
    try {
      const { project, card } = reference;
      const head = saved.head;
      const digest = Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", saved.bytes)),
        (b) => b.toString(16).padStart(2, "0")
      ).join("");
      const query = new URLSearchParams({ action: "assign", head, digest });
      let body: Blob | undefined;
      if (reference.texture) {
        body = await (await fetch(saved.png)).blob();
      } else {
        const upload = await fetch("/api/authoring/art", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: project,
            cardKey: card,
            pngBase64: saved.png,
          }),
        });
        if (!upload.ok) throw new Error("Could not upload the sprite");
        query.set("hash", (await upload.json()).sha256);
      }
      const response = await fetch(endpoint(reference, saved.copy) + "&" + query, {
        method: "POST",
        body,
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "Could not assign this sprite");
      broadcastAuthoringProjectUpdate(project, result.revisionId);
      window.dispatchEvent(new Event("spellsource-artifacts-updated"));
      window.dispatchEvent(new Event("spellsource-pending-changes-updated"));
      if (result.hierarchy) setEffect(result);
      setStatus(
        reference.texture
          ? "Updated the draft effect on " + card
          : "Assigned the saved first frame to " + card
      );
      setSaved((previous) => (previous === saved ? undefined : previous));
    } catch (error) {
      setStatus(
        error instanceof Error ? error.message : "Could not assign this sprite"
      );
    } finally {
      setAssigning(false);
    }
  }

  const operations = useRef<ReturnType<typeof connectEditorOperations> | null>(null);
  useEffect(
    () => () => {
      operations.current?.close();
      connection.current?.close();
    },
    []
  );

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
        const save = () =>
          fetch(endpoint(reference, copy), {
            method: "POST",
            body: bytes,
            headers: {
              "Content-Type": "application/octet-stream",
              "Idempotency-Key": id,
            },
          });
        let response: Response;
        try {
          response = await save();
        } catch {
          response = await save();
        }
        if (!response.ok)
          throw new Error((await response.json()).error || "Could not save artwork");
        const { revision, head } = await response.json();
        operations.current?.saved(revision);
        setStatus(`${copy ? "Converted copy saved" : "Saved"} (revision ${revision})`);
        window.dispatchEvent(new Event("spellsource-artifacts-updated"));
        window.dispatchEvent(new Event("spellsource-pending-changes-updated"));
        if (reference.card && head) {
          try {
            setSaved({ head, png: savedSprite(bytes), bytes, copy });
          } catch {
            setStatus(`Saved revision ${revision}. First frame preview unavailable.`);
          }
        }
        return { revision };
      },
      onSaveError(error) {
        setStatus(error.message || "Could not save artwork");
      },
    });
    connection.current = conn;
  }

  return (
    <section
      aria-label="Artwork editor"
      style={{ width: "100%", minWidth: 0, maxWidth: "none", margin: 0 }}
    >
      <iframe
        title="Besprited artwork editor"
        ref={frame}
        onLoad={connect}
        src="/static/besprited/besprited.html"
        style={{
          width: "100%",
          height: "min(75vh, 780px)",
          minHeight: 400,
          border: 0,
          display: "block",
        }}
      />
      {saved && (
        <div>
          <img
            src={saved.png}
            alt="Saved first frame"
            style={{ imageRendering: "pixelated", maxWidth: "100%" }}
          />
          <button
            className={studio.artAction}
            type="button"
            disabled={assigning}
            onClick={assign}
          >
            {reference.texture
              ? "Apply saved sheet to draft effect on " + reference.card
              : "Publish first frame and assign to " + reference.card}
          </button>
        </div>
      )}
      {status && <small role="status">{status}</small>}
      {effect && (
        <MatchReply
          replyId={effect.revisionId}
          label="Preview edited effect on the battlefield"
          setup={{
            kind: "effect",
            cardKey: reference.card,
            hierarchy: effect.hierarchy,
            previous: effect.previous,
          }}
        />
      )}
    </section>
  );
}

export default function BespritedArtwork({
  src,
  sha256,
  card,
  texture,
  nativeCard = false,
  nativeSource,
  iconOnly = false,
}: {
  src: string;
  sha256?: string;
  card?: string;
  texture?: string;
  nativeCard?: boolean;
  nativeSource?: string;
  iconOnly?: boolean;
}) {
  const [open, setOpen] = useState<{
    reference: ArtworkRef;
    initial: ArrayBuffer;
    converted: boolean;
  } | null>(null);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);

  async function edit() {
    setPending(true);
    setMessage("");
    try {
      const project = location.pathname.match(/^\/authoring\/([a-f\d-]{36})\/?$/i)?.[1];
      if (!project) throw new Error("Open this artwork in its project to edit it.");
      const digestSource = texture
        ? JSON.stringify([card, texture, src.split(",")[1]])
        : nativeCard && card
        ? "card:" + card
        : src;
      const hash =
        sha256 ||
        Array.from(
          new Uint8Array(
            await crypto.subtle.digest(
              "SHA-256",
              new TextEncoder().encode(digestSource)
            )
          ),
          (b) => b.toString(16).padStart(2, "0")
        ).join("");
      const reference = { project, asset: hash, card, texture };
      const image = src;
      const copy = await readSource(reference, true);
      const source =
        copy ??
        (await readSource(reference, false)) ??
        (nativeSource
          ? Uint8Array.from(atob(nativeSource), (c) => c.charCodeAt(0)).buffer
          : await importImage(image));
      if (!window.crossOriginIsolated) {
        const key = crypto.randomUUID();
        await transferFile(key, "put", source);
        const query = new URLSearchParams({ project, asset: hash, seed: key });
        if (copy) query.set("copy", "1");
        if (card) query.set("card", card);
        if (texture) query.set("texture", texture);
        location.assign("/artwork-editor?" + query);
      } else {
        setOpen({ reference, initial: source, converted: !!copy });
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not open artwork");
    } finally {
      setPending(false);
    }
  }

  return open ? (
    <BespritedFrame {...open} />
  ) : (
    <>
      <button
        type="button"
        className={iconOnly ? undefined : studio.artAction}
        disabled={pending}
        aria-label="Edit in Besprited"
        onClick={edit}
      >
        {iconOnly ? <FiEdit2 aria-hidden /> : pending ? "Opening…" : "Edit in Besprited"}
      </button>
      {message && (
        <small className={studio.artError} role="alert">
          {message}
        </small>
      )}
    </>
  );
}

export function IsolatedArtworkEditor() {
  const [widgetSessionId, setWidgetSessionId] = useState<string | null>(null);
  const [state, setState] = useState<{
    reference: ArtworkRef;
    initial: ArrayBuffer;
    converted: boolean;
  }>();
  const [error, setError] = useState("");
  useEffect(() => {
    const query = new URLSearchParams(location.search);
    const wsSession = query.get("widgetSession");
    if (wsSession) {
      setWidgetSessionId(wsSession);
      return;
    }
    const project = query.get("project"),
      asset = query.get("asset"),
      seed = query.get("seed");
    if (!project || !asset) {
      setError("Reopen the artwork from its project conversation.");
      return;
    }
    const reference = {
      project,
      asset,
      card: query.get("card") || undefined,
      texture: query.get("texture") || undefined,
    };
    const converted = query.get("copy") === "1";
    (async () => {
      const source = await readSource(reference, converted);
      const initial = source || (seed && (await transferFile(seed, "get")));
      if (!initial) throw new Error("Reopen the source image from its conversation.");
      setState({ reference, initial, converted });
    })().catch((e) => setError(e.message));
    const clear = () => {
      if (seed) void transferFile(seed, "delete").catch(() => undefined);
    };
    window.addEventListener("pagehide", clear);
    return () => window.removeEventListener("pagehide", clear);
  }, []);
  if (widgetSessionId) {
    return <BespritedSharedWidget widget={{ widgetSessionId }} standalone />;
  }
  return state ? (
    <BespritedFrame {...state} />
  ) : (
    <p role="status">{error || "Opening artwork…"}</p>
  );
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

interface RegisteredSlot {
  slotId: string;
  order: number;
  widget: SharedWidgetDescriptor;
  artifactTitle: string;
  hostEl: HTMLElement | null;
}

interface BespritedWorkspaceContextValue {
  projectId: string;
  registerSlot: (entry: {
    slotId: string;
    widget: SharedWidgetDescriptor;
    artifactTitle: string;
    hostEl: HTMLElement | null;
  }) => void;
  unregisterSlot: (slotId: string) => void;
  activeSlotId: string | null;
  chrome: WorkspaceChrome;
  activeGrant: ResolvedSharedGrant | null;
  isEditingSession: (widgetSessionId?: string) => boolean;
  beginEdit: (widget: SharedWidgetDescriptor, preferredSlotId?: string) => Promise<void>;
  saveEdit: (widget?: SharedWidgetDescriptor) => Promise<void>;
  cancelEdit: () => Promise<void>;
  busy: boolean;
}

const BespritedWorkspaceContext = createContext<BespritedWorkspaceContextValue | null>(
  null
);

export function useBespritedWorkspace() {
  return useContext(BespritedWorkspaceContext);
}

export function BespritedWorkspaceProvider({
  projectId,
  threadId,
  activeResponse,
  onSendUserMessage,
  children,
}: {
  projectId: string;
  threadId: string;
  activeResponse?: ReturnType<typeof activeResponseStorage>;
  onSendUserMessage?: (text: string) => void | Promise<void>;
  children: React.ReactNode;
}) {
  const [slots, setSlots] = useState<RegisteredSlot[]>([]);
  const slotCounterRef = useRef(0);
  const slotOrderMapRef = useRef<Map<string, number>>(new Map());
  const [pinnedSlotId, setPinnedSlotId] = useState<string | null>(null);
  const [chrome, setChromeState] = useState<WorkspaceChrome>("minimal");
  const [activeGrant, setActiveGrant] = useState<ResolvedSharedGrant | null>(null);
  const [busy, setBusy] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [iframeReady, setIframeReady] = useState(false);
  const workspaceHandleRef = useRef<
    Awaited<ReturnType<typeof connectSharedWorkspaceIframe>> | null
  >(null);
  const grantsBySessionRef = useRef<Map<string, ResolvedSharedGrant>>(new Map());
  const grantsByDocRef = useRef<Map<string, ResolvedSharedGrant>>(new Map());
  const openedDocsRef = useRef<Set<string>>(new Set());
  const connectingFirstRef = useRef<Promise<void> | null>(null);
  const handlingSaveRef = useRef(false);

  const onSendUserMessageRef = useRef(onSendUserMessage);
  onSendUserMessageRef.current = onSendUserMessage;
  const activeResponseRef = useRef(activeResponse);
  activeResponseRef.current = activeResponse;
  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;

  const activeSlot = useMemo(() => {
    const withHosts = slots.filter((s) => Boolean(s.hostEl));
    if (!withHosts.length) return null;
    if (pinnedSlotId) {
      const pinned = withHosts.find((s) => s.slotId === pinnedSlotId);
      if (pinned) return pinned;
    }
    return withHosts[withHosts.length - 1];
  }, [slots, pinnedSlotId]);

  const activeSlotId = activeSlot?.slotId ?? null;

  const resolveGrant = useCallback(
    async (widgetSessionId: string): Promise<ResolvedSharedGrant | null> => {
      const cached = grantsBySessionRef.current.get(widgetSessionId);
      if (cached) return cached;
      try {
        const res = await fetch(
          `/api/authoring/besprited-widget?session=${encodeURIComponent(widgetSessionId)}`,
          { cache: "no-store" }
        );
        const json = await res.json();
        if (!res.ok || !json?.session) return null;
        const grant = json.session as ResolvedSharedGrant;
        grantsBySessionRef.current.set(widgetSessionId, grant);
        grantsByDocRef.current.set(grant.document, grant);
        return grant;
      } catch {
        return null;
      }
    },
    []
  );

  const notifySavedEditToConversation = useCallback(
    async (grant: ResolvedSharedGrant, revision?: number) => {
      if (handlingSaveRef.current) return;
      handlingSaveRef.current = true;
      try {
        const res = await fetch("/api/authoring/besprited-widget", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            session: grant.widgetSessionId,
            action: "user_save",
            revision,
          }),
        });
        const json = await res.json().catch(() => ({}));
        const title =
          (typeof json?.artifactTitle === "string" && json.artifactTitle) ||
          grant.cardKey ||
          grant.name;
        const filePath =
          (typeof json?.filePath === "string" && json.filePath) || grant.filePath;
        window.dispatchEvent(new Event("spellsource-artifacts-updated"));
        window.dispatchEvent(new Event("spellsource-pending-changes-updated"));

        const messageText = `Saved edits to ${title} in Besprited (${filePath}).`;
        const streamId = activeResponseRef.current?.getStreamId?.() ?? null;
        if (streamId && threadIdRef.current) {
          const steerRes = await fetch("/api/authoring/chat-queue", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              threadId: threadIdRef.current,
              id: crypto.randomUUID(),
              mode: "steer",
              messageId: streamId,
              text: messageText,
            }),
          }).catch(() => null);
          if (steerRes?.ok) return;
        }
        await onSendUserMessageRef.current?.(messageText);
      } finally {
        handlingSaveRef.current = false;
      }
    },
    []
  );

  const ensureDocumentConnected = useCallback(
    async (widget: SharedWidgetDescriptor, activateTab = true) => {
      if (typeof window === "undefined" || !iframeRef.current) return null;
      const grant = await resolveGrant(widget.widgetSessionId);
      if (!grant) return null;
      const proto = window.location.protocol === "https:" ? "wss://" : "ws://";
      const endpointObj = {
        url: `${proto}${window.location.host}${grant.wsPath}`,
        document: grant.document,
        token: grant.token,
      };

      if (!workspaceHandleRef.current) {
        if (connectingFirstRef.current) {
          await connectingFirstRef.current;
        }
      }

      if (!workspaceHandleRef.current && iframeRef.current) {
        const initPromise = connectSharedWorkspaceIframe(iframeRef.current, endpointObj, {
          name: grant.name,
          chrome: "minimal",
          onActiveDocumentChange(tab: WorkspaceTab) {
            const matched = grantsByDocRef.current.get(tab.document);
            if (matched) setActiveGrant(matched);
          },
          onDocumentSaved(evt: WorkspaceSave) {
            if (evt.trigger === "editor") {
              const matched = grantsByDocRef.current.get(evt.document) ?? grant;
              void workspaceHandleRef.current?.setChrome("minimal").catch(() => undefined);
              setChromeState("minimal");
              setPinnedSlotId(null);
              void notifySavedEditToConversation(matched, evt.revision);
            }
          },
        }).then((handle) => {
          workspaceHandleRef.current = handle;
          openedDocsRef.current.add(grant.document);
          setActiveGrant(grant);
        });
        connectingFirstRef.current = initPromise;
        try {
          await initPromise;
        } finally {
          connectingFirstRef.current = null;
        }
        return grant;
      }

      const handle = workspaceHandleRef.current;
      if (!handle) return grant;
      if (!openedDocsRef.current.has(grant.document)) {
        openedDocsRef.current.add(grant.document);
        await handle
          .openDocumentTab(endpointObj, { name: grant.name, activate: activateTab })
          .catch(() => undefined);
      } else if (activateTab) {
        await handle.activateDocumentTab(grant.document).catch(() => undefined);
      }
      if (activateTab) {
        setActiveGrant(grant);
      }
      return grant;
    },
    [notifySavedEditToConversation, resolveGrant]
  );

  // Sync newly registered slots as document tabs in chronological order
  useEffect(() => {
    if (!iframeReady || !slots.length) return;
    let cancelled = false;
    (async () => {
      for (let i = 0; i < slots.length; i++) {
        if (cancelled) return;
        const isLatest = i === slots.length - 1;
        await ensureDocumentConnected(slots[i].widget, isLatest && chrome === "minimal");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [slots, iframeReady, ensureDocumentConnected, chrome]);

  useEffect(
    () => () => {
      workspaceHandleRef.current?.close();
      workspaceHandleRef.current = null;
    },
    []
  );

  const registerSlot = useCallback(
    (entry: {
      slotId: string;
      widget: SharedWidgetDescriptor;
      artifactTitle: string;
      hostEl: HTMLElement | null;
    }) => {
      setSlots((prev) => {
        let order = slotOrderMapRef.current.get(entry.slotId);
        if (order === undefined) {
          order = ++slotCounterRef.current;
          slotOrderMapRef.current.set(entry.slotId, order);
        }
        const existingIdx = prev.findIndex((s) => s.slotId === entry.slotId);
        if (existingIdx >= 0) {
          const existing = prev[existingIdx];
          if (
            existing.hostEl === entry.hostEl &&
            existing.widget.widgetSessionId === entry.widget.widgetSessionId &&
            existing.artifactTitle === entry.artifactTitle
          ) {
            return prev;
          }
          const copy = [...prev];
          copy[existingIdx] = { ...entry, order };
          return copy.sort((a, b) => a.order - b.order);
        }
        return [...prev, { ...entry, order }].sort((a, b) => a.order - b.order);
      });
    },
    []
  );

  const unregisterSlot = useCallback((slotId: string) => {
    setSlots((prev) => prev.filter((s) => s.slotId !== slotId));
    setPinnedSlotId((cur) => (cur === slotId ? null : cur));
  }, []);

  const beginEdit = useCallback(
    async (widget: SharedWidgetDescriptor, preferredSlotId?: string) => {
      setBusy(true);
      try {
        if (preferredSlotId) {
          setPinnedSlotId(preferredSlotId);
        }
        const grant = await ensureDocumentConnected(widget, true);
        if (grant) setActiveGrant(grant);
        await workspaceHandleRef.current?.setChrome("full");
        setChromeState("full");
      } finally {
        setBusy(false);
      }
    },
    [ensureDocumentConnected]
  );

  const saveEdit = useCallback(
    async (widget?: SharedWidgetDescriptor) => {
      setBusy(true);
      try {
        const savedEvt = await workspaceHandleRef.current
          ?.saveActiveDocument()
          .catch(() => undefined);
        await workspaceHandleRef.current?.setChrome("minimal").catch(() => undefined);
        setChromeState("minimal");
        setPinnedSlotId(null);
        const targetGrant =
          (savedEvt?.document && grantsByDocRef.current.get(savedEvt.document)) ||
          (widget?.widgetSessionId &&
            (await resolveGrant(widget.widgetSessionId))) ||
          activeGrant;
        if (targetGrant) {
          await notifySavedEditToConversation(targetGrant, savedEvt?.revision);
        }
      } finally {
        setBusy(false);
      }
    },
    [activeGrant, notifySavedEditToConversation, resolveGrant]
  );

  const cancelEdit = useCallback(async () => {
    setBusy(true);
    try {
      if (workspaceHandleRef.current?.revertActiveDocumentToSaved) {
        await workspaceHandleRef.current
          .revertActiveDocumentToSaved()
          .catch(() => undefined);
      }
      await workspaceHandleRef.current?.setChrome("minimal").catch(() => undefined);
      setChromeState("minimal");
      setPinnedSlotId(null);
    } finally {
      setBusy(false);
    }
  }, []);

  const isEditingSession = useCallback(
    (widgetSessionId?: string) => {
      if (chrome !== "full") return false;
      if (!widgetSessionId || !activeGrant) return true;
      return activeGrant.widgetSessionId === widgetSessionId;
    },
    [chrome, activeGrant]
  );

  const value = useMemo<BespritedWorkspaceContextValue>(
    () => ({
      projectId,
      registerSlot,
      unregisterSlot,
      activeSlotId,
      chrome,
      activeGrant,
      isEditingSession,
      beginEdit,
      saveEdit,
      cancelEdit,
      busy,
    }),
    [
      projectId,
      registerSlot,
      unregisterSlot,
      activeSlotId,
      chrome,
      activeGrant,
      isEditingSession,
      beginEdit,
      saveEdit,
      cancelEdit,
      busy,
    ]
  );

  const portalTarget = activeSlot?.hostEl ?? null;

  return (
    <BespritedWorkspaceContext.Provider value={value}>
      {children}
      {portalTarget &&
        createPortal(
          <WorkspacePortalContent
            iframeRef={iframeRef}
            chrome={chrome}
            activeGrant={activeGrant}
            activeWidget={activeSlot!.widget}
            artifactTitle={activeSlot!.artifactTitle}
            projectId={projectId}
            busy={busy}
            onIframeLoad={() => setIframeReady(true)}
            onEdit={() => void beginEdit(activeSlot!.widget, activeSlot!.slotId)}
            onSave={() => void saveEdit(activeSlot!.widget)}
            onCancel={() => void cancelEdit()}
          />,
          portalTarget
        )}
    </BespritedWorkspaceContext.Provider>
  );
}

function WorkspacePortalContent({
  iframeRef,
  chrome,
  activeGrant,
  activeWidget,
  artifactTitle,
  projectId,
  busy,
  onIframeLoad,
  onEdit,
  onSave,
  onCancel,
}: {
  iframeRef: React.RefObject<HTMLIFrameElement | null>;
  chrome: WorkspaceChrome;
  activeGrant: ResolvedSharedGrant | null;
  activeWidget: SharedWidgetDescriptor;
  artifactTitle: string;
  projectId: string;
  busy: boolean;
  onIframeLoad: () => void;
  onEdit: () => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const [showHistory, setShowHistory] = useState(false);
  const editing = chrome === "full";
  const effectiveFilePath = activeGrant?.filePath ?? activeWidget.filePath;
  const effectiveCardKey = activeGrant?.cardKey ?? activeWidget.cardKey;
  const readOnly = activeGrant?.readOnly ?? activeWidget.readOnly ?? false;

  return (
    <figure
      className={artworkStyles.figure}
      data-testid="besprited-shared-widget"
      data-chrome={chrome}
    >
      <p className={artworkStyles.artifactName}>{artifactTitle}</p>
      <div className={artworkStyles.workspaceShell}>
        <iframe
          ref={iframeRef}
          title={`Besprited ${artifactTitle}`}
          src="/static/besprited/besprited.html?chrome=minimal"
          data-chrome={chrome}
          className={artworkStyles.workspaceIframe}
          onLoad={onIframeLoad}
        />
      </div>
      <div className={artworkStyles.actions} data-testid="besprited-workspace-actions">
        {editing ? (
          <>
            <button
              type="button"
              aria-label="Save"
              data-testid="besprited-save-btn"
              disabled={busy}
              onClick={onSave}
            >
              <FiCheck aria-hidden />
            </button>
            <button
              type="button"
              aria-label="Cancel"
              data-testid="besprited-cancel-btn"
              disabled={busy}
              onClick={onCancel}
            >
              <FiX aria-hidden />
            </button>
          </>
        ) : (
          <>
            {!readOnly && (
              <button
                type="button"
                aria-label="Edit"
                data-testid="besprited-edit-btn"
                disabled={busy}
                onClick={onEdit}
              >
                <FiEdit2 aria-hidden />
              </button>
            )}
            {projectId && (
              <button
                type="button"
                aria-label={showHistory ? "Hide history" : "History"}
                aria-expanded={showHistory}
                data-testid="besprited-history-btn"
                onClick={() => setShowHistory((v) => !v)}
              >
                <FiRotateCcw aria-hidden />
              </button>
            )}
          </>
        )}
      </div>
      {showHistory && !editing && projectId && (
        <ArtifactHistoryList
          projectId={projectId}
          kind="Artwork"
          cardKey={effectiveCardKey}
          filePath={effectiveFilePath}
        />
      )}
    </figure>
  );
}

export function BespritedWorkspaceSlot({
  slotId,
  widget,
  artifactTitle,
  multipleFrontends = false,
}: {
  slotId: string;
  widget: SharedWidgetDescriptor;
  artifactTitle: string;
  multipleFrontends?: boolean;
}) {
  const ctx = useBespritedWorkspace();
  const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!ctx || multipleFrontends) return;
    if (hostEl) {
      ctx.registerSlot({ slotId, widget, artifactTitle, hostEl });
    }
    return () => {
      ctx.unregisterSlot(slotId);
    };
  }, [ctx, slotId, widget, artifactTitle, hostEl, multipleFrontends]);

  if (!ctx || multipleFrontends) {
    return <BespritedSharedWidget widget={widget} artifactTitle={artifactTitle} />;
  }

  const isActive = ctx.activeSlotId === slotId;
  return (
    <div
      ref={setHostEl}
      data-testid="besprited-workspace-slot"
      data-slot-active={isActive ? "true" : "false"}
      style={isActive ? undefined : { display: "none" }}
    />
  );
}

export function BespritedArtifactCard({
  slotId,
  artifactTitle,
  captureSrc,
  captureZoom,
  strokeDiff,
  widget,
  cardKey,
  filePath,
  projectId: propProjectId,
  multipleFrontends = false,
}: {
  slotId: string;
  artifactTitle: string;
  captureSrc?: string | null;
  captureZoom?: number;
  strokeDiff?: BespritedStrokeDiffPayload;
  widget?: SharedWidgetDescriptor;
  cardKey?: string;
  filePath?: string;
  projectId?: string;
  multipleFrontends?: boolean;
}) {
  const workspace = useBespritedWorkspace();
  const projectId = propProjectId || widget?.projectId || workspace?.projectId || "";
  const [viewMode, setViewMode] = useState<"diff" | "after" | "before">("diff");
  const [showHistory, setShowHistory] = useState(false);
  const [intrinsic, setIntrinsic] = useState<{ src: string; width: number }>();
  const [downloadError, setDownloadError] = useState("");

  const hasDiff = Boolean(
    strokeDiff?.diffUrl && strokeDiff?.afterUrl && strokeDiff?.beforeUrl
  );
  const displaySrc = hasDiff
    ? viewMode === "diff"
      ? strokeDiff!.diffUrl
      : viewMode === "after"
      ? strokeDiff!.afterUrl
      : strokeDiff!.beforeUrl
    : captureSrc ?? null;

  const isActiveSlot = Boolean(
    workspace && widget && !multipleFrontends && workspace.activeSlotId === slotId
  );
  const editingHere = Boolean(
    workspace &&
      widget &&
      workspace.isEditingSession(widget.widgetSessionId) &&
      !isActiveSlot
  );

  const effectiveBakedZoom = hasDiff
    ? Math.max(1, Math.trunc(strokeDiff?.zoom ?? 8))
    : Math.max(1, Math.trunc(captureZoom ?? 8));
  const compute8xStyle = (naturalWidth: number): React.CSSProperties => {
    const nativePixelWidth = Math.max(
      1,
      Math.round(naturalWidth / effectiveBakedZoom)
    );
    return {
      "--pixel-width": nativePixelWidth + "px",
      "--eight-times": nativePixelWidth * 8 + "px",
    } as React.CSSProperties;
  };

  function cycleViewMode() {
    if (!hasDiff) return;
    setViewMode((cur) =>
      cur === "diff" ? "after" : cur === "after" ? "before" : "diff"
    );
  }

  async function downloadCurrent() {
    const targetSrc = strokeDiff?.afterUrl || displaySrc;
    if (!targetSrc) return;
    setDownloadError("");
    try {
      const response = await fetch(targetSrc);
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      if (!blob.size) throw new Error();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download =
        (artifactTitle.replace(/[^a-z0-9-]+/gi, "-").slice(0, 80) || "sprite") +
        ".png";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch {
      setDownloadError("Download failed. Please try again.");
    }
  }

  return (
    <div data-testid="besprited-artifact-card">
      {displaySrc && (
        <figure className={artworkStyles.figure}>
          <p className={artworkStyles.artifactName}>{artifactTitle}</p>
          {hasDiff ? (
            <button
              type="button"
              className={artworkStyles.imageToggle}
              data-testid="besprited-diff-toggle"
              data-view-mode={viewMode}
              aria-label={`${artifactTitle} (${viewMode})`}
              onClick={cycleViewMode}
            >
              <img
                src={displaySrc}
                alt={artifactTitle}
                className={artworkStyles.image8x}
                style={
                  intrinsic?.src === displaySrc
                    ? compute8xStyle(intrinsic.width)
                    : undefined
                }
                onLoad={(e) =>
                  setIntrinsic({ src: displaySrc, width: e.currentTarget.naturalWidth })
                }
              />
            </button>
          ) : (
            <img
              src={displaySrc}
              alt={artifactTitle}
              className={artworkStyles.image8x}
              style={
                intrinsic?.src === displaySrc
                  ? compute8xStyle(intrinsic.width)
                  : undefined
              }
              onLoad={(e) =>
                setIntrinsic({ src: displaySrc, width: e.currentTarget.naturalWidth })
              }
            />
          )}
          <div className={artworkStyles.actions}>
            {editingHere ? (
              <>
                <button
                  type="button"
                  aria-label="Save"
                  data-testid="besprited-card-save-btn"
                  disabled={workspace?.busy}
                  onClick={() => void workspace?.saveEdit(widget)}
                >
                  <FiCheck aria-hidden />
                </button>
                <button
                  type="button"
                  aria-label="Cancel"
                  data-testid="besprited-card-cancel-btn"
                  disabled={workspace?.busy}
                  onClick={() => void workspace?.cancelEdit()}
                >
                  <FiX aria-hidden />
                </button>
              </>
            ) : (
              <>
                {widget && workspace ? (
                  !widget.readOnly && (
                    <button
                      type="button"
                      aria-label="Edit"
                      data-testid="besprited-card-edit-btn"
                      disabled={workspace.busy}
                      onClick={() => void workspace.beginEdit(widget, slotId)}
                    >
                      <FiEdit2 aria-hidden />
                    </button>
                  )
                ) : (
                  <BespritedArtwork src={displaySrc} card={cardKey} iconOnly />
                )}
                {projectId && (
                  <button
                    type="button"
                    aria-label={showHistory ? "Hide history" : "History"}
                    aria-expanded={showHistory}
                    data-testid="besprited-card-history-btn"
                    onClick={() => setShowHistory((v) => !v)}
                  >
                    <FiRotateCcw aria-hidden />
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Download"
                  onClick={() => void downloadCurrent()}
                >
                  <FiDownload aria-hidden />
                </button>
              </>
            )}
          </div>
          {showHistory && !editingHere && projectId && (
            <ArtifactHistoryList
              projectId={projectId}
              kind="Artwork"
              cardKey={cardKey}
              filePath={filePath ?? widget?.filePath}
            />
          )}
          {downloadError && <p role="alert">{downloadError}</p>}
        </figure>
      )}
      {widget && (
        <BespritedWorkspaceSlot
          slotId={slotId}
          widget={widget}
          artifactTitle={artifactTitle}
          multipleFrontends={multipleFrontends}
        />
      )}
    </div>
  );
}

export function BespritedSharedWidget({
  widget,
  artifactTitle,
  standalone = false,
}: {
  widget: SharedWidgetDescriptor;
  artifactTitle?: string;
  standalone?: boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [grant, setGrant] = useState<ResolvedSharedGrant | null>(null);
  const [online, setOnline] = useState(false);
  const [chrome, setChrome] = useState<WorkspaceChrome>(
    standalone ? "full" : "minimal"
  );
  const [showHistory, setShowHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const handleRef = useRef<
    | Awaited<ReturnType<typeof connectSharedWorkspaceIframe>>
    | Awaited<ReturnType<typeof connectSharedIframe>>
    | null
  >(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/authoring/besprited-widget?session=${encodeURIComponent(
            widget.widgetSessionId
          )}`,
          { cache: "no-store" }
        );
        const data = await res.json();
        if (res.ok && data?.session && !cancelled) {
          setGrant(data.session as ResolvedSharedGrant);
        }
      } catch {
        // Handled cleanly without noisy text
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [widget.widgetSessionId]);

  useEffect(() => {
    if (!iframeLoaded || !grant || !frame.current) return;
    let active = true;
    const proto = location.protocol === "https:" ? "wss://" : "ws://";
    const wsUrl = `${proto}${location.host}${grant.wsPath}`;

    if (typeof connectSharedWorkspaceIframe === "function") {
      connectSharedWorkspaceIframe(
        frame.current,
        { url: wsUrl, document: grant.document, token: grant.token },
        {
          name: grant.name,
          chrome: standalone ? "full" : "minimal",
          onDocumentSaved(evt) {
            if (!active) return;
            if (evt.trigger === "editor" && !standalone) {
              setChrome("minimal");
              void fetch("/api/authoring/besprited-widget", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  session: grant.widgetSessionId,
                  action: "user_save",
                  revision: evt.revision,
                }),
              }).then(() => {
                window.dispatchEvent(new Event("spellsource-artifacts-updated"));
                window.dispatchEvent(new Event("spellsource-pending-changes-updated"));
              });
            }
          },
        }
      )
        .then((connected) => {
          if (!active) {
            connected.close();
            return;
          }
          handleRef.current = connected;
          setOnline(true);
        })
        .catch(() => undefined);
    } else {
      connectSharedIframe(
        frame.current,
        {
          url: wsUrl,
          document: grant.document,
          token: grant.token,
          onConnection(state) {
            if (active) setOnline(state === "online");
          },
        },
        () => undefined
      ).then((connected) => {
        if (!active) {
          connected.close();
          return;
        }
        handleRef.current = connected;
      });
    }

    return () => {
      active = false;
      handleRef.current?.close();
      handleRef.current = null;
    };
  }, [iframeLoaded, grant, standalone]);

  const title =
    artifactTitle ||
    grant?.cardKey ||
    widget.cardKey ||
    grant?.name ||
    widget.name ||
    "Sprite";
  const projectId = grant?.projectId ?? widget.projectId ?? "";
  const isReadOnly = grant?.readOnly ?? widget.readOnly ?? false;
  const editing = chrome === "full";

  async function toggleEdit() {
    const wsHandle = handleRef.current as Awaited<
      ReturnType<typeof connectSharedWorkspaceIframe>
    > | null;
    setBusy(true);
    try {
      await wsHandle?.setChrome?.("full");
      setChrome("full");
    } finally {
      setBusy(false);
    }
  }

  async function saveStandalone() {
    const wsHandle = handleRef.current as Awaited<
      ReturnType<typeof connectSharedWorkspaceIframe>
    > | null;
    setBusy(true);
    try {
      const evt = await wsHandle?.saveActiveDocument?.().catch(() => undefined);
      if (!standalone) {
        await wsHandle?.setChrome?.("minimal");
        setChrome("minimal");
      }
      if (grant) {
        await fetch("/api/authoring/besprited-widget", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            session: grant.widgetSessionId,
            action: "user_save",
            revision: evt?.revision,
          }),
        });
        window.dispatchEvent(new Event("spellsource-artifacts-updated"));
        window.dispatchEvent(new Event("spellsource-pending-changes-updated"));
      }
    } finally {
      setBusy(false);
    }
  }

  async function cancelStandalone() {
    const wsHandle = handleRef.current as Awaited<
      ReturnType<typeof connectSharedWorkspaceIframe>
    > | null;
    setBusy(true);
    try {
      await wsHandle?.revertActiveDocumentToSaved?.().catch(() => undefined);
      if (!standalone) {
        await wsHandle?.setChrome?.("minimal");
        setChrome("minimal");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <figure
      aria-label="Live Besprited sandbox workspace"
      data-testid="besprited-shared-widget"
      data-online={online ? "true" : "false"}
      data-chrome={chrome}
      className={artworkStyles.figure}
    >
      <p className={artworkStyles.artifactName}>{title}</p>
      <div className={artworkStyles.workspaceShell}>
        <iframe
          title="Besprited shared artwork editor"
          ref={frame}
          onLoad={() => setIframeLoaded(true)}
          src={`/static/besprited/besprited.html?chrome=${
            standalone ? "full" : "minimal"
          }`}
          data-chrome={chrome}
          className={artworkStyles.workspaceIframe}
        />
      </div>
      {!standalone && (
        <div className={artworkStyles.actions}>
          {editing ? (
            <>
              <button
                type="button"
                aria-label="Save"
                disabled={busy}
                onClick={() => void saveStandalone()}
              >
                <FiCheck aria-hidden />
              </button>
              <button
                type="button"
                aria-label="Cancel"
                disabled={busy}
                onClick={() => void cancelStandalone()}
              >
                <FiX aria-hidden />
              </button>
            </>
          ) : (
            <>
              {!isReadOnly && (
                <button
                  type="button"
                  aria-label="Edit"
                  disabled={busy}
                  onClick={() => void toggleEdit()}
                >
                  <FiEdit2 aria-hidden />
                </button>
              )}
              {projectId && (
                <button
                  type="button"
                  aria-label={showHistory ? "Hide history" : "History"}
                  aria-expanded={showHistory}
                  onClick={() => setShowHistory((v) => !v)}
                >
                  <FiRotateCcw aria-hidden />
                </button>
              )}
            </>
          )}
        </div>
      )}
      {showHistory && !editing && projectId && (
        <ArtifactHistoryList
          projectId={projectId}
          kind="Artwork"
          cardKey={grant?.cardKey ?? widget.cardKey}
          filePath={grant?.filePath ?? widget.filePath}
        />
      )}
    </figure>
  );
}
