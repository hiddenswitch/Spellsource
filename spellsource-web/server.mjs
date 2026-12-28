process.env.NEXT_RUNTIME = process.env.NEXT_RUNTIME || "nodejs";

const dev = process.env.NODE_ENV !== "production";

// Register OpenTelemetry NodeSDK (HttpInstrumentation / UndiciInstrumentation) BEFORE
// importing node:http or next so incoming requests to our custom HTTP server produce
// true root SPAN_KIND_SERVER spans and flush promptly through tail-sampling.
if (!dev) {
  try {
    const instrumentation = await import("./.next/server/instrumentation.js");
    const registerFn = instrumentation.register ?? instrumentation.default?.register;
    if (typeof registerFn === "function") {
      await registerFn();
    }
  } catch (err) {
    console.warn("[spellsource-web] Warning: pre-http instrumentation register skipped:", err);
  }
}

const { default: http } = await import("node:http");
const { default: https } = await import("node:https");
const { default: next } = await import("next");

const BESPRITED_WS_PATHNAME = "/api/authoring/besprited-ws";
const GRAPHQL_WS_PATHNAME = "/subscriptions";
const AGENT_UPSTREAM_URL = (process.env.AUTHORING_AGENT_UPSTREAM_URL || "").trim().replace(/\/+$/, "");
const AGENT_PROXY_PREFIXES = [
  "/api/authoring/chat",
  "/api/authoring/chat-stream",
  "/api/authoring/stream-resume",
  "/api/authoring/chat-queue",
  "/api/authoring/bulk-recode",
  "/api/authoring/stop",
  "/api/mcp",
];
const HANDLER_SYMBOL = Symbol.for("spellsource.bespritedWsUpgradeHandler");
const GRAPHQL_WS_SYMBOL = Symbol.for("spellsource.authoringGraphQLWsServer");
const CUSTOM_DISPATCHER_SYMBOL = Symbol.for("spellsource.customUpgradeDispatcher");

function proxyToAgentUpstream(req, res) {
  const targetUrl = new URL(AGENT_UPSTREAM_URL + (req.url || "/"));
  const transport = targetUrl.protocol === "https:" ? https : http;
  const headers = {
    ...req.headers,
    host: targetUrl.host,
    ...(req.headers.host ? { "x-forwarded-host": req.headers.host } : {}),
  };
  const upstreamReq = transport.request(
    {
      protocol: targetUrl.protocol,
      hostname: targetUrl.hostname,
      port: targetUrl.port || (targetUrl.protocol === "https:" ? 443 : 80),
      path: targetUrl.pathname + targetUrl.search,
      method: req.method,
      headers,
      timeout: 0,
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    }
  );
  upstreamReq.setTimeout(0);
  upstreamReq.on("error", (err) => {
    console.error("[spellsource-web] Agent upstream proxy error:", err);
    if (!res.headersSent) {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Authoring agent backend unavailable" }));
    } else {
      res.end();
    }
  });
  req.on("close", () => {
    if (!upstreamReq.destroyed && !res.writableEnded) upstreamReq.destroy();
  });
  req.pipe(upstreamReq);
}

const listenHost = process.env.LISTEN_HOST || "0.0.0.0";
const port = Number(process.env.PORT || 3000);

const app = next({ dev, hostname: listenHost, port });
const handle = app.getRequestHandler();

await app.prepare();

// Prevent NextCustomServer.setupWebSocketHandler from lazily attaching a competing
// server.on("upgrade") listener that calls socket.end() on /api/authoring/besprited-ws
// while async Redis/session verification is in flight.
if ("didWebSocketSetup" in app) {
  app.didWebSocketSetup = true;
}

const getUpgradeHandler = typeof app.getUpgradeHandler === "function" ? app.getUpgradeHandler() : null;

const server = http.createServer((req, res) => {
  if (AGENT_UPSTREAM_URL) {
    const pathname = (req.url || "").split("?")[0];
    if (AGENT_PROXY_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + "/"))) {
      proxyToAgentUpstream(req, res);
      return;
    }
  }
  void handle(req, res);
});
// Allow long-running authoring SSE streams & multi-step tool turns without Node's 5m request timeout.
server.requestTimeout = 0;
server.headersTimeout = 0;
server.keepAliveTimeout = 65_000;
server[CUSTOM_DISPATCHER_SYMBOL] = true;

async function warmBespritedUpgradeHandler() {
  const initRes = await fetch(`http://127.0.0.1:${port}/api/authoring/besprited-widget?init=1`);
  await initRes.body?.cancel();
}

async function warmGraphQLSubscriptionsHandler() {
  const initRes = await fetch(`http://127.0.0.1:${port}/api/graphql?init=1`);
  await initRes.body?.cancel();
}

server.on("upgrade", (req, socket, head) => {
  const pathname = (req.url || "").split("?")[0];
  if (pathname === GRAPHQL_WS_PATHNAME) {
    void (async () => {
      try {
        if (!server[GRAPHQL_WS_SYMBOL]) {
          await warmGraphQLSubscriptionsHandler();
        }
        const wss = server[GRAPHQL_WS_SYMBOL];
        if (wss && typeof wss.handleUpgrade === "function") {
          wss.handleUpgrade(req, socket, head, (ws) => {
            wss.emit("connection", ws, req);
          });
        } else {
          socket.destroy();
        }
      } catch {
        socket.destroy();
      }
    })();
    return;
  }
  if (pathname === BESPRITED_WS_PATHNAME) {
    void (async () => {
      try {
        if (typeof server[HANDLER_SYMBOL] !== "function") {
          await warmBespritedUpgradeHandler();
        }
        const bespritedHandler = server[HANDLER_SYMBOL];
        if (typeof bespritedHandler === "function") {
          await bespritedHandler(req, socket, head);
        } else {
          socket.destroy();
        }
      } catch {
        socket.destroy();
      }
    })();
    return;
  }
  if (getUpgradeHandler) {
    void getUpgradeHandler(req, socket, head);
  }
});

await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(port, listenHost, () => resolve(undefined));
});

try {
  await warmBespritedUpgradeHandler();
} catch (err) {
  console.warn("[spellsource-web] Warning: could not pre-warm besprited-ws upgrade listener:", err);
}

try {
  await warmGraphQLSubscriptionsHandler();
} catch (err) {
  console.warn("[spellsource-web] Warning: could not pre-warm GraphQL subscriptions listener:", err);
}

console.log(`[spellsource-web] Ready on http://${listenHost}:${port} (dev=${dev})`);

const DRAINING_SYMBOL = Symbol.for("spellsource.draining");
const ACTIVE_RUNS_SYMBOL = Symbol.for("spellsource.activeChatRuns");

let shuttingDown = false;
function handleShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  globalThis[DRAINING_SYMBOL] = true;
  const activeRuns = globalThis[ACTIVE_RUNS_SYMBOL];
  const initialCount = activeRuns instanceof Set ? activeRuns.size : 0;
  console.log(`[spellsource-web] Received ${signal}; draining (${initialCount} active chat runs)...`);

  let httpClosed = false;
  server.close(() => {
    httpClosed = true;
  });

  const poll = setInterval(() => {
    const remaining = activeRuns instanceof Set ? activeRuns.size : 0;
    if (remaining === 0 && httpClosed) {
      clearInterval(poll);
      console.log("[spellsource-web] All active chat runs drained; exiting cleanly.");
      process.exit(0);
    }
  }, 500);
  poll.unref();
}

process.on("SIGTERM", () => handleShutdown("SIGTERM"));
process.on("SIGINT", () => handleShutdown("SIGINT"));
