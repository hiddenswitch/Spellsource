import {
  createHash,
  createPublicKey,
  verify as cryptoVerify,
  type JsonWebKeyInput,
  type KeyObject,
} from "node:crypto";

type CryptoJsonWebKey = JsonWebKeyInput["key"];
import {
  context as otelContext,
  propagation as otelPropagation,
  SpanKind,
  SpanStatusCode,
  trace as otelTrace,
} from "@opentelemetry/api";
import { getServerConfig } from "./config";

export interface ExchangedKeycloakCredential {
  accessToken: string;
  authorization: string;
  expires: number;
}

export interface VerifiedKeycloakJwtClaims {
  sub: string;
  iss: string;
  aud: string | string[];
  azp?: string;
  preferredUsername?: string;
  exp: number;
}

const exchangeCache = new Map<string, Promise<ExchangedKeycloakCredential>>();
const EXCHANGE_CACHE_LIMIT = 256;
const MAX_CACHED_LIFETIME_SECONDS = 300;

let jwksKeysByKid = new Map<string, KeyObject>();
let jwksFetchedAt = 0;
let jwksInFlight: Promise<void> | null = null;
let testJwksOverride: Map<string, KeyObject> | null = null;

function buildTracedHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  otelPropagation.inject(otelContext.active(), headers);
  return headers;
}

async function performRfc8693Exchange(
  subjectToken: string,
  audience: string,
  serviceLabel: string
): Promise<ExchangedKeycloakCredential> {
  const { auth } = getServerConfig();
  const started = Date.now();
  const tracer = otelTrace.getTracer("spellsource.keycloak");
  return tracer.startActiveSpan(
    `keycloak.token_exchange ${audience}`,
    {
      kind: SpanKind.CLIENT,
      attributes: {
        "oauth2.grant_type": "urn:ietf:params:oauth:grant-type:token-exchange",
        "oauth2.audience": audience,
      },
    },
    async (span) => {
      try {
        const headers = buildTracedHeaders();
        const response = await fetch(`${auth.issuer}/protocol/openid-connect/token`, {
          method: "POST",
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(10_000),
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
          body: new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
            subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
            requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
            audience,
            subject_token: subjectToken,
            client_id: auth.clientId,
            client_secret: auth.clientSecret,
          }),
        });
        span.setAttribute("http.response.status_code", response.status);
        if (!response.ok) {
          throw new Error(
            `The ${serviceLabel} could not authorize this session. Sign in again.`
          );
        }
        const { access_token, expires_in, token_type } = (await response.json()) as {
          access_token?: unknown;
          expires_in?: unknown;
          token_type?: unknown;
        };
        if (
          typeof access_token !== "string" ||
          !access_token ||
          typeof token_type !== "string" ||
          !/^bearer$/i.test(token_type) ||
          typeof expires_in !== "number" ||
          !Number.isFinite(expires_in) ||
          expires_in <= 0
        ) {
          throw new Error(`Invalid ${serviceLabel} credential.`);
        }
        span.setStatus({ code: SpanStatusCode.OK });
        return {
          accessToken: access_token,
          authorization: `Bearer ${access_token}`,
          expires: started + Math.min(expires_in, MAX_CACHED_LIFETIME_SECONDS) * 1000,
        };
      } catch (err) {
        span.recordException(err as Error);
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: err instanceof Error ? err.message : String(err),
        });
        throw err;
      } finally {
        span.end();
      }
    }
  );
}

/**
 * Exchanges a caller's Keycloak RS256 `subject_token` via RFC 8693 OAuth 2.0 Token Exchange
 * for a short-lived, audience-scoped Keycloak RS256 access token (`audience`: `"comfyui"` or `"besprited"`).
 * Keeps exchanged credentials in memory only, keyed by `(audience, sha256(subjectToken))`.
 */
export async function exchangeKeycloakAccessToken(
  subjectToken: string | undefined,
  audience: string,
  options?: { serviceLabel?: string }
): Promise<ExchangedKeycloakCredential> {
  const serviceLabel = options?.serviceLabel ?? audience;
  if (!subjectToken) {
    throw new Error(`A signed ${serviceLabel} session is required.`);
  }
  const cacheKey = `${audience}:${createHash("sha256").update(subjectToken).digest("hex")}`;
  let current = exchangeCache.get(cacheKey);
  if (current && (await current).expires <= Date.now() + 10_000) {
    if (exchangeCache.get(cacheKey) === current) exchangeCache.delete(cacheKey);
    current = exchangeCache.get(cacheKey);
  }
  if (!current) {
    if (exchangeCache.size >= EXCHANGE_CACHE_LIMIT) {
      const oldest = exchangeCache.keys().next().value;
      if (oldest) exchangeCache.delete(oldest);
    }
    current = performRfc8693Exchange(subjectToken, audience, serviceLabel);
    exchangeCache.set(cacheKey, current);
    current.catch(() => {
      if (exchangeCache.get(cacheKey) === current) exchangeCache.delete(cacheKey);
    });
  }
  const credential = await current;
  if (credential.expires <= Date.now()) {
    throw new Error(`${serviceLabel} credential expired.`);
  }
  return credential;
}

function resolveKeycloakJwksUrl(): string {
  const explicit = process.env.KEYCLOAK_JWKS_URL?.trim();
  if (explicit) return explicit;
  const { auth } = getServerConfig();
  return `${auth.issuer.replace(/\/+$/, "")}/protocol/openid-connect/certs`;
}

function parseJwksToKeyMap(jwks: {
  keys?: Array<CryptoJsonWebKey & { kid?: string; kty?: string; alg?: string; use?: string }>;
}): Map<string, KeyObject> {
  const next = new Map<string, KeyObject>();
  for (const jwk of jwks.keys ?? []) {
    if (!jwk?.kid || jwk.kty !== "RSA") continue;
    if (jwk.use && jwk.use !== "sig") continue;
    try {
      const pubKey = createPublicKey({ key: jwk, format: "jwk" });
      next.set(jwk.kid, pubKey);
    } catch {
      // Skip non-RSA/malformed JWK entries
    }
  }
  return next;
}

async function refreshKeycloakJwks(force = false): Promise<void> {
  if (testJwksOverride) return;
  const now = Date.now();
  if (!force && jwksKeysByKid.size > 0 && now - jwksFetchedAt < 5 * 60_000) {
    return;
  }
  if (force && now - jwksFetchedAt < 5_000 && jwksKeysByKid.size > 0) {
    return;
  }
  if (!jwksInFlight) {
    jwksInFlight = (async () => {
      const res = await fetch(resolveKeycloakJwksUrl(), {
        headers: buildTracedHeaders({ Accept: "application/json" }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        throw new Error(`Keycloak JWKS fetch failed (${res.status})`);
      }
      const jwks = (await res.json()) as {
        keys?: Array<CryptoJsonWebKey & { kid?: string; kty?: string }>;
      };
      jwksKeysByKid = parseJwksToKeyMap(jwks);
      jwksFetchedAt = Date.now();
    })().finally(() => {
      jwksInFlight = null;
    });
  }
  await jwksInFlight;
}

/**
 * Verifies a Keycloak RS256 JWT against Keycloak's JWKS, enforcing issuer, RS256 signature,
 * expiration, and expected audience (`"besprited"`).
 */
export async function verifyKeycloakExchangedJwt(
  token: string,
  expectedAudience: string
): Promise<VerifiedKeycloakJwtClaims | null> {
  if (typeof token !== "string" || !token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, signatureB64] = parts;

  let header: { alg?: unknown; kid?: unknown };
  let payload: {
    sub?: unknown;
    iss?: unknown;
    aud?: unknown;
    azp?: unknown;
    preferred_username?: unknown;
    exp?: unknown;
    nbf?: unknown;
  };
  try {
    header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    return null;
  }

  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
    return null;
  }

  let keyMap = testJwksOverride ?? jwksKeysByKid;
  let pubKey = keyMap.get(header.kid);
  if (!pubKey && !testJwksOverride) {
    try {
      await refreshKeycloakJwks(true);
    } catch {
      return null;
    }
    keyMap = jwksKeysByKid;
    pubKey = keyMap.get(header.kid);
  }
  if (!pubKey) return null;

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
  const signature = Buffer.from(signatureB64, "base64url");
  const signatureValid = cryptoVerify("RSA-SHA256", signingInput, pubKey, signature);
  if (!signatureValid) return null;

  const expectedIssuer = getServerConfig().auth.issuer.replace(/\/+$/, "");
  const actualIssuer = typeof payload.iss === "string" ? payload.iss.replace(/\/+$/, "") : "";
  if (!actualIssuer || actualIssuer !== expectedIssuer) {
    return null;
  }

  const nowSeconds = Date.now() / 1000;
  if (typeof payload.exp !== "number" || payload.exp <= nowSeconds) {
    return null;
  }
  if (typeof payload.nbf === "number" && payload.nbf > nowSeconds + 5) {
    return null;
  }

  const aud = payload.aud;
  const audMatches =
    typeof aud === "string"
      ? aud === expectedAudience
      : Array.isArray(aud) && aud.some((a) => a === expectedAudience);
  if (!audMatches) {
    return null;
  }

  if (typeof payload.sub !== "string" || !payload.sub) {
    return null;
  }

  return {
    sub: payload.sub,
    iss: actualIssuer,
    aud: aud as string | string[],
    ...(typeof payload.azp === "string" ? { azp: payload.azp } : {}),
    ...(typeof payload.preferred_username === "string"
      ? { preferredUsername: payload.preferred_username }
      : {}),
    exp: payload.exp,
  };
}

export function setKeycloakJwksForTests(
  jwks: { keys: Array<CryptoJsonWebKey & { kid?: string; kty?: string }> } | null
): void {
  if (jwks) {
    testJwksOverride = parseJwksToKeyMap(jwks);
  } else {
    testJwksOverride = null;
    jwksKeysByKid.clear();
    jwksFetchedAt = 0;
  }
  exchangeCache.clear();
}
