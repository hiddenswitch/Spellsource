import type { ApolloClient } from "@apollo/client";
import type { ResumableClientStorage } from "@assistant-ui/react-ai-sdk";
import type { ChatTransport, UIMessage, UIMessageChunk } from "ai";
import {
  AuthoringChatStreamDocument,
  SendAuthoringChatMessageDocument,
} from "../__generated__/client";

export interface GraphQLAuthoringChatTransportOptions {
  client: ApolloClient;
  projectId: string;
  threadId: string;
  storage: ResumableClientStorage;
  getDimetricView?: () => boolean;
  onSent?: (messageId: string | null) => void;
}

/**
 * Pure Apollo Client GraphQL ChatTransport for `@assistant-ui/react-ai-sdk`:
 * - Sends user turns via `SendAuthoringChatMessageDocument` (`client.mutate`)
 * - Streams & resumes live chunks via `AuthoringChatStreamDocument` (`client.subscribe` over `GraphQLWsLink`)
 * Auth, WebSocket multiplexing, and caching are managed centrally by `ApolloClientProvider`.
 */
export class GraphQLAuthoringChatTransport implements ChatTransport<UIMessage> {
  private readonly activeStreamClosers = new Map<string, Set<() => void>>();

  constructor(private readonly opts: GraphQLAuthoringChatTransportOptions) {}

  /**
   * Cleanly closes an active/wedged client stream when out-of-band server polling
   * confirms the response has already completed on the server, avoiding false
   * "cancelled" UI status or bounced composer drafts.
   */
  forceCloseStream(messageId?: string | null): boolean {
    if (messageId) {
      const set = this.activeStreamClosers.get(messageId);
      if (set && set.size > 0) {
        this.activeStreamClosers.delete(messageId);
        for (const close of [...set]) close();
        return true;
      }
      return false;
    }
    let closedAny = false;
    for (const [, set] of [...this.activeStreamClosers.entries()]) {
      for (const close of [...set]) {
        close();
        closedAny = true;
      }
    }
    this.activeStreamClosers.clear();
    return closedAny;
  }

  private subscribeStream(
    threadId: string,
    messageId: string,
    abortSignal?: AbortSignal
  ): ReadableStream<UIMessageChunk> {
    let cleanup: (() => void) | null = null;

    return new ReadableStream<UIMessageChunk>({
      start: (controller) => {
        let closed = false;
        let lastSequence = 0;
        const unregisterCloser = () => {
          if (!cleanup) return;
          const set = this.activeStreamClosers.get(messageId);
          if (set) {
            set.delete(cleanup);
            if (set.size === 0) this.activeStreamClosers.delete(messageId);
          }
        };
        const finish = () => {
          if (closed) return;
          closed = true;
          unregisterCloser();
          try {
            controller.close();
          } catch {
            // Stream already closed
          }
        };

        const subscription = this.opts.client
          .subscribe({
            query: AuthoringChatStreamDocument,
            variables: { threadId, messageId },
          })
          .subscribe({
            next: (payload) => {
              if (closed) return;
              const event = payload.data?.authoringChatStream;
              const chunkJson = event?.chunkJson;
              if (!chunkJson) return;
              if (typeof event.sequence === "number" && event.sequence > 0) {
                if (event.sequence <= lastSequence) {
                  return;
                }
                lastSequence = event.sequence;
              }
              try {
                controller.enqueue(JSON.parse(chunkJson) as UIMessageChunk);
              } catch {
                // Ignore malformed chunk JSON
              }
            },
            error: (err) => {
              if (closed) return;
              closed = true;
              unregisterCloser();
              const error =
                err instanceof Error
                  ? err
                  : new Error(typeof err === "string" ? err : JSON.stringify(err));
              try {
                controller.error(error);
              } catch {
                // Already errored
              }
            },
            complete: () => {
              this.opts.storage.clear();
              finish();
            },
          });

        cleanup = () => {
          subscription.unsubscribe();
          finish();
        };

        let closers = this.activeStreamClosers.get(messageId);
        if (!closers) {
          closers = new Set();
          this.activeStreamClosers.set(messageId, closers);
        }
        closers.add(cleanup);

        if (abortSignal) {
          if (abortSignal.aborted) {
            cleanup();
          } else {
            abortSignal.addEventListener("abort", () => cleanup?.(), { once: true });
          }
        }
      },
      cancel: () => {
        cleanup?.();
      },
    });
  }

  async sendMessages(
    options: Parameters<ChatTransport<UIMessage>["sendMessages"]>[0]
  ): Promise<ReadableStream<UIMessageChunk>> {
    const retryOf = options.body && "retryOf" in options.body ? options.body.retryOf : undefined;
    const retry = options.trigger === "regenerate-message" && typeof retryOf === "string" && retryOf === options.messageId;
    // Old tool images can be several MiB each. The server already owns this
    // thread, including any steps that were saved during a reconnect.
    const last = options.messages.at(-1);
    const messages = last?.role === "user" && (retry || options.trigger === "submit-message")
      ? [{...last, metadata: retry ? {retryOf} : {loadHistory:true}}] : options.messages;
    this.opts.onSent?.(null);
    const result = await this.opts.client.mutate({
      mutation: SendAuthoringChatMessageDocument,
      variables: {
        input: {
          projectId: this.opts.projectId,
          threadId: this.opts.threadId,
          dimetricView: this.opts.getDimetricView?.() ?? false,
          messagesJson: JSON.stringify(messages),
        },
      },
      context: options.abortSignal
        ? { fetchOptions: { signal: options.abortSignal } }
        : undefined,
    });
    const started = result.data?.sendAuthoringChatMessage;
    if (!started) {
      throw new Error("GraphQL response contained no started run.");
    }
    if (!retry) this.opts.onSent?.(started.messageId);
    this.opts.storage.setStreamId(started.messageId);
    return this.subscribeStream(started.threadId, started.messageId, options.abortSignal);
  }

  async reconnectToStream(
    options: Parameters<ChatTransport<UIMessage>["reconnectToStream"]>[0]
  ): Promise<ReadableStream<UIMessageChunk> | null> {
    const messageId = this.opts.storage.getStreamId();
    if (!messageId) return null;
    return this.subscribeStream(this.opts.threadId, messageId, options.abortSignal);
  }
}
