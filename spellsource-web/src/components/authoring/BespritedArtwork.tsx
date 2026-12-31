import {
  AuthoringArtifactHistoryDocument,
  AuthoringFollowUpsDocument,
  EnqueueAuthoringFollowUpDocument,
  SaveAuthoringBespritedWidgetDocument,
  UploadAuthoringArtDocument,
} from "../../__generated__/client";
import { useAuthoringApolloClient } from "../../lib/apollo";
import {actionFailure, reportClientFailure} from "../../lib/workshop-client-error";
import {ArtworkFallback} from "./ArtworkFallback";
import {humanizeArtifactTitle} from "../../lib/authoring-artifact-title";
import {
  type BespritedIframeConnection,
  type ReplayHandle,
  type ReplayState,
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
import { FiMaximize2 } from "@react-icons/all-files/fi/FiMaximize2";
import { FiMinimize2 } from "@react-icons/all-files/fi/FiMinimize2";
import { FiPause } from "@react-icons/all-files/fi/FiPause";
import { FiPlay } from "@react-icons/all-files/fi/FiPlay";
import { FiRotateCcw } from "@react-icons/all-files/fi/FiRotateCcw";
import { FiX } from "@react-icons/all-files/fi/FiX";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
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
import type { ArtifactVersionRecord } from "../../server/authoring/artifacts-service";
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
  title,
  onClose,
}: {
  reference: ArtworkRef;
  initial: ArrayBuffer;
  converted?: boolean;
  title?: string;
  onClose?: () => void;
}) {
  const apolloClient = useAuthoringApolloClient();
  const sectionRef = useRef<HTMLElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const connection = useRef<BespritedIframeConnection | null>(null);
  const [status, setStatus] = useState("Opening Besprited…");
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    sectionRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }, []);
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

  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFullscreen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreen]);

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
        const upload = await apolloClient.mutate({
          mutation: UploadAuthoringArtDocument,
          variables: {
            projectId: project,
            cardKey: card,
            pngBase64: saved.png,
          },
        });
        const sha256 = upload.data?.uploadAuthoringArt?.sha256;
        if (!sha256) throw new Error("Could not upload the sprite");
        query.set("hash", sha256);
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
        actionFailure(error, "Could not assign this sprite")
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
        reportClientFailure("workshop.action", msg, {action:"besprited.open"});
        setStatus("This file could not be opened.");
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
        setStatus(actionFailure(error, "Could not save artwork"));
      },
    });
    connection.current = conn;
  }

  return (
    <section
      ref={sectionRef}
      aria-label="Artwork editor"
      data-testid="besprited-inline-editor"
      data-fullscreen={fullscreen ? "true" : "false"}
      className={artworkStyles.inlineEditorSection}
    >
      <div className={artworkStyles.inlineEditorBar}>
        <span className={artworkStyles.inlineEditorTitle}>
          {title || reference.card || "Besprited editor"}
        </span>
        {status && (
          <small className={artworkStyles.inlineEditorStatus} role="status">
            {status}
          </small>
        )}
        <div className={artworkStyles.inlineEditorControls}>
          <button
            type="button"
            className={artworkStyles.inlineEditorBtn}
            data-testid="besprited-inline-fullscreen-btn"
            aria-label={fullscreen ? "Exit full screen" : "Full screen"}
            title={fullscreen ? "Exit full screen" : "Full screen"}
            onClick={() => setFullscreen((prev) => !prev)}
          >
            {fullscreen ? <FiMinimize2 aria-hidden /> : <FiMaximize2 aria-hidden />}
            <span>{fullscreen ? "Exit full screen" : "Full screen"}</span>
          </button>
          {onClose && (
            <button
              type="button"
              className={artworkStyles.inlineEditorIconBtn}
              data-testid="besprited-inline-close-btn"
              aria-label="Close editor"
              title="Close editor"
              onClick={() => {
                setFullscreen(false);
                onClose();
              }}
            >
              <FiX aria-hidden />
            </button>
          )}
        </div>
      </div>
      <iframe
        title="Besprited artwork editor"
        ref={frame}
        onLoad={connect}
        src={
          typeof window !== "undefined" && window.innerWidth <= 640
            ? "/static/besprited/besprited.html?uiScale=compact"
            : "/static/besprited/besprited.html"
        }
        className={artworkStyles.inlineEditorIframe}
      />
      {saved && (
        <div className={artworkStyles.inlineEditorSaved}>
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
  title,
  nativeCard = false,
  nativeSource,
  iconOnly = false,
  openLabel = "Edit in Besprited",
  triggerRef,
  onOpenChange,
  onError,
}: {
  src: string;
  sha256?: string;
  card?: string;
  texture?: string;
  title?: string;
  nativeCard?: boolean;
  nativeSource?: string;
  iconOnly?: boolean;
  openLabel?: string;
  triggerRef?: React.Ref<HTMLButtonElement>;
  onOpenChange?: (open: boolean) => void;
  onError?: (message: string) => void;
}) {
  const [open, setOpen] = useState<{
    reference: ArtworkRef;
    initial: ArrayBuffer;
    converted: boolean;
  } | null>(null);
  const [message, setMessageState] = useState("");
  const [pending, setPending] = useState(false);
  const setMessage = (next: string) => {
    setMessageState(next);
    onError?.(next);
  };

  const closeEditor = useCallback(() => {
    setOpen(null);
    onOpenChange?.(false);
  }, [onOpenChange]);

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
        onOpenChange?.(true);
      }
    } catch (e) {
      setMessage(actionFailure(e, "Could not open artwork"));
    } finally {
      setPending(false);
    }
  }

  return open ? (
    <BespritedFrame {...open} title={title} onClose={closeEditor} />
  ) : (
    <>
      <button
        type="button"
        className={iconOnly ? undefined : studio.artAction}
        disabled={pending}
        ref={triggerRef}
        aria-label={openLabel}
        onClick={edit}
      >
        {iconOnly ? <FiEdit2 aria-hidden /> : pending ? "Opening…" : openLabel}
      </button>
      {!onError && message && (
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
    })().catch((e) => setError(actionFailure(e, "Could not open the artwork.")));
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

export interface BespritedStepFrame {
  slotId: string;
  documentKey: string;
  imageUrl?: string | null;
  beforeUrl?: string | null;
  diffUrl?: string | null;
  operation?: string;
}

function computeWidgetDocumentKey(input: {
  filePath?: string;
  cardKey?: string;
  name?: string;
  widgetSessionId?: string;
}): string {
  const base =
    (input.filePath && input.filePath.split("/").pop()) ||
    (input.cardKey && `${input.cardKey}.aseprite`) ||
    input.name ||
    input.widgetSessionId ||
    "sprite.aseprite";
  return base.trim().toLowerCase().replace(/\.(?:aseprite|ase)$/i, "");
}

export function synthesizeRehydratableWidgetDescriptor(params: {
  projectId?: string;
  cardKey?: string;
  filePath?: string;
}): SharedWidgetDescriptor | undefined {
  const cleanFilePath =
    params.filePath?.trim() ||
    (params.cardKey && params.cardKey !== "active"
      ? `/workspace/artifacts/${params.cardKey}.aseprite`
      : "");
  if (!cleanFilePath) return undefined;
  const seed = `${params.projectId ?? ""}:${params.cardKey ?? ""}:${cleanFilePath}`;
  const seeds = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35];
  for (let i = 0; i < seed.length; i++) {
    const ch = seed.charCodeAt(i);
    for (let lane = 0; lane < seeds.length; lane++) {
      seeds[lane] ^= ch + lane * 31;
      seeds[lane] = Math.imul(seeds[lane], 0x01000193) >>> 0;
    }
  }
  const hex32 = seeds.map((v) => (v >>> 0).toString(16).padStart(8, "0")).join("");
  const name = cleanFilePath.split("/").pop() || "sprite.aseprite";
  return {
    widgetSessionId: `bwg_${hex32}`,
    ...(params.projectId ? { projectId: params.projectId } : {}),
    filePath: cleanFilePath,
    ...(params.cardKey ? { cardKey: params.cardKey } : {}),
    name,
  };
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
  preview8xDataUrl?: string;
}

function buildWidgetGrantQueryUrl(
  widget: SharedWidgetDescriptor,
  fallbackProjectId: string,
  forceRehydrate = false
): string {
  const q = new URLSearchParams({ session: widget.widgetSessionId });
  const pid = widget.projectId || fallbackProjectId;
  if (pid) q.set("projectId", pid);
  if (widget.filePath) q.set("filePath", widget.filePath);
  if (widget.cardKey) q.set("cardKey", widget.cardKey);
  if (widget.name) q.set("name", widget.name);
  if (widget.readOnly) q.set("readOnly", "1");
  if (forceRehydrate) q.set("rehydrate", "1");
  return `/api/authoring/besprited-widget?${q.toString()}`;
}

interface RegisteredSlot {
  slotId: string;
  order: number;
  widget: SharedWidgetDescriptor;
  artifactTitle: string;
  hostEl: HTMLElement | null;
  stepFrame?: BespritedStepFrame;
}

interface BespritedWorkspaceContextValue {
  projectId: string;
  registerSlot: (entry: {
    slotId: string;
    widget: SharedWidgetDescriptor;
    artifactTitle: string;
    hostEl: HTMLElement | null;
    stepFrame?: BespritedStepFrame;
  }) => void;
  unregisterSlot: (slotId: string) => void;
  activeSlotId: string | null;
  previews: ReadonlyMap<string,string>;
  latestSlots: ReadonlyMap<string,string>;
  failedSlot?: string;
  unavailable: boolean;
  lastWidget?: SharedWidgetDescriptor;
  portalHeight: number;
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
  const apolloClient = useAuthoringApolloClient();
  const apolloClientRef = useRef(apolloClient);
  apolloClientRef.current = apolloClient;
  const [slots, setSlots] = useState<RegisteredSlot[]>([]);
  const slotCounterRef = useRef(0);
  const slotOrderMapRef = useRef<Map<string, number>>(new Map());
  const [pinnedSlotId, setPinnedSlotId] = useState<string | null>(null);
  const [chrome, setChromeState] = useState<WorkspaceChrome>("minimal");
  const [activeGrant, setActiveGrant] = useState<ResolvedSharedGrant | null>(null);
  const activeGrantDocRef = useRef<string | null>(null);
  activeGrantDocRef.current = activeGrant?.document ?? null;
  const lastAutoActivatedDocRef = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const connectedIframeRef = useRef<HTMLIFrameElement | null>(null);
  const overlayHostRef = useRef<HTMLDivElement | null>(null);
  const [iframeReady, setIframeReady] = useState(false);
  const [workspaceConnected, setWorkspaceConnected] = useState(false);
  const [connectionFailed, setConnectionFailed] = useState(false);
  const [failedSlot, setFailedSlot] = useState<string>();
  // Keep the replay frames and their mounted hosts. Only the latest edit of each
  // workspace file gets a tile, even when revisions span many assistant messages.
  const latestSlots = useMemo(() => {
    const latest = new Map<string,string>();
    for (const slot of slots) latest.set(slot.widget.filePath || computeWidgetDocumentKey(slot.widget), slot.slotId);
    return latest;
  }, [slots]);
  const [previews,setPreviews] = useState(new Map<string,string>());
  const [preview8xUrl, setPreview8xUrl] = useState<string | null>(null);
  const [portalViewportEl, setPortalViewportEl] = useState<HTMLElement | null>(null);
  const [viewportResolved, setViewportResolved] = useState(false);
  const [portalHeight] = useState(340);
  const [portalFullscreen, setPortalFullscreen] = useState(false);
  const lastOverlayLayoutRef = useRef<{
    top: number;
    left: number;
    width: number;
    height: number;
  } | null>(null);
  const workspaceHandleRef = useRef<
    Awaited<ReturnType<typeof connectSharedWorkspaceIframe>> | null
  >(null);
  const nativeReplayHandleRef = useRef<ReplayHandle | null>(null);
  const [nativeReplayState, setNativeReplayState] = useState<ReplayState | null>(null);
  const [nativeReplaySupported, setNativeReplaySupported] = useState(false);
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
    async (
      widget: SharedWidgetDescriptor,
      forceRehydrate = false
    ): Promise<ResolvedSharedGrant | null> => {
      if (!forceRehydrate) {
        const cached = grantsBySessionRef.current.get(widget.widgetSessionId);
        if (cached) return cached;
      }
      try {
        const res = await fetch(
          buildWidgetGrantQueryUrl(widget, projectId, forceRehydrate),
          { cache: "no-store" }
        );
        const json = await res.json();
        if (!res.ok || !json?.session) return null;
        const grant = {
          ...(json.session as ResolvedSharedGrant),
          ...(typeof json.preview8xDataUrl === "string"
            ? { preview8xDataUrl: json.preview8xDataUrl }
            : {}),
        };
        if (grant.preview8xDataUrl) {
          setPreview8xUrl(grant.preview8xDataUrl);
          setPreviews(previous => new Map(previous).set(computeWidgetDocumentKey(widget), grant.preview8xDataUrl!));
        }
        grantsBySessionRef.current.set(widget.widgetSessionId, grant);
        grantsByDocRef.current.set(grant.document, grant);
        return grant;
      } catch {
        return null;
      }
    },
    [projectId]
  );

  const notifySavedEditToConversation = useCallback(
    async (grant: ResolvedSharedGrant, revision?: number) => {
      if (handlingSaveRef.current) return;
      handlingSaveRef.current = true;
      try {
        const res = await apolloClientRef.current
          .mutate({
            mutation: SaveAuthoringBespritedWidgetDocument,
            variables: {
              session: grant.widgetSessionId,
              action: "user_save",
              revision: revision ?? null,
            },
          })
          .catch(() => null);
        const rawJson = res?.data?.saveAuthoringBespritedWidget?.resultJson;
        const json = rawJson
          ? (JSON.parse(rawJson) as { artifactTitle?: string; filePath?: string })
          : {};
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
          const targetThreadId = threadIdRef.current;
          const steered = await apolloClientRef.current
            .mutate({
              mutation: EnqueueAuthoringFollowUpDocument,
              variables: {
                input: {
                  threadId: targetThreadId,
                  id: crypto.randomUUID(),
                  mode: "steer",
                  messageId: streamId,
                  text: messageText,
                },
              },
              update(cache, { data }) {
                if (!data?.enqueueAuthoringFollowUp) return;
                cache.writeQuery({
                  query: AuthoringFollowUpsDocument,
                  variables: { threadId: targetThreadId },
                  data: { authoringFollowUps: data.enqueueAuthoringFollowUp },
                });
              },
            })
            .then(() => true)
            .catch(() => false);
          if (steered) return;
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

      // Defensive guard: if the underlying <iframe> DOM node ever changed, drop stale handle before reconnecting
      if (
        workspaceHandleRef.current &&
        connectedIframeRef.current &&
        connectedIframeRef.current !== iframeRef.current
      ) {
        workspaceHandleRef.current.close();
        workspaceHandleRef.current = null;
        connectedIframeRef.current = null;
        openedDocsRef.current.clear();
        setWorkspaceConnected(false);
      }

      // Fast path: if this exact live document is already open in our persistent iframe, avoid redundant grant fetches!
      const knownGrant =
        grantsBySessionRef.current.get(widget.widgetSessionId) ??
        (widget.document ? grantsByDocRef.current.get(widget.document) : undefined);
      if (
        knownGrant &&
        workspaceHandleRef.current &&
        connectedIframeRef.current === iframeRef.current &&
        openedDocsRef.current.has(knownGrant.document)
      ) {
        if (activateTab) {
          if (activeGrantDocRef.current !== knownGrant.document) {
            await workspaceHandleRef.current
              .activateDocumentTab(knownGrant.document)
              .catch(() => undefined);
          }
          setActiveGrant(knownGrant);
        }
        return knownGrant;
      }

      let grant = await resolveGrant(widget, false) ?? (activateTab ? await resolveGrant(widget, true) : null);
      if (!grant) {
        setConnectionFailed(true);
        return null;
      }
      const proto = window.location.protocol === "https:" ? "wss://" : "ws://";
      const makeEndpoint = (g: ResolvedSharedGrant) => ({
        url: `${proto}${window.location.host}${g.wsPath}`,
        document: g.document,
        token: g.token,
      });

      if (!workspaceHandleRef.current && connectingFirstRef.current) {
        await connectingFirstRef.current.catch(() => undefined);
      }

      if (!workspaceHandleRef.current && iframeRef.current) {
        const targetIframe = iframeRef.current;
        const tryConnect = async (g: ResolvedSharedGrant) =>
          connectSharedWorkspaceIframe(targetIframe, makeEndpoint(g), {
            name: g.name,
            chrome: "minimal",
            onActiveDocumentChange(tab: WorkspaceTab) {
              const matched = grantsByDocRef.current.get(tab.document);
              if (matched) {
                setActiveGrant(matched);
                if (matched.preview8xDataUrl) setPreview8xUrl(matched.preview8xDataUrl);
              }
            },
            onReplayStateChange(state: ReplayState) {
              if (state.state === "live") {
                nativeReplayHandleRef.current = null;
                setNativeReplayState(null);
              } else {
                setNativeReplayState(state);
              }
            },
            onDocumentSaved(evt: WorkspaceSave) {
              if (evt.trigger === "editor") {
                const matched = grantsByDocRef.current.get(evt.document) ?? g;
                void workspaceHandleRef.current?.setChrome("minimal").catch(() => undefined);
                setChromeState("minimal");
                setPinnedSlotId(null);
                void notifySavedEditToConversation(matched, evt.revision);
              }
            },
          });

        const initPromise = (async () => {
          let activeG = grant!;
          let handle;
          try {
            handle = await tryConnect(activeG);
          } catch {
            // Stale pod port after idle sandbox scale-down: rehydrate fresh sandbox session once!
            const fresh = await resolveGrant(widget, true);
            if (!fresh) {
              setConnectionFailed(true);
              return;
            }
            activeG = fresh;
            grant = fresh;
            handle = await tryConnect(activeG);
          }
          workspaceHandleRef.current = handle;
          setNativeReplaySupported(typeof handle?.startReplay === "function");
          connectedIframeRef.current = targetIframe;
          openedDocsRef.current.add(activeG.document);
          setActiveGrant(activeG);
          setConnectionFailed(false);
          setWorkspaceConnected(true);
        })();

        connectingFirstRef.current = initPromise;
        try {
          await initPromise;
        } catch {
          setConnectionFailed(true);
        } finally {
          connectingFirstRef.current = null;
        }
        return grant;
      }

      const handle = workspaceHandleRef.current;
      if (!handle) return grant;
      if (!openedDocsRef.current.has(grant.document)) {
        try {
          await handle.openDocumentTab(makeEndpoint(grant), {name: grant.name, activate: activateTab});
        } catch {
          const fresh = await resolveGrant(widget, true);
          if (!fresh) return null;
          grant = fresh;
          try { await handle.openDocumentTab(makeEndpoint(fresh), {name: fresh.name, activate: activateTab}); }
          catch { return null; }
        }
        openedDocsRef.current.add(grant.document);
        setWorkspaceConnected(true);
      } else if (activateTab) {
        await handle.activateDocumentTab(grant.document).catch(() => undefined);
      }
      if (activateTab && grant) {
        setActiveGrant(grant);
        if (grant.preview8xDataUrl) setPreview8xUrl(grant.preview8xDataUrl);
      }
      return grant;
    },
    [notifySavedEditToConversation, resolveGrant]
  );

  // Sync only the latest slot per unique document so historical expired sessions for the same sprite don't churn tabs!
  // Only auto-activate the latest tab when a genuinely NEW document arrives—never override a tab the user clicked!
  useEffect(() => {
    if (!iframeReady || !slots.length) return;
    let cancelled = false;
    const latestByDoc = new Map<string, RegisteredSlot>();
    for (const s of slots) {
      latestByDoc.set(computeWidgetDocumentKey(s.widget), s);
    }
    const uniqueSlots = [...latestByDoc.values()];
    const latestDocKey = computeWidgetDocumentKey(uniqueSlots[uniqueSlots.length - 1].widget);
    const shouldAutoActivateLatest =
      chrome === "minimal" && latestDocKey !== lastAutoActivatedDocRef.current;
    if (shouldAutoActivateLatest) {
      lastAutoActivatedDocRef.current = latestDocKey;
    }
    (async () => {
      for (let i = 0; i < uniqueSlots.length; i++) {
        if (cancelled) return;
        const isLatest = i === uniqueSlots.length - 1;
        await ensureDocumentConnected(uniqueSlots[i].widget, isLatest && shouldAutoActivateLatest);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [slots, iframeReady, ensureDocumentConnected, chrome]);

  // Discover the stable scroll viewport ONCE before first iframe mount so the Besprited <iframe> is NEVER unmounted or reloaded!
  useLayoutEffect(() => {
    const slotEl = activeSlot?.hostEl;
    if (!slotEl) return;
    const vp = slotEl.closest<HTMLElement>("[data-workshop-viewport]");
    if (vp && vp !== portalViewportEl) {
      setPortalViewportEl(vp);
    }
    if (!viewportResolved) {
      setViewportResolved(true);
    }
  }, [activeSlot?.hostEl, portalViewportEl, viewportResolved]);

  // Keep the single persistent overlay aligned pixel-for-pixel over activeSlot.hostEl via direct GPU transform (zero React re-renders during scroll or streaming).
  useLayoutEffect(() => {
    const slotEl = activeSlot?.hostEl;
    const vp = portalViewportEl;
    if (!slotEl || !vp) return;

    let rafId = 0;
    const syncPositionAndHeight = () => {
      rafId = 0;
      if (!slotEl.isConnected || !vp.isConnected) return;
      const overlayEl = overlayHostRef.current;
      if (!overlayEl || portalFullscreen) return;

      const slotRect = slotEl.getBoundingClientRect();
      const vpRect = vp.getBoundingClientRect();
      const top = Math.round(slotRect.top - vpRect.top + vp.scrollTop);
      const left = Math.round(slotRect.left - vpRect.left + vp.scrollLeft);
      const width = Math.round(slotRect.width);
      const measured = Math.ceil(overlayEl.getBoundingClientRect().height);

      const prev = lastOverlayLayoutRef.current;
      if (!prev || prev.top !== top || prev.left !== left) {
        overlayEl.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      }
      if (!prev || prev.width !== width) {
        overlayEl.style.width = `${width}px`;
      }
      const nextHeight = measured > 40 ? measured : prev?.height ?? portalHeight;
      if (measured > 40 && (!prev || Math.abs(prev.height - measured) >= 2)) {
        slotEl.style.minHeight = `${measured}px`;
      }
      lastOverlayLayoutRef.current = { top, left, width, height: nextHeight };
    };
    const scheduleSync = () => {
      if (!rafId) rafId = requestAnimationFrame(syncPositionAndHeight);
    };

    lastOverlayLayoutRef.current = null;
    syncPositionAndHeight();

    let resizeObserver: ResizeObserver | undefined;
    if (typeof ResizeObserver === "function") {
      resizeObserver = new ResizeObserver(scheduleSync);
      resizeObserver.observe(slotEl);
      resizeObserver.observe(vp);
      if (overlayHostRef.current) resizeObserver.observe(overlayHostRef.current);
    }
    let mutationObserver: MutationObserver | undefined;
    if (typeof MutationObserver === "function") {
      mutationObserver = new MutationObserver(scheduleSync);
      // Watch only direct message additions/removals on the viewport (never subtree/characterData).
      mutationObserver.observe(vp, { childList: true, subtree: false });
    }
    const onImageLoad = (event: Event) => {
      if ((event.target as HTMLElement | null)?.tagName === "IMG") scheduleSync();
    };
    vp.addEventListener("load", onImageLoad, true);
    vp.addEventListener("contentvisibilityautostatechange", scheduleSync, true);
    window.addEventListener("resize", scheduleSync, { passive: true });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      vp.removeEventListener("load", onImageLoad, true);
      vp.removeEventListener("contentvisibilityautostatechange", scheduleSync, true);
      window.removeEventListener("resize", scheduleSync);
    };
  }, [activeSlot?.hostEl, portalViewportEl, portalFullscreen, chrome, workspaceConnected, portalHeight]);

  useEffect(
    () => () => {
      void nativeReplayHandleRef.current?.stop().catch(() => undefined);
      nativeReplayHandleRef.current = null;
      workspaceHandleRef.current?.close();
      workspaceHandleRef.current = null;
      connectedIframeRef.current = null;
    },
    []
  );

  const stopNativeReplay = useCallback(async () => {
    const replay = nativeReplayHandleRef.current;
    nativeReplayHandleRef.current = null;
    setNativeReplayState(null);
    if (replay) {
      await replay.stop().catch(() => undefined);
    }
  }, []);

  const startNativeReplay = useCallback(async (): Promise<boolean> => {
    const handle = workspaceHandleRef.current;
    if (!handle || typeof handle.startReplay !== "function" || !activeGrant?.document) {
      return false;
    }
    try {
      if (nativeReplayHandleRef.current) {
        await stopNativeReplay();
        return true;
      }
      const replay = await handle.startReplay({
        document: activeGrant.document,
        fromRevision: 0,
        toRevision: "head",
        speed: 1,
        autoplay: true,
      });
      nativeReplayHandleRef.current = replay;
      return true;
    } catch {
      nativeReplayHandleRef.current = null;
      setNativeReplayState(null);
      return false;
    }
  }, [activeGrant?.document, stopNativeReplay]);

  const stepNativeReplay = useCallback(async (delta: number) => {
    await nativeReplayHandleRef.current?.step(delta).catch(() => undefined);
  }, []);

  const togglePauseNativeReplay = useCallback(async () => {
    const replay = nativeReplayHandleRef.current;
    if (!replay) return;
    if (nativeReplayState?.state === "playing") {
      await replay.pause().catch(() => undefined);
    } else if (
      nativeReplayState &&
      nativeReplayState.revision >= nativeReplayState.endRevision
    ) {
      await replay.seek(nativeReplayState.startRevision).catch(() => undefined);
      await replay.play().catch(() => undefined);
    } else {
      await replay.play().catch(() => undefined);
    }
  }, [nativeReplayState]);

  const registerSlot = useCallback(
    (entry: {
      slotId: string;
      widget: SharedWidgetDescriptor;
      artifactTitle: string;
      hostEl: HTMLElement | null;
      stepFrame?: BespritedStepFrame;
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
            existing.artifactTitle === entry.artifactTitle &&
            existing.stepFrame?.imageUrl === entry.stepFrame?.imageUrl &&
            existing.stepFrame?.diffUrl === entry.stepFrame?.diffUrl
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
        await stopNativeReplay();
        setConnectionFailed(false);
        if (preferredSlotId) {
          setPinnedSlotId(preferredSlotId);
        }
        setFailedSlot(undefined);
        const grant = await ensureDocumentConnected(widget, true);
        if (!grant || !workspaceHandleRef.current) throw new Error("Document unavailable");
        setActiveGrant(grant);
        await workspaceHandleRef.current.setChrome("full");
        setChromeState("full");
      } catch {
        setFailedSlot(preferredSlotId);
      } finally {
        setBusy(false);
      }
    },
    [ensureDocumentConnected, stopNativeReplay]
  );

  const saveEdit = useCallback(
    async (widget?: SharedWidgetDescriptor) => {
      setBusy(true);
      try {
        await stopNativeReplay();
        const savedEvt = await workspaceHandleRef.current
          ?.saveActiveDocument()
          .catch(() => undefined);
        await workspaceHandleRef.current?.setChrome("minimal").catch(() => undefined);
        setChromeState("minimal");
        setPinnedSlotId(null);
        const targetGrant =
          (savedEvt?.document && grantsByDocRef.current.get(savedEvt.document)) ||
          (widget && (await resolveGrant(widget, false))) ||
          activeGrant;
        if (targetGrant) {
          await notifySavedEditToConversation(targetGrant, savedEvt?.revision);
        }
      } finally {
        setBusy(false);
      }
    },
    [activeGrant, notifySavedEditToConversation, resolveGrant, stopNativeReplay]
  );

  const cancelEdit = useCallback(async () => {
    setBusy(true);
    try {
      await stopNativeReplay();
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
  }, [stopNativeReplay]);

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
      previews,
      latestSlots,
      failedSlot,
      unavailable: (connectionFailed && !workspaceConnected) || activeSlotId === failedSlot,
      lastWidget: activeSlot?.widget,
      portalHeight,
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
      previews, connectionFailed, workspaceConnected, activeSlot, latestSlots, failedSlot,
      portalHeight,
      chrome,
      activeGrant,
      isEditingSession,
      beginEdit,
      saveEdit,
      cancelEdit,
      busy,
    ]
  );

  const activeSlotReplayFrames = useMemo<string[]>(() => {
    if (!activeSlot) return [];
    const activeDocKey = computeWidgetDocumentKey(activeSlot.widget);
    const matching = slots.filter(
      (s) =>
        (s.stepFrame?.documentKey || computeWidgetDocumentKey(s.widget)) === activeDocKey
    );
    const urls: string[] = [];
    const pushUnique = (u?: string | null) => {
      if (!u) return;
      if (urls[urls.length - 1] !== u) {
        urls.push(u);
      }
    };
    for (const s of matching) {
      if (urls.length === 0 && s.stepFrame?.beforeUrl) {
        pushUnique(s.stepFrame.beforeUrl);
      }
      pushUnique(s.stepFrame?.imageUrl);
    }
    return urls;
  }, [activeSlot, slots]);

  const latestSlotInlinePreviewUrl = useMemo<string | null>(() => {
    if (activeSlot?.stepFrame?.imageUrl) return activeSlot.stepFrame.imageUrl;
    if (activeSlotReplayFrames.length > 0) {
      return activeSlotReplayFrames[activeSlotReplayFrames.length - 1];
    }
    return null;
  }, [activeSlot, activeSlotReplayFrames]);

  // Keep the persistent Besprited <iframe> mounted across transient slot unmounts/re-groupings
  // (e.g. assistant-ui MessagePrimitive.GroupedParts re-partitioning during streaming) so it NEVER reloads!
  const lastActiveSlotRef = useRef<RegisteredSlot | null>(null);
  if (activeSlot) {
    lastActiveSlotRef.current = activeSlot;
  }
  const displaySlot = activeSlot ?? lastActiveSlotRef.current;
  const hiddenWhileNoSlot = !activeSlot;

  const workspaceNode = displaySlot ? (
    <WorkspacePortalContent
      iframeRef={iframeRef}
      chrome={chrome}
      workspaceConnected={workspaceConnected}
      connectionFailed={connectionFailed}
      preview8xUrl={latestSlotInlinePreviewUrl ?? preview8xUrl}
      replayFrames={activeSlotReplayFrames}
      nativeReplaySupported={nativeReplaySupported}
      nativeReplayState={nativeReplayState}
      onStartNativeReplay={startNativeReplay}
      onStopNativeReplay={stopNativeReplay}
      onStepNativeReplay={stepNativeReplay}
      onTogglePauseNativeReplay={togglePauseNativeReplay}
      activeGrant={activeGrant}
      activeWidget={displaySlot.widget}
      artifactTitle={displaySlot.artifactTitle}
      projectId={projectId}
      busy={busy}
      fullscreen={portalFullscreen}
      onFullscreenChange={setPortalFullscreen}
      onIframeLoad={() => setIframeReady(true)}
      onEdit={() => void beginEdit(displaySlot.widget, displaySlot.slotId)}
      onSave={() => void saveEdit(displaySlot.widget)}
      onCancel={() => void cancelEdit()}
    />
  ) : null;

  return (
    <BespritedWorkspaceContext.Provider value={value}>
      {children}
      {workspaceNode &&
        viewportResolved &&
        (portalViewportEl ? (
          createPortal(
            <div
              ref={overlayHostRef}
              className={artworkStyles.workspaceOverlayHost}
              data-testid="besprited-workspace-overlay"
              data-active-slot={activeSlot?.slotId ?? ""}
              data-fullscreen={portalFullscreen ? "true" : "false"}
              style={hiddenWhileNoSlot ? { display: "none" } : undefined}
            >
              {workspaceNode}
            </div>,
            portalViewportEl
          )
        ) : (
          <div
            ref={overlayHostRef}
            data-testid="besprited-workspace-overlay"
            data-active-slot={activeSlot?.slotId ?? ""}
            data-fullscreen={portalFullscreen ? "true" : "false"}
            style={hiddenWhileNoSlot ? { display: "none" } : undefined}
          >
            {workspaceNode}
          </div>
        ))}
    </BespritedWorkspaceContext.Provider>
  );
}

function WorkspacePortalContent({
  iframeRef,
  chrome,
  workspaceConnected,
  connectionFailed,
  preview8xUrl,
  replayFrames,
  nativeReplaySupported,
  nativeReplayState,
  onStartNativeReplay,
  onStopNativeReplay,
  onStepNativeReplay,
  onTogglePauseNativeReplay,
  activeGrant,
  activeWidget,
  artifactTitle,
  projectId,
  busy,
  fullscreen,
  onFullscreenChange,
  onIframeLoad,
  onEdit,
  onSave,
  onCancel,
}: {
  iframeRef: React.RefObject<HTMLIFrameElement | null>;
  chrome: WorkspaceChrome;
  workspaceConnected: boolean;
  connectionFailed: boolean;
  preview8xUrl: string | null;
  replayFrames: string[];
  nativeReplaySupported: boolean;
  nativeReplayState: ReplayState | null;
  onStartNativeReplay: () => Promise<boolean>;
  onStopNativeReplay: () => Promise<void>;
  onStepNativeReplay: (delta: number) => Promise<void>;
  onTogglePauseNativeReplay: () => Promise<void>;
  activeGrant: ResolvedSharedGrant | null;
  activeWidget: SharedWidgetDescriptor;
  artifactTitle: string;
  projectId: string;
  busy: boolean;
  fullscreen: boolean;
  onFullscreenChange: (next: boolean) => void;
  onIframeLoad: () => void;
  onEdit: () => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const apolloClient = useAuthoringApolloClient();
  const apolloClientRef = useRef(apolloClient);
  apolloClientRef.current = apolloClient;
  const [showHistory, setShowHistory] = useState(false);
  const [selectedHistoryVersion, setSelectedHistoryVersion] =
    useState<ArtifactVersionRecord | null>(null);
  const [replayIndex, setReplayIndex] = useState<number | null>(null);
  const [historyReplayFrames, setHistoryReplayFrames] = useState<string[]>([]);
  const editing = chrome === "full";
  const effectiveFilePath = activeGrant?.filePath ?? activeWidget.filePath;
  const effectiveCardKey = activeGrant?.cardKey ?? activeWidget.cardKey;
  const readOnly = activeGrant?.readOnly ?? activeWidget.readOnly ?? false;

  // Supplement inline turn frames with saved artifact-history checkpoints when inline frames < 2
  useEffect(() => {
    if (replayFrames.length >= 2 || !projectId || (!effectiveCardKey && !effectiveFilePath)) {
      setHistoryReplayFrames((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await apolloClientRef.current.query({
          query: AuthoringArtifactHistoryDocument,
          variables: {
            projectId,
            kind: "Artwork",
            cardKey: effectiveCardKey ?? null,
            filePath: effectiveFilePath ?? null,
          },
          fetchPolicy: "network-only",
        });
        const versions = res.data?.authoringArtifactHistory;
        if (cancelled || !Array.isArray(versions)) return;
        const chronological = [...versions]
          .reverse()
          .map((v) => v.thumbnailUrl)
          .filter((u): u is string => typeof u === "string" && u.length > 0);
        const deduped: string[] = [];
        for (const u of chronological) {
          if (deduped[deduped.length - 1] !== u) deduped.push(u);
        }
        setHistoryReplayFrames(deduped);
      } catch {
        // Ignore transient history fetch errors
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [replayFrames.length, projectId, effectiveCardKey, effectiveFilePath]);

  const effectiveReplayFrames =
    replayFrames.length >= 2 ? replayFrames : historyReplayFrames;
  const nativeReplaying = Boolean(nativeReplayState && nativeReplayState.state !== "live");
  const overlayReplaying =
    !nativeReplaying &&
    replayIndex !== null &&
    effectiveReplayFrames.length >= 2 &&
    replayIndex < effectiveReplayFrames.length;
  const replaying = nativeReplaying || overlayReplaying;
  const canReplay =
    (workspaceConnected && nativeReplaySupported && Boolean(activeGrant?.document)) ||
    effectiveReplayFrames.length >= 2;

  useEffect(() => {
    setReplayIndex(null);
    setSelectedHistoryVersion(null);
  }, [effectiveFilePath, effectiveCardKey]);

  useEffect(() => {
    if (replayIndex === null || effectiveReplayFrames.length < 2) return;
    const isLast = replayIndex >= effectiveReplayFrames.length - 1;
    const timer = window.setTimeout(
      () => {
        setReplayIndex((cur) => {
          if (cur === null) return null;
          return cur + 1 < effectiveReplayFrames.length ? cur + 1 : null;
        });
      },
      isLast ? 850 : 650
    );
    return () => window.clearTimeout(timer);
  }, [replayIndex, effectiveReplayFrames.length]);

  useEffect(() => {
    if (!fullscreen && !selectedHistoryVersion) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (selectedHistoryVersion) {
          setSelectedHistoryVersion(null);
        } else if (fullscreen) {
          onFullscreenChange(false);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullscreen, onFullscreenChange, selectedHistoryVersion]);

  // Never dump an empty standalone full-UI Besprited shell if historical rehydration found no sprite at all
  if (connectionFailed && !workspaceConnected && !preview8xUrl) {
    return null;
  }

  return (
    <figure
      className={`${artworkStyles.figure} ${artworkStyles.workspaceFigure}`}
      data-testid="besprited-shared-widget"
      data-chrome={chrome}
      data-connected={workspaceConnected ? "true" : "false"}
      data-fullscreen={fullscreen ? "true" : "false"}
      data-replaying={replaying ? "true" : "false"}
      data-replay-mode={nativeReplaying ? "native" : overlayReplaying ? "overlay" : "idle"}
    >
      <p className={artworkStyles.artifactName}>{artifactTitle}</p>
      <div
        className={artworkStyles.workspaceBody}
        data-chrome={chrome}
        data-history-open={showHistory && !editing ? "true" : "false"}
      >
        <div className={artworkStyles.workspaceShell} data-chrome={chrome}>
          {!workspaceConnected && (
            <div className={artworkStyles.workspaceStandby} data-testid="besprited-workspace-standby">
              {preview8xUrl && <img src={preview8xUrl} alt={artifactTitle} loading="lazy" decoding="async" />}
            </div>
          )}
          <iframe
            ref={iframeRef}
            title={`Besprited ${artifactTitle}`}
            src="/static/besprited/besprited.html?chrome=minimal&uiScale=compact"
            data-chrome={chrome}
            data-connected={workspaceConnected ? "true" : "false"}
            className={artworkStyles.workspaceIframe}
            onLoad={onIframeLoad}
          />
          {nativeReplaying && nativeReplayState && (
            <div
              className={artworkStyles.nativeReplayControls}
              data-testid="besprited-native-replay-bar"
            >
              <button
                type="button"
                aria-label="Previous edit"
                disabled={nativeReplayState.revision <= nativeReplayState.startRevision}
                onClick={() => void onStepNativeReplay(-1)}
              >
                ‹
              </button>
              <button
                type="button"
                aria-label={nativeReplayState.state === "playing" ? "Pause replay" : "Play replay"}
                onClick={() => void onTogglePauseNativeReplay()}
              >
                {nativeReplayState.state === "playing" ? "⏸" : "▶"}
              </button>
              <button
                type="button"
                aria-label="Next edit"
                disabled={nativeReplayState.revision >= nativeReplayState.endRevision}
                onClick={() => void onStepNativeReplay(1)}
              >
                ›
              </button>
              <span data-testid="besprited-replay-step">
                {nativeReplayState.revision} / {nativeReplayState.endRevision}
              </span>
              <button
                type="button"
                className={artworkStyles.historyLiveBtn}
                onClick={() => void onStopNativeReplay()}
              >
                Live
              </button>
            </div>
          )}
          {overlayReplaying && (
            <div
              className={artworkStyles.workspaceReplayOverlay}
              data-testid="besprited-replay-overlay"
              onClick={() => setReplayIndex(null)}
            >
              <img
                src={effectiveReplayFrames[replayIndex!]}
                alt={`${artifactTitle} (${replayIndex! + 1} / ${effectiveReplayFrames.length})`}
              />
              <span
                className={artworkStyles.replayStepBadge}
                data-testid="besprited-replay-step"
              >
                {replayIndex! + 1} / {effectiveReplayFrames.length}
              </span>
            </div>
          )}
          {!replaying && !editing && selectedHistoryVersion?.thumbnailUrl && (
            <div
              className={artworkStyles.workspaceReplayOverlay}
              data-testid="besprited-history-preview-overlay"
              onClick={() => setSelectedHistoryVersion(null)}
            >
              <img
                src={selectedHistoryVersion.thumbnailUrl}
                alt={`${artifactTitle} — ${selectedHistoryVersion.summary}`}
              />
              <span className={artworkStyles.replayStepBadge}>
                {selectedHistoryVersion.summary}
              </span>
            </div>
          )}
        </div>
        {showHistory && !editing && projectId && (
          <ArtifactHistoryList
            projectId={projectId}
            kind="Artwork"
            cardKey={effectiveCardKey}
            filePath={effectiveFilePath}
            layout="sideBuffer"
            selectedVersionId={selectedHistoryVersion?.id ?? null}
            onSelectVersion={(v) => {
              setReplayIndex(null);
              setSelectedHistoryVersion(v);
            }}
            onReverted={() => setSelectedHistoryVersion(null)}
          />
        )}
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
                disabled={busy || !workspaceConnected}
                onClick={() => {
                  setReplayIndex(null);
                  setSelectedHistoryVersion(null);
                  onEdit();
                }}
              >
                <FiEdit2 aria-hidden />
              </button>
            )}
            {canReplay && (
              <button
                type="button"
                aria-label={replaying ? "Stop replay" : "Replay edits"}
                aria-pressed={replaying}
                data-testid="besprited-replay-btn"
                onClick={() => {
                  setSelectedHistoryVersion(null);
                  if (nativeReplaying) {
                    void onStopNativeReplay();
                    return;
                  }
                  if (overlayReplaying) {
                    setReplayIndex(null);
                    return;
                  }
                  if (workspaceConnected && nativeReplaySupported) {
                    void onStartNativeReplay().then((started) => {
                      if (!started && effectiveReplayFrames.length >= 2) {
                        setReplayIndex(0);
                      }
                    });
                    return;
                  }
                  if (effectiveReplayFrames.length >= 2) {
                    setReplayIndex(0);
                  }
                }}
              >
                {replaying ? <FiPause aria-hidden /> : <FiPlay aria-hidden />}
              </button>
            )}
            <button
              type="button"
              aria-label={fullscreen ? "Exit full screen" : "Full screen"}
              aria-pressed={fullscreen}
              data-testid="besprited-fullscreen-btn"
              onClick={() => onFullscreenChange(!fullscreen)}
            >
              {fullscreen ? <FiMinimize2 aria-hidden /> : <FiMaximize2 aria-hidden />}
            </button>
            {projectId && (
              <button
                type="button"
                aria-label={showHistory ? "Hide history" : "History"}
                aria-expanded={showHistory}
                data-testid="besprited-history-btn"
                onClick={() => {
                  setShowHistory((v) => {
                    if (v) setSelectedHistoryVersion(null);
                    return !v;
                  });
                }}
              >
                <FiRotateCcw aria-hidden />
              </button>
            )}
          </>
        )}
      </div>
    </figure>
  );
}

// Keep a small lossless raster while a single persistent iframe moves between
// replies. Saving an editor document always uses the original layered file.
function ArtworkThumbnail({src,title,widget}: {src?:string|null;title:string;widget?:SharedWidgetDescriptor}) {
  const [small,setSmall] = useState<{source:string;png:string}>();
  if (!src) return widget ? <ArtworkFallback {...widget}>
    {url=>url && <ArtworkThumbnail src={url} title={title}/>}
  </ArtworkFallback> : null;
  return <img alt={title} loading="lazy" width={64} height={64}
    style={{imageRendering:"pixelated",objectFit:"contain"}}
    src={small?.source === src ? small.png : src}
    onLoad={({currentTarget:image})=>{
      if (small?.source === src || !image.naturalWidth || !image.naturalHeight) return;
      const divisor = Math.max(1, Math.ceil(Math.max(image.naturalWidth,image.naturalHeight)/128));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth/divisor));
      canvas.height = Math.max(1, Math.round(image.naturalHeight/divisor));
      const context = canvas.getContext("2d");
      if (!context) return;
      context.imageSmoothingEnabled = false;
      context.drawImage(image,0,0,canvas.width,canvas.height);
      setSmall({source:src,png:canvas.toDataURL("image/png")});
    }}/>;
}

export function ReopenArtwork({slotId,cardKey,filePath,src,asset}: {
  slotId:string;cardKey?:string;filePath?:string;src?:string|null;asset?:string;
}) {
  const ctx = useBespritedWorkspace();
  const [open,setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const document = useMemo(
    () => synthesizeRehydratableWidgetDescriptor({projectId: ctx?.projectId, cardKey, filePath}),
    [ctx?.projectId, cardKey, filePath]
  );
  // A historical operation on "active" has no stable file identity. Never let
  // it replace a named file's own tile as the active document changes.
  const widget = document ?? (asset ? undefined : ctx?.lastWidget);
  const title = humanizeArtifactTitle(cardKey && cardKey !== "active" ? cardKey : widget?.name || "Artwork");
  const image = src || (widget && ctx?.previews.get(computeWidgetDocumentKey(widget))) ||
    (asset && "/api/authoring/uploads?hash=" + asset);
  if (document && ctx && (filePath || !asset)) return <BespritedArtifactCard slotId={slotId}
    artifactTitle={title} widget={document} captureSrc={image}/>;
  if (open && widget) return <BespritedArtifactCard slotId={slotId} artifactTitle={title}
    widget={widget} captureSrc={image}/>;
  return <div style={{display:"flex",alignItems:"center",gap:8}}>
    <button type="button" className={artworkStyles.imageToggle} aria-label={`Open ${title} in Besprited`}
      onClick={()=>trigger.current ? trigger.current.click() : setOpen(true)}>
      <ArtworkThumbnail widget={widget} src={image} title={title}/>
    </button><span>{title}</span>
    {asset && image ? <BespritedArtwork triggerRef={trigger} src={image} sha256={asset} card={cardKey} openLabel="Open"/> :
      widget ? <button type="button" className={studio.artAction} onClick={()=>setOpen(true)}>Open</button> :
      <span>Choose the artwork in Artifacts to open it.</span>}
  </div>;
}

export function BespritedWorkspaceSlot({
  slotId,
  widget,
  artifactTitle,
  stepFrame,
  multipleFrontends = false,
}: {
  slotId: string;
  widget: SharedWidgetDescriptor;
  artifactTitle: string;
  stepFrame?: BespritedStepFrame;
  multipleFrontends?: boolean;
}) {
  const ctx = useBespritedWorkspace();
  const registerSlot = ctx?.registerSlot;
  const unregisterSlot = ctx?.unregisterSlot;
  const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null);

  // Sync slot metadata whenever props update WITHOUT unregistering/unmounting the persistent Besprited <iframe>!
  useEffect(() => {
    if (!registerSlot || multipleFrontends || !hostEl) return;
    registerSlot({ slotId, widget, artifactTitle, hostEl, stepFrame });
  }, [registerSlot, slotId, widget, artifactTitle, hostEl, stepFrame, multipleFrontends]);

  // Only unregister on true unmount (or slotId / multipleFrontends change) using stable unregisterSlot callback.
  useEffect(() => {
    if (!unregisterSlot || multipleFrontends) return;
    return () => {
      unregisterSlot(slotId);
    };
  }, [unregisterSlot, slotId, multipleFrontends]);

  if (!ctx || multipleFrontends) {
    return <BespritedSharedWidget widget={widget} artifactTitle={artifactTitle} />;
  }

  const isActive = ctx.activeSlotId === slotId && !ctx.unavailable;
  const latest = ctx.latestSlots.get(widget.filePath || computeWidgetDocumentKey(widget));
  const showTile = !isActive && latest === slotId;
  return (<>
    {showTile && <button type="button" className={artworkStyles.documentTile}
        aria-label={`Open ${artifactTitle} in Besprited`} disabled={ctx.busy}
        onClick={()=>void ctx.beginEdit(widget,slotId)}>
      <ArtworkThumbnail widget={widget} src={stepFrame?.imageUrl || ctx.previews.get(computeWidgetDocumentKey(widget))} title={artifactTitle}/>
      <span title={artifactTitle}>{artifactTitle}</span>
      <strong>Open</strong>
    </button>}
    {showTile && ctx.failedSlot === slotId && <p role="alert">Couldn’t open this artwork. Try Open again.</p>}
    <div
      ref={setHostEl}
      data-testid="besprited-workspace-slot"
      data-slot-active={isActive ? "true" : "false"}
      style={
        isActive
          ? { minHeight: `${ctx.portalHeight}px`, width: "100%" }
          : { display: "none" }
      }
    />
  </>);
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
  operation,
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
  operation?: string;
  projectId?: string;
  multipleFrontends?: boolean;
}) {
  const workspace = useBespritedWorkspace();
  const projectId = propProjectId || widget?.projectId || workspace?.projectId || "";
  const effectiveWidget = useMemo<SharedWidgetDescriptor | undefined>(
    () =>
      widget ??
      (workspace && !multipleFrontends
        ? synthesizeRehydratableWidgetDescriptor({ projectId, cardKey, filePath })
        : undefined),
    [widget, workspace, multipleFrontends, projectId, cardKey, filePath]
  );
  const coalescedIntoWorkspace = Boolean(
    workspace && effectiveWidget && !multipleFrontends
  );
  const stepFrame = useMemo<BespritedStepFrame | undefined>(() => {
    if (!effectiveWidget) return undefined;
    return {
      slotId,
      documentKey: computeWidgetDocumentKey(effectiveWidget),
      imageUrl: strokeDiff?.afterUrl ?? captureSrc ?? null,
      beforeUrl: strokeDiff?.beforeUrl ?? null,
      diffUrl: strokeDiff?.diffUrl ?? null,
      operation,
    };
  }, [
    effectiveWidget,
    slotId,
    strokeDiff?.afterUrl,
    strokeDiff?.beforeUrl,
    strokeDiff?.diffUrl,
    captureSrc,
    operation,
  ]);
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
    workspace && effectiveWidget && !multipleFrontends && workspace.activeSlotId === slotId
  );
  const editingHere = Boolean(
    workspace &&
      effectiveWidget &&
      workspace.isEditingSession(effectiveWidget.widgetSessionId) &&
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

  if (coalescedIntoWorkspace && effectiveWidget) {
    return (
      <div data-testid="besprited-artifact-card" data-coalesced="true">
        <BespritedWorkspaceSlot
          slotId={slotId}
          widget={effectiveWidget}
          artifactTitle={artifactTitle}
          stepFrame={stepFrame}
          multipleFrontends={multipleFrontends}
        />
      </div>
    );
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
      {effectiveWidget && (
        <BespritedWorkspaceSlot
          slotId={slotId}
          widget={effectiveWidget}
          artifactTitle={artifactTitle}
          stepFrame={stepFrame}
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
  const apolloClient = useAuthoringApolloClient();
  const apolloClientRef = useRef(apolloClient);
  apolloClientRef.current = apolloClient;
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
          buildWidgetGrantQueryUrl(widget, widget.projectId ?? "", false),
          { cache: "no-store" }
        );
        const data = await res.json();
        if (res.ok && data?.session && !cancelled) {
          setGrant({
            ...(data.session as ResolvedSharedGrant),
            ...(typeof data.preview8xDataUrl === "string"
              ? { preview8xDataUrl: data.preview8xDataUrl }
              : {}),
          });
        }
      } catch {
        // Handled cleanly without noisy text
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [widget]);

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
              void apolloClientRef.current
                .mutate({
                  mutation: SaveAuthoringBespritedWidgetDocument,
                  variables: {
                    session: grant.widgetSessionId,
                    action: "user_save",
                    revision: evt.revision ?? null,
                  },
                })
                .then(() => {
                  window.dispatchEvent(new Event("spellsource-artifacts-updated"));
                  window.dispatchEvent(new Event("spellsource-pending-changes-updated"));
                })
                .catch(() => undefined);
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
        await apolloClientRef.current.mutate({
          mutation: SaveAuthoringBespritedWidgetDocument,
          variables: {
            session: grant.widgetSessionId,
            action: "user_save",
            revision: evt?.revision ?? null,
          },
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
      <div className={artworkStyles.workspaceShell} data-chrome={chrome}>
        {!online && !standalone && (
          <div className={artworkStyles.workspaceStandby}>
            {grant?.preview8xDataUrl && <img src={grant.preview8xDataUrl} alt={title} loading="lazy" decoding="async" />}
          </div>
        )}
        <iframe
          title="Besprited shared artwork editor"
          ref={frame}
          onLoad={() => setIframeLoaded(true)}
          src={`/static/besprited/besprited.html?chrome=${
            standalone ? "full" : "minimal"
          }`}
          data-chrome={chrome}
          data-connected={online || standalone ? "true" : "false"}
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
