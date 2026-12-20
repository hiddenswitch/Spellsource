import { Context, propagation, SpanKind } from "@opentelemetry/api";
import {
  CompositePropagator,
  W3CBaggagePropagator,
  W3CTraceContextPropagator,
} from "@opentelemetry/core";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { ExpressInstrumentation } from "@opentelemetry/instrumentation-express";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { defaultResource, resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  ReadableSpan,
  Sampler,
  SamplingDecision,
  SamplingResult,
  Span,
  SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";
import { otelExporterEndpoint, otelServiceName } from "./config";

const HEALTH_PROBE_PATHS = new Set(["/", "/readiness"]);

export const isPropagatedBaggageKey = (key: string): boolean =>
  key === "enduser.id" || key.startsWith("spellsource.");

export const resolveOtlpTracesUrl = (rawEndpoint: string): string => {
  const trimmed = rawEndpoint.trim().replace(/\/+$/, "");
  if (!trimmed) {
    return "";
  }
  return trimmed.endsWith("/v1/traces") ? trimmed : `${trimmed}/v1/traces`;
};

export const shouldIgnoreHealthPath = (rawUrl: string | undefined): boolean => {
  if (!rawUrl) {
    return false;
  }
  const path = rawUrl.split("?")[0] || "";
  return HEALTH_PROBE_PATHS.has(path);
};

export class OmitHealthProbeSampler implements Sampler {
  shouldSample(
    _context: Context,
    _traceId: string,
    _spanName: string,
    _spanKind: SpanKind,
    attributes: Record<string, unknown>
  ): SamplingResult {
    const rawTarget = String(
      attributes?.["url.path"] ??
        attributes?.["http.target"] ??
        attributes?.["http.route"] ??
        ""
    );
    if (shouldIgnoreHealthPath(rawTarget)) {
      return { decision: SamplingDecision.NOT_RECORD };
    }
    return { decision: SamplingDecision.RECORD_AND_SAMPLED };
  }

  toString(): string {
    return "OmitHealthProbeSampler";
  }
}

export class BaggageAttributesSpanProcessor implements SpanProcessor {
  onStart(span: Span, parentContext: Context): void {
    const baggage =
      propagation.getBaggage(parentContext) ?? propagation.getActiveBaggage();
    if (!baggage) {
      return;
    }
    for (const [key, entry] of baggage.getAllEntries()) {
      if (isPropagatedBaggageKey(key) && entry.value) {
        span.setAttribute(key, entry.value);
      }
    }
  }

  onEnd(_span: ReadableSpan): void {}

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

class SingleTokenTraceParentPropagator extends W3CTraceContextPropagator {
  override extract(
    ctx: Context,
    carrier: unknown,
    getter: Parameters<W3CTraceContextPropagator["extract"]>[2]
  ): Context {
    return super.extract(ctx, carrier, {
      keys: (target) => getter.keys(target),
      get: (target, headerName) => {
        const val = getter.get(target, headerName);
        if (headerName === "traceparent" && typeof val === "string" && val.includes(",")) {
          const parts = val.split(",");
          return parts[parts.length - 1]?.trim();
        }
        return val;
      },
    });
  }
}

export const textMapPropagator = new CompositePropagator({
  propagators: [new SingleTokenTraceParentPropagator(), new W3CBaggagePropagator()],
});

propagation.setGlobalPropagator(textMapPropagator);

const spanProcessors: SpanProcessor[] = [new BaggageAttributesSpanProcessor()];
const tracesUrl = resolveOtlpTracesUrl(otelExporterEndpoint);
if (tracesUrl) {
  spanProcessors.push(
    new BatchSpanProcessor(
      new OTLPTraceExporter({ url: tracesUrl })
    )
  );
}

export const sdk = new NodeSDK({
  resource: defaultResource().merge(
    resourceFromAttributes({
      [ATTR_SERVICE_NAME]: otelServiceName,
    })
  ),
  textMapPropagator,
  sampler: new ParentBasedSampler({ root: new OmitHealthProbeSampler() }),
  spanProcessors,
  instrumentations: [
    new HttpInstrumentation({
      ignoreIncomingRequestHook: (req) => shouldIgnoreHealthPath(req.url),
    }),
    new ExpressInstrumentation(),
    new PgInstrumentation({
      requireParentSpan: true,
    }),
    new UndiciInstrumentation(),
  ],
});

sdk.start();
(globalThis as { __spellsourceGraphqlUndiciActive?: boolean }).__spellsourceGraphqlUndiciActive = true;
