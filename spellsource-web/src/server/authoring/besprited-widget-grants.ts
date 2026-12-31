import { randomUUID } from "node:crypto";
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
const WIDGET_KEY_PREFIX = "workshop:besprited:widget-grant:";
const WIDGET_ID_PATTERN = /^bwg_[a-f0-9]{32}$/;

const fallbackGrants = new Map<string, { raw: string; expiresAt: number }>();

function grantRedisKey(widgetSessionId: string): string {
  return `${WIDGET_KEY_PREFIX}${widgetSessionId}`;
}

export function isValidWidgetSessionId(id: unknown): id is string {
  return typeof id === "string" && WIDGET_ID_PATTERN.test(id);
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

  let widgetSessionId = `bwg_${randomUUID().replace(/-/g, "")}`;
  if (isValidWidgetSessionId(input.preferredWidgetSessionId)) {
    // Only reuse a caller-supplied preferredWidgetSessionId if it is unclaimed or already owned by this userSub,
    // preventing cross-user overwrite of another designer's active Besprited Redis grant.
    let foreignOwner = false;
    const memEntry = fallbackGrants.get(input.preferredWidgetSessionId);
    if (memEntry && memEntry.expiresAt > Date.now()) {
      try {
        const parsed = JSON.parse(memEntry.raw) as { userSub?: string };
        if (parsed.userSub && parsed.userSub !== input.userSub) {
          foreignOwner = true;
        }
      } catch {
        // ignore corrupt cache entry
      }
    }
    if (!foreignOwner && getServerConfig().redis.enabled) {
      try {
        const client = getRequiredRedisClient("chat");
        const existingRaw = await client.get(grantRedisKey(input.preferredWidgetSessionId));
        if (existingRaw) {
          const parsed = JSON.parse(existingRaw) as { userSub?: string };
          if (parsed.userSub && parsed.userSub !== input.userSub) {
            foreignOwner = true;
          }
        }
      } catch {
        // Offline Jest fallback
      }
    }
    if (!foreignOwner) {
      widgetSessionId = input.preferredWidgetSessionId;
    }
  }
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
