import jwt, { JwtPayload } from "jsonwebtoken";
import jwksRsa, { JwksClient } from "jwks-rsa";
import {
  allowedIssuers,
  issuer as primaryIssuer,
  keycloakJwksUrl,
  keycloakUrl,
  pgAuthoringRole,
  pgJwtSecret,
  realm,
} from "./config";
import { timingSafeEqual } from "node:crypto";
import { Request, RequestHandler } from "express-serve-static-core";

export type AuthRequest = Request & {
  auth?: JwtPayload;
  admin?: boolean;
  token?: string;
};

export type AuthoringRole = "website" | "spellsource_authoring_app";

export function resolveAuthoringRole(
  envRole: string | undefined = pgAuthoringRole
): AuthoringRole {
  return envRole === "spellsource_authoring_app"
    ? "spellsource_authoring_app"
    : "website";
}

export interface JwksResolutionConfig {
  allowedIssuers: [string, ...string[]];
  primaryIssuer: string;
  keycloakUrl: string;
  realm: string;
  keycloakJwksUrl: string;
}

export function resolveJwksUrisForIssuer(
  tokenIssuer: string | undefined,
  cfg: JwksResolutionConfig = {
    allowedIssuers,
    primaryIssuer,
    keycloakUrl,
    realm,
    keycloakJwksUrl,
  }
): string[] {
  const defaultRealmJwks = `${cfg.keycloakUrl.replace(/\/+$/, "")}/realms/${cfg.realm}/protocol/openid-connect/certs`;
  const primaryJwks = cfg.keycloakJwksUrl || defaultRealmJwks;

  if (!tokenIssuer || tokenIssuer === cfg.primaryIssuer) {
    return [primaryJwks];
  }
  if (!cfg.allowedIssuers.includes(tokenIssuer)) {
    return [];
  }
  const secondaryJwks = `${tokenIssuer.replace(/\/+$/, "")}/protocol/openid-connect/certs`;
  if (cfg.keycloakJwksUrl && cfg.keycloakJwksUrl !== secondaryJwks) {
    return [cfg.keycloakJwksUrl, secondaryJwks];
  }
  return secondaryJwks === primaryJwks ? [primaryJwks] : [secondaryJwks, primaryJwks];
}

const jwksClients = new Map<string, JwksClient>();

const getJwksClient = (jwksUri: string): JwksClient => {
  let client = jwksClients.get(jwksUri);
  if (!client) {
    client = jwksRsa({
      jwksUri,
      cache: true,
      rateLimit: true,
      jwksRequestsPerMinute: 10,
    });
    jwksClients.set(jwksUri, client);
  }
  return client;
};

const fetchSigningKeyFromUris = (
  uris: string[],
  kid: string | undefined,
  callback: jwt.SigningKeyCallback
): void => {
  if (uris.length === 0) {
    callback(new Error("Unable to get the key"), undefined);
    return;
  }
  const [currentUri, ...remaining] = uris;
  getJwksClient(currentUri).getSigningKey(kid, (err, key) => {
    if (!err && key) {
      callback(null, key.getPublicKey());
      return;
    }
    if (remaining.length > 0) {
      fetchSigningKeyFromUris(remaining, kid, callback);
      return;
    }
    callback(new Error("Unable to get the key"), undefined);
  });
};

export const createBearerTokenVerifier = (
  cfg: JwksResolutionConfig = {
    allowedIssuers,
    primaryIssuer,
    keycloakUrl,
    realm,
    keycloakJwksUrl,
  }
) => {
  return (token: string): Promise<JwtPayload> =>
    new Promise((resolve, reject) => {
      const unverified = jwt.decode(token);
      const tokenIssuer =
        unverified && typeof unverified === "object" && typeof unverified.iss === "string"
          ? unverified.iss
          : undefined;

      if (tokenIssuer && !cfg.allowedIssuers.includes(tokenIssuer)) {
        reject(new Error(`jwt issuer invalid. expected: ${cfg.allowedIssuers.join(", ")}`));
        return;
      }

      const candidateUris = resolveJwksUrisForIssuer(tokenIssuer, cfg);
      const getKey = (header: jwt.JwtHeader, callback: jwt.SigningKeyCallback) =>
        fetchSigningKeyFromUris(candidateUris, header.kid, callback);

      jwt.verify(
        token,
        getKey,
        {
          issuer: cfg.allowedIssuers,
          algorithms: ["RS256"],
        },
        (err, decoded) => {
          if (err || !decoded) {
            return reject(err ?? new Error("Invalid token"));
          }
          resolve(typeof decoded === "string" ? JSON.parse(decoded) : decoded);
        }
      );
    });
};

export const verifyBearerToken = createBearerTokenVerifier();

export function matchesPgJwtSecret(candidate: string | undefined): boolean {
  if (!pgJwtSecret || !candidate) return false;
  const expected = Buffer.from(pgJwtSecret, "utf8");
  const actual = Buffer.from(candidate, "utf8");
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

export function sanitizeBaggageEnduserHeader(
  rawBaggage: string | string[] | undefined,
  verifiedSub: string | undefined
): string | undefined {
  const joined = Array.isArray(rawBaggage) ? rawBaggage.join(",") : rawBaggage;
  if (!joined || !joined.trim()) {
    return verifiedSub ? `enduser.id=${encodeURIComponent(verifiedSub)}` : undefined;
  }
  const kept = joined
    .split(",")
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) return false;
      const eq = part.indexOf("=");
      const key = (eq >= 0 ? part.slice(0, eq) : part).trim();
      return key !== "enduser.id";
    });
  if (verifiedSub) {
    kept.push(`enduser.id=${encodeURIComponent(verifiedSub)}`);
  }
  return kept.length > 0 ? kept.join(",") : undefined;
}

export const ensureAuthenticatedContext = async (
  ctx: Partial<Pick<AuthRequest, "admin" | "auth" | "token">> | undefined
): Promise<Partial<Pick<AuthRequest, "admin" | "auth" | "token">>> => {
  if (!ctx || ctx.admin || ctx.auth || !ctx.token) {
    return ctx ?? {};
  }
  if (matchesPgJwtSecret(ctx.token)) {
    return { ...ctx, admin: true };
  }
  try {
    const auth = await verifyBearerToken(ctx.token);
    return { ...ctx, auth };
  } catch {
    return { ...ctx, token: undefined, auth: undefined };
  }
};

export const authenticate: RequestHandler = (req: AuthRequest, res, next) => {
  const authHeader = req.header("Authorization");
  const bearerMatch = authHeader ? /^Bearer\s+(\S+)$/i.exec(authHeader.trim()) : null;
  if (authHeader && !bearerMatch) {
    res.status(401).json({ message: "Invalid Authorization header" });
    return;
  }
  const token = bearerMatch?.[1];

  if (!token) {
    const sanitized = sanitizeBaggageEnduserHeader(req.headers.baggage, undefined);
    if (sanitized) {
      req.headers.baggage = sanitized;
    } else {
      delete req.headers.baggage;
    }
    next();
    return;
  }

  req.token = token;

  if (matchesPgJwtSecret(token)) {
    req.admin = true;
    next();
    return;
  }

  verifyBearerToken(token)
    .then((decoded) => {
      req.auth = decoded;
      const sanitized = sanitizeBaggageEnduserHeader(req.headers.baggage, decoded.sub);
      if (sanitized) {
        req.headers.baggage = sanitized;
      } else {
        delete req.headers.baggage;
      }
      next();
    })
    .catch(() => {
      res.status(401).json({ message: "Invalid token" });
    });
};

// Always assume the restricted application role (`website` or `spellsource_authoring_app`),
// including anonymous requests. Leaving the role unset inherits the connection role and can bypass row policies.
// Authenticated requests forward `"spellsource.jwt"` into PostgreSQL so `auth.claims()` / `auth.verify_jwt()`
// verifies RS256 signatures in-database under FORCE ROW LEVEL SECURITY.
export const databaseSettings = (
  request: Pick<AuthRequest, "admin" | "auth" | "token">
): Record<string, string> => {
  const role = request.admin ? "admin" : resolveAuthoringRole();
  const settings: Record<string, string> = {
    role,
  };
  if (request.auth?.sub) {
    settings["user.id"] = request.auth.sub;
  }
  if (!request.admin && request.token) {
    settings["spellsource.jwt"] = request.token;
  }
  return settings;
};
