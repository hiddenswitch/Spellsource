import {createServer, type IncomingMessage, type ServerResponse} from "node:http";
import type {AddressInfo} from "node:net";
import {expect, test, type Page} from "@playwright/test";
import {pipeUIMessageStreamToResponse, type UIMessageChunk} from "ai";
import {ChatRun, chunkStream, followRun, loadConversation, stopActiveRun} from "../../src/server/authoring/chat-runs";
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
  let model!: ReadableStreamDefaultController<UIMessageChunk>;
  let posts = 0;

  async function answer(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Expose-Headers", "*");
    if (req.method === "OPTIONS") return void res.writeHead(204, {"Access-Control-Allow-Methods": "*", "Access-Control-Allow-Headers": "*"}).end();
    const url = new URL(req.url!, "http://localhost");
    const threadId = "a1";
    const closed = new AbortController();
    res.on("close", () => closed.abort());
    if (url.pathname.endsWith("/stream-resume")) {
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
      if (!/^\/api\/authoring\/(chat|chat-stream|stream-resume)$/.test(url.pathname)) return send(input, init);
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
