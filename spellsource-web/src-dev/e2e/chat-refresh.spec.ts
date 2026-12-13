import {createServer, type IncomingMessage, type ServerResponse} from "node:http";
import type {AddressInfo} from "node:net";
import {expect, test, type Page} from "@playwright/test";
import {pipeUIMessageStreamToResponse, type UIMessageChunk} from "ai";
import {ChatQueue} from "../../src/server/authoring/chat-queue";
import {activeMessageId, ChatRun, chunkStream, followRun, loadConversation, stopActiveRun} from "../../src/server/authoring/chat-runs";
import type {AuthoringChatMessageRecord} from "../../src/server/authoring/graphql-data-client";
import type {AuthoringStreamEventRecord} from "../../src/lib/authoring-types";

// The real response code with an in-memory database. The test plays the model.
async function startChatServer() {
  const rows: AuthoringChatMessageRecord[] = [];
  const events: AuthoringStreamEventRecord[] = [];
  const client = {
    appendStreamEvents: async (added: AuthoringStreamEventRecord[]) => { events.push(...added); return true; },
    getStreamEvents: async (_thread: string, after = 0, message?: string) => events.filter(event => event.seq > after && (!message || event.messageId === message)),
    getThreadMessages: async () => rows.map(row => ({...row})),
    upsertChatMessage: async (row: AuthoringChatMessageRecord) => {
      const index = rows.findIndex(saved => saved.id === row.id);
      if (index < 0) rows.push(row); else rows[index] = row;
      return row;
    },
  } as never as Parameters<typeof loadConversation>[0] & {appendStreamEvents: () => Promise<boolean>};
  const threadId = "a1";
  const queue = new ChatQueue(threadId, "tester");
  let current!: ChatRun;
  let model!: ReadableStreamDefaultController<UIMessageChunk>;
  let posts = 0;

  async function answer(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Expose-Headers", "*");
    if (req.method === "OPTIONS") return void res.writeHead(204, {"Access-Control-Allow-Methods": "*", "Access-Control-Allow-Headers": "*"}).end();
    const url = new URL(req.url!, "http://localhost");
    const closed = new AbortController();
    res.on("close", () => closed.abort());
    if (url.pathname.endsWith("/chat-queue")) {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = raw ? JSON.parse(raw) : {};
      if ((body.threadId ?? url.searchParams.get("threadId")) !== threadId) return void res.writeHead(404).end();
      if (req.method === "POST") {
        const {id, text, mode, messageId} = body;
        await queue.add(messageId, {id, text, mode});
      } else if (req.method === "DELETE") await queue.remove(body.id);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({pending: await queue.list(), activeId: await activeMessageId(threadId)}));
    } else if (url.pathname.endsWith("/stream-resume")) {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({threadId, ...await loadConversation(client, threadId, await client.getThreadMessages(threadId))}));
    } else if (req.method === "DELETE") {
      res.writeHead(await stopActiveRun(threadId, async () => true) ? 202 : 404).end();
    } else if (req.method === "GET") {
      const id = url.searchParams.get("messageId")!;
      const chunks = await followRun(client, threadId, id, closed.signal);
      if (!chunks) res.writeHead(204).end();
      else pipeUIMessageStreamToResponse({response: res, headers: {"x-resumable-stream-id": id}, stream: chunkStream(chunks)});
    } else {
      posts++;
      for await (const _ of req) { /* The message is fixed below. */ }
      const base = {threadId, projectId: "alpha", authorSub: "tester", createdAt: new Date().toISOString()};
      const row = {...base, id: "answer-" + posts, role: "assistant", partsJson: [], status: "STREAMING"} as never as AuthoringChatMessageRecord;
      await client.upsertChatMessage({...base, id: "ask-" + posts, role: "user", status: "COMPLETE", partsJson: [{type: "text", text: "Paint the owl."}]} as never);
      await client.upsertChatMessage(row);
      const run = await ChatRun.claim({threadId, projectId: "alpha", messageId: row.id, gqlClient: client as never});
      current = run;
      const stream = new ReadableStream<UIMessageChunk>({start: controller => { model = controller; }});
      void run.consume(stream).then(async status => {
        await client.upsertChatMessage({...row, partsJson: run.savedParts() as never, status});
        await run.finish();
      });
      pipeUIMessageStreamToResponse({response: res, headers: {"x-resumable-stream-id": row.id}, stream: chunkStream(run.read(closed.signal))});
    }
  }
  const server = createServer((req, res) => void answer(req, res).catch(error => { console.error(error); res.destroy(); }));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    say: (...chunks: UIMessageChunk[]) => chunks.forEach(chunk => model.enqueue(chunk)),
    end: () => { model.enqueue({type: "finish"}); model.close(); },
    // Let the test advance the model across tool steps and then a turn boundary.
    step: async () => {
      for (const data of await queue.takeSteers(current.messageId)) current.append({type: "data-followUp", data});
    },
    nextTurn: async () => {
      const data = await queue.nextTurn(current.messageId);
      if (data) current.append({type: "data-followUp", data});
    },
    posts: () => posts,
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

async function openChat(page: Page, origin: string) {
  const thread = {id: "a1", projectId: "alpha", projectTitle: "Workshop", title: "Owl", isArchived: false};
  await page.route("**/api/auth/session", route => route.fulfill({json: {user: {name: "Tester"}, token: {sub: "tester"}, expires: "2099-01-01"}}));
  await page.route("**/api/authoring/projects*", route => route.fulfill({json:
    new URL(route.request().url()).searchParams.get("view") === "conversations" ? {threads: [thread]}
      : {project: {id: "alpha", title: "Workshop", threads: [thread], chatThread: thread, headRevision: {cardsMap: {}}}, snapshots: []}}));
  // Sends the request to the chat server without buffering its response.
  await page.addInitScript(target => {
    const send = window.fetch;
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (!/^\/api\/authoring\/(chat|chat-queue|chat-stream|stream-resume)$/.test(url.pathname)) return send(input, init);
      return send(target + url.pathname + url.search, {method: init?.method, body: init?.body as string, signal: init?.signal, headers: {"Content-Type": "text/plain"}});
    };
  }, origin);
  await page.goto("/authoring/alpha?threadId=a1");
}

let server: Awaited<ReturnType<typeof startChatServer>>;
test.use({bypassCSP: true});
test.beforeEach(async () => { server = await startChatServer(); });
test.afterEach(() => server.close());

const send = async (page: Page) => {
  await page.getByRole("textbox", {name: "Message", exact: true}).fill("Paint the owl.");
  await page.getByRole("button", {name: "Send message"}).click();
  await expect.poll(server.posts).toBeGreaterThan(0);
};

test("review a saved artwork batch and approve it once after reload", async ({page}, info) => {
  await page.route("**/api/authoring/chat-queue*", route => route.fulfill({json:{pending:[],activeId:null}}));
  await openChat(page, server.origin);
  await send(page);
  const assignments = Array.from({length:17}, (_, i) => ({source:"A"+(i+1),cardKey:"minion_clockwork_owl_"+(i+1)}));
  server.say({type:"start"}, {type:"tool-input-available",toolCallId:"batch17",toolName:"upsert_cards",input:{}},
    {type:"tool-output-available",toolCallId:"batch17",output:{kind:"data-artworkConfirmation",change:{operation:"assign",assignments}}},
    {type:"text-start",id:"t"}, {type:"text-delta",id:"t",delta:"**Apply all 17 illustrations?**"}, {type:"text-end",id:"t"});
  server.end();
  const review = page.getByText("Review 17 artwork assignments");
  await expect(review).toBeVisible();
  await page.reload();
  await review.click();
  await expect(page.getByText("A17 → minion_clockwork_owl_17")).toBeAttached();
  await page.screenshot({path:info.outputPath("review-artwork.png")});
  await page.getByRole("button",{name:"Apply all 17"}).click();
  await expect.poll(server.posts).toBe(2);
  await expect(page.getByText("Apply all 17 artwork assignments from proposal batch17.")).toBeVisible();
  await expect(review).toHaveCount(0);
  server.say({type:"start"}, {type:"text-start",id:"t"}, {type:"text-delta",id:"t",delta:"Applied."}, {type:"text-end",id:"t"});
  server.end();
  await expect(page.getByText("Applied.")).toBeVisible();
});

test("a refresh keeps the thinking, the tools and the answer, and the rest keeps streaming", async ({page}) => {
  await openChat(page, server.origin);
  await send(page);
  server.say({type: "start"}, {type: "reasoning-start", id: "r"}, {type: "reasoning-delta", id: "r", delta: "**Choosing a silhouette**\n\nThe owl needs one strong shape."});
  await expect(page.getByRole("button", {name: "Choosing a silhouette"})).toBeVisible();

  await page.reload();
  await expect(page.getByRole("button", {name: "Choosing a silhouette"})).toBeVisible();
  await expect(page.getByRole("button", {name: "Stop response"})).toBeVisible();
  server.say({type: "reasoning-end", id: "r"}, {type: "tool-input-available", toolCallId: "search", toolName: "search_spellsource", input: {query: "owl"}});
  await expect(page.getByRole("button", {name: /Searching Spellsource/})).toBeVisible();
  server.say({type: "tool-output-available", toolCallId: "search", output: {}}, {type: "text-start", id: "t"}, {type: "text-delta", id: "t", delta: "A brass owl "});
  await expect(page.getByText("A brass owl")).toBeVisible();

  await page.reload();
  await expect(page.getByText("A brass owl")).toBeVisible();
  server.say({type: "text-delta", id: "t", delta: "on two old books."}, {type: "text-end", id: "t"});
  server.end();
  await expect(page.getByText("A brass owl on two old books.")).toHaveCount(1);
  await expect(page.getByRole("button", {name: "Send message"})).toBeVisible();
  await expect(page.getByRole("button", {name: /Thought for/})).toBeVisible();

  await page.reload();
  await expect(page.getByText("A brass owl on two old books.")).toHaveCount(1);
  await expect(page.getByText("Paint the owl.")).toHaveCount(1);
  await expect(page.getByRole("button", {name: /Thought for/})).toBeVisible();
  expect(server.posts()).toBe(1);
});

test("a response finishes while no page is open", async ({page}) => {
  await openChat(page, server.origin);
  await send(page);
  server.say({type: "start"}, {type: "text-start", id: "t"}, {type: "text-delta", id: "t", delta: "The owl "});
  await expect(page.getByText("The owl", {exact: true})).toBeVisible();
  await page.goto("about:blank");
  server.say({type: "text-delta", id: "t", delta: "was finished without you."}, {type: "text-end", id: "t"});
  server.end();
  await page.goto("/authoring/alpha?threadId=a1");
  await expect(page.getByText("The owl was finished without you.")).toHaveCount(1);
});

test("a second page sees the same response and can stop it for both", async ({page, context}) => {
  await openChat(page, server.origin);
  await send(page);
  server.say({type: "start"}, {type: "text-start", id: "t"}, {type: "text-delta", id: "t", delta: "Only the beginning"});
  const second = await context.newPage();
  await openChat(second, server.origin);
  await expect(second.getByText("Only the beginning")).toBeVisible();
  await second.getByRole("button", {name: "Stop response"}).click();
  for (const view of [page, second]) {
    await expect(view.getByText("Stopped", {exact: true})).toBeVisible();
    await expect(view.getByRole("button", {name: "Send message"})).toBeVisible();
  }
});

test("Enter steers the current answer and Queue waits for the next turn across refresh", async ({page}, info) => {
  await openChat(page, server.origin);
  await send(page);
  server.say({type: "start"}, {type: "text-start", id: "t"}, {type: "text-delta", id: "t", delta: "Drawing the owl."}, {type: "text-end", id: "t"});
  await expect(page.getByText("Drawing the owl.", {exact: true})).toBeVisible();

  const message = page.getByRole("textbox", {name: "Message", exact: true});
  const pending = page.locator("[data-queue-id]");
  const steer = "Give it copper wings.";
  const later = "Now draw the library.";
  await message.fill(steer);
  await expect(page.getByRole("button", {name: "Steer", exact: true})).toBeVisible();
  await message.press("Enter");
  await expect(message).toHaveValue("");
  await expect(pending.filter({hasText: steer})).toBeVisible();

  await message.fill(later);
  await page.screenshot({path: info.outputPath("steer-or-queue.png")});
  await page.getByRole("button", {name: "Queue", exact: true}).click();
  await expect(pending.filter({hasText: later})).toBeVisible();
  await message.fill("Discard this follow-up.");
  await message.press("Control+Enter");
  const discard = pending.filter({hasText: "Discard this follow-up."});
  await expect(discard).toContainText("Queued");
  await discard.getByRole("button", {name: "Remove message"}).click();
  await expect(pending).toHaveCount(2);

  await page.reload();
  await expect(page.getByText("Drawing the owl.", {exact: true})).toBeVisible();
  await expect(pending).toHaveCount(2);
  await expect(pending.filter({hasText: steer})).toContainText("Steering");
  await expect(pending.filter({hasText: later})).toContainText("Queued");
  await expect(page.getByRole("button", {name: "Stop response"})).toBeVisible();
  await page.screenshot({path: info.outputPath("pending-after-reload.png")});
  expect(server.posts()).toBe(1);

  // At the next model step only the steering message is consumed.
  await server.step();
  await expect(page.locator("[data-follow-up-id]").filter({hasText: steer})).toBeVisible();
  await expect(pending).toHaveCount(1);
  await expect(pending).toContainText(later);
  await server.nextTurn();
  await expect(page.locator("[data-follow-up-id]").filter({hasText: later})).toBeVisible();
  await expect(pending).toHaveCount(0);

  server.say({type: "text-start", id: "s"}, {type: "text-delta", id: "s", delta: "Shelves and books."}, {type: "text-end", id: "s"});
  server.end();
  await expect(page.getByText("Shelves and books.", {exact: true})).toBeVisible();
  await expect(page.getByRole("button", {name: "Send message"})).toBeVisible();
  await page.reload();
  for (const text of [steer, later, "Shelves and books."]) await expect(page.getByText(text, {exact: true})).toHaveCount(1);
  await expect(page.getByText("Discard this follow-up.")).toHaveCount(0);
  expect(server.posts()).toBe(1);
});
