#!/usr/bin/env node
/**
 * Custom invariant linter for Spellsource Web, MCP, Prompt Caching, SEO/Privacy,
 * Next.js API response completeness, and JS <-> Unity WebGL game-state bridge parity.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RESPONSE_TERMINATOR_RE =
  /\bres\.(?:status\([^)]*\)\.(?:json|send|end)|json|send|end|redirect|write)\b|\.(?:json|send|end)\s*\(|\bpipeUIMessageStreamToResponse\b|\bpipe\s*\(\s*res\b/;

export function lintSpellsourceWeb(webRoot) {
  const errors = [];

  // 1. Every Next.js API route handler in src/pages/api/** (except [...nextauth].ts) must send a response
  //    and never fall off the end of the default handler with a silent return (prevents HTTP 504 timeouts).
  const apiDir = path.join(webRoot, "src", "pages", "api");
  const walkFiles = (dir) => {
    if (!fs.existsSync(dir)) return [];
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walkFiles(full));
      else if (entry.isFile() && /\.(ts|tsx|js)$/.test(entry.name)) out.push(full);
    }
    return out;
  };

  for (const apiFile of walkFiles(apiDir)) {
    const rel = path.relative(webRoot, apiFile).replace(/\\/g, "/");
    if (rel.endsWith("[...nextauth].ts")) continue;
    const src = fs.readFileSync(apiFile, "utf8");
    if (!RESPONSE_TERMINATOR_RE.test(src)) {
      errors.push(`${rel}: Next.js API handler has no HTTP response terminator (res.status().json/send/end)`);
    }
    // Detect trailing bare return or missing response at the end of default handler function
    const handlerMatch = src.match(/export\s+default\s+(?:async\s+)?function\s+\w*\s*\([^)]*\)\s*\{([\s\S]*)\}\s*$/);
    if (handlerMatch) {
      const body = handlerMatch[1].trimEnd();
      const tailLines = body
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("//"));
      const lastStmt = tailLines.slice(-4).join(" ");
      if (
        !RESPONSE_TERMINATOR_RE.test(lastStmt) &&
        !/\breturn\s+\w+\(req,\s*res\)/.test(lastStmt) &&
        !/\bthrow\b/.test(lastStmt) &&
        !lastStmt.endsWith("}")
      ) {
        errors.push(`${rel}: handler body ends without sending an HTTP response ('${lastStmt.slice(-80)}')`);
      }
    }
  }

  // 2. Prompt-cache static prefix invariant: AUTHORING_SYSTEM_PROMPT must never contain runtime ${...} interpolation
  const promptFiles = [
    path.join(webRoot, "src", "server", "authoring", "tools.ts"),
    path.join(webRoot, "src", "server", "authoring", "core", "prompt-context.ts"),
  ].filter((p) => fs.existsSync(p));
  if (promptFiles.length === 0) {
    errors.push("Missing prompt-context.ts / tools.ts defining AUTHORING_SYSTEM_PROMPT");
  }
  for (const pf of promptFiles) {
    const text = fs.readFileSync(pf, "utf8");
    const promptDecl = text.match(/export\s+const\s+AUTHORING_SYSTEM_PROMPT\s*=\s*`([\s\S]*?)`;/);
    if (promptDecl && /\$\{/.test(promptDecl[1])) {
      errors.push(
        `${path.relative(webRoot, pf)}: AUTHORING_SYSTEM_PROMPT contains template interpolation \${...}, breaking OpenAI/vLLM prefix caching`
      );
    }
  }

  // 3. JS <-> Unity WebGL game-state bridge contract
  const bridgeFile = path.join(webRoot, "src", "components", "authoring", "UnityBridgeController.ts");
  if (!fs.existsSync(bridgeFile)) {
    errors.push("src/components/authoring/UnityBridgeController.ts is missing");
  } else {
    const bridgeSrc = fs.readFileSync(bridgeFile, "utf8");
    for (const token of [
      '"get_game_state"',
      '"get_session_token"',
      "inspectUnityGameState",
      "__spellsourceUnityGameState",
      "__spellsourceInspectUnityGameState",
    ]) {
      if (!bridgeSrc.includes(token)) {
        errors.push(`src/components/authoring/UnityBridgeController.ts: missing required WebGL bridge token ${token}`);
      }
    }
  }

  // 4. Single Configurable WebGL Canvas Invariant: createUnityInstance may ONLY exist in src/components/webgl/SpellsourceWebGLCanvas.tsx
  const srcDir = path.join(webRoot, "src");
  for (const file of walkFiles(srcDir)) {
    const rel = path.relative(webRoot, file).replace(/\\/g, "/");
    if (rel.includes("__tests__") || rel.endsWith(".test.ts") || rel.endsWith(".test.tsx")) continue;
    const text = fs.readFileSync(file, "utf8");
    if (text.includes("createUnityInstance") && rel !== "src/components/webgl/SpellsourceWebGLCanvas.tsx") {
      errors.push(
        `${rel}: forbidden createUnityInstance usage; wrap src/components/webgl/SpellsourceWebGLCanvas.tsx instead of reinventing the WebGL component`
      );
    }
  }

  // 5. SEO & Privacy Policy / Data Protection Agreement invariants
  for (const requiredRel of [
    "src/pages/privacy.tsx",
    "src/pages/dpa.tsx",
    "src/pages/sitemap.xml.tsx",
    "public/robots.txt",
    "public/llms.txt",
    "src/pages/api/mcp.ts",
  ]) {
    if (!fs.existsSync(path.join(webRoot, requiredRel))) {
      errors.push(`${requiredRel}: required SEO/legal/MCP endpoint file is missing`);
    }
  }

  // 6. DRY Dynamic Card Portrait Framing Invariant:
  //    MouseCardTextLayout.cs must apply ONE unified sprite framing rule (title poke cap +
  //    downward overflow under description) to all dynamic cards, never a mouse-only m_Hand fork.
  const repoRoot = path.resolve(webRoot, "..");
  const cardLayoutFile = path.join(
    repoRoot,
    "spellsource-client",
    "src",
    "unity",
    "Assets",
    "Scripts",
    "UI",
    "MouseCardTextLayout.cs"
  );
  if (fs.existsSync(cardLayoutFile)) {
    const layoutSrc = fs.readFileSync(cardLayoutFile, "utf8");
    if (/if\s*\(\s*sprite\s*!=\s*null\s*&&\s*m_Hand\s*!=\s*null\s*\)/.test(layoutSrc)) {
      errors.push(
        "spellsource-client/src/unity/Assets/Scripts/UI/MouseCardTextLayout.cs: sprite portrait framing must be unified for all dynamic cards (do not fork on m_Hand != null)"
      );
    }
    if (!layoutSrc.includes("titlePokeAllowance") || !layoutSrc.includes("Mathf.Min(desiredOffset, maxOffset)")) {
      errors.push(
        "spellsource-client/src/unity/Assets/Scripts/UI/MouseCardTextLayout.cs: missing unified top-cap + downward-overflow sprite framing rule"
      );
    }
  }

  const footerCandidates = [
    path.join(webRoot, "src", "components", "footer.tsx"),
    path.join(webRoot, "src", "components", "Footer.tsx"),
  ].filter((p) => fs.existsSync(p));
  if (footerCandidates.length > 0) {
    const footerSrc = fs.readFileSync(footerCandidates[0], "utf8");
    if (!footerSrc.includes("/privacy")) {
      errors.push(`${path.relative(webRoot, footerCandidates[0])}: footer must link to /privacy`);
    }
  }

  // 7. GraphQL-Only API Invariant (ratcheting allowlist — no new Next.js REST API endpoints).
  //    All application APIs must be exposed through GraphQL (spellsource-graphql / authoring-agent subgraph).
  //    Only protocol necessities (NextAuth, probes, metrics, MCP, binary image delivery, WS upgrade)
  //    plus legacy routes queued for GraphQL migration are permitted. Removing a legacy route requires
  //    removing it from LEGACY_REST_API_ALLOWLIST so the ratchet only tightens.
  const PROTOCOL_REQUIRED_API_ROUTES = new Set([
    "src/pages/api/graphql.ts",
    "src/pages/api/auth/[...nextauth].ts",
    "src/pages/api/readiness.ts",
    "src/pages/api/metrics.ts",
    "src/pages/api/mcp.ts",
    "src/pages/api/art/[...name].ts",
    "src/pages/api/art/generated/[hash].ts",
    "src/pages/api/art/uploaded/[userId]/[uuid].ts",
    // Protocol-required authoring streams: binary media (<img src> / PNG / .aseprite),
    // vendored @hiddenswitch/besprited-mcp/browser polling, and GET-only Besprited WS upgrade bootstrap.
    "src/pages/api/authoring/uploads.ts",
    "src/pages/api/authoring/card-image.ts",
    "src/pages/api/authoring/layered-art.ts",
    "src/pages/api/authoring/besprited.ts",
    "src/pages/api/authoring/besprited-widget.ts",
  ]);
  const LEGACY_REST_API_ALLOWLIST = new Set([
    "src/pages/api/art/generate.ts",
    "src/pages/api/art/publish.ts",
    "src/pages/api/art/upload.ts",
    "src/pages/api/auth/profile.ts",
    "src/pages/api/public-config.ts",
    "src/pages/api/try/card-image.ts",
    "src/pages/api/try/deck-cards.ts",
    "src/pages/api/webgl/build.ts",
    "src/pages/api/whats-new.ts",
  ]);
  const discoveredApiRoutes = new Set(
    walkFiles(apiDir).map((f) => path.relative(webRoot, f).replace(/\\/g, "/"))
  );
  for (const route of discoveredApiRoutes) {
    if (!PROTOCOL_REQUIRED_API_ROUTES.has(route) && !LEGACY_REST_API_ALLOWLIST.has(route)) {
      errors.push(
        `${route}: new Next.js REST API route is forbidden by the GraphQL-only invariant. Expose this operation via GraphQL (spellsource-graphql / authoring-agent subgraph) instead.`
      );
    }
  }
  for (const legacy of LEGACY_REST_API_ALLOWLIST) {
    if (!discoveredApiRoutes.has(legacy)) {
      errors.push(
        `${legacy}: listed in LEGACY_REST_API_ALLOWLIST but already deleted — remove it from the allowlist to tighten the GraphQL-only ratchet.`
      );
    }
  }

  // 7b. Zero Authoring JSON REST Client/Handler Invariant:
  //     No client code under src/components/**, src/pages/** (non-API), or src/lib/** may reference
  //     any /api/authoring/* endpoint other than the 5 protocol-required binary/WS endpoints,
  //     and besprited-widget.ts must never re-introduce a POST JSON mutation handler.
  const bespritedWidgetFile = path.join(webRoot, "src", "pages", "api", "authoring", "besprited-widget.ts");
  if (fs.existsSync(bespritedWidgetFile)) {
    const bwSrc = fs.readFileSync(bespritedWidgetFile, "utf8");
    if (/req\.method\s*===\s*["']POST["']/.test(bwSrc)) {
      errors.push(
        "src/pages/api/authoring/besprited-widget.ts: POST mutations are forbidden; use SaveAuthoringBespritedWidget GraphQL mutation instead."
      );
    }
  }
  const AUTHORING_API_REF_RE = /\/api\/authoring\/([a-z0-9_-]+)/gi;
  const ALLOWED_AUTHORING_PROTOCOL_PATHS = new Set([
    "uploads",
    "card-image",
    "layered-art",
    "besprited",
    "besprited-widget",
    "besprited-ws",
  ]);
  for (const file of walkFiles(srcDir)) {
    const rel = path.relative(webRoot, file).replace(/\\/g, "/");
    if (
      rel.includes("__tests__") ||
      rel.endsWith(".test.ts") ||
      rel.endsWith(".test.tsx") ||
      rel.startsWith("src/pages/api/") ||
      rel.startsWith("src/server/")
    ) {
      continue;
    }
    const text = fs.readFileSync(file, "utf8");
    for (const match of text.matchAll(AUTHORING_API_REF_RE)) {
      const slug = match[1];
      if (!ALLOWED_AUTHORING_PROTOCOL_PATHS.has(slug)) {
        errors.push(
          `${rel}: forbidden REST reference '/api/authoring/${slug}'; all authoring JSON operations must use generated GraphQL documents.`
        );
      }
    }
  }

  // 8. OpenTelemetry Observability & Trace Propagation Invariant:
  //    a) The authoring GraphQL subgraph must extract incoming W3C trace context, start a server
  //       span, and record GraphQL errors (SpanStatusCode.ERROR + recordException) so HTTP-200
  //       GraphQL errors (e.g. FORBIDDEN) are never reported as OK spans.
  //    b) Every service client (`src/server/*-client.ts` and `fetch(` modules under
  //       `src/server/authoring/**`) must participate in OTEL spans / W3C trace propagation.
  const subgraphFile = path.join(webRoot, "src", "server", "authoring", "graphql-subgraph.ts");
  if (fs.existsSync(subgraphFile)) {
    const subgraphSrc = fs.readFileSync(subgraphFile, "utf8");
    for (const token of ["startActiveSpan", "recordException", "SpanStatusCode.ERROR", ".extract("]) {
      if (!subgraphSrc.includes(token)) {
        errors.push(
          `src/server/authoring/graphql-subgraph.ts: missing required OTEL instrumentation token '${token}'`
        );
      }
    }
  }

  const LEGACY_UNTRACED_FETCH_ALLOWLIST = new Set([
    "src/server/authoring/engine-source.ts",
    "src/server/authoring/openai-credit-metrics.ts",
    "src/server/authoring/quotas.ts",
    "src/server/authoring/request-auth.ts",
    "src/server/authoring/workshop-match-trace.ts",
  ]);
  const OTEL_SIGNAL_RE =
    /@opentelemetry\/api|\bwithSpan\b|\bstartActiveSpan\b|\binjectActiveTraceHeaders\b|\bpropagation\.inject\b/;
  const authoringServerDir = path.join(webRoot, "src", "server", "authoring");
  const serverDir = path.join(webRoot, "src", "server");
  const candidateFiles = new Set([
    ...walkFiles(authoringServerDir),
    ...(fs.existsSync(serverDir)
      ? fs
          .readdirSync(serverDir)
          .filter((name) => name.endsWith("-client.ts"))
          .map((name) => path.join(serverDir, name))
      : []),
  ]);
  for (const file of candidateFiles) {
    const rel = path.relative(webRoot, file).replace(/\\/g, "/");
    if (rel.includes("__tests__") || rel.endsWith(".test.ts")) continue;
    const src = fs.readFileSync(file, "utf8");
    const callsFetch = /\bfetch\s*\(/.test(src);
    if (!callsFetch && !rel.endsWith("-client.ts")) continue;
    if (OTEL_SIGNAL_RE.test(src)) continue;
    if (!LEGACY_UNTRACED_FETCH_ALLOWLIST.has(rel)) {
      errors.push(
        `${rel}: outbound service client/fetch module must participate in OpenTelemetry spans & W3C trace propagation (use withSpan / startActiveSpan / injectActiveTraceHeaders / propagation.inject).`
      );
    }
  }

  //    c) When the sibling GitOps repo is present, verify core authoring & auth deployments export OTEL traces.
  const gitopsDir = path.resolve(repoRoot, "..", "hiddenswitch-secrets", "deploy", "appmana-cluster-03", "gitops");
  if (fs.existsSync(gitopsDir)) {
    for (const manifest of ["authoring-agent.yaml", "website.yaml", "graphql.yaml", "openfga.yaml"]) {
      const manifestPath = path.join(gitopsDir, manifest);
      if (!fs.existsSync(manifestPath)) continue;
      const yaml = fs.readFileSync(manifestPath, "utf8");
      if (!/OTEL_EXPORTER_OTLP|OPENFGA_TRACE_ENABLED/.test(yaml)) {
        errors.push(
          `hiddenswitch-secrets/deploy/appmana-cluster-03/gitops/${manifest}: deployment is missing OpenTelemetry trace export configuration (OTEL_EXPORTER_OTLP_* or OPENFGA_TRACE_ENABLED).`
        );
      }
    }
  }

  // 9. Single-Issuer Keycloak + OpenFGA Invariant:
  //    Keycloak is the sole token issuer across Spellsource. Never mint ad-hoc NEXTAUTH_SECRET JWE
  //    capability tokens outside `[...nextauth].ts`, custom play/opponent cookies, or random `bwt_*`
  //    WebSocket bearer tickets.
  for (const file of walkFiles(srcDir)) {
    const rel = path.relative(webRoot, file).replace(/\\/g, "/");
    if (rel.includes("__tests__") || rel.endsWith(".test.ts") || rel.endsWith(".test.tsx")) continue;
    const text = fs.readFileSync(file, "utf8");
    if (
      text.includes("next-auth/jwt") &&
      rel !== "src/pages/api/auth/[...nextauth].ts" &&
      rel !== "src/global.d.ts"
    ) {
      errors.push(
        `${rel}: forbidden next-auth/jwt import outside [...nextauth].ts. Keycloak is the sole token issuer; model authorization grants in OpenFGA instead of minting custom JWE tokens.`
      );
    }
    if (/spellsource-play-guest|spellsource-invited-player/.test(text)) {
      errors.push(
        `${rel}: forbidden ad-hoc guest cookie; use the single NextAuth Keycloak guest session instead.`
      );
    }
    if (/\bmintBespritedWidgetWsTicket\b|\bverifyBespritedWidgetWsTicket\b|\bbwt_/.test(text)) {
      errors.push(
        `${rel}: forbidden ad-hoc Besprited WebSocket ticket; use RFC 8693 Keycloak token exchange (audience: "besprited") instead.`
      );
    }
  }
  for (const noRandomTokenRel of [
    "src/server/authoring/sharing-service.ts",
    "src/server/authoring/besprited-widget-grants.ts",
    "src/server/authoring/match-receipt.ts",
  ]) {
    const full = path.join(webRoot, noRandomTokenRel);
    if (fs.existsSync(full) && /\brandomBytes\b/.test(fs.readFileSync(full, "utf8"))) {
      errors.push(
        `${noRandomTokenRel}: forbidden randomBytes() token generation; use OpenFGA invite:<uuid> objects and Keycloak RS256 JWTs.`
      );
    }
  }

  return errors;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const webRoot = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
  const violations = lintSpellsourceWeb(webRoot);
  if (violations.length > 0) {
    for (const v of violations) {
      console.error(`[check-authoring-invariants] ERROR: ${v}`);
    }
    process.exit(1);
  }
  console.log(`[check-authoring-invariants] OK (${webRoot})`);
}
