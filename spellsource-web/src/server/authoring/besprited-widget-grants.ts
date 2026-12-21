import { randomBytes } from "node:crypto";
import { getRequiredRedisClient } from "../../lib/redis-client";
import { getServerConfig } from "../config";

export interface SealedBespritedWidgetGrant {
  widgetSessionId: string;
  userSub: string;
  projectId: string;
  podPort: number;
  wsPath: "/documents";
  document: string;
  token: string;
  name: string;
  filePath: string;
  cardKey?: string;
  readOnly: boolean;
  localBackendOrigin?: string;
  createdAt: string;
}

export interface PublicBespritedWidgetSession {
  widgetSessionId: string;
  projectId: string;
  document: string;
  name: string;
  filePath: string;
  cardKey?: string;
  readOnly: boolean;
  wsPath: string;
}

const WIDGET_GRANT_TTL_SECONDS = 12 * 3600;
const WS_TICKET_TTL_SECONDS = 600;
const WIDGET_KEY_PREFIX = "workshop:besprited:widget-grant:";
const WS_TICKET_KEY_PREFIX = "workshop:besprited:ws-ticket:";
const WIDGET_ID_PATTERN = /^bwg_[a-f0-9]{32}$/;
const WS_TICKET_PATTERN = /^bwt_[a-f0-9]{32}$/;

const fallbackGrants = new Map<string, { raw: string; expiresAt: number }>();
const fallbackTickets = new Map<
  string,
  { widgetSessionId: string; userSub: string; expiresAt: number }
>();

function grantRedisKey(widgetSessionId: string): string {
  return `${WIDGET_KEY_PREFIX}${widgetSessionId}`;
}

function ticketRedisKey(ticket: string): string {
  return `${WS_TICKET_KEY_PREFIX}${ticket}`;
}

export function isValidWidgetSessionId(id: unknown): id is string {
  return typeof id === "string" && WIDGET_ID_PATTERN.test(id);
}

export function isValidWidgetWsTicket(ticket: unknown): ticket is string {
  return typeof ticket === "string" && WS_TICKET_PATTERN.test(ticket);
}

export async function mintBespritedWidgetWsTicket(
  widgetSessionId: string,
  userSub: string
): Promise<string> {
  if (!isValidWidgetSessionId(widgetSessionId) || !userSub) {
    throw new Error("Cannot mint WebSocket ticket without valid session and user.");
  }
  const ticket = `bwt_${randomBytes(16).toString("hex")}`;
  const record = {
    widgetSessionId,
    userSub,
    expiresAt: Date.now() + WS_TICKET_TTL_SECONDS * 1000,
  };
  fallbackTickets.set(ticket, record);
  if (getServerConfig().redis.enabled) {
    try {
      const client = getRequiredRedisClient("chat");
      await client.set(
        ticketRedisKey(ticket),
        JSON.stringify({ widgetSessionId, userSub }),
        "EX",
        WS_TICKET_TTL_SECONDS
      );
    } catch {
      // fallback map handles offline tests
    }
  }
  return ticket;
}

export async function verifyBespritedWidgetWsTicket(
  widgetSessionId: string,
  ticket: string
): Promise<string | null> {
  if (!isValidWidgetSessionId(widgetSessionId) || !isValidWidgetWsTicket(ticket)) {
    return null;
  }
  let raw: string | null = null;
  if (getServerConfig().redis.enabled) {
    try {
      const client = getRequiredRedisClient("chat");
      raw = await client.get(ticketRedisKey(ticket));
    } catch {
      raw = null;
    }
  }
  if (raw) {
    const parsed = JSON.parse(raw) as { widgetSessionId?: string; userSub?: string };
    if (parsed.widgetSessionId === widgetSessionId && typeof parsed.userSub === "string") {
      return parsed.userSub;
    }
    return null;
  }
  const mem = fallbackTickets.get(ticket);
  if (!mem) return null;
  if (mem.expiresAt <= Date.now()) {
    fallbackTickets.delete(ticket);
    return null;
  }
  return mem.widgetSessionId === widgetSessionId ? mem.userSub : null;
}

export async function sealBespritedWidgetGrant(input: {
  userSub: string;
  projectId: string;
  backendOrigin: string;
  wsPath?: "/documents";
  document: string;
  token: string;
  name: string;
  filePath: string;
  cardKey?: string;
  readOnly: boolean;
  isKubernetesSandbox: boolean;
  preferredWidgetSessionId?: string;
}): Promise<PublicBespritedWidgetSession> {
  const parsedBackend = new URL(input.backendOrigin);
  const podPort = Number(parsedBackend.port || (parsedBackend.protocol === "https:" ? 443 : 80));
  if (!Number.isInteger(podPort) || podPort < 1 || podPort > 65535) {
    throw new Error(`Invalid Besprited backend port in ${input.backendOrigin}`);
  }

  const widgetSessionId = isValidWidgetSessionId(input.preferredWidgetSessionId)
    ? input.preferredWidgetSessionId
    : `bwg_${randomBytes(16).toString("hex")}`;
  const sealed: SealedBespritedWidgetGrant = {
    widgetSessionId,
    userSub: input.userSub,
    projectId: input.projectId,
    podPort,
    wsPath: input.wsPath ?? "/documents",
    document: input.document,
    token: input.token,
    name: input.name,
    filePath: input.filePath,
    ...(input.cardKey && input.cardKey !== "active" ? { cardKey: input.cardKey } : {}),
    readOnly: input.readOnly,
    ...(!input.isKubernetesSandbox ? { localBackendOrigin: input.backendOrigin } : {}),
    createdAt: new Date().toISOString(),
  };

  const payload = JSON.stringify(sealed);
  fallbackGrants.set(widgetSessionId, {
    raw: payload,
    expiresAt: Date.now() + WIDGET_GRANT_TTL_SECONDS * 1000,
  });

  if (getServerConfig().redis.enabled) {
    try {
      const client = getRequiredRedisClient("chat");
      await client.set(grantRedisKey(widgetSessionId), payload, "EX", WIDGET_GRANT_TTL_SECONDS);
    } catch {
      // Offline Jest tests use the in-memory fallback map above.
    }
  }

  return {
    widgetSessionId,
    projectId: sealed.projectId,
    document: sealed.document,
    name: sealed.name,
    filePath: sealed.filePath,
    ...(sealed.cardKey ? { cardKey: sealed.cardKey } : {}),
    readOnly: sealed.readOnly,
    wsPath: `/api/authoring/besprited-ws?session=${encodeURIComponent(widgetSessionId)}`,
  };
}

export async function readOwnedBespritedWidgetGrant(
  widgetSessionId: string,
  userSub: string
): Promise<SealedBespritedWidgetGrant | null> {
  if (!isValidWidgetSessionId(widgetSessionId) || !userSub) {
    return null;
  }

  let raw: string | null = null;
  if (getServerConfig().redis.enabled) {
    try {
      const client = getRequiredRedisClient("chat");
      raw = await client.get(grantRedisKey(widgetSessionId));
    } catch {
      raw = null;
    }
  }

  if (!raw) {
    const entry = fallbackGrants.get(widgetSessionId);
    if (entry && entry.expiresAt > Date.now()) {
      raw = entry.raw;
    } else if (entry) {
      fallbackGrants.delete(widgetSessionId);
    }
  }

  if (!raw) return null;
  const parsed = JSON.parse(raw) as SealedBespritedWidgetGrant;
  if (parsed.userSub !== userSub) {
    return null;
  }
  return parsed;
}
