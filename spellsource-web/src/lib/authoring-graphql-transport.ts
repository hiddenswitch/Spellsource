import type { ResumableClientStorage } from "@assistant-ui/react-ai-sdk";
import type { ChatTransport, UIMessage, UIMessageChunk } from "ai";
import { createClient } from "graphql-ws";
import {
  executeAuthoringGraphQL,
  resolveAuthoringGraphQLWsEndpoint,
} from "./authoring-graphql-client";

const SEND_CHAT_MUTATION = `mutation SendAuthoringChatMessage($input: SendAuthoringChatMessageInput!) {
  sendAuthoringChatMessage(input: $input) {
    threadId
    messageId
  }
}`;

const STREAM_CHAT_SUBSCRIPTION = `subscription AuthoringChatStream($threadId: ID!, $messageId: ID!) {
  authoringChatStream(threadId: $threadId, messageId: $messageId) {
    sequence
    chunkJson
  }
}`;

export interface GraphQLAuthoringChatTransportOptions {
  projectId: string;
  threadId: string;
  storage: ResumableClientStorage;
  getAccessToken: () => string | undefined;
  getDimetricView?: () => boolean;
  graphqlEndpoint?: string;
  wsEndpoint?: string;
  webSocketImpl?: unknown;
}

/**
 * Pure GraphQL ChatTransport for `@assistant-ui/react-ai-sdk`:
 * - Sends user turns via `mutation sendAuthoringChatMessage`
 * - Streams & resumes live chunks via `graphql-ws` `subscription authoringChatStream`
 * Zero REST `/api/authoring/chat` or SSE proxy hops required.
 */
export class GraphQLAuthoringChatTransport implements ChatTransport<UIMessage> {
  constructor(private readonly opts: GraphQLAuthoringChatTransportOptions) {}

  private subscribeStream(
    threadId: string,
    messageId: string,
    abortSignal?: AbortSignal
  ): ReadableStream<UIMessageChunk> {
    const accessToken = this.opts.getAccessToken();
    const wsUrl = this.opts.wsEndpoint || resolveAuthoringGraphQLWsEndpoint(accessToken);
    let disposeClient: (() => void) | null = null;

    return new ReadableStream<UIMessageChunk>({
      start: (controller) => {
        const client = createClient({
          url: wsUrl,
          ...(this.opts.webSocketImpl ? { webSocketImpl: this.opts.webSocketImpl } : {}),
          connectionParams: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
          lazy: false,
        });

        let closed = false;
        const finish = () => {
          if (closed) return;
          closed = true;
          try {
            controller.close();
          } catch {
            // Stream already closed
          }
          void Promise.resolve(client.dispose()).catch(() => undefined);
        };

        const unsubscribe = client.subscribe(
          {
            query: STREAM_CHAT_SUBSCRIPTION,
            variables: { threadId, messageId },
          },
          {
            next: (payload) => {
              if (closed) return;
              const item = (
                payload.data as { authoringChatStream?: { chunkJson?: string } } | undefined
              )?.authoringChatStream;
              if (!item?.chunkJson) return;
              try {
                controller.enqueue(JSON.parse(item.chunkJson) as UIMessageChunk);
              } catch {
                // Ignore malformed chunk JSON
              }
            },
            error: (err) => {
              if (closed) return;
              closed = true;
              const error =
                err instanceof Error
                  ? err
                  : new Error(typeof err === "string" ? err : JSON.stringify(err));
              try {
                controller.error(error);
              } catch {
                // Already errored
              }
              void Promise.resolve(client.dispose()).catch(() => undefined);
            },
            complete: () => {
              this.opts.storage.clear();
              finish();
            },
          }
        );

        disposeClient = () => {
          unsubscribe();
          finish();
        };

        if (abortSignal) {
          if (abortSignal.aborted) {
            disposeClient();
          } else {
            abortSignal.addEventListener("abort", () => disposeClient?.(), { once: true });
          }
        }
      },
      cancel: () => {
        disposeClient?.();
      },
    });
  }

  async sendMessages(
    options: Parameters<ChatTransport<UIMessage>["sendMessages"]>[0]
  ): Promise<ReadableStream<UIMessageChunk>> {
    const accessToken = this.opts.getAccessToken();
    const data = await executeAuthoringGraphQL<{
      sendAuthoringChatMessage: { threadId: string; messageId: string };
    }>(
      SEND_CHAT_MUTATION,
      {
        input: {
          projectId: this.opts.projectId,
          threadId: this.opts.threadId,
          dimetricView: this.opts.getDimetricView?.() ?? false,
          messagesJson: JSON.stringify(options.messages),
        },
      },
      {
        signal: options.abortSignal,
        endpoint: this.opts.graphqlEndpoint,
        accessToken,
      }
    );
    const { threadId, messageId } = data.sendAuthoringChatMessage;
    this.opts.storage.setStreamId(messageId);
    return this.subscribeStream(threadId, messageId, options.abortSignal);
  }

  async reconnectToStream(
    options: Parameters<ChatTransport<UIMessage>["reconnectToStream"]>[0]
  ): Promise<ReadableStream<UIMessageChunk> | null> {
    const messageId = this.opts.storage.getStreamId();
    if (!messageId) return null;
    return this.subscribeStream(this.opts.threadId, messageId, options.abortSignal);
  }
}
