import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIR = path.resolve(__dirname, "../..");
const REPO_ROOT = path.resolve(WEB_DIR, "..");
const GRAPHQL_DIR = path.resolve(REPO_ROOT, "spellsource-graphql");
const KEYCLOAK_THEME_DIR = path.resolve(REPO_ROOT, "spellsource-keycloak/src");

const requireFromGraphql = createRequire(path.join(GRAPHQL_DIR, "package.json"));
const { Client: PgClient } = requireFromGraphql("pg") as {
  Client: new (cfg: Record<string, unknown>) => {
    connect(): Promise<void>;
    query(sql: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
    end(): Promise<void>;
  };
};

const DOCKER_NET = "ss-real-e2e-net";
const PG_CONTAINER = "ss-real-e2e-pg";
const REDIS_CONTAINER = "ss-real-e2e-redis";
const FGA_CONTAINER = "ss-real-e2e-fga";
const KC_CONTAINER = "ss-real-e2e-kc";

const PG_PORT = 15432;
const REDIS_PORT = 16379;
const FGA_PORT = 18085;
const KC_PORT = 19090;
const LLM_PORT = 13214;
const JAVA_GQL_PORT = 14000;
const JAVA_GRPC_PORT = 18081;
const JAVA_METRICS_PORT = 18082;
const AGENT_PORT = 13212;
const GRAPHQL_PORT = 15678;
const WEB_PORT = 13215;
const HARNESS_PORT = 13216;

const KC_URL = `http://127.0.0.1:${KC_PORT}`;
const KC_ISSUER = `${KC_URL}/realms/hiddenswitch`;
const KC_JWKS_URL = `${KC_ISSUER}/protocol/openid-connect/certs`;
const KC_CLIENT_ID = "spellsource-web";
const KC_CLIENT_SECRET = "e2e-web-secret";
const NEXTAUTH_SECRET = "real-fullstack-e2e-nextauth-secret-32chars";

const children: ChildProcess[] = [];
const tempDirs: string[] = [];
let cleanedUp = false;

function cleanupSync() {
  if (cleanedUp) return;
  cleanedUp = true;
  console.log("[real-e2e-harness] Cleaning up child processes and Docker containers...");
  for (const child of children) {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
  try {
    execFileSync(
      "docker",
      ["rm", "-f", KC_CONTAINER, FGA_CONTAINER, REDIS_CONTAINER, PG_CONTAINER],
      { stdio: "ignore" }
    );
  } catch {
    // ignore
  }
  try {
    execFileSync("docker", ["network", "rm", DOCKER_NET], { stdio: "ignore" });
  } catch {
    // ignore
  }
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

process.on("SIGINT", () => {
  cleanupSync();
  process.exit(0);
});
process.on("SIGTERM", () => {
  cleanupSync();
  process.exit(0);
});
process.on("exit", () => {
  cleanupSync();
});

async function waitForHttp(
  url: string,
  timeoutMs: number,
  predicate: (res: Response, text: string) => boolean = (res) => res.ok,
  watchedChild?: ChildProcess
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastErr = "timeout";
  while (Date.now() < deadline) {
    if (watchedChild && watchedChild.exitCode !== null) {
      throw new Error(
        `Process exited prematurely with code ${watchedChild.exitCode} while waiting for ${url}`
      );
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
      const text = await res.text();
      if (predicate(res, text)) return;
      lastErr = `HTTP ${res.status}: ${text.slice(0, 140)}`;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Timed out waiting for ${url} (${lastErr})`);
}

async function waitForPostgres(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const client = new PgClient({
      host: "127.0.0.1",
      port: PG_PORT,
      database: "spellsource",
      user: "admin",
      password: "password",
    });
    try {
      await client.connect();
      await client.query("CREATE SCHEMA IF NOT EXISTS keycloak;");
      await client.end();
      return;
    } catch {
      try {
        await client.end();
      } catch {
        // ignore
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw new Error("Timed out waiting for PostgreSQL container");
}

function startDeterministicOpenAiServer(): Promise<http.Server> {
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${LLM_PORT}`);
    if (url.pathname === "/health" || url.pathname === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", data: [{ id: "gpt-e2e", object: "model" }] }));
      return;
    }

    if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
        stream?: boolean;
        messages?: Array<{ role?: string; content?: unknown }>;
      };
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      let lastUserIdx = -1;
      let lastUserText = "";
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i]?.role === "user") {
          lastUserIdx = i;
          const c = msgs[i]?.content;
          lastUserText =
            typeof c === "string"
              ? c
              : Array.isArray(c)
              ? c
                  .map((p: { text?: string }) => p?.text ?? "")
                  .filter(Boolean)
                  .join("\n")
              : "";
          break;
        }
      }
      const toolMsgsAfterUser =
        lastUserIdx >= 0 ? msgs.slice(lastUserIdx + 1).filter((m) => m?.role === "tool") : [];
      const isInitialDesignTurn =
        /Clockwork Lantern/i.test(lastUserText) && !/Divine Shield/i.test(lastUserText);
      const wantsUpsertCard = isInitialDesignTurn && toolMsgsAfterUser.length === 0;
      const wantsPlayMatch = isInitialDesignTurn && toolMsgsAfterUser.length === 1;

      if (body.stream === false) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: `chatcmpl-${Date.now()}`,
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model: "gpt-e2e",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "Clockwork Lantern Workshop" },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 },
          })
        );
        return;
      }

      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });

      const writeChunk = (payload: unknown) => {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      };
      const id = `chatcmpl-${Date.now()}`;
      const created = Math.floor(Date.now() / 1000);

      if (wantsUpsertCard) {
        const upsertArgs = JSON.stringify({
          summary: "Create Clockwork Lantern 2-mana 2/3 Taunt minion",
          cards: [
            {
              cardKey: "minion_clockwork_lantern",
              cardDesc: {
                id: "minion_clockwork_lantern",
                name: "Clockwork Lantern",
                type: "MINION",
                heroClass: "ANY",
                rarity: "RARE",
                baseManaCost: 2,
                baseAttack: 2,
                baseHp: 3,
                description: "Taunt.",
                attributes: { TAUNT: true },
                collectible: true,
                set: "CUSTOM",
                fileFormatVersion: 1,
              },
            },
          ],
        });
        writeChunk({
          id,
          object: "chat.completion.chunk",
          created,
          model: "gpt-e2e",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_upsert_lantern",
                    type: "function",
                    function: { name: "upsert_cards", arguments: upsertArgs },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        });
        writeChunk({
          id,
          object: "chat.completion.chunk",
          created,
          model: "gpt-e2e",
          choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
          usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 },
        });
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      if (wantsPlayMatch) {
        const matchArgs = JSON.stringify({
          operation: "start_match",
          mode: "HOTSEAT_STEERED",
          playLabel: "Play Clockwork Lantern",
          scenario: {
            seed: 42,
            player0: {
              heroClass: "COPPER",
              hp: 30,
              maxHp: 30,
              mana: 3,
              maxMana: 3,
              handCardIds: ["minion_clockwork_lantern", "spell_bang"],
              deckCardIds: ["minion_doodles", "minion_doodles"],
            },
            player1: {
              heroClass: "PEACH",
              hp: 30,
              maxHp: 30,
              mana: 2,
              maxMana: 2,
              handCardIds: [],
              deckCardIds: ["spell_fire_ring", "spell_fire_ring"],
              boardCardIds: ["minion_moon_fox"],
            },
          },
        });

        writeChunk({
          id,
          object: "chat.completion.chunk",
          created,
          model: "gpt-e2e",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_play_lantern",
                    type: "function",
                    function: { name: "manage_game_session", arguments: matchArgs },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        });
        writeChunk({
          id,
          object: "chat.completion.chunk",
          created,
          model: "gpt-e2e",
          choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
          usage: { prompt_tokens: 120, completion_tokens: 50, total_tokens: 170 },
        });
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      const replyText =
        toolMsgsAfterUser.length > 0
          ? "Created Clockwork Lantern (2 mana 2/3 Taunt) and prepared an interactive playtest below."
          : `Collaborative update applied: ${lastUserText.trim()}`;

      writeChunk({
        id,
        object: "chat.completion.chunk",
        created,
        model: "gpt-e2e",
        choices: [{ index: 0, delta: { role: "assistant", content: replyText }, finish_reason: null }],
      });
      writeChunk({
        id,
        object: "chat.completion.chunk",
        created,
        model: "gpt-e2e",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 120, completion_tokens: 28, total_tokens: 148 },
      });
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    res.writeHead(404).end();
  });

  return new Promise((resolve, reject) => {
    srv.once("error", reject);
    srv.listen(LLM_PORT, "127.0.0.1", () => resolve(srv));
  });
}

function resolveJava25Binary(): string {
  if (process.env.JAVA_25_BIN && fs.existsSync(process.env.JAVA_25_BIN)) {
    return process.env.JAVA_25_BIN;
  }
  const gradleJdksDir = path.join(os.homedir(), ".gradle/jdks");
  if (fs.existsSync(gradleJdksDir)) {
    const dirs = fs
      .readdirSync(gradleJdksDir)
      .filter((d) => fs.existsSync(path.join(gradleJdksDir, d, "bin/java")));
    const jdk25 =
      dirs.find((d) => /-25[-.]/.test(d)) ?? dirs.find((d) => /-2[6-9][-.]/.test(d));
    if (jdk25) {
      return path.join(gradleJdksDir, jdk25, "bin/java");
    }
  }
  if (process.env.JAVA_HOME) {
    const candidate = path.join(process.env.JAVA_HOME, "bin/java");
    if (fs.existsSync(candidate)) return candidate;
  }
  return "java";
}

function findServerShadowJar(): string {
  const libsDir = path.join(REPO_ROOT, "spellsource-server/build/libs");
  if (fs.existsSync(libsDir)) {
    const found = fs
      .readdirSync(libsDir)
      .filter((f) => f.endsWith("-all.jar"))
      .sort()
      .pop();
    if (found) return path.join(libsDir, found);
  }
  console.log("[real-e2e-harness] Building spellsource-server:shadowJar...");
  execFileSync("./gradlew", ["--no-parallel", "spellsource-server:shadowJar"], {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
  const built = fs
    .readdirSync(libsDir)
    .filter((f) => f.endsWith("-all.jar"))
    .sort()
    .pop();
  if (!built) throw new Error("spellsource-server shadowJar not found");
  return path.join(libsDir, built);
}

function spawnLogged(
  label: string,
  cmd: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv }
): ChildProcess {
  const child = spawn(cmd, args, {
    cwd: opts.cwd,
    env: opts.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (buf: Buffer) => {
    for (const line of buf.toString("utf8").split("\n")) {
      if (line.trim()) console.log(`[${label}] ${line}`);
    }
  });
  child.stderr?.on("data", (buf: Buffer) => {
    for (const line of buf.toString("utf8").split("\n")) {
      if (line.trim()) console.error(`[${label}:err] ${line}`);
    }
  });
  children.push(child);
  return child;
}

async function configureKeycloakRealmAndSyncJwks(): Promise<void> {
  // Trigger Accounts.realm() creation by calling createAccount(guest: true) directly against spellsource-server
  const bootGuestRes = await fetch(`http://127.0.0.1:${JAVA_GQL_PORT}/graphql`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      query:
        'mutation { createAccount(input: { guest: true, decks: false, email: "", username: "", password: "" }) { userEntity { id username } accessToken { token } } }',
    }),
  });
  const bootJson = (await bootGuestRes.json()) as { errors?: unknown[] };
  if (bootJson.errors?.length) {
    throw new Error(`Bootstrap createAccount failed: ${JSON.stringify(bootJson.errors)}`);
  }

  // Obtain Keycloak master admin token
  const adminTokenRes = await fetch(
    `${KC_URL}/realms/master/protocol/openid-connect/token`,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "password",
        client_id: "admin-cli",
        username: "admin",
        password: "admin",
      }).toString(),
    }
  );
  if (!adminTokenRes.ok) {
    throw new Error(`Keycloak admin auth failed: ${adminTokenRes.status}`);
  }
  const { access_token: adminToken } = (await adminTokenRes.json()) as { access_token: string };
  const adminHeaders = {
    Authorization: `Bearer ${adminToken}`,
    "content-type": "application/json",
  };

  // Update spellsource-web client redirectUris + webOrigins + audience mapper
  const clientsRes = await fetch(
    `${KC_URL}/admin/realms/hiddenswitch/clients?clientId=${encodeURIComponent(KC_CLIENT_ID)}`,
    { headers: adminHeaders }
  );
  const clients = (await clientsRes.json()) as Array<Record<string, unknown>>;
  if (!clients.length) {
    throw new Error(`Expected ${KC_CLIENT_ID} client in hiddenswitch realm`);
  }
  const webClient = clients[0];
  const webClientUuid = String(webClient.id);

  await fetch(`${KC_URL}/admin/realms/hiddenswitch/clients/${webClientUuid}`, {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({
      ...webClient,
      secret: KC_CLIENT_SECRET,
      publicClient: false,
      standardFlowEnabled: true,
      directAccessGrantsEnabled: true,
      redirectUris: [
        `http://127.0.0.1:${WEB_PORT}/*`,
        `http://localhost:${WEB_PORT}/*`,
        "http://127.0.0.1:*",
        "http://localhost:*",
        "/oauth2callback",
      ],
      webOrigins: ["*"],
      attributes: {
        ...((webClient.attributes as Record<string, string> | undefined) ?? {}),
        "standard.token.exchange.enabled": "true",
      },
    }),
  });

  // Ensure `besprited` OIDC audience client exists for Phase 3 RFC 8693 token exchange
  const bespritedRes = await fetch(
    `${KC_URL}/admin/realms/hiddenswitch/clients?clientId=besprited`,
    { headers: adminHeaders }
  );
  const bespritedList = (await bespritedRes.json()) as Array<Record<string, unknown>>;
  if (!bespritedList.length) {
    await fetch(`${KC_URL}/admin/realms/hiddenswitch/clients`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        clientId: "besprited",
        name: "Spellsource Besprited WS Audience",
        enabled: true,
        protocol: "openid-connect",
        publicClient: false,
        standardFlowEnabled: false,
        directAccessGrantsEnabled: false,
        serviceAccountsEnabled: false,
        attributes: { "access.token.lifespan": "600" },
      }),
    });
  }

  await fetch(
    `${KC_URL}/admin/realms/hiddenswitch/clients/${webClientUuid}/protocol-mappers/models`,
    {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        name: "workshop besprited audience",
        protocol: "openid-connect",
        protocolMapper: "oidc-audience-mapper",
        consentRequired: false,
        config: {
          "included.client.audience": "besprited",
          "id.token.claim": "false",
          "access.token.claim": "true",
        },
      }),
    }
  ).catch(() => undefined);

  // Sync Keycloak RS256 JWKS into PostgreSQL auth.jwt_key for in-DB auth.verify_jwt & FORCE RLS
  const jwksRes = await fetch(KC_JWKS_URL);
  if (!jwksRes.ok) throw new Error(`JWKS HTTP ${jwksRes.status}`);
  const jwks = await jwksRes.json();
  const pg = new PgClient({
    host: "127.0.0.1",
    port: PG_PORT,
    database: "spellsource",
    user: "admin",
    password: "password",
  });
  await pg.connect();
  const syncRes = await pg.query(
    "SELECT auth.sync_keycloak_jwks($1::jsonb, $2::text, $3::text) AS n",
    [JSON.stringify(jwks), KC_ISSUER, ""]
  );
  console.log(`[real-e2e-harness] Synced ${syncRes.rows[0]?.n} Keycloak RS256 JWKS key(s) into PostgreSQL.`);
  await pg.end();
}

function ensureNextProductionBuild(): void {
  const markerFile = path.join(WEB_DIR, ".next", ".real-e2e-graphql-host");
  const expectedHost = `http://127.0.0.1:${GRAPHQL_PORT}`;
  if (
    process.env.REAL_E2E_SKIP_NEXT_BUILD === "1" &&
    fs.existsSync(markerFile) &&
    fs.readFileSync(markerFile, "utf8").trim() === expectedHost
  ) {
    console.log("[real-e2e-harness] Reusing existing Next.js production build.");
    return;
  }
  console.log(`[real-e2e-harness] Building Next.js production bundle with NEXT_PUBLIC_GRAPHQL_HOST=${expectedHost}...`);
  execFileSync("yarn", ["build"], {
    cwd: WEB_DIR,
    stdio: "inherit",
    env: {
      ...process.env,
      NODE_ENV: "production",
      NEXT_PUBLIC_GRAPHQL_HOST: expectedHost,
    },
  });
  fs.writeFileSync(markerFile, expectedHost, "utf8");
}

async function main() {
  // Remove any leftover containers from prior interrupted runs
  try {
    execFileSync(
      "docker",
      ["rm", "-f", KC_CONTAINER, FGA_CONTAINER, REDIS_CONTAINER, PG_CONTAINER],
      { stdio: "ignore" }
    );
  } catch {
    // ignore
  }
  try {
    execFileSync("docker", ["network", "rm", DOCKER_NET], { stdio: "ignore" });
  } catch {
    // ignore
  }

  console.log("[real-e2e-harness] 1/7 Starting Docker network + PostgreSQL 18 + Redis + OpenFGA + Keycloak 26...");
  execFileSync("docker", ["network", "create", DOCKER_NET], { stdio: "inherit" });

  execFileSync(
    "docker",
    [
      "run",
      "-d",
      "--name",
      PG_CONTAINER,
      "--network",
      DOCKER_NET,
      "-p",
      `127.0.0.1:${PG_PORT}:5432`,
      "-e",
      "POSTGRES_DB=spellsource",
      "-e",
      "POSTGRES_USER=admin",
      "-e",
      "POSTGRES_PASSWORD=password",
      "docker.io/postgres:18.6-trixie@sha256:edb0c08dc33befd0262ab3b5cf1c4f3f8cfd8b09e88c05b45adee29d6761ddb6",
      "postgres",
      "-c",
      "max_connections=1000",
    ],
    { stdio: "inherit" }
  );

  execFileSync(
    "docker",
    [
      "run",
      "-d",
      "--name",
      REDIS_CONTAINER,
      "--network",
      DOCKER_NET,
      "-p",
      `127.0.0.1:${REDIS_PORT}:6379`,
      "redis:6",
    ],
    { stdio: "inherit" }
  );

  execFileSync(
    "docker",
    [
      "run",
      "-d",
      "--name",
      FGA_CONTAINER,
      "--network",
      DOCKER_NET,
      "-p",
      `127.0.0.1:${FGA_PORT}:8080`,
      "openfga/openfga:v1.8.9",
      "run",
      "--playground-enabled=false",
    ],
    { stdio: "inherit" }
  );

  await waitForPostgres(60_000);
  await waitForHttp(`http://127.0.0.1:${FGA_PORT}/healthz`, 30_000);

  execFileSync(
    "docker",
    [
      "run",
      "-d",
      "--name",
      KC_CONTAINER,
      "--network",
      DOCKER_NET,
      "-p",
      `127.0.0.1:${KC_PORT}:8080`,
      "-v",
      `${KEYCLOAK_THEME_DIR}:/opt/keycloak/themes/spellsource-keycloak-theme:ro`,
      "-e",
      "KC_BOOTSTRAP_ADMIN_USERNAME=admin",
      "-e",
      "KC_BOOTSTRAP_ADMIN_PASSWORD=admin",
      "-e",
      "KEYCLOAK_ADMIN=admin",
      "-e",
      "KEYCLOAK_ADMIN_PASSWORD=admin",
      "-e",
      "KC_DB=postgres",
      "-e",
      "KC_DB_SCHEMA=keycloak",
      "-e",
      `KC_DB_URL_HOST=${PG_CONTAINER}`,
      "-e",
      "KC_DB_URL_DATABASE=spellsource",
      "-e",
      "KC_DB_USERNAME=admin",
      "-e",
      "KC_DB_PASSWORD=password",
      "-e",
      `KC_HOSTNAME=${KC_URL}`,
      "-e",
      "KC_HOSTNAME_STRICT=false",
      "-e",
      "KC_HTTP_ENABLED=true",
      "-e",
      "JAVA_TOOL_OPTIONS=-XX:-UseBASE64Intrinsics",
      "-e",
      "JAVA_OPTS_APPEND=-Dquarkus.hibernate-orm.database.version-check.enabled=false",
      "quay.io/keycloak/keycloak:26.8.1",
      "start-dev",
    ],
    { stdio: "inherit" }
  );

  await startDeterministicOpenAiServer();
  await waitForHttp(`${KC_URL}/realms/master`, 150_000);
  console.log("[real-e2e-harness] 2/7 Real Keycloak 26.8.1, Postgres 18.6, OpenFGA 1.8.9, and Redis are up!");

  console.log("[real-e2e-harness] 3/7 Starting real spellsource-server Java JVM (Flyway V1..V57 + game engine)...");
  const serverJar = findServerShadowJar();
  const javaWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-java-e2e-"));
  tempDirs.push(javaWorkDir);
  fs.mkdirSync(path.join(javaWorkDir, "conf"), { recursive: true });
  fs.writeFileSync(
    path.join(javaWorkDir, "conf", "spellsource.yaml"),
    [
      "pg:",
      "  host: 127.0.0.1",
      `  port: ${PG_PORT}`,
      "  database: spellsource",
      "  user: admin",
      "  password: password",
      "keycloak:",
      `  authUrl: "${KC_URL}/"`,
      `  publicAuthUrl: "${KC_URL}/"`,
      "  adminUsername: admin",
      "  adminPassword: admin",
      "  realmId: hiddenswitch",
      "  realmDisplayName: Spellsource",
      `  clientId: ${KC_CLIENT_ID}`,
      `  clientSecret: ${KC_CLIENT_SECRET}`,
      "redis:",
      `  uri: "redis://127.0.0.1:${REDIS_PORT}"`,
      "migration:",
      "  shouldMigrate: true",
      "application:",
      "  useBroadcaster: true",
      "graphql:",
      `  port: ${JAVA_GQL_PORT}`,
      `  url: "http://127.0.0.1:${GRAPHQL_PORT}/graphql"`,
      "grpcConfiguration:",
      `  port: ${JAVA_GRPC_PORT}`,
      "metrics:",
      `  port: ${JAVA_METRICS_PORT}`,
      "jaeger:",
      "  enabled: false",
      "",
    ].join("\n"),
    "utf8"
  );

  const javaBin = resolveJava25Binary();
  console.log(`[real-e2e-harness] Using Java binary: ${javaBin}`);
  const javaProc = spawnLogged(
    "spellsource-server",
    javaBin,
    [
      "--enable-preview",
      "--add-opens",
      "java.base/java.lang=ALL-UNNAMED",
      "-Xmx2g",
      "-jar",
      serverJar,
    ],
    {
      cwd: javaWorkDir,
      env: { ...process.env },
    }
  );

  await waitForHttp(
    `http://127.0.0.1:${JAVA_METRICS_PORT}/readiness`,
    180_000,
    (res) => res.ok,
    javaProc
  );
  await waitForHttp(
    `http://127.0.0.1:${JAVA_GQL_PORT}/graphql`,
    60_000,
    (_res, text) => text.length > 0,
    javaProc
  );

  console.log("[real-e2e-harness] 4/7 Configuring Keycloak hiddenswitch OIDC clients & syncing RS256 JWKS into Postgres...");
  await configureKeycloakRealmAndSyncJwks();

  console.log("[real-e2e-harness] 5/7 Building Next.js production bundle & launching spellsource-authoring-agent replica...");
  ensureNextProductionBuild();

  const sharedWebEnv: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "production",
    LISTEN_HOST: "127.0.0.1",
    BASE_URL: `http://127.0.0.1:${WEB_PORT}`,
    NEXTAUTH_URL: `http://127.0.0.1:${WEB_PORT}`,
    NEXTAUTH_SECRET,
    KEYCLOAK_URL: KC_URL,
    KEYCLOAK_JWKS_URL: KC_JWKS_URL,
    KEYCLOAK_REALM: "hiddenswitch",
    KEYCLOAK_CLIENT_ID: KC_CLIENT_ID,
    KEYCLOAK_CLIENT_SECRET: KC_CLIENT_SECRET,
    GRAPHQL_HOST: `http://127.0.0.1:${GRAPHQL_PORT}`,
    NEXT_PUBLIC_GRAPHQL_HOST: `http://127.0.0.1:${GRAPHQL_PORT}`,
    OPENFGA_API_URL: `http://127.0.0.1:${FGA_PORT}`,
    REDIS_URI: `redis://127.0.0.1:${REDIS_PORT}`,
    OPENAI_API_KEY: "e2e-local-llm-key",
    AUTHORING_OPENAI_MODEL: "gpt-e2e",
    AUTHORING_MODELS_JSON: JSON.stringify([
      {
        id: "e2e-local-model",
        label: "E2E Deterministic Model",
        provider: "openai-compatible",
        providerId: "openai",
        modelId: "gpt-e2e",
        baseURL: `http://127.0.0.1:${LLM_PORT}/v1`,
        apiKeyEnvVar: "OPENAI_API_KEY",
        contextTokens: 400000,
      },
    ]),
  };

  spawnLogged("authoring-agent", "node", ["server.mjs"], {
    cwd: WEB_DIR,
    env: {
      ...sharedWebEnv,
      PORT: String(AGENT_PORT),
      OTEL_SERVICE_NAME: "spellsource-authoring-agent",
    },
  });
  await waitForHttp(`http://127.0.0.1:${AGENT_PORT}/api/graphql?init=1`, 60_000, () => true);

  console.log("[real-e2e-harness] 6/7 Launching real spellsource-graphql stitched PostGraphile gateway...");
  spawnLogged("spellsource-graphql", "node", ["build/server.js"], {
    cwd: GRAPHQL_DIR,
    env: {
      ...process.env,
      NODE_ENV: "development",
      GRAPHQL_HOST: "127.0.0.1",
      GRAPHQL_PORT: String(GRAPHQL_PORT),
      PG_HOST: "127.0.0.1",
      PG_PORT: String(PG_PORT),
      PG_DATABASE: "spellsource",
      PG_USER: "admin",
      PG_PASSWORD: "password",
      PG_AUTHORING_ROLE: "spellsource_authoring_app",
      KEYCLOAK_URL: KC_URL,
      KEYCLOAK_REALM: "hiddenswitch",
      KEYCLOAK_ISSUER: KC_ISSUER,
      KEYCLOAK_ALLOWED_ISSUERS: KC_ISSUER,
      KEYCLOAK_JWKS_URL: KC_JWKS_URL,
      KEYCLOAK_CLIENT_ID: KC_CLIENT_ID,
      KEYCLOAK_CLIENT_SECRET: KC_CLIENT_SECRET,
      SPELLSOURCE_HOST: "127.0.0.1",
      SPELLSOURCE_PORT: String(JAVA_GQL_PORT),
      AUTHORING_AGENT_GRAPHQL_URL: `http://127.0.0.1:${AGENT_PORT}/api/graphql`,
      AUTHORING_AGENT_WS_URL: `ws://127.0.0.1:${AGENT_PORT}/subscriptions`,
      AUTHORING_AGENT_REQUIRED: "true",
    },
  });
  await waitForHttp(`http://127.0.0.1:${GRAPHQL_PORT}/readiness`, 90_000);

  console.log("[real-e2e-harness] 7/7 Launching separate spellsource-web Next.js replica...");
  spawnLogged("spellsource-web", "node", ["server.mjs"], {
    cwd: WEB_DIR,
    env: {
      ...sharedWebEnv,
      PORT: String(WEB_PORT),
      OTEL_SERVICE_NAME: "spellsource-web",
    },
  });
  await waitForHttp(`http://127.0.0.1:${WEB_PORT}/authoring`, 60_000);

  const healthServer = http.createServer((req, res) => {
    if (req.url === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          webUrl: `http://127.0.0.1:${WEB_PORT}`,
          graphqlUrl: `http://127.0.0.1:${GRAPHQL_PORT}/graphql`,
          keycloakUrl: KC_URL,
          keycloakIssuer: KC_ISSUER,
          openfgaUrl: `http://127.0.0.1:${FGA_PORT}`,
        })
      );
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) =>
    healthServer.listen(HARNESS_PORT, "127.0.0.1", () => resolve())
  );
  console.log(
    `[real-e2e-harness] ALL REAL SERVICES HEALTHY! Ready at http://127.0.0.1:${WEB_PORT} (healthz: http://127.0.0.1:${HARNESS_PORT}/healthz)`
  );
}

main().catch((err) => {
  console.error("[real-e2e-harness] Fatal startup error:", err);
  cleanupSync();
  process.exit(1);
});
