/**
 * @jest-environment node
 */
import { readUIMessageStream, type UIMessageChunk } from "ai";
import { ChatRun, ChatRunActiveError, chunkStream, followRun, loadConversation, stopActiveRun } from "../../server/authoring/chat-runs";
import { restoreAuthoringMessages } from "../../lib/authoring-chat-history";
import type { AuthoringStreamEventRecord } from "../../lib/authoring-types";
import type { AuthoringChatMessageRecord } from "../../server/authoring/graphql-data-client";

let count = 0;

/** One conversation and its saved rows, with the same write rules as the database functions. */
function conversation() {
  const threadId = "thread-" + ++count, messageId = "message-" + count;
  const rows = new Map<string, AuthoringChatMessageRecord>();
  const events: AuthoringStreamEventRecord[] = [];
  const client = {
    appendStreamEvents: async (batch: AuthoringStreamEventRecord[]) => {
      for (const event of batch) {
        if (events.some(prior => prior.messageId === event.messageId && prior.seq === event.seq)) throw new Error("duplicate key");
        events.push(event);
      }
    },
    getStreamEvents: async (_thread: string, afterSeq: number, id: string) =>
      events.filter(event => event.messageId === id && event.seq > afterSeq),
    getThreadMessages: async () => [...rows.values()],
    upsertChatMessage: async (row: AuthoringChatMessageRecord) => {
      if (rows.has(row.id)) {
        const seq = Math.max(0, ...events.filter(event => event.messageId === row.id).map(event => event.seq)) + 1;
        events.push({ threadId, projectId: "project", messageId: row.id, seq, chunkJson: { type: "finish", status: row.status }, createdAt: "" });
      }
      rows.set(row.id, row);
    },
  };
  const row: AuthoringChatMessageRecord = {
    id: messageId, threadId, projectId: "project", authorSub: "designer", role: "assistant",
    partsJson: [], status: "STREAMING", createdAt: "2026-12-11T00:00:00Z",
  };
  rows.set(messageId, row);
  return { threadId, messageId, client, row, rows, events, options: { threadId, messageId, projectId: "project", gqlClient: client } };
}

function source() {
  let controller!: ReadableStreamDefaultController<UIMessageChunk>;
  const stream = new ReadableStream<UIMessageChunk>({ start(c) { controller = c; } });
  return { stream, send: (...chunks: UIMessageChunk[]) => chunks.forEach(chunk => controller.enqueue(chunk)), end: () => controller.close() };
}

const thought: UIMessageChunk[] = [
  { type: "start", messageId: "from-the-agent" },
  { type: "reasoning-start", id: "r1", providerMetadata: { openai: { itemId: "rs_secret" } } },
  { type: "reasoning-delta", id: "r1", delta: "**Choosing " },
  { type: "reasoning-delta", id: "r1", delta: "a palette**" },
  { type: "reasoning-end", id: "r1" },
];
const toolStart: UIMessageChunk[] = [
  { type: "tool-input-start", toolCallId: "t1", toolName: "generate_card_art_variations" },
  { type: "tool-input-available", toolCallId: "t1", toolName: "generate_card_art_variations", input: { brief: "crystal" } },
];
const toolEnd: UIMessageChunk = { type: "tool-output-available", toolCallId: "t1", output: { badge: "A1" } };
const answer: UIMessageChunk[] = [
  { type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "Here it is." }, { type: "text-end", id: "t" },
];

async function view(chunks: AsyncGenerator<UIMessageChunk>) {
  let message;
  for await (const next of readUIMessageStream({ stream: chunkStream(chunks) })) message = next;
  return message!;
}

async function complete(chat: ReturnType<typeof conversation>, run: ChatRun, stream: ReadableStream<UIMessageChunk>) {
  const status = await run.consume(stream);
  await chat.client.upsertChatMessage({ ...chat.row, status, partsJson: run.savedParts() });
  await run.finish();
  return status;
}

test("a refreshed browser replays the response from its start and follows it to the end", async () => {
  const chat = conversation(), agent = source();
  const run = await ChatRun.claim(chat.options);
  const done = complete(chat, run, agent.stream);
  agent.send(...thought, ...toolStart);
  // The first browser leaves while a tool runs.
  const first = new AbortController();
  for await (const chunk of (await followRun(chat.client, chat.threadId, chat.messageId, first.signal))!) {
    if (chunk.type === "tool-input-available") { first.abort(); break; }
  }
  const { messages, active } = await loadConversation(chat.client, chat.threadId, [chat.row]);
  expect(messages).toEqual([]);
  expect(active).toEqual({ messageId: chat.messageId, finishedToolCallIds: [] });

  const [tabOne, tabTwo] = [1, 2].map(async () => view((await followRun(chat.client, chat.threadId, active!.messageId))!));
  agent.send(toolEnd, ...answer, { type: "finish" });
  agent.end();
  expect(await done).toBe("COMPLETE");
  const message = await tabOne;
  expect(await tabTwo).toEqual(message);
  expect(message.id).toBe(chat.messageId);
  expect(message.parts).toMatchObject([
    { type: "reasoning", text: "**Choosing a palette**", state: "done" },
    { type: "tool-generate_card_art_variations", state: "output-available", output: { badge: "A1" } },
    { type: "text", text: "Here it is." },
  ]);
  expect(JSON.stringify(message)).not.toContain("rs_secret");
});

test("a response finishes and saves itself with no browser connected", async () => {
  const chat = conversation(), agent = source();
  const run = await ChatRun.claim(chat.options);
  agent.send(...thought, ...toolStart, toolEnd, ...answer, { type: "finish" });
  agent.end();
  await complete(chat, run, agent.stream);
  const { messages, active } = await loadConversation(chat.client, chat.threadId, [...chat.rows.values()]);
  expect(active).toBeNull();
  const [restored] = restoreAuthoringMessages(messages);
  expect(restored.parts.map(part => part.type)).toEqual(["reasoning", "dynamic-tool", "text"]);
  expect(restored.metadata!.activity!.t1.finishedAt).toBeGreaterThanOrEqual(restored.metadata!.activity!.t1.startedAt!);
  // A browser that read the ID just before the end still gets the whole response.
  expect((await view((await followRun(chat.client, chat.threadId, chat.messageId))!)).parts).toHaveLength(3);
});

test("Stop ends the response for every tab, keeps the partial answer and frees the chat", async () => {
  const chat = conversation(), agent = source();
  const run = await ChatRun.claim(chat.options);
  const done = complete(chat, run, agent.stream);
  agent.send(...answer.slice(0, 2), ...toolStart);
  const tab = view((await followRun(chat.client, chat.threadId, chat.messageId))!);
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(await stopActiveRun(chat.threadId, async () => false)).toBe(false);
  expect(run.signal.aborted).toBe(false);
  expect(await stopActiveRun(chat.threadId, async id => id === chat.messageId)).toBe(true);
  expect(await done).toBe("ABORTED");
  expect(await tab).toMatchObject({
    parts: [{ type: "text", text: "Here it is.", state: "done" }, { state: "output-error", errorText: "Stopped" }],
    metadata: { outcome: "stopped" },
  });
  expect(restoreAuthoringMessages([chat.rows.get(chat.messageId)!])[0]).toMatchObject({
    parts: [{ text: "Here it is." }, { state: "output-error", errorText: "Stopped" }], metadata: { outcome: "stopped" },
  });
  await (await ChatRun.claim({ ...chat.options, messageId: "next" })).finish();
});

test("one conversation runs one response at a time, and the next can start as soon as the last one ends", async () => {
  const chat = conversation(), agent = source();
  const run = await ChatRun.claim(chat.options);
  await expect(ChatRun.claim({ ...chat.options, messageId: "second" })).rejects.toBeInstanceOf(ChatRunActiveError);
  const done = complete(chat, run, agent.stream);
  agent.send(...answer, { type: "finish" });
  agent.end();
  for await (const chunk of run.read()) {
    if (chunk.type !== "finish") continue;
    expect(chat.rows.get(chat.messageId)!.status).toBe("COMPLETE");
    await (await ChatRun.claim({ ...chat.options, messageId: "second" })).finish();
  }
  await done;
});

test("a failure keeps what was streamed and marks the response", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
  const chat = conversation(), agent = source();
  const run = await ChatRun.claim(chat.options);
  agent.send(...answer, { type: "error", errorText: "upstream key sk-private was refused" }, { type: "finish" });
  agent.end();
  expect(await complete(chat, run, agent.stream)).toBe("ERROR");
  const message = await view(run.read());
  expect(message).toMatchObject({ parts: [{ text: "Here it is." }], metadata: { outcome: "failed" } });
  expect(JSON.stringify([message, chat.rows.get(chat.messageId)])).not.toContain("sk-private");
  error.mockRestore();
});

test("a response lost with its server is recovered from its saved progress", async () => {
  const chat = conversation();
  const lost: UIMessageChunk[] = [...thought, ...answer.slice(0, 2), ...toolStart];
  await chat.client.appendStreamEvents(lost.map((chunk, index) => ({ threadId: chat.threadId, projectId: "project", messageId: chat.messageId,
    seq: index + 1, createdAt: "", chunkJson: chunk as unknown as Record<string, unknown> })));
  const opened = await loadConversation(chat.client, chat.threadId, [chat.row]);
  expect(opened.active).toBeNull();
  expect(restoreAuthoringMessages(opened.messages)[0]).toMatchObject({
    parts: [{ type: "reasoning" }, { text: "Here it is." }, { state: "output-error", errorText: "Interrupted" }],
    metadata: { outcome: "interrupted" },
  });
  expect(chat.rows.get(chat.messageId)!.status).toBe("ERROR");
});

test("progress is saved in joined pieces without losing or repeating text", async () => {
  const chat = conversation(), agent = source();
  const run = await ChatRun.claim(chat.options);
  const words = Array.from({ length: 200 }, (_, index) => "word" + index + " ");
  agent.send({ type: "text-start", id: "t" }, ...words.map(delta => ({ type: "text-delta" as const, id: "t", delta })), { type: "text-end", id: "t" });
  agent.end();
  await complete(chat, run, agent.stream);
  expect(chat.events.length).toBeLessThan(20);
  expect(chat.events.map(event => event.chunkJson.delta ?? "").join("")).toBe(words.join(""));
});

test("progress retries only missing events after a partially acknowledged write", async () => {
  const chat = conversation();
  const append = chat.client.appendStreamEvents;
  jest.spyOn(chat.client, "appendStreamEvents").mockImplementationOnce(async batch => {
    await append(batch.slice(0, 1));
    throw new Error("lost acknowledgement");
  });
  const run = await ChatRun.claim(chat.options);
  answer.forEach(chunk => run.append(chunk));
  await run.flush();
  expect(chat.events.map(event => event.seq)).toEqual([1, 2, 3]);
  expect(chat.events.map(event => event.chunkJson)).toEqual(answer);
  await run.finish();
});

test("reconnecting immediately after claim yields an immediate start chunk and detects active runs before the DB row lands", async () => {
  const chat = conversation(), agent = source();
  // Simulate a refresh after ChatRun.claim() but before the STREAMING row is inserted into Postgres.
  chat.rows.delete(chat.messageId);
  const run = await ChatRun.claim(chat.options);

  const loaded = await loadConversation(chat.client, chat.threadId, []);
  expect(loaded.messages).toEqual([]);
  expect(loaded.active).toEqual({ messageId: chat.messageId, finishedToolCallIds: [] });

  const stream = await followRun(chat.client, chat.threadId, chat.messageId);
  expect(stream).not.toBeNull();

  // First chunk arrives immediately even though the agent has not emitted a single token yet.
  const first = await stream!.next();
  expect(first.done).toBe(false);
  expect(first.value).toEqual({ type: "start", messageId: chat.messageId });

  // Once the agent begins streaming (including its own start chunk), no duplicate start chunk is emitted.
  chat.rows.set(chat.messageId, chat.row);
  const done = complete(chat, run, agent.stream);
  agent.send(...thought, ...answer, { type: "finish" });
  agent.end();

  const rest: UIMessageChunk[] = [];
  for await (const chunk of stream!) rest.push(chunk);
  expect(await done).toBe("COMPLETE");
  expect(rest.filter(c => c.type === "start")).toHaveLength(0);
  expect(rest.some(c => c.type === "reasoning-start")).toBe(true);
  expect(rest.some(c => c.type === "text-delta" && c.delta === "Here it is.")).toBe(true);
  expect(rest.at(-1)?.type).toBe("finish");
});
