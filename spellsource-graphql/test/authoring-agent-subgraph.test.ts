import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { buildSchema, execute, graphql, parse, subscribe } from "graphql";
import { useServer } from "graphql-ws/use/ws";
import { WebSocketServer } from "ws";
import { createRemoteSubschema } from "../src/schema/remote-subschema";
import { addGraphqlCorsHeaders } from "../src/apollo-server";

test("createRemoteSubschema stitches remote HTTP queries & graphql-ws subscriptions with Bearer auth", async () => {
  const remoteSchema = buildSchema(`
    type Query {
      authoringAgentStatus: String!
    }
    type Subscription {
      authoringChatStream(threadId: ID!): String!
    }
  `);

  let observedHttpAuth = "";
  let observedWsAuth = "";

  const rootValue = {
    authoringAgentStatus: (_args: unknown, ctx: { auth: string }) => {
      observedHttpAuth = ctx.auth;
      return "ok-from-subgraph";
    },
    authoringChatStream: async function* (args: { threadId: string }, ctx: { auth: string }) {
      observedWsAuth = ctx.auth;
      yield { authoringChatStream: `chunk-1:${args.threadId}` };
      yield { authoringChatStream: `chunk-2:${args.threadId}` };
    },
  };

  const wss = new WebSocketServer({ noServer: true });
  const wsCleanup = useServer(
    {
      schema: remoteSchema,
      roots: { subscription: rootValue },
      execute,
      subscribe,
      context: (ctx) => ({
        auth: String((ctx.connectionParams as Record<string, unknown> | undefined)?.Authorization ?? ""),
      }),
    },
    wss
  );

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      query: string;
      variables?: Record<string, unknown>;
      operationName?: string;
    };
    const result = await graphql({
      schema: remoteSchema,
      source: body.query,
      rootValue,
      contextValue: { auth: String(req.headers.authorization ?? "") },
      variableValues: body.variables,
      operationName: body.operationName,
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(result));
  });
  server.on("upgrade", (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;

  try {
    const subschema = await createRemoteSubschema({
      name: "Test Authoring Agent",
      httpEndpoint: `http://127.0.0.1:${port}/graphql`,
      wsEndpoint: `ws://127.0.0.1:${port}/subscriptions`,
      retryAttempts: 2,
      retryDelayMs: 50,
    });

    const queryResult = await graphql({
      schema: subschema,
      source: "{ authoringAgentStatus }",
      contextValue: { token: "jwt-http-123" },
    });
    assert.equal(queryResult.errors, undefined);
    assert.equal(queryResult.data?.authoringAgentStatus, "ok-from-subgraph");
    assert.equal(observedHttpAuth, "Bearer jwt-http-123");

    const sub = await subscribe({
      schema: subschema,
      document: parse(`subscription { authoringChatStream(threadId: "t-42") }`),
      contextValue: { token: "jwt-ws-456" },
    });
    assert.ok(Symbol.asyncIterator in sub, "expected async iterable subscription");
    const items: string[] = [];
    for await (const item of sub as AsyncIterable<{ data?: { authoringChatStream?: string } }>) {
      if (item.data?.authoringChatStream) items.push(item.data.authoringChatStream);
    }
    assert.deepEqual(items, ["chunk-1:t-42", "chunk-2:t-42"]);
    assert.equal(observedWsAuth, "Bearer jwt-ws-456");
  } finally {
    await wsCleanup.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("addGraphqlCorsHeaders allows https://spellsource.com and handles OPTIONS preflight", () => {
  // Match the headers Unity sends during authenticated account restoration.
  const requested = ["accept", "authorization", "content-type", "traceparent", "uber-trace-id"];
  const headers: Record<string, string> = {};
  let statusCode = 0;
  let ended = false;
  let nextCalled = false;

  addGraphqlCorsHeaders(
    { method: "OPTIONS", headers: {
      origin: "https://spellsource.com",
      "access-control-request-method": "POST",
      "access-control-request-headers": requested.join(","),
    } } as never,
    {
      setHeader: (k: string, v: string) => {
        headers[k.toLowerCase()] = v;
      },
      status: (code: number) => {
        statusCode = code;
        return { end: () => { ended = true; } };
      },
    } as never,
    () => {
      nextCalled = true;
    }
  );

  assert.equal(headers["access-control-allow-origin"], "https://spellsource.com");
  const allowed = headers["access-control-allow-headers"].toLowerCase().split(/,\s*/);
  for (const header of requested) assert.ok(allowed.includes(header), `Unity preflight blocked ${header}`);
  assert.equal(statusCode, 204);
  assert.equal(ended, true);
  assert.equal(nextCalled, false);
});
