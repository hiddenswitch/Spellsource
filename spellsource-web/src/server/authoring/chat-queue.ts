import {EventEmitter} from "node:events";
import type {FollowUp} from "../../lib/authoring-follow-up";
import {activeMessageId, redis, runKey} from "./chat-runs";

type Entry = FollowUp & {messageId: string};
interface State {
  pending: Entry[];
  received: string[];
  closed?: string;
}

const shared = globalThis as typeof globalThis & {
  spellsourceQueues?: Map<string, string>;
  spellsourceSteerEvents?: EventEmitter;
};
const local = shared.spellsourceQueues ??= new Map<string, string>();
const steerEvents = (shared.spellsourceSteerEvents ??= (() => {
  const em = new EventEmitter();
  em.setMaxListeners(200);
  return em;
})());

export const steerChannel = (threadId: string) => "spellsource:chat-steer:" + threadId;

export function notifyThreadSteer(threadId: string): void {
  steerEvents.emit(threadId);
  void redis()?.publish(steerChannel(threadId), "1").catch(() => undefined);
}

/**
 * Subscribe to real-time steering notifications for `threadId` across both local
 * process and multi-replica Redis pub/sub. Returns an idempotent unsubscribe handle.
 */
export function subscribeThreadSteers(threadId: string, onSteer: () => void): () => void {
  let closed = false;
  const handler = () => {
    if (!closed) onSteer();
  };
  steerEvents.on(threadId, handler);

  const baseClient = redis();
  const sub = baseClient ? baseClient.duplicate() : null;
  const channel = steerChannel(threadId);
  if (sub) {
    sub.on("error", () => undefined);
    sub.on("message", (ch: string) => {
      if (ch === channel) handler();
    });
    void sub.subscribe(channel).catch(() => undefined);
  }

  return () => {
    if (closed) return;
    closed = true;
    steerEvents.off(threadId, handler);
    if (sub) {
      void sub.unsubscribe(channel).catch(() => undefined).finally(() => {
        sub.disconnect();
      });
    }
  };
}

export class QueueError extends Error {}

/** Compare both the queue and the active lease. An edit racing the last step
 * either joins the run or leaves the user's draft intact in the composer. */
const compareAndSet = `
if ARGV[1] ~= '' and redis.call('GET',KEYS[1]) ~= ARGV[1] then return -1 end
if (redis.call('GET',KEYS[2]) or '') ~= ARGV[2] then return 0 end
redis.call('SET',KEYS[2],ARGV[3],'EX',86400)
return 1`;

export class ChatQueue {
  private readonly key: string;
  constructor(private readonly threadId: string, _userSub?: string) {
    // Shared across all collaborators on the same thread; each FollowUp carries its own authorSub.
    this.key = "spellsource:chat-queue:" + threadId;
  }

  private async read() {
    const client = redis();
    const raw = (client ? await client.get(this.key) : local.get(this.key)) ?? "";
    const state: State = raw ? JSON.parse(raw) : {pending: [], received: []};
    return {raw, state};
  }

  private async change<T>(messageId: string, update: (state: State) => T) {
    const client = redis();
    for (let attempt = 0; attempt < 20; attempt++) {
      const {raw, state} = await this.read();
      const value = update(state);
      const next = JSON.stringify(state);
      if (client) {
        const result = await client.eval(compareAndSet, 2, runKey(this.threadId), this.key, messageId, raw, next);
        if (result === 0) continue;
        if (result === -1) throw new QueueError("The response has ended. Send your message again.");
      } else {
        if (messageId && await activeMessageId(this.threadId) !== messageId) throw new QueueError("The response has ended. Send your message again.");
        if ((local.get(this.key) ?? "") !== raw) continue;
        local.set(this.key, next);
        if (state.closed === messageId || !messageId) {
          setTimeout(() => {
            if (local.get(this.key) === next) local.delete(this.key);
          }, 86_400_000).unref?.();
        }
      }
      return value;
    }
    throw new QueueError("The queue changed. Please try again.");
  }

  async list() { return (await this.read()).state.pending; }

  async add(messageId: string, item: FollowUp) {
    let added = false;
    await this.change(messageId, state => {
      if (state.received.includes(item.id)) return;
      if (messageId && state.closed === messageId) throw new QueueError("The response has ended. Send your message again.");
      if (state.pending.length >= 16) throw new QueueError("The queue is full. Remove a message first.");
      state.pending.push({...item, messageId});
      state.received = [...state.received.slice(-127), item.id];
      added = true;
    });
    if (added && item.mode === "steer") {
      notifyThreadSteer(this.threadId);
    }
  }

  remove(id: string, options?: { actorSub?: string; canModerateAll?: boolean }) {
    return this.change("", state => {
      const index = state.pending.findIndex(item => item.id === id);
      if (index < 0) throw new QueueError("This message has already left the queue.");
      const target = state.pending[index];
      if (
        options?.actorSub &&
        !options.canModerateAll &&
        target.authorSub &&
        target.authorSub !== options.actorSub
      ) {
        throw new QueueError("FORBIDDEN: Only the conversation owner can remove another collaborator's queued message.");
      }
      state.pending.splice(index, 1);
    });
  }

  removeByAuthor(authorSub: string): Promise<string[]> {
    return this.change("", state => {
      const removed: string[] = [];
      state.pending = state.pending.filter(item => {
        if (item.authorSub === authorSub) {
          removed.push(item.id);
          return false;
        }
        return true;
      });
      return removed;
    });
  }

  takeSteers(messageId: string, options?: {unboundOnly?: boolean}) {
    return this.change(messageId, state => {
      const ready = state.pending.filter(item =>
        item.mode === "steer" &&
        (options?.unboundOnly ? item.messageId === "" : item.messageId === messageId || item.messageId === "")
      );
      state.pending = state.pending.filter(item => !ready.includes(item));
      return ready;
    });
  }

  /** Steers with no more tool calls become ordinary follow-ups. Stopped
   * responses retain their own pending entries until edited or removed.
   * When `forAuthorSub` is set, only dequeues entries authored by that user (or unattributed legacy entries)
   * so another collaborator's queued turn never executes inside the initiator's sandbox. */
  nextTurn(messageId: string, options?: { forAuthorSub?: string }) {
    return this.change(messageId, state => {
      const index = state.pending.findIndex(
        item =>
          (item.messageId === messageId || item.messageId === "") &&
          (!options?.forAuthorSub || !item.authorSub || item.authorSub === options.forAuthorSub),
      );
      if (index >= 0) return state.pending.splice(index, 1)[0];
      state.closed = messageId;
      return undefined;
    });
  }
}

/** Mastra calls prepareStep once before generation and again after executing
 * the preceding step's tools. Deliver pre-start unbound steers immediately on
 * step 0 and bound steers at each tool boundary. */
export function steeringStep(
  queue: ChatQueue,
  messageId: string,
  signal: AbortSignal,
  deliver: (item: FollowUp) => void,
  options?: { initiatorSub?: string },
) {
  return async ({stepNumber, messageList}: import("@mastra/core/processors").ProcessInputStepArgs) => {
    if (signal.aborted) return;
    const ready = await queue.takeSteers(messageId, {unboundOnly: !stepNumber});
    for (const item of ready) {
      const isCollaboratorSteer =
        Boolean(options?.initiatorSub) &&
        Boolean(item.authorSub) &&
        item.authorSub !== options?.initiatorSub;
      const content = isCollaboratorSteer
        ? `[Steer from ${item.authorDisplayName?.trim() || item.authorSub}]: ${item.text}`
        : item.text;
      messageList.add({role:"user", content}, "input");
      deliver(item);
    }
  };
}
