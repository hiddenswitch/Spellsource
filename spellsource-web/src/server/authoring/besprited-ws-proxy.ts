import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import type { NextApiRequest } from "next";
import WebSocket, { WebSocketServer } from "ws";
import { getSessionDirect } from "../../pages/api/auth/[...nextauth]";
import { verifyKeycloakExchangedJwt } from "../keycloak-token-exchange";
import {
  isValidWidgetSessionId,
  readOwnedBespritedWidgetGrant,
} from "./besprited-widget-grants";
import { KubernetesAuthoringSandboxClient } from "./k8s-sandbox-client";

const BESPRITED_WS_PATHNAME = "/api/authoring/besprited-ws";
const MAX_WS_PAYLOAD_BYTES = 36 * 1024 * 1024;

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: MAX_WS_PAYLOAD_BYTES,
  handleProtocols(protocols) {
    return protocols.has("besprited.v1") ? "besprited.v1" : false;
  },
});

function rejectHttpUpgrade(socket: Duplex, statusCode: number, reason: string): void {
  try {
    socket.write(
      `HTTP/1.1 ${statusCode} ${reason}\r\n` +
        "Connection: close\r\n" +
        "Content-Type: text/plain; charset=utf-8\r\n" +
        `Content-Length: ${Buffer.byteLength(reason)}\r\n\r\n` +
        reason
    );
  } catch {
    // ignore socket write error
  } finally {
    socket.destroy();
  }
}

function parseRawCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const rawVal = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

export function isBespritedWsUpgradeRequest(req: IncomingMessage): boolean {
  const rawUrl = req.url ?? "";
  const pathname = rawUrl.split("?")[0];
  return pathname === BESPRITED_WS_PATHNAME;
}

export async function handleBespritedWebSocketUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer
): Promise<boolean> {
  if (!isBespritedWsUpgradeRequest(req)) {
    return false;
  }

  try {
    const parsedUrl = new URL(req.url ?? BESPRITED_WS_PATHNAME, "http://localhost");
    const widgetSessionId = parsedUrl.searchParams.get("session") ?? "";
    const queryAccessToken = parsedUrl.searchParams.get("access_token") ?? "";
    const authHeader =
      typeof req.headers.authorization === "string" ? req.headers.authorization : "";
    const headerBearerToken = authHeader.toLowerCase().startsWith("bearer ")
      ? authHeader.slice(7).trim()
      : "";
    const explicitJwt = queryAccessToken || headerBearerToken;

    if (!isValidWidgetSessionId(widgetSessionId)) {
      rejectHttpUpgrade(socket, 400, "Invalid Besprited widget session");
      return true;
    }

    let userSub: string | null = null;
    if (explicitJwt) {
      const verified = await verifyKeycloakExchangedJwt(explicitJwt, "besprited");
      if (!verified) {
        rejectHttpUpgrade(socket, 401, "Invalid or expired Keycloak token");
        return true;
      }
      userSub = verified.sub;
    } else {
      const apiReq = req as unknown as NextApiRequest & {
        cookies?: Record<string, string>;
      };
      if (!apiReq.cookies) {
        apiReq.cookies = parseRawCookies(req.headers.cookie);
      }
      const session = await getSessionDirect(apiReq);
      userSub = session?.token?.sub ?? null;
    }

    if (!userSub) {
      rejectHttpUpgrade(socket, 401, "Authentication required");
      return true;
    }

    const grant = await readOwnedBespritedWidgetGrant(widgetSessionId, userSub);
    if (!grant) {
      rejectHttpUpgrade(socket, 404, "Besprited widget session unavailable");
      return true;
    }

    wss.handleUpgrade(req, socket, head, async (clientWs) => {
      let closed = false;
      const prebuffered: Array<{ data: Buffer; isBinary: boolean }> = [];
      let upstreamReady = false;
      let sendUpstream: ((payload: Buffer, isBinary: boolean) => void) | undefined;
      let closeUpstream: (() => void) | undefined;

      const teardown = (code = 1011, reason = "Document tunnel closed") => {
        if (closed) return;
        closed = true;
        closeUpstream?.();
        try {
          if (
            clientWs.readyState === WebSocket.OPEN ||
            clientWs.readyState === WebSocket.CONNECTING
          ) {
            clientWs.close(code, reason.slice(0, 120));
          }
        } catch {
          clientWs.terminate();
        }
      };

      clientWs.on("message", (raw: WebSocket.RawData, isBinary: boolean) => {
        if (closed) return;
        const buf = Buffer.isBuffer(raw)
          ? raw
          : Array.isArray(raw)
          ? Buffer.concat(raw)
          : Buffer.from(raw as ArrayBuffer);
        if (upstreamReady && sendUpstream) {
          sendUpstream(buf, isBinary);
        } else if (prebuffered.length < 32) {
          prebuffered.push({ data: buf, isBinary });
        } else {
          teardown(1008, "Pre-handshake buffer exceeded");
        }
      });

      clientWs.on("close", () => {
        closed = true;
        closeUpstream?.();
      });

      clientWs.on("error", () => {
        closed = true;
        closeUpstream?.();
      });

      try {
        if (grant.localBackendOrigin) {
          const localWsUrl = `${grant.localBackendOrigin.replace(/^http/, "ws")}${grant.wsPath}`;
          const upstreamWs = new WebSocket(localWsUrl, ["besprited.v1"], {
            maxPayload: MAX_WS_PAYLOAD_BYTES,
          });
          closeUpstream = () => {
            try {
              upstreamWs.close();
            } catch {
              upstreamWs.terminate();
            }
          };
          upstreamWs.on("open", () => {
            if (closed) {
              closeUpstream?.();
              return;
            }
            sendUpstream = (payload, isBinary) => {
              if (upstreamWs.readyState === WebSocket.OPEN) {
                upstreamWs.send(payload, { binary: isBinary });
              }
            };
            upstreamReady = true;
            for (const item of prebuffered.splice(0)) {
              sendUpstream(item.data, item.isBinary);
            }
          });
          upstreamWs.on("message", (raw: WebSocket.RawData, isBinary: boolean) => {
            if (closed || clientWs.readyState !== WebSocket.OPEN) return;
            const buf = Buffer.isBuffer(raw)
              ? raw
              : Array.isArray(raw)
              ? Buffer.concat(raw)
              : Buffer.from(raw as ArrayBuffer);
            clientWs.send(buf, { binary: isBinary });
          });
          upstreamWs.on("close", (code) => {
            teardown(code >= 1000 && code <= 4999 ? code : 1000, "Backend closed");
          });
          upstreamWs.on("error", () => {
            teardown(1011, "Local Besprited backend unavailable");
          });
        } else {
          const sandboxClient = new KubernetesAuthoringSandboxClient({
            userSub: grant.userSub,
            projectId: grant.projectId,
          });
          const tunnel = await sandboxClient.openPodBespritedWebSocketTunnel(grant.podPort);
          closeUpstream = () => tunnel.close();
          if (closed) {
            tunnel.close();
            return;
          }
          tunnel.onPodMessage((payload, isBinary) => {
            if (!closed && clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(payload, { binary: isBinary });
            }
          });
          tunnel.onClose(() => {
            teardown(1000, "Sandbox document server closed");
          });
          sendUpstream = (payload, isBinary) => tunnel.sendToPod(payload, isBinary);
          upstreamReady = true;
          for (const item of prebuffered.splice(0)) {
            sendUpstream(item.data, item.isBinary);
          }
        }
      } catch (err) {
        teardown(
          1011,
          err instanceof Error ? err.message : "Failed to connect sandbox Besprited tunnel"
        );
      }
    });
  } catch {
    rejectHttpUpgrade(socket, 500, "Upgrade error");
  }
  return true;
}

const ATTACHED_SYMBOL = Symbol.for("spellsource.bespritedWsUpgradeAttached");
const HANDLER_SYMBOL = Symbol.for("spellsource.bespritedWsUpgradeHandler");
const CUSTOM_DISPATCHER_SYMBOL = Symbol.for("spellsource.customUpgradeDispatcher");

type BespritedTaggedServer = HttpServer & {
  [ATTACHED_SYMBOL]?: boolean;
  [CUSTOM_DISPATCHER_SYMBOL]?: boolean;
  [HANDLER_SYMBOL]?: typeof handleBespritedWebSocketUpgrade;
};

export function ensureBespritedWsUpgradeAttached(server: HttpServer | undefined | null): boolean {
  if (!server) return false;
  const tagged = server as BespritedTaggedServer;
  tagged[HANDLER_SYMBOL] = handleBespritedWebSocketUpgrade;
  if (tagged[ATTACHED_SYMBOL]) {
    return true;
  }
  tagged[ATTACHED_SYMBOL] = true;
  if (!tagged[CUSTOM_DISPATCHER_SYMBOL]) {
    server.on("upgrade", (req, socket, head) => {
      if (isBespritedWsUpgradeRequest(req)) {
        void handleBespritedWebSocketUpgrade(req, socket, head);
      }
    });
  }
  return true;
}
