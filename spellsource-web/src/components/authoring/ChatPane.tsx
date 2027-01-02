import {sanitizeWorkshopErrorText} from "../../lib/authoring-error-display";
import {artworkApprovalLabel} from "../../lib/authoring-artwork-proposal";
import {ArtworkApproval} from "./ArtworkApproval";
import {BespritedWorkspaceProvider} from "./BespritedArtwork";
import {isFollowUp, type FollowUp} from "../../lib/authoring-follow-up";
import {AttachCastFrame,CritiqueCast} from "./EffectReview";
import {IoPlayCircleOutline} from "@react-icons/all-files/io5/IoPlayCircleOutline";
import {combatScenario, isBattlefieldStudy} from "../../lib/battlefield-study";
import {MatchPlayerProvider} from "./MatchReply";
import type { CardsMap } from "../../lib/authoring-types";
import navigation from "./AuthoringNavigation.module.css";
import {FiFileText} from "@react-icons/all-files/fi/FiFileText";
import {FiX} from "@react-icons/all-files/fi/FiX";
import {FiImage} from "@react-icons/all-files/fi/FiImage";
import {FiArrowUp} from "@react-icons/all-files/fi/FiArrowUp";
import {FiRotateCcw} from "@react-icons/all-files/fi/FiRotateCcw";
import {FiSquare} from "@react-icons/all-files/fi/FiSquare";
import {FiTrash2} from "@react-icons/all-files/fi/FiTrash2";
import {ConversantAvatar} from "./ChatControls";
import dynamic from "next/dynamic";
import studio from "./Studio.module.css";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  AttachmentPrimitive,
  SimpleImageAttachmentAdapter,
  MessagePrimitive,
  ThreadPrimitive,
  makeAssistantToolUI,
  useAui,
  useAuiState,
  type PendingAttachment,
  type ThreadMessage,
} from "@assistant-ui/react";
import { useApolloClient, useMutation, useQuery, useSubscription } from "@apollo/client/react";
import { useSession } from "next-auth/react";
import { syncApolloAuthSession } from "../../lib/apollo";
import {
  createWorkshopViewportScrollController,
  getWorkshopViewportScrollController,
  hasActiveTextSelection,
  shouldAutoScrollChat,
  type ScrollToBottomOptions,
  type WorkshopViewportScrollController,
} from "../../lib/authoring-chat-scroll";
import {
  AuthoringConversationDocument,
  AuthoringFollowUpsDocument,
  AuthoringThreadEventsDocument,
  DeleteAuthoringMessageDocument,
  EnqueueAuthoringFollowUpDocument,
  RemoveAuthoringFollowUpDocument,
  RewindAuthoringThreadDocument,
  type AuthoringParticipantFieldsFragment,
} from "../../__generated__/client";
import { useAISDKChat, useChatRuntime } from "@assistant-ui/react-ai-sdk";
import type { UIMessage } from "ai";
import {messageArtifacts} from "../../lib/authoring-artifacts";
import {artifactReferenceMediaType, isArtifactReference, referenceAttachment} from "../../lib/authoring-artifact-reference";
import { uploadChatFile, acceptedUploads, chatFileType, uploadMediaTypes, uploadedFile, uploadUrl, rewriteSandboxArtifactUrl, uploadApi } from "../../lib/authoring-uploads";
import { restoreAuthoringMessages } from "../../lib/authoring-chat-history";
import { toolActivity } from "../../lib/authoring-activity";
import { groupAssistantRenderBlocks } from "../../lib/authoring-message-blocks";
import { activeResponseStorage, chatErrorMessage, stopResponse } from "../../lib/authoring-chat-connection";
import { GraphQLAuthoringChatTransport } from "../../lib/authoring-graphql-transport";
import { ArtworkResults } from "./ArtworkReply";
import { newerWebsite, rememberRetry, takeRetry, updateNotice } from "../../lib/website-update";
import { WebsiteUpdateContext, CompactionProgressView, ResponseOutcome, StepsView, ThinkingSteps, ToolElapsed, WaitingForResponse } from "./ThinkingSteps";
import { isCompactionProgress } from "../../lib/authoring-chat-stream";
import AuthoringMultimediaCard, {
  AUTHORING_MULTIMEDIA_TOOL_NAMES,
  type AuthoringMultimediaCallbacks,
} from "./AuthoringMultimediaCard";
import ConversationSwitcherBar, {
  type AuthoringChatThreadSummary,
  useConversationSidebar,
} from "./ConversationSwitcherBar";

import {useConversationHistory} from "./ConversationWorkspace";

export type ChatToolCallbacks = AuthoringMultimediaCallbacks;

const ChatToolCallbacksContext = createContext<ChatToolCallbacks>({});

interface ConversationAccessState {
  threadId: string;
  accessRole: string;
  canEdit: boolean;
  canManageSharing: boolean;
  participants: readonly AuthoringParticipantFieldsFragment[];
  authorByMessageId: ReadonlyMap<string, string>;
  onDeleteMessage?: (messageId: string) => void;
  onRewindToMessage?: (messageId: string) => void;
}

const ConversationAccessContext = createContext<ConversationAccessState>({
  threadId: "",
  accessRole: "OWNER",
  canEdit: true,
  canManageSharing: true,
  participants: [],
  authorByMessageId: new Map(),
});

const ConversationMarkdown = dynamic(() => import("./ConversationMarkdown"));
class ChatAttachments extends SimpleImageAttachmentAdapter {
  override accept = [...acceptedUploads, artifactReferenceMediaType].join(",");
  override async add({file}: {file:File}) {
    const pending = await super.add({file});
    return {...pending, type:uploadMediaTypes.includes(chatFileType(file) || "") ? "image" : "file"};
  }
  override async send(attachment: PendingAttachment, options?: {signal?: AbortSignal}) {
    const uploaded = await uploadChatFile(attachment.file, options?.signal);
    return {...attachment, ...uploaded, status: {type: "complete" as const}};
  }
}
const imageAttachments = new ChatAttachments();

function AttachmentChip({editable = false}: {editable?: boolean}) {
  const attachment = useAuiState(s => s.attachment);
  const [local, setLocal] = useState<string>();
  useEffect(() => {
    if (!attachment.file || attachment.type !== "image") { setLocal(undefined); return; }
    const objectUrl = URL.createObjectURL(attachment.file);
    setLocal(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [attachment.file,attachment.type]);
  const image = attachment.content?.find(p => p.type === "image")?.image;
  const stored = typeof image === "string" && uploadedFile(image);
  const src = local || (stored ? uploadUrl(stored.owner, stored.name) :
    typeof image === "string" && /^data:image\/(png|jpeg|webp|gif);base64,/.test(image) ? image : undefined);
  return <AttachmentPrimitive.Root className={editable ? studio.attachment : studio.sentAttachment}>
    {src && <img src={src} alt={attachment.name} />}
    {attachment.type === "file" && <FiFileText aria-hidden/>}
    <AttachmentPrimitive.Name />
    {editable && <AttachmentPrimitive.Remove aria-label={attachment.type === "image" ? "Remove image" : "Remove "+attachment.name}><FiX aria-hidden/></AttachmentPrimitive.Remove>}
  </AttachmentPrimitive.Root>;
}
function ComposerAttachment() { return <AttachmentChip editable />; }

function PaletteReply({palettes}: {palettes: {name: string; preferred: boolean; colors: string[]}[]}) {
  return <section aria-label="Palettes">{palettes.map(palette => <figure key={palette.name}>
    <figcaption>{palette.name}{palette.preferred && " ★"}</figcaption>
    <div className={studio.swatches}>{palette.colors.map((color, index) =>
      <span key={index} style={{backgroundColor: color}} title={color} aria-label={color} />)}</div>
  </figure>)}</section>;
}

const REGISTERED_MULTIMEDIA_TOOL_UIS = AUTHORING_MULTIMEDIA_TOOL_NAMES.map((name) =>
  makeAssistantToolUI<Record<string, unknown>, Record<string, unknown>>({
    toolName: name,
    render: ({ args, result, status, toolCallId }) => {
      const callbacks = useContext(ChatToolCallbacksContext);
      return (
        <AuthoringMultimediaCard
          toolName={name}
          toolCallId={toolCallId}
          args={args}
          result={result ?? null}
          status={status}
          {...callbacks}
        />
      );
    },
  })
);

export const UniversalMultimediaFallback: React.FC<{
  toolName: string;
  toolCallId: string;
  args?: Record<string, unknown>;
  result?: unknown;
  status?: { type: string };
}> = ({ toolName, toolCallId, args, result, status }) => {
  const callbacks = useContext(ChatToolCallbacksContext);
  if (toolActivity(toolName, args)) return null;
  const typedResult =
    result && typeof result === "object" ? (result as Record<string, unknown>) : null;
  if (toolName === "author_palette" && Array.isArray(typedResult?.palettes)) {
    return <div data-tool-call-id={toolCallId}><PaletteReply palettes={typedResult.palettes} /></div>;
  }
  return (
    <AuthoringMultimediaCard
      toolName={toolName}
      toolCallId={toolCallId}
      args={args}
      result={typedResult}
      status={status}
      {...callbacks}
    />
  );
};

function FrameComposerBridge({children}: {children:React.ReactNode}) {
  const aui = useAui();
  const critique = async (files: File[], prompt:string) => {
    const thread = aui.thread();
    if (thread.getState().isRunning) throw new Error("Wait for the current reply to finish.");
    const uploads = await Promise.all(files.map(file=>uploadChatFile(file)));
    const images = uploads.map(upload=>{
      if (upload.type !== "image") throw new Error("Expected an image capture.");
      return upload.content[0];
    });
    if (thread.getState().isRunning) throw new Error("Wait for the current reply to finish.");
    thread.append({role:"user",content:[{type:"text",text:prompt},...images]});
  };
  return <AttachCastFrame.Provider value={file=>aui.composer().addAttachment(file)}>
    <CritiqueCast.Provider value={critique}>{children}</CritiqueCast.Provider>
  </AttachCastFrame.Provider>;
}

function BespritedChatWorkspaceBridge({
  projectId,
  threadId,
  activeResponse,
  children,
}: {
  projectId: string;
  threadId: string;
  activeResponse: ReturnType<typeof activeResponseStorage>;
  children: React.ReactNode;
}) {
  const aui = useAui();
  const sendEditedReference = useCallback(
    (text: string) => {
      try {
        aui.thread().append({
          role: "user",
          content: [{ type: "text", text }],
        });
        scrollWorkshopViewportToBottom("smooth", { ownSend: true });
      } catch {
        // Ignore if runtime is unmounted
      }
    },
    [aui]
  );
  return (
    <BespritedWorkspaceProvider
      projectId={projectId}
      threadId={threadId}
      activeResponse={activeResponse}
      onSendUserMessage={sendEditedReference}
    >
      {children}
    </BespritedWorkspaceProvider>
  );
}

function serializeHistoryMessagesSignature(messages: UIMessage[]): string {
  return messages
    .map((m) => `${m.id}:${m.parts?.length ?? 0}:${JSON.stringify(m.parts ?? []).length}`)
    .join("|");
}

function SyncExternalHistoryMessages({ messages }: { messages: UIMessage[] }) {
  const chat = useAISDKChat();
  const prevSigRef = useRef<string>(serializeHistoryMessagesSignature(messages));
  useEffect(() => {
    if (!chat) return;
    if (chat.status === "streaming" || chat.status === "submitted") return;
    const nextSig = serializeHistoryMessagesSignature(messages);
    if (prevSigRef.current === nextSig) return;
    prevSigRef.current = nextSig;
    chat.setMessages(messages);
  }, [chat, chat?.status, messages]);
  return null;
}

function ReferenceComposerBridge() {
  const aui = useAui();
  const history = useConversationHistory();
  useEffect(() => {
    const composer = aui.composer();
    for (const data of history?.references ?? []) {
      if (!composer.getState().attachments.some(item => item.id === data.artifactId)) {
        void composer.addAttachment(referenceAttachment(data));
      }
      history?.removeReference(data.artifactId);
    }
  }, [aui, history]);
  return null;
}

function FirstMessage({projectId}: {projectId: string}) {
  const aui = useAui();
  useEffect(() => {
    const key = "authoring-first-message:" + projectId;
    const message = sessionStorage.getItem(key);
    if (message === null) return;
    sessionStorage.removeItem(key);
    const imagesKey = key + ":images";
    const images = JSON.parse(sessionStorage.getItem(imagesKey) || "[]") as Awaited<ReturnType<typeof uploadChatFile>>[];
    sessionStorage.removeItem(imagesKey);
    const stored = JSON.parse(sessionStorage.getItem(key + ":references") || "[]") as unknown[];
    sessionStorage.removeItem(key + ":references");
    const composer = aui.composer();
    composer.setText(message);
    void (async () => {
      for (const ref of stored.filter(isArtifactReference)) await composer.addAttachment(referenceAttachment(ref));
      for (const image of images) await composer.addAttachment(image);
      composer.send();
      scrollWorkshopViewportToBottom("auto", { ownSend: true });
    })();
  }, [aui, projectId]);
  return null;
}

const ExternalPrefillInjector: React.FC<{
  prefillPrompt?: string | null;
  onConsumed?: () => void;
}> = ({ prefillPrompt, onConsumed }) => {
  const aui = useAui();
  useEffect(() => {
    if (prefillPrompt) {
      try {
        aui.composer().setText(prefillPrompt);
      } catch {
        // ignore if composer not mounted yet
      }
      onConsumed?.();
    }
  }, [prefillPrompt, aui, onConsumed]);
  return null;
};

export interface ChatPaneProps extends ChatToolCallbacks {
  projectId: string;
  historicalCards?: (revisionId: string) => CardsMap | undefined;
  threadId: string;
  threads?: AuthoringChatThreadSummary[];
  activeThreadId?: string;
  onSelectThread?: (threadId: string) => void | Promise<void>;
  onCreateThread?: (title?: string) => void | Promise<void>;
  onRenameThread?: (threadId: string, nextTitle: string) => void | Promise<void>;
  onArchiveThread?: (threadId: string) => void | Promise<void>;
  header?: React.ReactNode;
  tools?: React.ReactNode;
  widget?: React.ReactNode;
  dimetricView?: boolean;
  prefillPrompt?: string | null;
  onPrefillConsumed?: () => void;
}

export const ChatPane: React.FC<ChatPaneProps> = (props) => {
  const {
    threadId,
    threads: controlledThreads,
    activeThreadId: controlledActiveThreadId,
    onSelectThread,
    onCreateThread,
    onRenameThread,
    onArchiveThread,
    header,
  } = props;

  const workspace = useConversationHistory();
  const sidebar = useConversationSidebar();

  // Fallback client-side multi-thread state when parent doesn't supply controlled handlers
  const [fallbackThreads, setFallbackThreads] = useState<AuthoringChatThreadSummary[]>(() =>
    controlledThreads && controlledThreads.length > 0
      ? controlledThreads
      : [{ id: controlledActiveThreadId || threadId, title: "Main Conversation" }]
  );
  const [fallbackActiveId, setFallbackActiveId] = useState<string>(
    controlledActiveThreadId || threadId
  );

  useEffect(() => {
    if (controlledThreads && controlledThreads.length > 0) {
      setFallbackThreads(controlledThreads);
    }
  }, [controlledThreads]);

  useEffect(() => {
    const nextActive = controlledActiveThreadId || threadId;
    setFallbackActiveId(nextActive);
    setFallbackThreads((prev) =>
      prev.some((t) => t.id === nextActive)
        ? prev
        : [...prev, { id: nextActive, title: `Conversation ${prev.length + 1}` }]
    );
  }, [controlledActiveThreadId, threadId]);

  const effectiveThreads =
    controlledThreads && controlledThreads.length > 0 ? controlledThreads : fallbackThreads;
  const effectiveThreadId = controlledActiveThreadId || fallbackActiveId || threadId;

  const handleSelectThread = useCallback(
    async (nextId: string) => {
      if (onSelectThread) {
        await onSelectThread(nextId);
      } else {
        setFallbackActiveId(nextId);
      }
    },
    [onSelectThread]
  );

  const handleCreateThread = useCallback(
    async (title?: string) => {
      if (onCreateThread) {
        await onCreateThread(title);
        return;
      }
      const createdId = `thread-${props.projectId}-${Date.now()}`;
      const nextThread: AuthoringChatThreadSummary = {
        id: createdId,
        projectId: props.projectId,
        title: title?.trim() || `Conversation ${fallbackThreads.length + 1}`,
        isArchived: false,
        createdAt: new Date().toISOString(),
      };
      setFallbackThreads((prev) => [...prev, nextThread]);
      setFallbackActiveId(createdId);
    },
    [fallbackThreads.length, onCreateThread, props.projectId]
  );

  const handleRenameThread = useCallback(
    async (targetId: string, nextTitle: string) => {
      if (onRenameThread) {
        await onRenameThread(targetId, nextTitle);
        return;
      }
      setFallbackThreads((prev) =>
        prev.map((t) => (t.id === targetId ? { ...t, title: nextTitle } : t))
      );
    },
    [onRenameThread]
  );

  const handleArchiveThread = useCallback(
    async (targetId: string) => {
      if (onArchiveThread) {
        await onArchiveThread(targetId);
        return;
      }
      setFallbackThreads((prev) => {
        const updated = prev.map((t) =>
          t.id === targetId ? { ...t, isArchived: true } : t
        );
        const remaining = updated.filter((t) => !t.isArchived);
        if (remaining.length === 0) {
          const freshId = `thread-${props.projectId}-${Date.now()}`;
          const fresh: AuthoringChatThreadSummary = {
            id: freshId,
            projectId: props.projectId,
            title: "New Conversation",
            isArchived: false,
          };
          setFallbackActiveId(freshId);
          return [...updated, fresh];
        }
        if (targetId === effectiveThreadId) {
          setFallbackActiveId(remaining[0].id);
        }
        return updated;
      });
    },
    [effectiveThreadId, onArchiveThread, props.projectId]
  );

  return (
    <div
      data-testid="authoring-chat-pane"
      data-active-thread-id={effectiveThreadId}
      className={navigation.frame}
    >
      {!workspace && sidebar.open && <button className={navigation.scrim} aria-label="Dismiss sidebar" onClick={sidebar.dismissMobile} />}
      {!workspace && <ConversationSwitcherBar sidebarOpen={sidebar.open} onToggle={sidebar.toggle}
        threads={effectiveThreads}
        activeThreadId={effectiveThreadId}
        onSelectThread={id=>{sidebar.dismissMobile(); return handleSelectThread(id);}}
        onCreateThread={title=>{sidebar.dismissMobile(); return handleCreateThread(title);}}
        onRenameThread={handleRenameThread}
        onArchiveThread={handleArchiveThread}
      />}

      <div className={navigation.column}>
        {header}
        <MatchPlayerProvider scope={effectiveThreadId} projectId={props.projectId} historicalCards={props.historicalCards}><SavedConversation
          key={effectiveThreadId}
          {...props}
          threadId={effectiveThreadId}
        /></MatchPlayerProvider>
      </div>
    </div>
  );
};

interface LoadedConversation {
  messages: UIMessage[];
  /** The response still running when this conversation was opened. */
  active?: { messageId: string; finishedToolCallIds: string[] } | null;
  accessRole: string;
  canEdit: boolean;
  canManageSharing: boolean;
  participants: readonly AuthoringParticipantFieldsFragment[];
  authorByMessageId: ReadonlyMap<string, string>;
}

const SavedConversation: React.FC<ChatPaneProps> = (props) => {
  const apolloClient = useApolloClient();
  const { update: updateSession } = useSession();
  const [history, setHistory] = useState<LoadedConversation | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);

    const parseConv = (conv: {
      activeMessageId?: string | null;
      messagesJson: string;
      accessRole?: string | null;
      canEdit?: boolean | null;
      canManageSharing?: boolean | null;
      participants?: readonly AuthoringParticipantFieldsFragment[] | null;
    }): LoadedConversation => {
      const parsedMessages = JSON.parse(conv.messagesJson) as Array<
        Parameters<typeof restoreAuthoringMessages>[0][number] & { authorSub?: string }
      >;
      const authorByMessageId = new Map<string, string>();
      for (const m of parsedMessages ?? []) {
        if (m && typeof m.id === "string" && typeof m.authorSub === "string") {
          authorByMessageId.set(m.id, m.authorSub);
        }
      }
      const active = conv.activeMessageId
        ? { messageId: conv.activeMessageId, finishedToolCallIds: [] }
        : undefined;
      return {
        messages: restoreAuthoringMessages(parsedMessages ?? []),
        active,
        accessRole: conv.accessRole ?? "OWNER",
        canEdit: conv.canEdit ?? true,
        canManageSharing: conv.canManageSharing ?? true,
        participants: conv.participants ?? [],
        authorByMessageId,
      };
    };

    const convSig = (conv: {
      activeMessageId?: string | null;
      messagesJson: string;
      accessRole?: string | null;
      canEdit?: boolean | null;
      canManageSharing?: boolean | null;
      participants?: readonly AuthoringParticipantFieldsFragment[] | null;
    }) =>
      `${conv.activeMessageId ?? ""}:${conv.messagesJson.length}:${conv.accessRole ?? ""}:${conv.canEdit ?? ""}:${conv.canManageSharing ?? ""}:${conv.participants?.length ?? 0}`;

    // Instant 0ms render from Apollo InMemoryCache when switching back to a visited thread,
    // while refreshing in the background if the server has newer messages.
    let cachedSignature: string | null = null;
    const convVars = { threadId: props.threadId };
    if (attempt === 0) {
      try {
        const cached = apolloClient.readQuery({
          query: AuthoringConversationDocument,
          variables: convVars,
        })?.authoringConversation;
        if (cached) {
          cachedSignature = convSig(cached);
          setHistory(parseConv(cached));
        } else {
          setHistory(null);
        }
      } catch {
        setHistory(null);
      }
    }

    (async () => {
      try {
        const result = await apolloClient.query({
          query: AuthoringConversationDocument,
          variables: convVars,
          fetchPolicy: "network-only",
        });
        if (cancelled) return;
        const conv = result.data?.authoringConversation;
        if (!conv) {
          throw new Error("Could not load this conversation.");
        }
        const nextSignature = convSig(conv);
        if (attempt > 0 || cachedSignature === null || nextSignature !== cachedSignature) {
          setHistory(parseConv(conv));
        }
      } catch (err) {
        if (cancelled) return;
        if (err instanceof Error && err.message.includes("NOT_FOUND")) {
          setHistory({
            messages: [],
            accessRole: "OWNER",
            canEdit: true,
            canManageSharing: true,
            participants: [],
            authorByMessageId: new Map(),
          });
          return;
        }
        if (cachedSignature !== null) return;
        throw err;
      }
    })().catch(() => {
      if (!cancelled) setFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [apolloClient, props.threadId, attempt]);

  if (failed) {
    return (
      <div role="alert" style={{ padding: 14, fontSize: 13 }}>
        Could not load this conversation.{" "}
        <button
          type="button"
          onClick={() => {
            void syncApolloAuthSession(apolloClient, updateSession).finally(() =>
              setAttempt((n) => n + 1)
            );
          }}
        >
          Retry
        </button>
      </div>
    );
  }
  if (!history) {
    return (
      <div role="status" style={{ padding: 14, fontSize: 13 }}>
        Loading conversation…
      </div>
    );
  }
  return <AuthoringConversation {...props} key={props.threadId} history={history} onReloadConversation={() => setAttempt((n) => n + 1)} />;
};

const AuthoringConversation: React.FC<ChatPaneProps & { history: LoadedConversation; onReloadConversation: () => void }> = ({
  history,
  onReloadConversation,
  projectId,
  threadId,
  tools, widget,
  dimetricView,
  prefillPrompt,
  onPrefillConsumed,
  onCardsPatched,
  onAssignArtBadge,
  onDeriveArtBadge,
  onRestoreRevision,
  onOpenSnapshot,
  onLiveSessionStarted,
  onArtGridReceived,
  onWebglCommands,
  bridgeController,
}) => {
  const restoredToolIds = useMemo(
    () =>
      new Set(
        (history.active?.finishedToolCallIds ?? []).concat(history.messages.flatMap((message) =>
          message.parts.flatMap((part) =>
            "toolCallId" in part && typeof part.toolCallId === "string"
              ? [part.toolCallId]
              : []
          )
        ))
      ),
    [history]
  );

  const requestOptions = useRef({
    dimetricView,
  });
  requestOptions.current = {
    dimetricView,
  };

  const apolloClient = useApolloClient();
  const scrollControllerRef = useRef<WorkshopViewportScrollController | null>(null);
  const attachViewportRef = useCallback((el: HTMLDivElement | null) => {
    scrollControllerRef.current?.detach();
    scrollControllerRef.current = el ? createWorkshopViewportScrollController(el) : null;
  }, []);
  useEffect(
    () => () => {
      scrollControllerRef.current?.detach();
      scrollControllerRef.current = null;
    },
    []
  );

  const [activeResponse] = useState(() => activeResponseStorage(history.active?.messageId));
  const [sent, setSent] = useState<string | null>(null);
  const [updating, setUpdating] = useState<string | null>(null);
  const transport = useMemo(
    () =>
      new GraphQLAuthoringChatTransport({
        client: apolloClient,
        projectId,
        threadId,
        storage: activeResponse,
        onSent: setSent,
        getDimetricView: () => Boolean(requestOptions.current.dimetricView),
      }),
    [activeResponse, apolloClient, projectId, threadId]
  );

  const conversations = useConversationHistory();
  const refresh = conversations?.refresh;
  // The server names new chats before returning the first stream ID.
  useEffect(() => activeResponse.subscribe?.(() => {
    if (activeResponse.getStreamId() && !history.messages.length) void refresh?.();
  }), [activeResponse, history.messages.length, refresh]);
  const runtime = useChatRuntime({ transport, canResume: true, messages: history.messages, onFinish: () => { void conversations?.refresh(); window.dispatchEvent(new Event("spellsource-artifacts-updated")); }, adapters: { attachments: imageAttachments } });

  const callbacksValue = useMemo<ChatToolCallbacks>(
    () => ({
      restoredToolIds,
      bridgeController,
      onWebglCommands,
      onCardsPatched,
      onAssignArtBadge,
      onDeriveArtBadge,
      onRestoreRevision,
      onOpenSnapshot,
      onLiveSessionStarted,
      onArtGridReceived,
    }),
    [
      bridgeController,
      onArtGridReceived,
      onAssignArtBadge,
      onCardsPatched,
      onDeriveArtBadge,
      onLiveSessionStarted,
      onOpenSnapshot,
      onRestoreRevision,
      onWebglCommands,
      restoredToolIds,
    ]
  );

  const [deleteMessage] = useMutation(DeleteAuthoringMessageDocument);
  const [rewindThread] = useMutation(RewindAuthoringThreadDocument);

  useSubscription(AuthoringThreadEventsDocument, {
    variables: { threadId },
    skip: !threadId || typeof window === "undefined",
    onData: ({ data }) => {
      const evt = data.data?.authoringThreadEvents;
      if (!evt) return;
      if (evt.type === "RUN_STARTED" && evt.messageId && !activeResponse.getStreamId()) {
        activeResponse.setStreamId(evt.messageId);
      } else if (
        evt.type === "RUN_FINISHED" ||
        evt.type === "MESSAGE_DELETED" ||
        evt.type === "THREAD_REWOUND" ||
        evt.type === "ACCESS_CHANGED"
      ) {
        onReloadConversation();
      }
    },
  });

  const handleDeleteMessage = useCallback(
    async (messageId: string) => {
      try {
        await deleteMessage({ variables: { threadId, messageId } });
        onReloadConversation();
      } catch {
        // Ignore if already deleted or unauthorized
      }
    },
    [deleteMessage, onReloadConversation, threadId]
  );

  const handleRewindToMessage = useCallback(
    async (messageId: string) => {
      try {
        await rewindThread({ variables: { threadId, messageId } });
        onReloadConversation();
      } catch {
        // Ignore if already rewound or unauthorized
      }
    },
    [onReloadConversation, rewindThread, threadId]
  );

  const accessValue = useMemo<ConversationAccessState>(
    () => ({
      threadId,
      accessRole: history.accessRole,
      canEdit: history.canEdit,
      canManageSharing: history.canManageSharing,
      participants: history.participants,
      authorByMessageId: history.authorByMessageId,
      onDeleteMessage: (mid) => void handleDeleteMessage(mid),
      onRewindToMessage: (mid) => void handleRewindToMessage(mid),
    }),
    [
      handleDeleteMessage,
      handleRewindToMessage,
      history.accessRole,
      history.authorByMessageId,
      history.canEdit,
      history.canManageSharing,
      history.participants,
      threadId,
    ]
  );

  return (
    <ConversationAccessContext.Provider value={accessValue}>
    <ChatToolCallbacksContext.Provider value={callbacksValue}>
      <AssistantRuntimeProvider runtime={runtime}>
        <WebsiteUpdateContext.Provider value={updating}>
        <SyncExternalHistoryMessages messages={history.messages} />
        <FirstMessage projectId={projectId} />
        <ReferenceComposerBridge />
        <ExternalPrefillInjector
          prefillPrompt={prefillPrompt}
          onConsumed={onPrefillConsumed}
        />
        {REGISTERED_MULTIMEDIA_TOOL_UIS.map((ToolUIComponent, idx) => (
          <ToolUIComponent key={AUTHORING_MULTIMEDIA_TOOL_NAMES[idx]} />
        ))}

        <BespritedChatWorkspaceBridge
          projectId={projectId}
          threadId={threadId}
          activeResponse={activeResponse}
        >
          <ThreadPrimitive.Root className={studio.thread}>
            <WorkshopViewportScrollSync
              threadId={threadId}
              controllerRef={scrollControllerRef}
            />
            <ThreadPrimitive.Viewport
              ref={attachViewportRef}
              tabIndex={-1}
              data-workshop-viewport
              autoScroll={false}
              scrollToBottomOnRunStart={false}
              scrollToBottomOnInitialize={false}
              scrollToBottomOnThreadSwitch={false}
              className={studio.viewport}
            >
              <ThreadPrimitive.Empty><h1 className={navigation.greeting}>What shall we make?</h1></ThreadPrimitive.Empty>

              <FrameComposerBridge><ThreadPrimitive.Messages components={conversationMessageComponents} /></FrameComposerBridge>
              <PendingResumedResponse activeResponse={activeResponse} />
              <ConnectionStatus activeResponse={activeResponse} />
              {history.canEdit && <UpdateRecovery threadId={threadId} sent={sent} updating={updating}
                setUpdating={setUpdating} activeResponse={activeResponse} />}
              {widget}
            </ThreadPrimitive.Viewport>

            {history.canEdit ? (
              <ConversationComposer
                threadId={threadId}
                activeResponse={activeResponse}
                transport={transport}
                tools={tools}
                onReloadConversation={onReloadConversation}
              />
            ) : (
              <div
                role="status"
                data-testid="viewer-readonly-bar"
                style={{
                  padding: "10px 16px",
                  borderTop: "1px solid rgba(255,255,255,0.1)",
                  background: "rgba(255,255,255,0.03)",
                  color: "#c5c2da",
                  fontSize: 13,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                }}
              >
                <span>You have view-only access to this conversation.</span>
                <a
                  href="/authoring"
                  style={{
                    color: "#fab982",
                    fontWeight: 600,
                    textDecoration: "none",
                    whiteSpace: "nowrap",
                  }}
                >
                  Open My Workshop →
                </a>
              </div>
            )}
          </ThreadPrimitive.Root>
        </BespritedChatWorkspaceBridge>
        </WebsiteUpdateContext.Provider>
      </AssistantRuntimeProvider>
    </ChatToolCallbacksContext.Provider>
    </ConversationAccessContext.Provider>
  );
};

function ConversationComposer({
  threadId,
  activeResponse,
  transport,
  tools,
  onReloadConversation,
}: Pick<ChatPaneProps, "threadId" | "tools"> & {
  activeResponse: ReturnType<typeof activeResponseStorage>;
  transport: GraphQLAuthoringChatTransport;
  onReloadConversation: () => void;
}) {
  const apolloClient = useApolloClient();
  const aui = useAui();
  const threadRunning = useAuiState(s => s.thread.isRunning);
  const text = useAuiState(s => s.composer.text);
  const files = useAuiState(s => s.composer.attachments.length);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const activeId = React.useSyncExternalStore(activeResponse.subscribe!, activeResponse.getStreamId, () => null);
  const running = threadRunning || Boolean(activeId);
  const attempt = useRef<FollowUp | null>(null);
  const prevTextRef = useRef(text);
  const activeStartedAtRef = useRef(Date.now());
  const sawServerActiveRef = useRef(false);
  const reconcilingActiveIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (prevTextRef.current !== text) {
      prevTextRef.current = text;
      if (error) setError("");
    }
  }, [error, text]);

  useEffect(() => {
    activeStartedAtRef.current = Date.now();
    sawServerActiveRef.current = false;
    reconcilingActiveIdRef.current = null;
  }, [activeId]);

  const { data: followUpsData, loading: followUpsLoading } = useQuery(AuthoringFollowUpsDocument, {
    variables: { threadId },
    fetchPolicy: "cache-and-network",
    pollInterval: running ? 2000 : 0,
  });

  const chat = useAISDKChat();
  const settleEndedResponse = useCallback(
    (staleStreamId?: string | null, opts?: { skipReload?: boolean }) => {
      if (!staleStreamId || activeResponse.getStreamId() === staleStreamId) {
        activeResponse.clear();
      }
      const closedTransportStream = transport.forceCloseStream(staleStreamId);
      if (!closedTransportStream) {
        try {
          if (aui.thread().getState().isRunning) {
            aui.thread().cancelRun();
          }
        } catch {
          // Ignore if runtime already settled
        }
      }
      if (!opts?.skipReload) {
        onReloadConversation();
      }
    },
    [activeResponse, aui, onReloadConversation, transport]
  );

  useEffect(() => {
    if (!activeId || followUpsLoading || !followUpsData?.authoringFollowUps) return;
    const serverActiveId = followUpsData.authoringFollowUps.activeMessageId ?? null;
    if (serverActiveId === activeId) {
      sawServerActiveRef.current = true;
      return;
    }
    const elapsedMs = Date.now() - activeStartedAtRef.current;
    if (!sawServerActiveRef.current && elapsedMs < 4500) {
      return;
    }
    if (reconcilingActiveIdRef.current === activeId) return;
    reconcilingActiveIdRef.current = activeId;
    let cancelled = false;
    void apolloClient
      .query({
        query: AuthoringFollowUpsDocument,
        variables: { threadId },
        fetchPolicy: "network-only",
      })
      .then((res) => {
        if (cancelled) return;
        const confirmedActiveId = res.data?.authoringFollowUps?.activeMessageId ?? null;
        if (confirmedActiveId === activeId) {
          sawServerActiveRef.current = true;
          reconcilingActiveIdRef.current = null;
          return;
        }
        settleEndedResponse(activeId);
      })
      .catch(() => {
        if (!cancelled) reconcilingActiveIdRef.current = null;
      });
    return () => {
      cancelled = true;
    };
  }, [activeId, apolloClient, followUpsData, followUpsLoading, settleEndedResponse, threadId]);

  const pending: FollowUp[] = useMemo(
    () =>
      (followUpsData?.authoringFollowUps?.pending ?? []).map((row) => ({
        id: row.id,
        mode: row.mode === "queue" ? "queue" : "steer",
        text: row.text,
      })),
    [followUpsData]
  );

  const [enqueueFollowUp] = useMutation(EnqueueAuthoringFollowUpDocument, {
    update(cache, { data }) {
      if (!data?.enqueueAuthoringFollowUp) return;
      cache.writeQuery({
        query: AuthoringFollowUpsDocument,
        variables: { threadId },
        data: { authoringFollowUps: data.enqueueAuthoringFollowUp },
      });
    },
  });

  const [removeFollowUp] = useMutation(RemoveAuthoringFollowUpDocument, {
    update(cache, { data }) {
      if (!data?.removeAuthoringFollowUp) return;
      cache.writeQuery({
        query: AuthoringFollowUpsDocument,
        variables: { threadId },
        data: { authoringFollowUps: data.removeAuthoringFollowUp },
      });
    },
  });

  async function update(mode: FollowUp["mode"] | "remove" | "restore", row?: FollowUp) {
    if (busy) return;
    if (!row && (!text.trim() || files)) return;
    const sending = mode === "steer" || mode === "queue";
    if (sending && (attempt.current?.text !== text || attempt.current.mode !== mode)) {
      const nextId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      attempt.current = { id: nextId, mode, text };
    }
    const item = row ?? attempt.current!;
    const streamId = activeResponse.getStreamId();
    setBusy(true);
    setError("");
    try {
      if (sending) {
        await enqueueFollowUp({
          variables: {
            input: {
              threadId,
              id: item.id,
              mode: item.mode,
              text: item.text,
              ...(streamId ? { messageId: streamId } : {}),
            },
          },
        });
      } else {
        await removeFollowUp({
          variables: { threadId, id: item.id },
        });
      }
      const composer = aui.composer();
      if (sending) {
        attempt.current = null;
        if (composer.getState().text === item.text) composer.setText("");
        scrollWorkshopViewportToBottom("smooth", { ownSend: true });
      } else if (mode === "restore") {
        composer.setText([composer.getState().text, item.text].filter(Boolean).join("\n"));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not update the queue.";
      if (sending && /response has ended/i.test(msg)) {
        settleEndedResponse(streamId, { skipReload: true });
        try {
          // Pull the finished turn synchronously before appending the new user turn
          // so an async reload never overwrites the optimistic user message bubble.
          const fresh = await apolloClient
            .query({
              query: AuthoringConversationDocument,
              variables: { threadId },
              fetchPolicy: "network-only",
            })
            .catch(() => null);
          const freshConv = fresh?.data?.authoringConversation;
          if (freshConv?.messagesJson && chat) {
            const parsedFresh = JSON.parse(freshConv.messagesJson);
            if (Array.isArray(parsedFresh)) {
              chat.setMessages(restoreAuthoringMessages(parsedFresh));
            }
          }
          await Promise.resolve();
          const composer = aui.composer();
          attempt.current = null;
          if (composer.getState().text === item.text) composer.setText("");
          aui.thread().append({
            role: "user",
            content: [{ type: "text", text: item.text }],
          });
          scrollWorkshopViewportToBottom("smooth", { ownSend: true });
          return;
        } catch {
          onReloadConversation();
          // Fall back to formatted alert while keeping composer unlocked
        }
      }
      setError(sanitizeWorkshopErrorText(msg));
    }
    finally { setBusy(false); }
  }

  return <ComposerPrimitive.AttachmentDropzone asChild><ComposerPrimitive.Root className={studio.composer}
    onSubmitCapture={e => {
      if (running) {
        e.preventDefault();
        e.stopPropagation();
        void update("steer");
      } else {
        scrollWorkshopViewportToBottom("smooth", { ownSend: true });
      }
    }}>
    {pending.length > 0 && <div className={studio.pendingMessages} aria-live="polite">
      {pending.map(item => {
        const queueActiveId = followUpsData?.authoringFollowUps?.activeMessageId ?? "";
        const active = running && (!queueActiveId || queueActiveId === activeId);
        return <div key={item.id} data-queue-id={item.id}>
          <strong>{!active ? "Paused" : item.mode === "steer" ? "Steering" : "Queued"}</strong>
          <span title={item.text}>{item.text}</span>
          {!active && <button type="button" disabled={busy} onClick={() => void update("restore", item)}>Edit</button>}
          <button type="button" aria-label="Remove message" disabled={busy} onClick={() => void update("remove", item)}><FiX /></button>
        </div>;
      })}
    </div>}
    {error && (
      <div role="alert" className={studio.composerAlert}>
        <span>{error}</span>
        <button
          type="button"
          aria-label="Dismiss error"
          onClick={() => setError("")}
        >
          <FiX aria-hidden />
        </button>
      </div>
    )}
    <ComposerPrimitive.Attachments components={{Attachment: ComposerAttachment}} />
    {running && files > 0 && <small>Send attachments when the response finishes.</small>}
      <ComposerPrimitive.Input
        data-workshop-composer
        placeholder={WORKSHOP_COMPOSER_PLACEHOLDER}
        rows={2}
        enterKeyHint="send"
        aria-label="Message"
        onKeyDownCapture={e => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            if (running) {
              e.preventDefault();
              e.stopPropagation();
              void update(e.ctrlKey || e.metaKey ? "queue" : "steer");
            } else if (!e.ctrlKey && !e.metaKey) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }
        }} />
    <div className={navigation.composerActions}>
      {tools}
      <ComposerPrimitive.AddAttachment aria-label="Attach file" title="Attach image or document"><FiImage /></ComposerPrimitive.AddAttachment>
      {running && Boolean(text.trim()) && !files && <div className={studio.sendModes}>
        <button type="button" disabled={busy} title="Send after this turn (Ctrl+Enter)" onClick={() => void update("queue")}>Queue</button>
        <button type="button" disabled={busy} title="Send at the next tool boundary (Enter)" onClick={() => void update("steer")}>Steer</button>
      </div>}
      <SendOrStop threadId={threadId} activeId={activeId} activeResponse={activeResponse} />
    </div>
  </ComposerPrimitive.Root></ComposerPrimitive.AttachmentDropzone>;
}

/** Keeps the Thinking progress bar visible while a refreshed/revisited thread attaches to chat-stream. */
export function PendingResumedResponse({
  activeResponse,
}: {
  activeResponse: ReturnType<typeof activeResponseStorage>;
}) {
  const activeId = React.useSyncExternalStore(
    activeResponse.subscribe!,
    activeResponse.getStreamId,
    () => null
  );
  const isRunning = useAuiState((s) => s.thread.isRunning);
  const chat = useAISDKChat();
  if (!activeId || isRunning || chat?.error) return null;
  return (
    <div className={studio.assistantMessage} data-testid="pending-resumed-response">
      <StepsView parts={[]} timings={[]} live />
    </div>
  );
}

/** A response belongs to the server, so stopping it here stops it in every tab. */
function SendOrStop({
  threadId,
  activeId,
  activeResponse,
}: {
  threadId: string;
  activeId: string | null;
  activeResponse: ReturnType<typeof activeResponseStorage>;
}) {
  const apolloClient = useApolloClient();
  const aui = useAui();
  const running = useAuiState(state => state.thread.isRunning) || Boolean(activeId);
  const [stopping, setStopping] = useState(false);
  useEffect(() => { if (!running) setStopping(false); }, [running]);
  if (!running) return <ComposerPrimitive.Send className={navigation.send} aria-label="Send message" title="Send message"><FiArrowUp /></ComposerPrimitive.Send>;
  return <button type="button" className={navigation.send} aria-label="Stop response" title="Stop response" disabled={stopping}
    onClick={async () => {
      setStopping(true);
      // The server ends the stream after it saves the partial answer.
      if (!(await stopResponse(apolloClient, threadId).catch(() => false))) {
        activeResponse.clear();
        aui.thread().cancelRun();
      }
    }}><FiSquare fill="currentColor" size={12} /></button>;
}

/** Only the originating tab may restart a freshly failed response. A reload
 * gets a new Apollo cache and reloads the saved user message from the server. */
function UpdateRecovery({threadId, sent, updating, setUpdating, activeResponse}: {
  threadId: string;
  sent: string | null;
  updating: string | null;
  setUpdating: (id: string | null) => void;
  activeResponse: ReturnType<typeof activeResponseStorage>;
}) {
  const chat = useAISDKChat();
  const aui = useAui();
  const latest = useRef(chat);
  latest.current = chat;
  const last = chat?.messages.at(-1);
  const failure = last?.role === "assistant" && (last.metadata as {outcome?: string} | undefined)?.outcome === "failed"
    ? last.id : null;
  const idle = chat?.status === "ready" || chat?.status === "error";
  useEffect(() => {
    if (!latest.current || !idle || !last) return;
    const id = takeRetry(threadId);
    if (!id || failure !== id || activeResponse.getStreamId() || latest.current?.messages.at(-2)?.role !== "user") return;
    void latest.current.regenerate({messageId:id, body:{retryOf:id}});
  }, [threadId, failure, idle, activeResponse, last]);
  useEffect(() => {
    setUpdating(null);
    if (!idle || !sent || failure !== sent) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    void newerWebsite(controller.signal).then(changed => {
      if (!changed || controller.signal.aborted) return;
      setUpdating(sent);
      const reload = () => {
        if (controller.signal.aborted || activeResponse.getStreamId() || latest.current?.messages.at(-1)?.id !== sent) return;
        const draft = aui.composer().getState();
        if (draft.text || draft.attachments.length) return;
        try {
          rememberRetry(threadId, sent);
          window.location.reload();
        } catch { /* Keep the notice and let the user reload manually. */ }
      };
      timer = setTimeout(reload, 1500);
    });
    return () => { controller.abort(); clearTimeout(timer); };
  }, [threadId, failure, sent, idle, activeResponse, aui, setUpdating]);
  return updating && updating === failure ? <p role="status" className={studio.status}>{updateNotice}</p> : null;
}

/** Attaches again after a lost connection. The server replays the response from its start. */
function ConnectionStatus({activeResponse}: {activeResponse: ReturnType<typeof activeResponseStorage>}) {
  const chat = useAISDKChat();
  const latest = useRef(chat);
  latest.current = chat;
  const attempts = useRef(0);
  const error = chat?.error;
  const status = chat?.status;
  const lost = Boolean(error && activeResponse.getStreamId());
  useEffect(() => { if (status === "streaming") attempts.current = 0; }, [status]);
  useEffect(() => {
    if (!lost) return;
    const reconnect = () => { attempts.current++; void latest.current?.resumeStream(); };
    const timer = setTimeout(reconnect, Math.min(1000 * 2 ** attempts.current, 15_000));
    window.addEventListener("online", reconnect, {once: true});
    return () => { clearTimeout(timer); window.removeEventListener("online", reconnect); };
  }, [error, lost]);
  if (!error) return null;
  return lost ? <p role="status" className={studio.status}>Reconnecting…</p> : <p role="alert" className={studio.status}>{chatErrorMessage(error)}</p>;
}

export const WORKSHOP_COMPOSER_PLACEHOLDER =
  "Describe a card, ask for a change, start a game... (Shift+Enter for new line)";

export function scrollWorkshopViewportToBottom(
  behavior: ScrollBehavior = "smooth",
  options?: ScrollToBottomOptions,
): void {
  if (typeof document === "undefined") return;
  const el = document.querySelector<HTMLElement>("[data-workshop-viewport]");
  if (!el) return;
  const controller = getWorkshopViewportScrollController(el);
  if (controller) {
    controller.scrollToBottom(behavior, options);
    return;
  }
  const run = () => {
    const target = document.querySelector<HTMLElement>("[data-workshop-viewport]");
    if (!target) return;
    if (
      !options?.force &&
      !options?.ownSend &&
      !shouldAutoScrollChat({
        scrollHeight: target.scrollHeight,
        scrollTop: target.scrollTop,
        clientHeight: target.clientHeight,
        hasNonCollapsedSelection: hasActiveTextSelection(),
        isOwnSend: false,
      })
    ) {
      return;
    }
    target.scrollTo({ top: target.scrollHeight, behavior });
  };
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(run);
  } else {
    run();
  }
}

function WorkshopViewportScrollSync({
  threadId,
  controllerRef,
}: {
  threadId: string;
  controllerRef: React.RefObject<WorkshopViewportScrollController | null>;
}) {
  const messageCount = useAuiState((s) => s.thread?.messages?.length ?? 0);
  const prevThreadIdRef = useRef(threadId);

  React.useLayoutEffect(() => {
    let controller = controllerRef.current;
    if (!controller && typeof document !== "undefined") {
      const fallbackEl = document.querySelector<HTMLElement>("[data-workshop-viewport]");
      if (fallbackEl) {
        controller =
          getWorkshopViewportScrollController(fallbackEl) ??
          createWorkshopViewportScrollController(fallbackEl);
        controllerRef.current = controller;
      }
    }
    if (!controller) return;
    if (prevThreadIdRef.current !== threadId) {
      prevThreadIdRef.current = threadId;
      controller.resetForThread();
      return;
    }
    controller.syncLayout();
  }, [controllerRef, messageCount, threadId]);

  return null;
}

// Archive only whole lines of local preview links. A download must round-trip
// through the authenticated artifact route, even in a restored conversation.
function replayFiles(line: string) {
  const links = /!?\[[^[\]\n]*\]\(([^()\s]+)\)/g;
  if (!line.includes("](") || !/^[\s·•|,*–—-]*$/.test(line.replace(links, ""))) return;
  const files = new Map<string, string>();
  for (const [, url] of line.matchAll(links)) {
    const src = rewriteSandboxArtifactUrl(url);
    if (!src?.startsWith(uploadApi + "?artifact=")) return;
    const file = new URLSearchParams(src.slice(src.indexOf("?") + 1)).get("artifact");
    if (!file || !/\.(?:html?|webp|gif)$/i.test(file) ||
        rewriteSandboxArtifactUrl("/workspace/artifacts/" + file) !== src) return;
    files.set(src, file.split("/").pop()!);
  }
  return files;
}

function standaloneReplay(parts: {key: string; text: string}[]) {
  if (!parts.some(p => /\.html?\)/i.test(p.text)) || parts.some(p => /```|~~~/.test(p.text))) return;
  const files = new Map<string, string>();
  let first = "", intro = "";
  const remaining = parts.map(({key, text}) => {
    const lines: string[] = [];
    for (const line of text.split("\n")) {
      const row = replayFiles(line);
      if (!row?.size) {
        lines.push(line);
        continue;
      }
      if (!first) {
        first = key;
        intro = lines.splice(0).join("\n");
      }
      row.forEach((name, src) => files.set(src, name));
    }
    return {key, text: lines.join("\n")};
  });
  const names = [...files.values()];
  if (files.size === 2 && names.some(name => /\.html?$/i.test(name)) && names.some(name => /\.(webp|gif)$/i.test(name))) {
    return {first, files, intro, remaining};
  }
}

function correctedAttack(messages: readonly ThreadMessage[], id: string) {
  const index = messages.findIndex(message => message.id === id);
  const original = messages[index - 1], correction = messages[index + 1], reply = messages[index + 2];
  if (original?.role !== "user" || correction?.role !== "user" || reply?.role !== "assistant" ||
      reply.status?.type === "running" || reply.status?.type === "incomplete") return;
  const prose = (message: ThreadMessage) => message.content.map(part => part.type === "text" ? part.text : "").join(" ");
  const request = prose(correction);
  if (!/\bunity\b/i.test(request) || !/\b(same|that|this) attack\b/i.test(request) ||
      /\b(?:do not|don['’]t|without|no)\b[^.!?\n]*\bunity\b/i.test(request)) return;

  // Use the same draft grouping and structured result as the actual player.
  const previews = groupAssistantRenderBlocks(reply.content).flatMap(block => {
    if (block.type !== "part" || block.part.type !== "tool-call" ||
        block.part.toolName !== "build_spell_vfx" || block.part.isError) return [];
    const result = block.part.result as Record<string, unknown> | undefined;
    const data = (result?.structured ?? result) as Record<string, unknown> | undefined;
    if (!data || data.error || result?.error || !block.part.toolCallId) return [];
    return [{id: block.part.toolCallId, study: data.battlefieldStudy}];
  });
  if (previews.length !== 1) return;
  const {study, id: call} = previews[0];
  if (!isBattlefieldStudy(study) || study.action !== "attack") return;
  try {
    const {attackerIndex, target} = combatScenario(study);
    const attacker = study.players[0].units[attackerIndex];
    const defender = target.index < 0 ? study.players[1].hero : study.players[1].units[target.index];
    if (!attacker.name || !defender.name || attacker.cardId !== study.source.cardId) return;
    const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const prompt = " " + words(prose(original)) + " ";
    const source = words(attacker.name), opponent = words(defender.name);
    for (const verb of ["attack", "attacks", "attacking", "against", "vs", "versus"]) {
      if (["", "a ", "an ", "the "].some(article => prompt.includes(` ${source} ${verb} ${article}${opponent} `))) return call;
    }
  } catch {
    // An older incomplete position cannot safely identify both combatants.
  }
}

function ReplayLink({call, files}: {call: string; files: Map<string, string>}) {
  function open() {
    const target = document.querySelector<HTMLElement>(`[data-tool-call-id="${CSS.escape(call)}"]`);
    target?.scrollIntoView({block: "center"});
    target?.querySelector<HTMLElement>("button:enabled, input:enabled")?.focus({preventScroll: true});
  }
  return <div className={studio.artworkApprovalActions}>
    <div className={studio.matchReply} data-ready>
      <button type="button" className={studio.startMatch} onClick={open}>
        <IoPlayCircleOutline size={17} aria-hidden /> Open Unity preview
      </button>
    </div>
    <details className="conversation-markdown"><summary>Original preview files</summary>
      {Array.from(files, ([src, name]) => <div key={src}><a download={name} href={src}>{name}</a></div>)}
    </details>
  </div>;
}

export const AssistantMessageContent = React.memo(function AssistantMessageContent() {
  const content = useAuiState(state => state.message.content);
  const blocks = useMemo(
    () =>
      groupAssistantRenderBlocks(
        content as readonly import("@assistant-ui/react").ThreadAssistantMessagePart[]
      ),
    [content]
  );
  // A tool call can split the introduction, artwork and downloads into separate text parts.
  const presentation = useMemo(() => blocks.flatMap(block =>
    block.type === "part" && block.part.type === "text" ? [{key: block.key, text: block.part.text}] : []
  ), [blocks]);
  const legacy = useMemo(() => standaloneReplay(presentation), [presentation]);
  const call = useAuiState(({thread, message}) => legacy && correctedAttack(thread.messages, message.id));
  return (
    <>
      {blocks.map((block) => {
        if (block.type === "thinking") {
          return <ThinkingSteps key={block.key} indices={block.indices} />;
        }
        if (block.type === "art-batch") {
          return (
            <div key={block.key} data-tool-call-id={block.toolCallIds[0]}>
              <ArtworkResults items={block.items} />
            </div>
          );
        }
        const { part } = block;
        switch (part.type) {
          case "data":
            if (part.name === "followUp" && isFollowUp(part.data)) {
              return (
                <div key={block.key} className={studio.followUp} data-follow-up-id={part.data.id}>
                  {part.data.text}
                </div>
              );
            }
            if (part.name === "compaction" && isCompactionProgress(part.data)) {
              return <CompactionProgressView key={block.key} progress={part.data} />;
            }
            return null;
          case "text": {
            if (!legacy || !call) return <AssistantText key={block.key} text={part.text} parts={presentation} partKey={block.key} />;
            const text = legacy.remaining.find(row => row.key === block.key)?.text;
            return <React.Fragment key={block.key}>
              {block.key === legacy.first && <>
                {legacy.intro.trim() && <ConversationMarkdown text={legacy.intro} />}
                <ReplayLink call={call} files={legacy.files} />
              </>}
              {text?.trim() && <AssistantText text={text} parts={legacy.remaining} partKey={block.key} />}
            </React.Fragment>;
          }
          case "tool-call": {
            const toolStatus = part.isError
              ? ({ type: "incomplete", reason: "error" } as const)
              : part.result !== undefined
              ? ({ type: "complete" } as const)
              : ({ type: "running" } as const);
            return (
              <React.Fragment key={block.key}>
                <UniversalMultimediaFallback
                  toolName={part.toolName}
                  toolCallId={part.toolCallId}
                  args={part.args as Record<string, unknown>}
                  result={part.result}
                  status={toolStatus}
                />
                <ToolElapsed toolCallId={part.toolCallId} active={part.result === undefined && !part.isError} />
              </React.Fragment>
            );
          }
          default:
            return null;
        }
      })}
    </>
  );
});

const AssistantText = React.memo(function AssistantText({text, parts, partKey}: {
  text: string;
  parts: {key: string; text: string}[];
  partKey: string;
}) {
  const imagesKey = useAuiState((state) => {
    const partsJson = state.message.content.filter(
      (part) => part.type === "tool-call" && part.result !== undefined
    );
    if (!partsJson.length) return "";
    const urls = new Set<string>(
      messageArtifacts({projectId:"",threadId:"",partsJson}).flatMap(item =>
        item.kind === "Artwork" && item.thumbnail ? [item.thumbnail] : [])
    );
    for (const part of partsJson) {
      const out = (part as {result?: Record<string, unknown>}).result;
      if (!out || typeof out !== "object") continue;
      const data = {...out, ...(out.structured as Record<string, unknown> | undefined)};
      for (const u of Array.isArray(data.urls) ? data.urls : []) {
        if (typeof u === "string") urls.add(u);
      }
      for (const it of Array.isArray(data.items) ? data.items : []) {
        if (it && typeof it === "object") {
          const rec = it as Record<string, unknown>;
          if (typeof rec.artUrl === "string") urls.add(rec.artUrl);
          if (typeof rec.url === "string") urls.add(rec.url);
        }
      }
      for (const m of Array.isArray(out.media) ? out.media : []) {
        if (m && typeof m === "object" && typeof (m as {url?: unknown}).url === "string") {
          urls.add((m as {url: string}).url);
        }
      }
      if (data.strokeDiff && typeof data.strokeDiff === "object") {
        const sd = data.strokeDiff as Record<string, unknown>;
        for (const k of ["diffUrl", "afterUrl", "beforeUrl"]) {
          if (typeof sd[k] === "string") urls.add(sd[k] as string);
        }
      }
    }
    return [...urls].join("\n");
  });
  const images = useMemo(() => (imagesKey ? imagesKey.split("\n") : []), [imagesKey]);
  return <ConversationMarkdown text={text} displayedImages={images} parts={parts} partKey={partKey}/>;
});

export const UserMessageView = React.memo(function UserMessageView() {
  const id = useAuiState(s => s.message.id);
  const access = useContext(ConversationAccessContext);
  const approval = useAuiState(({message, thread}) => {
    const [part] = message.content;
    if (message.content.length !== 1 || part?.type !== "text" || !part.text.includes(" from proposal ") ||
        message.attachments?.length) return;
    const index = thread.messages.findIndex(item => item.id === message.id);
    const prior = thread.messages[index - 1];
    if (prior?.role === "assistant") return artworkApprovalLabel(part.text, prior.content);
  });
  if (approval) return (
    <MessagePrimitive.Root data-message-id={id} className={studio.approvalReceipt}>
      {approval}
    </MessagePrimitive.Root>
  );
  const authorSub = access.authorByMessageId.get(id);
  const authorProfile = authorSub
    ? access.participants.find((p) => p.userSub === authorSub)
    : undefined;
  return (
    <MessagePrimitive.Root data-message-id={id} className={studio.userMessage}>
      {access.participants.length > 1 && authorProfile && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            marginBottom: 4,
            fontSize: 11.5,
            color: "#c5c2da",
          }}
        >
          <ConversantAvatar
            initials={authorProfile.avatarInitials}
            color={authorProfile.avatarColor}
            displayName={authorProfile.displayName}
            role={authorProfile.role}
            size={18}
          />
          <span>{authorProfile.displayName}</span>
        </div>
      )}
      <MessagePrimitive.Attachments components={{Attachment: AttachmentChip}} />
      <MessagePrimitive.Parts components={{data:{by_name:{artifactReference: ({data}) => isArtifactReference(data)
        ? <span aria-label={`Referenced ${data.kind} ${data.title}`} className={studio.sentAttachment}>{data.title}</span> : null}}}} />
    </MessagePrimitive.Root>
  );
});

const AssistantMessageView = React.memo(function AssistantMessageView() {
  const id = useAuiState(s => s.message.id);
  const running = useAuiState(s => s.message.status?.type === "running");
  const access = useContext(ConversationAccessContext);
  return (
    <MessagePrimitive.Root data-message-id={id} className={studio.assistantMessage}>
      <AssistantMessageContent />
      <ArtworkApproval />
      <WaitingForResponse />
      <ResponseOutcome />
      {!running && access.canManageSharing && (
        <div
          data-testid="message-moderation-actions"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            marginTop: 6,
            opacity: 0.65,
            fontSize: 11.5,
          }}
        >
          <button
            type="button"
            aria-label="Delete response"
            title="Delete this response"
            onClick={() => access.onDeleteMessage?.(id)}
            style={{
              background: "transparent",
              border: "none",
              color: "#b7b5c8",
              cursor: "pointer",
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "2px 4px",
            }}
          >
            <FiTrash2 size={12} aria-hidden="true" /> Delete
          </button>
          <button
            type="button"
            aria-label="Rewind to before this response"
            title="Rewind conversation to before this response"
            onClick={() => access.onRewindToMessage?.(id)}
            style={{
              background: "transparent",
              border: "none",
              color: "#b7b5c8",
              cursor: "pointer",
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "2px 4px",
            }}
          >
            <FiRotateCcw size={12} aria-hidden="true" /> Rewind
          </button>
        </div>
      )}
    </MessagePrimitive.Root>
  );
});

const conversationMessageComponents = {
  UserMessage: UserMessageView,
  AssistantMessage: AssistantMessageView,
};

export default ChatPane;
