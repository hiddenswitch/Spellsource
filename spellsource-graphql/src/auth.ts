import jwt, { JwtPayload } from "jsonwebtoken";
import jwksRsa from "jwks-rsa";
import { allowedIssuers, keycloakUrl, pgAuthoringRole, pgJwtSecret, realm } from "./config";
import { Request, RequestHandler } from "express-serve-static-core";

export type AuthRequest = Request & {
  auth?: JwtPayload;
  admin?: boolean;
  token?: string;
};

export type AuthoringRole = "website" | "spellsource_authoring_app";

export const resolveAuthoringRole = (envRole = process.env.PG_AUTHORING_ROLE): AuthoringRole =>
  envRole === "spellsource_authoring_app" ? "spellsource_authoring_app" : pgAuthoringRole;

const client = jwksRsa({
  jwksUri: `${keycloakUrl}/realms/${realm}/protocol/openid-connect/certs`,
  cache: true
});

const getKey = (header: jwt.JwtHeader, callback: jwt.SigningKeyCallback) =>
  client.getSigningKey(header.kid, (err, key) => {
    if (err || !key) {
      return callback(new Error("Unable to get the key"), undefined);
    }
    callback(null, key.getPublicKey());
  });

export const verifyBearerToken = (token: string): Promise<JwtPayload> =>
  new Promise((resolve, reject) => {
    jwt.verify(
      token,
      getKey,
      {
        issuer: allowedIssuers,
        algorithms: ["RS256"]
      },
      (err, decoded) => {
        if (err || !decoded) {
          return reject(err ?? new Error("Invalid token"));
        }
        resolve(typeof decoded === "string" ? JSON.parse(decoded) : decoded);
      }
    );
  });

export const ensureAuthenticatedContext = async (
  ctx: Partial<Pick<AuthRequest, "admin" | "auth" | "token">> | undefined
): Promise<Partial<Pick<AuthRequest, "admin" | "auth" | "token">>> => {
  if (!ctx || ctx.admin || ctx.auth || !ctx.token) {
    return ctx ?? {};
  }
  if (pgJwtSecret && ctx.token === pgJwtSecret) {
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
  const token = req.header("Authorization")?.replace("Bearer ", "");

  if (!token) {
    next();
    return;
  }

  req.token = token;

  if (pgJwtSecret && token === pgJwtSecret) {
    req.admin = true;
    next();
    return;
  }

  verifyBearerToken(token)
    .then((decoded) => {
      req.auth = decoded;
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
    "user.id": request.auth?.sub ?? "",
  };
  if (!request.admin && request.token) {
    settings["spellsource.jwt"] = request.token;
  }
  return settings;
};
