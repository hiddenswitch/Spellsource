import { config as dotenv } from "dotenv";

dotenv({ path: `.env` });
dotenv({ path: `.env.${process.env.NODE_ENV}` });
dotenv({ path: `.env.local` });
dotenv({ path: `.env.${process.env.NODE_ENV}.local` });

export const nodeEnv = process.env.NODE_ENV || "development";
export const isProduction = nodeEnv === "production";

export const getIsMaintenanceMode = (): boolean =>
  process.env.SPELLSOURCE_MAINTENANCE === "true";
export let isMaintenanceMode: boolean = getIsMaintenanceMode();

export const graphqlPort = parseInt(process.env.GRAPHQL_PORT || "5678");
export const graphqlHost = process.env.GRAPHQL_HOST || "0.0.0.0";

export const pgHost = process.env.PGHOST || process.env.PG_HOST || "localhost";
export const pgPort = parseInt(process.env.PGPORT || process.env.PG_PORT || "5432");
export const pgUser = process.env.PGUSER || process.env.PG_USER || "admin";
export const pgPassword = process.env.PGPASSWORD || process.env.PG_PASSWORD || "password";
export const pgDatabase = process.env.PGDATABASE || process.env.PG_DATABASE || "spellsource";

export const keycloakUrl =
  process.env.KEYCLOAK_URL ||
  `http://localhost:${parseInt(process.env.KEYCLOAK_PORT || "8080")}`;
export const keycloakJwksUrl = (process.env.KEYCLOAK_JWKS_URL || "").trim();

export const clientId = process.env.KEYCLOAK_CLIENT_ID || "spellsource";
export const clientSecret = process.env.KEYCLOAK_CLIENT_SECRET || "clientsecret";
export const realm = process.env.KEYCLOAK_REALM || "hiddenswitch";

export const parseAllowedIssuers = (
  rawIssuers: string | undefined,
  fallbackIssuer: string
): [string, ...string[]] => {
  const parsed = (rawIssuers || "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (parsed.length === 0) {
    return [fallbackIssuer];
  }
  return [parsed[0], ...parsed.slice(1)];
};

export const resolveAllowedIssuers = (
  env: NodeJS.ProcessEnv = process.env,
  fallbackKeycloakUrl: string = keycloakUrl,
  fallbackRealm: string = realm
): [string, ...string[]] => {
  const fallbackIssuer = `${fallbackKeycloakUrl.replace(/\/+$/, "")}/realms/${fallbackRealm}`;
  const rawIssuerList =
    env.KEYCLOAK_ALLOWED_ISSUERS ||
    env.KEYCLOAK_TRUSTED_ISSUERS ||
    env.KEYCLOAK_ISSUER ||
    fallbackIssuer;
  return parseAllowedIssuers(rawIssuerList, fallbackIssuer);
};

export const allowedIssuers = resolveAllowedIssuers();
export const issuer = allowedIssuers[0];

export const pgJwtSecret = process.env.PG_JWT_SECRET;

export const getPgAuthoringRole = (): "website" | "spellsource_authoring_app" =>
  process.env.PG_AUTHORING_ROLE === "spellsource_authoring_app"
    ? "spellsource_authoring_app"
    : "website";
export let pgAuthoringRole: "website" | "spellsource_authoring_app" = getPgAuthoringRole();

export const spellsourceHost = process.env.SPELLSOURCE_HOST || "host.docker.internal";
export const spellsourcePort = process.env.SPELLSOURCE_PORT || 4000;

export const authoringAgentGraphqlUrl = (process.env.AUTHORING_AGENT_GRAPHQL_URL || "").trim();
export const authoringAgentWsUrl = (
  process.env.AUTHORING_AGENT_WS_URL ||
  (authoringAgentGraphqlUrl
    ? authoringAgentGraphqlUrl
        .replace(/^http:\/\//, "ws://")
        .replace(/^https:\/\//, "wss://")
        .replace(/\/(?:api\/)?graphql\/?$/, "/subscriptions")
    : "")
).trim();
export const authoringAgentRequired =
  process.env.AUTHORING_AGENT_REQUIRED !== "false" && Boolean(authoringAgentGraphqlUrl);

export const schemaRetryAttempts = parseInt(
  process.env.SPELLSOURCE_SCHEMA_RETRY_ATTEMPTS || "60"
);
export const schemaRetryDelayMs = parseInt(
  process.env.SPELLSOURCE_SCHEMA_RETRY_DELAY_MS || "2000"
);

export const otelServiceName =
  process.env.OTEL_SERVICE_NAME || "spellsource-graphql";
export const otelExporterEndpoint = (
  process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ||
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT ||
  ""
).trim();

Object.defineProperties(exports, {
  pgAuthoringRole: {
    enumerable: true,
    configurable: true,
    get: getPgAuthoringRole,
  },
  isMaintenanceMode: {
    enumerable: true,
    configurable: true,
    get: getIsMaintenanceMode,
  },
});
