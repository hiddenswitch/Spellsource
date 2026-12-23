import {
  type Context,
  context,
  propagation,
  type Span,
  SpanKind,
  SpanStatusCode,
  trace,
  type Tracer,
} from "@opentelemetry/api";
import {
  CompositePropagator,
  W3CBaggagePropagator,
  W3CTraceContextPropagator,
} from "@opentelemetry/core";
import type { NodeSDK } from "@opentelemetry/sdk-node";
import type {
  ReadableSpan,
  Span as SdkSpan,
  SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from "@opentelemetry/semantic-conventions";
import { websiteVersion } from "../../lib/public-config";
import { getServerConfig } from "../config";

export const ENDUSER_ID_ATTR = "enduser.id";
export const SPELLSOURCE_ATTR_PREFIX = "spellsource.";

const UNTRACED_INCOMING_EXACT_PATHS = new Set(["/", "/api/readiness", "/healthz"]);
const HEALTH_CHECK_USER_AGENT_PREFIXES = ["ELB-HealthChecker/", "kube-probe/", "Prometheus/"];

const SENSITIVE_HEADER_SUFFIXES = [
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
] as const;

class ResilientW3CTraceContextPropagator extends W3CTraceContextPropagator {
  override extract(contextArg: Context, carrier: unknown, getter: Parameters<W3CTraceContextPropagator["extract"]>[2]): Context {
    return super.extract(contextArg, carrier, {
      keys: (c) => getter.keys(c),
      get: (c, key) => {
        const raw = getter.get(c, key);
        if (key.toLowerCase() === "traceparent" && typeof raw === "string" && raw.includes(",")) {
          return raw.split(",").at(-1)?.trim();
        }
        return raw;
      },
    });
  }
}

export function createSpellsourcePropagator(): CompositePropagator {
  return new CompositePropagator({
    propagators: [new ResilientW3CTraceContextPropagator(), new W3CBaggagePropagator()],
  });
}

let propagatorsRegistered = false;
export function ensurePropagatorsRegistered(): void {
  if (!propagatorsRegistered) {
    propagation.setGlobalPropagator(createSpellsourcePropagator());
    propagatorsRegistered = true;
  }
}

ensurePropagatorsRegistered();

export function isUntracedIncomingPath(rawUrl?: string, userAgent?: string): boolean {
  if (
    userAgent &&
    HEALTH_CHECK_USER_AGENT_PREFIXES.some((prefix) => userAgent.startsWith(prefix))
  ) {
    return true;
  }
  const url = rawUrl ?? "";
  const queryIdx = url.indexOf("?");
  const pathname = queryIdx >= 0 ? url.slice(0, queryIdx) : url;
  if (UNTRACED_INCOMING_EXACT_PATHS.has(pathname)) {
    return true;
  }
  if (pathname.startsWith("/_next/") || pathname === "/_next") {
    return true;
  }
  return false;
}

export function isCollectorTracesPath(rawPathOrUrl?: string): boolean {
  if (!rawPathOrUrl) return false;
  const queryIdx = rawPathOrUrl.indexOf("?");
  const clean = queryIdx >= 0 ? rawPathOrUrl.slice(0, queryIdx) : rawPathOrUrl;
  return clean.endsWith("/v1/traces");
}

function isSensitiveAttributeKey(key: string): boolean {
  const normalized = key.toLowerCase().replaceAll("_", "-");
  return SENSITIVE_HEADER_SUFFIXES.some(
    (suffix) => normalized === suffix || normalized.endsWith(`.${suffix}`)
  );
}

/**
 * Redacts credentials (`Bearer <jwt>`, `accessToken`, `playerSecret`, `playerKey`) and
 * oversized inline base64 images (> 1024 chars) while preserving 100% of full system/user/model
 * prompts, reasoning summaries, tool JSON arguments, and structured JSON tool results.
 */
export function sanitizeTelemetryString(value: string): string {
  return (
    value
      // 1. Data-URI base64 images > 1024 chars
      .replace(
        /data:image\/[^;"'\\,\s]+;base64,([A-Za-z0-9+/=]{1024,})/g,
        (_match, payload: string) => `[base64 image redacted, ${payload.length} chars]`
      )
      // 2. JSON or escaped-JSON `"base64Data" | "base64Png" | "pngBase64" | "asepriteBase64" | "bytesBase64" | "base64" | "data" | "image": "<1024+ base64 chars>"`
      .replace(
        /(\\*?"(?:base64Data|base64Png|pngBase64|asepriteBase64|bytesBase64|base64|data|image)\\*?"\s*:\s*\\*?")([A-Za-z0-9+/=]{1024,})(\\*?")/g,
        (_match, prefix: string, payload: string, suffix: string) =>
          `${prefix}[base64 image redacted, ${payload.length} chars]${suffix}`
      )
      // 3. Raw PNG/JPEG/WebP magic-header base64 blobs >= 1024 chars anywhere in serialized messages
      .replace(
        /(?:iVBORw0KGgo|\/9j\/|UklGR)[A-Za-z0-9+/=]{1020,}/g,
        (payload: string) => `[base64 image redacted, ${payload.length} chars]`
      )
      // 4. Bearer JWTs / tokens
      .replace(/\bBearer\s+(?!\[REDACTED\])[^\s"'<>;,\\}]+/gi, "Bearer [REDACTED]")
      // 5. JSON or escaped-JSON `"accessToken" | "playerSecret" | "playerKey": "..."`
      .replace(
        /(\\*?"(?:accessToken|playerSecret|playerKey|resumeToken|joinToken)\\*?"\s*:\s*\\*?")(?!\[REDACTED\])[^"\\]*(\\*?")/g,
        "$1[REDACTED]$2"
      )
  );
}

function sanitizeAttributeRecord(attributes: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(attributes)) {
    if (isSensitiveAttributeKey(key)) {
      attributes[key] = "[REDACTED]";
    } else if (typeof value === "string") {
      attributes[key] = sanitizeTelemetryString(value);
    } else if (Array.isArray(value)) {
      attributes[key] = value.map((item) =>
        typeof item === "string" ? sanitizeTelemetryString(item) : item
      );
    }
  }
}

export function sanitizeSpanInPlace(span: {
  attributes: Record<string, unknown>;
  events?: readonly { attributes?: Record<string, unknown> }[];
  status: { code?: SpanStatusCode; message?: string };
}): void {
  sanitizeAttributeRecord(span.attributes);
  for (const ev of span.events ?? []) {
    if (ev.attributes) {
      sanitizeAttributeRecord(ev.attributes);
    }
  }
  if (typeof span.status?.message === "string" && span.status.message) {
    span.status.message = sanitizeTelemetryString(span.status.message);
  }
}

function shouldPropagateBaggageKeyToSpan(key: string): boolean {
  return key === ENDUSER_ID_ATTR || key.startsWith(SPELLSOURCE_ATTR_PREFIX);
}

/**
 * Wraps any downstream `SpanProcessor` (`BatchSpanProcessor(OTLPTraceExporter)` in production
 * or `SimpleSpanProcessor(InMemorySpanExporter)` in tests):
 * 1. On `onStart(span, parentContext)`: copies `enduser.id` and `spellsource.*` from W3C `baggage`
 *    onto every span immediately so tail-sampling (`otlp-sampler`) retains user-initiated traces
 *    even across long-running ComfyUI or MCP turns.
 * 2. On `onEnding` / `onEnd`: scrubs credentials & >1 KB base64 PNG strings while preserving
 *    100% of `gen_ai.*`, `mastra.*`, and `spellsource.*` prompts, reasoning, and tool calls.
 */
export class SanitizingSpanProcessor implements SpanProcessor {
  constructor(private readonly delegate: SpanProcessor) {}

  onStart(span: SdkSpan, parentContext: Context): void {
    const baggage = propagation.getBaggage(parentContext);
    if (baggage) {
      for (const [key, entry] of baggage.getAllEntries()) {
        if (shouldPropagateBaggageKeyToSpan(key) && entry.value) {
          span.setAttribute(key, entry.value);
        }
      }
    }
    this.delegate.onStart(span, parentContext);
  }

  onEnding(span: SdkSpan): void {
    sanitizeSpanInPlace(
      span as unknown as {
        attributes: Record<string, unknown>;
        events?: readonly { attributes?: Record<string, unknown> }[];
        status: { code?: SpanStatusCode; message?: string };
      }
    );
    (this.delegate as SpanProcessor & { onEnding?: (s: SdkSpan) => void }).onEnding?.(span);
  }

  onEnd(span: ReadableSpan): void {
    sanitizeSpanInPlace(
      span as unknown as {
        attributes: Record<string, unknown>;
        events?: readonly { attributes?: Record<string, unknown> }[];
        status: { code?: SpanStatusCode; message?: string };
      }
    );
    this.delegate.onEnd(span);
  }

  forceFlush(): Promise<void> {
    return this.delegate.forceFlush();
  }

  shutdown(): Promise<void> {
    return this.delegate.shutdown();
  }
}

export function getSpellsourceTracer(): Tracer {
  return trace.getTracer("spellsource-web", websiteVersion);
}

export function withBaggageEntries(
  parentContext: Context,
  entries: Record<string, string | undefined>
): Context {
  const existing = propagation.getBaggage(parentContext);
  const merged: Record<string, { value: string }> = {};
  if (existing) {
    for (const [k, entry] of existing.getAllEntries()) {
      merged[k] = { value: entry.value };
    }
  }
  for (const [k, val] of Object.entries(entries)) {
    if (val !== undefined && val !== "") {
      merged[k] = { value: val };
    }
  }
  return propagation.setBaggage(parentContext, propagation.createBaggage(merged));
}

export function stampActiveSpanAndBaggage(
  entries: Record<string, string | undefined>,
  baseContext: Context = context.active()
): Context {
  const activeSpan = trace.getSpan(baseContext);
  if (activeSpan) {
    for (const [k, val] of Object.entries(entries)) {
      if (val !== undefined && val !== "") {
        activeSpan.setAttribute(k, val);
      }
    }
  }
  return withBaggageEntries(baseContext, entries);
}

export function injectActiveTraceHeaders<THeaders extends Record<string, string>>(
  headers: THeaders,
  activeCtx: Context = context.active()
): THeaders {
  ensurePropagatorsRegistered();
  propagation.inject(activeCtx, headers);
  return headers;
}

// A failed child can propagate through several operation boundaries. Preserve their
// status, but keep the exception event on the first span that observed the throw.
const exceptionOwners = new WeakMap<Error, string>();
export function recordFailure(cause: unknown, span = trace.getActiveSpan()) {
  if (!span?.isRecording()) return;
  const error = cause instanceof Error ? cause : new Error(String(cause));
  const traceId = span.spanContext().traceId;
  span.setAttribute("error", true);
  span.setStatus({code: SpanStatusCode.ERROR, message: error.message});
  if (exceptionOwners.get(error) === traceId) return;
  exceptionOwners.set(error, traceId);
  span.recordException(error);
}

export function exposeMatchTrace(res: {setHeader(name: string, value: string): unknown}) {
  const parent = injectActiveTraceHeaders<Record<string, string>>({}).traceparent;
  if (parent) res.setHeader("traceparent", parent);
}

export async function runWithChildSpan<T>(
  name: string,
  options: {
    kind?: SpanKind;
    attributes?: Record<string, string | number | boolean | undefined>;
  },
  fn: (span: Span) => Promise<T>
): Promise<T> {
  const cleanAttrs: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(options.attributes ?? {})) {
    if (v !== undefined) cleanAttrs[k] = v;
  }
  return getSpellsourceTracer().startActiveSpan(
    name,
    { kind: options.kind ?? SpanKind.INTERNAL, attributes: cleanAttrs },
    async (span) => {
      try {
        return await fn(span);
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error));
        recordFailure(failure, span);
        throw failure;
      } finally {
        span.end();
      }
    }
  );
}

const globalTracing = globalThis as typeof globalThis & {
  __spellsourceOtelSdk?: NodeSDK;
  __spellsourceOtelProcessors?: SpanProcessor[];
};

export interface SetupTracingOptions {
  env?: Record<string, string | undefined>;
  spanProcessors?: SpanProcessor[];
}

const initialNativeFetch = globalThis.fetch;

export function isNativeFetchInstrumented(fetchFn: unknown = globalThis.fetch): boolean {
  return (
    Boolean(globalTracing.__spellsourceOtelSdk) &&
    typeof fetchFn === "function" &&
    fetchFn === initialNativeFetch &&
    !("mock" in (fetchFn as unknown as Record<string, unknown>))
  );
}

export function setupTracing(options?: SetupTracingOptions): NodeSDK | undefined {
  ensurePropagatorsRegistered();
  if (globalTracing.__spellsourceOtelSdk) {
    return globalTracing.__spellsourceOtelSdk;
  }

  const cfg = getServerConfig(options?.env ?? process.env);
  const { serviceName, otlpTracesEndpoint } = cfg.authoring.telemetry;

  if (!otlpTracesEndpoint && !options?.spanProcessors) {
    return undefined;
  }

  const { OTLPTraceExporter } =
    require("@opentelemetry/exporter-trace-otlp-http") as typeof import("@opentelemetry/exporter-trace-otlp-http");
  const { HttpInstrumentation } =
    require("@opentelemetry/instrumentation-http") as typeof import("@opentelemetry/instrumentation-http");
  const { IORedisInstrumentation } =
    require("@opentelemetry/instrumentation-ioredis") as typeof import("@opentelemetry/instrumentation-ioredis");
  const { UndiciInstrumentation } =
    require("@opentelemetry/instrumentation-undici") as typeof import("@opentelemetry/instrumentation-undici");
  const {
    defaultResource,
    envDetector,
    processDetector,
    resourceFromAttributes,
  } = require("@opentelemetry/resources") as typeof import("@opentelemetry/resources");
  const { NodeSDK: OtelNodeSDK } =
    require("@opentelemetry/sdk-node") as typeof import("@opentelemetry/sdk-node");
  const { BatchSpanProcessor } =
    require("@opentelemetry/sdk-trace-base") as typeof import("@opentelemetry/sdk-trace-base");

  const spanProcessors: SpanProcessor[] = options?.spanProcessors
    ? options.spanProcessors.map((p) =>
        p instanceof SanitizingSpanProcessor ? p : new SanitizingSpanProcessor(p)
      )
    : [
        new SanitizingSpanProcessor(
          new BatchSpanProcessor(
            new OTLPTraceExporter({
              url: otlpTracesEndpoint,
            })
          )
        ),
      ];

  const sdk = new OtelNodeSDK({
    resource: defaultResource().merge(
      resourceFromAttributes({
        [ATTR_SERVICE_NAME]: serviceName,
        [ATTR_SERVICE_VERSION]: websiteVersion,
      })
    ),
    resourceDetectors: [envDetector, processDetector],
    spanProcessors,
    textMapPropagator: createSpellsourcePropagator(),
    instrumentations: [
      new HttpInstrumentation({
        requireParentforOutgoingSpans: true,
        ignoreIncomingRequestHook: (req) => {
          const uaHeader = req.headers?.["user-agent"];
          const ua = Array.isArray(uaHeader) ? uaHeader[0] : uaHeader;
          return isUntracedIncomingPath(req.url, ua);
        },
        ignoreOutgoingRequestHook: (req) => {
          const pathPart = typeof req.path === "string" ? req.path : "";
          return isCollectorTracesPath(pathPart);
        },
      }),
      new UndiciInstrumentation({
        requireParentforSpans: true,
        ignoreRequestHook: (req) => {
          const full = `${req.origin ?? ""}${req.path ?? ""}`;
          return isCollectorTracesPath(full);
        },
      }),
      new IORedisInstrumentation({
        requireParentSpan: true,
      }),
    ],
  });

  sdk.start();
  globalTracing.__spellsourceOtelSdk = sdk;
  globalTracing.__spellsourceOtelProcessors = spanProcessors;
  return sdk;
}

export async function flushTracing(): Promise<void> {
  const processors = globalTracing.__spellsourceOtelProcessors ?? [];
  await Promise.all(processors.map((p) => p.forceFlush()));
}

export async function stopTracing(): Promise<void> {
  const sdk = globalTracing.__spellsourceOtelSdk;
  globalTracing.__spellsourceOtelSdk = undefined;
  globalTracing.__spellsourceOtelProcessors = undefined;
  if (sdk) {
    await sdk.shutdown();
  }
}
