import Redis, { type RedisOptions } from "ioredis";
import { getServerConfig } from "../server/config";

export type RedisClientPurpose = "default" | "art" | "chat" | "quota";

interface CachedRedisEntry {
  uri: string;
  client: Redis;
}

const globalRedis = globalThis as typeof globalThis & {
  __spellsourceRedisClients?: Map<RedisClientPurpose, CachedRedisEntry>;
};

function getCache(): Map<RedisClientPurpose, CachedRedisEntry> {
  return (globalRedis.__spellsourceRedisClients ??= new Map());
}

function resolveUriForPurpose(purpose: RedisClientPurpose): string {
  const { redis } = getServerConfig();
  if (purpose === "art") {
    return redis.artRedisUri || redis.redisUri;
  }
  return redis.redisUri;
}

function defaultOptionsForPurpose(purpose: RedisClientPurpose, lazy: boolean): RedisOptions {
  const haFailover: Pick<RedisOptions, "reconnectOnError"> = {
    reconnectOnError: (err) => /READONLY/i.test(err.message),
  };
  if (purpose === "art") {
    return { ...haFailover, maxRetriesPerRequest: 2, ...(lazy ? { lazyConnect: true } : {}) };
  }
  if (purpose === "chat") {
    return { ...haFailover, maxRetriesPerRequest: 1, connectTimeout: 1500, ...(lazy ? { lazyConnect: true } : {}) };
  }
  if (purpose === "quota") {
    return { ...haFailover, maxRetriesPerRequest: 1, connectTimeout: 1500, lazyConnect: true };
  }
  return { ...haFailover, ...(lazy ? { lazyConnect: true } : {}) };
}

export function getRequiredRedisClient(purpose: RedisClientPurpose = "default"): Redis {
  const cfg = getServerConfig();
  const uri = resolveUriForPurpose(purpose);
  const cache = getCache();
  const existing = cache.get(purpose);
  if (existing && existing.uri === uri) {
    return existing.client;
  }
  if (existing) {
    existing.client.disconnect?.();
  }
  const lazy = cfg.isTestRuntime && !cfg.redis.enabled;
  const client = new Redis(uri, defaultOptionsForPurpose(purpose, lazy));
  client.on?.("error", (err: Error) => {
    if (!cfg.isTestRuntime) {
      console.warn(`[redis:${purpose}]`, err.message);
    }
  });
  cache.set(purpose, { uri, client });
  return client;
}

export function getOptionalRedisClient(purpose: RedisClientPurpose = "default"): Redis | null {
  const { redis } = getServerConfig();
  if (purpose === "chat" && !redis.chatRegistryEnabled) {
    return null;
  }
  if (!redis.enabled) {
    return null;
  }
  return getRequiredRedisClient(purpose);
}

const lazyDefaultRedis = new Proxy({} as Redis, {
  get(_target, prop) {
    const client = getRequiredRedisClient("default") as unknown as Record<PropertyKey, unknown>;
    const value = client[prop];
    return typeof value === "function" ? value.bind(client) : value;
  },
});

export default lazyDefaultRedis;
