#!/usr/bin/env node
"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

process.env.BESPRITED_OTEL_INLINE = "1";
process.env.BESPRITED_ROOT = process.env.BESPRITED_ROOT || "/opt/besprited/runtime";
process.env.BESPRITED_DIR =
  process.env.BESPRITED_DIR || path.join(process.env.BESPRITED_ROOT, "web");
process.env.BESPRITED_WORKER =
  process.env.BESPRITED_WORKER ||
  path.join(process.env.BESPRITED_ROOT, "bin", "besprited-document-server");
process.env.BESPRITED_STATE_DIR = process.env.BESPRITED_STATE_DIR || "/tmp/besprited-state";

const { localBackend } = require("/opt/besprited/mcp/node_modules/@hiddenswitch/besprited-mcp/dist/local.js");
const { BespritedMcpServer } = require("/opt/besprited/mcp/node_modules/@hiddenswitch/besprited-mcp/dist/mcp.js");

const DAEMON_SOCK = process.env.BESPRITED_MCP_DAEMON_SOCK || "/tmp/besprited-mcp-daemon.sock";
const STATE_DIR = process.env.BESPRITED_STATE_DIR;
const ARTIFACTS_ROOT = path.resolve(process.env.BESPRITED_WORKSPACE_ROOT || "/workspace/artifacts");
const WEB_DIR = process.env.BESPRITED_DIR;

function resolveSafeArtifactPath(rawPath) {
  const baseName = path.posix.basename(String(rawPath).trim().replace(/\\/g, "/"));
  if (!baseName || baseName === "." || baseName === ".." || baseName.includes("..")) {
    throw new Error(`Invalid sandbox artifact path: ${rawPath}`);
  }
  const realRoot = fs.existsSync(ARTIFACTS_ROOT) ? fs.realpathSync(ARTIFACTS_ROOT) : ARTIFACTS_ROOT;
  const resolved = path.resolve(realRoot, baseName);
  if (!resolved.startsWith(realRoot + path.sep)) {
    throw new Error(`Refusing path outside ${realRoot}: ${rawPath}`);
  }
  try {
    const st = fs.lstatSync(resolved);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing symbolic link in sandbox artifacts: ${rawPath}`);
    }
  } catch (err) {
    if (err && err.code !== "ENOENT") {
      throw err;
    }
  }
  return resolved;
}

function atomicWriteBytes(filePath, bytes) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, bytes);
  fs.renameSync(tmp, filePath);
}

async function runDaemon() {
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  fs.chmodSync(STATE_DIR, 0o700);
  fs.mkdirSync(ARTIFACTS_ROOT, { recursive: true });
  try {
    fs.unlinkSync(DAEMON_SOCK);
  } catch {
    // socket did not exist
  }

  const backend = localBackend(WEB_DIR);
  const mcpServer = new BespritedMcpServer({ backend });
  await mcpServer.handlePayload({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "spellsource-sandbox-daemon", version: "0.4.0" },
    },
  });

  let rpcSeq = 10;
  let activeFilePath = null;
  let serialQueue = Promise.resolve();

  async function processPayload(req) {
    if (typeof req.readAsepriteFilePath === "string") {
      const target = resolveSafeArtifactPath(req.readAsepriteFilePath);
      if (!fs.existsSync(target)) {
        return { ok: false, error: `Aseprite artifact not found: ${target}` };
      }
      return { ok: true, asepriteBase64: fs.readFileSync(target).toString("base64") };
    }

    const toolName = String(req.toolName || "");
    if (!toolName) {
      return { ok: false, error: "Missing toolName" };
    }

    const args = { ...(req.arguments && typeof req.arguments === "object" ? req.arguments : {}) };
    const requestedPath =
      typeof args.filePath === "string"
        ? resolveSafeArtifactPath(args.filePath)
        : typeof req.filePath === "string"
        ? resolveSafeArtifactPath(req.filePath)
        : null;

    if (typeof args.filePath === "string" && requestedPath) {
      args.filePath = requestedPath;
    }

    if (
      typeof req.seedAsepriteBase64 === "string" &&
      req.seedAsepriteBase64.length > 0 &&
      requestedPath
    ) {
      if (req.overwriteSeed === true || !fs.existsSync(requestedPath)) {
        atomicWriteBytes(requestedPath, Buffer.from(req.seedAsepriteBase64, "base64"));
      }
    }

    if (
      requestedPath &&
      toolName !== "besprited_open" &&
      toolName !== "besprited_create" &&
      activeFilePath !== requestedPath &&
      fs.existsSync(requestedPath)
    ) {
      const autoOpen = await mcpServer.handlePayload({
        jsonrpc: "2.0",
        id: ++rpcSeq,
        method: "tools/call",
        params: {
          name: "besprited_open",
          arguments: { filePath: requestedPath },
          _meta: req._meta || { returnOtelSpans: true },
        },
      });
      if (!autoOpen?.error && !autoOpen?.result?.isError) {
        activeFilePath = requestedPath;
      }
    }

    const reply = await mcpServer.handlePayload({
      jsonrpc: "2.0",
      id: ++rpcSeq,
      method: "tools/call",
      params: {
        name: toolName,
        arguments: args,
        _meta: { ...(req._meta || {}), returnOtelSpans: true },
      },
    });

    if (reply?.error) {
      return { ok: false, error: reply.error.message || "MCP JSON-RPC error" };
    }

    if (
      (toolName === "besprited_open" || toolName === "besprited_create") &&
      requestedPath &&
      !reply?.result?.isError
    ) {
      activeFilePath = requestedPath;
    }

    return { ok: true, result: reply.result };
  }

  const server = net.createServer((conn) => {
    let buf = "";
    conn.setEncoding("utf8");
    conn.on("data", (chunk) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const line = buf.slice(0, nl).trim();
      buf = "";
      serialQueue = serialQueue
        .then(async () => {
          const parsed = JSON.parse(line);
          return await processPayload(parsed);
        })
        .catch((err) => ({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }))
        .then((out) => {
          try {
            conn.end(JSON.stringify(out) + "\n");
          } catch {
            conn.destroy();
          }
        });
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(DAEMON_SOCK, () => {
      try {
        fs.chmodSync(DAEMON_SOCK, 0o600);
      } catch {
        // ignore chmod on synthetic fs
      }
      resolve();
    });
  });

  const shutdown = async () => {
    server.close();
    if (typeof backend.close === "function") {
      await backend.close().catch(() => undefined);
    }
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

function connectOnce(line) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(DAEMON_SOCK);
    let out = "";
    client.setEncoding("utf8");
    client.on("connect", () => {
      client.write(line.trim() + "\n");
    });
    client.on("data", (chunk) => {
      out += chunk;
      if (out.includes("\n")) {
        client.end();
      }
    });
    client.on("end", () => resolve(out.trim()));
    client.on("close", () => {
      if (out.trim()) resolve(out.trim());
    });
    client.on("error", reject);
  });
}

async function ensureDaemonAndSend(line) {
  try {
    return await connectOnce(line);
  } catch {
    const child = spawn(process.execPath, [process.argv[1], "--daemon"], {
      detached: true,
      stdio: "ignore",
      env: process.env,
    });
    child.unref();

    const deadline = Date.now() + 8_000;
    let lastErr;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 120));
      try {
        return await connectOnce(line);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error("Timed out starting sandbox-besprited-mcp daemon");
  }
}

async function runCli() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
    if (Buffer.concat(chunks).includes(10)) break;
  }
  const line = Buffer.concat(chunks).toString("utf8").split("\n")[0].trim();
  if (!line) {
    process.stdout.write(JSON.stringify({ ok: false, error: "Empty request" }) + "\n");
    return;
  }
  try {
    const resp = await ensureDaemonAndSend(line);
    process.stdout.write(resp.split("\n")[0] + "\n");
  } catch (err) {
    process.stdout.write(
      JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }) + "\n"
    );
  }
}

if (process.argv.includes("--daemon")) {
  runDaemon().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  runCli();
}
