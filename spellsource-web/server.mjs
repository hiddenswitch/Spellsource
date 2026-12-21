process.env.NEXT_RUNTIME = process.env.NEXT_RUNTIME || "nodejs";

import http from "node:http";
import next from "next";

const BESPRITED_WS_PATHNAME = "/api/authoring/besprited-ws";
const HANDLER_SYMBOL = Symbol.for("spellsource.bespritedWsUpgradeHandler");
const CUSTOM_DISPATCHER_SYMBOL = Symbol.for("spellsource.customUpgradeDispatcher");

const dev = process.env.NODE_ENV !== "production";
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
  void handle(req, res);
});
server[CUSTOM_DISPATCHER_SYMBOL] = true;

async function warmBespritedUpgradeHandler() {
  const initRes = await fetch(`http://127.0.0.1:${port}/api/authoring/besprited-widget?init=1`);
  await initRes.body?.cancel();
}

server.on("upgrade", (req, socket, head) => {
  const pathname = (req.url || "").split("?")[0];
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

console.log(`[spellsource-web] Ready on http://${listenHost}:${port} (dev=${dev})`);
