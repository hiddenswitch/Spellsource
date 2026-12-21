process.env.NEXT_RUNTIME = process.env.NEXT_RUNTIME || "nodejs";

import http from "node:http";
import next from "next";

const dev = process.env.NODE_ENV !== "production";
const listenHost = process.env.LISTEN_HOST || "0.0.0.0";
const port = Number(process.env.PORT || 3000);

const app = next({ dev, hostname: listenHost, port });
const handle = app.getRequestHandler();

await app.prepare();

const getUpgradeHandler = typeof app.getUpgradeHandler === "function" ? app.getUpgradeHandler() : null;

const server = http.createServer((req, res) => {
  void handle(req, res);
});

if (getUpgradeHandler) {
  server.on("upgrade", (req, socket, head) => {
    const pathname = (req.url || "").split("?")[0];
    if (pathname === "/api/authoring/besprited-ws") {
      return;
    }
    void getUpgradeHandler(req, socket, head);
  });
}

await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(port, listenHost, () => resolve(undefined));
});

// Warm the Next.js-compiled Besprited WebSocket upgrade listener on this HTTP server
// before traffic arrives so multi-replica pods accept /api/authoring/besprited-ws immediately.
try {
  const initRes = await fetch(`http://127.0.0.1:${port}/api/authoring/besprited-widget?init=1`);
  await initRes.body?.cancel();
} catch (err) {
  console.warn("[spellsource-web] Warning: could not pre-warm besprited-ws upgrade listener:", err);
}

console.log(`[spellsource-web] Ready on http://${listenHost}:${port} (dev=${dev})`);
