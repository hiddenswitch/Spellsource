import { PassThrough, type Readable, type Writable } from "node:stream";
import {
  type JsonRpcRequest,
  type JsonRpcResponse,
  SpellsourceMcpServer,
  type SpellsourceMcpServerOptions,
} from "./server";

export interface SpellsourceMcpStdioTransportOptions {
  server: SpellsourceMcpServer;
  input?: Readable;
  output?: Writable;
}

/**
 * Standard MCP JSON-RPC 2.0 Stdio transport (newline-delimited JSON messages per MCP specification).
 * Can bind to `process.stdin`/`process.stdout` for local CLI / Claude Desktop / AGY integration
 * or to in-memory `PassThrough` streams for deterministic testing.
 */
export class SpellsourceMcpStdioTransport {
  private readonly server: SpellsourceMcpServer;
  private readonly input: Readable;
  private readonly output: Writable;
  private buffer = "";
  private closed = false;
  private pendingChain: Promise<void> = Promise.resolve();
  private readonly onDataHandler: (chunk: Buffer | string) => void;

  constructor(options: SpellsourceMcpStdioTransportOptions) {
    this.server = options.server;
    this.input = options.input ?? process.stdin;
    this.output = options.output ?? process.stdout;
    this.onDataHandler = (chunk: Buffer | string) => {
      if (this.closed) return;
      this.buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      this.drainLines();
    };
  }

  start(): void {
    this.closed = false;
    this.input.on("data", this.onDataHandler);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.input.off("data", this.onDataHandler);
    await this.pendingChain;
  }

  private drainLines(): void {
    let newlineIdx = this.buffer.indexOf("\n");
    while (newlineIdx >= 0) {
      const line = this.buffer.slice(0, newlineIdx).trim();
      this.buffer = this.buffer.slice(newlineIdx + 1);
      if (line.length > 0) {
        this.pendingChain = this.pendingChain.then(() => this.processLine(line));
      }
      newlineIdx = this.buffer.indexOf("\n");
    }
  }

  private async processLine(line: string): Promise<void> {
    const response = await this.server.handleRawJson(line);
    if (response !== null && !this.closed) {
      this.output.write(`${JSON.stringify(response)}\n`);
    }
  }
}

/**
 * Creates a connected in-memory stdio client/server pair speaking newline-delimited JSON-RPC 2.0.
 */
export function createInMemoryMcpStdioClient(server: SpellsourceMcpServer): {
  transport: SpellsourceMcpStdioTransport;
  request: <TResult = unknown>(
    method: string,
    params?: Record<string, unknown>
  ) => Promise<TResult>;
  notify: (method: string, params?: Record<string, unknown>) => void;
  close: () => Promise<void>;
} {
  const clientToServer = new PassThrough();
  const serverToClient = new PassThrough();
  const transport = new SpellsourceMcpStdioTransport({
    server,
    input: clientToServer,
    output: serverToClient,
  });
  transport.start();

  let nextId = 1;
  let readBuf = "";
  const pending = new Map<
    string | number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();

  serverToClient.on("data", (chunk: Buffer | string) => {
    readBuf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let nl = readBuf.indexOf("\n");
    while (nl >= 0) {
      const raw = readBuf.slice(0, nl).trim();
      readBuf = readBuf.slice(nl + 1);
      if (raw) {
        const msg = JSON.parse(raw) as JsonRpcResponse;
        if (msg.id !== null) {
          const entry = pending.get(msg.id);
          if (entry) {
            pending.delete(msg.id);
            if ("error" in msg) {
              entry.reject(new Error(`MCP Error (${msg.error.code}): ${msg.error.message}`));
            } else {
              entry.resolve(msg.result);
            }
          }
        }
      }
      nl = readBuf.indexOf("\n");
    }
  });

  return {
    transport,
    request: <TResult = unknown>(method: string, params?: Record<string, unknown>) => {
      const id = nextId++;
      const req: JsonRpcRequest = {
        jsonrpc: "2.0",
        id,
        method,
        ...(params ? { params } : {}),
      };
      return new Promise<TResult>((resolve, reject) => {
        pending.set(id, {
          resolve: (v) => resolve(v as TResult),
          reject,
        });
        clientToServer.write(`${JSON.stringify(req)}\n`);
      });
    },
    notify: (method: string, params?: Record<string, unknown>) => {
      const req: JsonRpcRequest = {
        jsonrpc: "2.0",
        method,
        ...(params ? { params } : {}),
      };
      clientToServer.write(`${JSON.stringify(req)}\n`);
    },
    close: async () => {
      await transport.close();
      clientToServer.end();
      serverToClient.end();
    },
  };
}

export function startSpellsourceMcpStdioCli(
  options?: Partial<SpellsourceMcpServerOptions> & { input?: Readable; output?: Writable }
): SpellsourceMcpStdioTransport {
  const userSub =
    options?.userSub ||
    process.env.SPELLSOURCE_USER_SUB?.trim() ||
    "mcp-local-designer";
  const accessToken =
    options?.accessToken || process.env.SPELLSOURCE_ACCESS_TOKEN?.trim() || "";
  const server = new SpellsourceMcpServer({
    ...options,
    userSub,
    accessToken,
    defaultProjectId: options?.defaultProjectId ?? process.env.SPELLSOURCE_PROJECT_ID?.trim(),
  });
  const transport = new SpellsourceMcpStdioTransport({
    server,
    input: options?.input,
    output: options?.output,
  });
  transport.start();
  return transport;
}

/* c8 ignore start */
if (typeof require !== "undefined" && require.main === module) {
  startSpellsourceMcpStdioCli();
}
/* c8 ignore stop */
