import { context as otelContext, propagation, trace } from "@opentelemetry/api";
import express, { Application, Request, Response } from "express";
import { spellsourceHost, spellsourcePort } from "./config";

const TRACES_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Accept, uber-trace-id, traceparent, tracestate, baggage",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const applyTracesCorsHeaders = (res: Response): void => {
  for (const [key, value] of Object.entries(TRACES_CORS_HEADERS)) {
    res.setHeader(key, value);
  }
};

export interface TracesProxyTarget {
  host: string;
  port: string | number;
}

const firstHeaderToken = (val: string | string[] | undefined): string | undefined => {
  const raw = Array.isArray(val) ? val[0] : val;
  if (typeof raw !== "string") {
    return undefined;
  }
  const first = raw.split(",")[0]?.trim();
  return first || undefined;
};

export const registerTracesProxyRoutes = (
  app: Application,
  resolveTarget: () => TracesProxyTarget = () => ({
    host: spellsourceHost,
    port: spellsourcePort,
  })
): void => {
  const routes = ["/traces", "/graphql/traces"];
  const rawJsonBody = express.raw({ type: "*/*", limit: "2mb" });

  for (const route of routes) {
    app.options(route, (_req: Request, res: Response) => {
      applyTracesCorsHeaders(res);
      res.status(204).end();
    });

    app.post(route, rawJsonBody, async (req: Request, res: Response) => {
      applyTracesCorsHeaders(res);
      const { host, port } = resolveTarget();
      const forwardHeaders: Record<string, string> = {
        "Content-Type": "application/json",
      };
      for (const name of ["uber-trace-id", "authorization"] as const) {
        const token = firstHeaderToken(req.headers[name]);
        if (token) {
          forwardHeaders[name] = token;
        }
      }

      const carrier: Record<string, string> = {};
      const incomingTraceparent = firstHeaderToken(req.headers.traceparent);
      if (incomingTraceparent) {
        carrier.traceparent = incomingTraceparent;
      }
      if (typeof req.headers.tracestate === "string" && req.headers.tracestate) {
        carrier.tracestate = req.headers.tracestate;
      }
      if (typeof req.headers.baggage === "string" && req.headers.baggage) {
        carrier.baggage = req.headers.baggage;
      }
      const extractedCtx = propagation.extract(otelContext.active(), carrier);
      if (!trace.getSpan(extractedCtx) && incomingTraceparent) {
        forwardHeaders.traceparent = incomingTraceparent;
      }

      const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : typeof req.body === "string"
          ? Buffer.from(req.body, "utf-8")
          : req.body && typeof req.body === "object"
            ? Buffer.from(JSON.stringify(req.body), "utf-8")
            : Buffer.from("{}", "utf-8");

      try {
        const upstream = await otelContext.with(extractedCtx, () =>
          fetch(`http://${host}:${port}/traces`, {
            method: "POST",
            headers: forwardHeaders,
            body: new Uint8Array(rawBody),
          })
        );
        const contentType = upstream.headers.get("content-type");
        if (contentType) {
          res.setHeader("Content-Type", contentType);
        }
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.status(upstream.status).send(buf);
      } catch {
        res.status(502).json({ error: "Upstream trace collector unavailable" });
      }
    });
  }
};
