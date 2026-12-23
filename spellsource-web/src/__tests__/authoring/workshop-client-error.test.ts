/** @jest-environment node */
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import type { NextApiRequest, NextApiResponse } from "next";
import { recordFailure, runWithChildSpan, setupTracing, stopTracing } from "../../server/telemetry/tracing";
import handler from "../../pages/api/authoring/client-error";
import { unityFailureHandler } from "../../lib/workshop-client-error";
import { sanitizeWorkshopErrorText } from "../../lib/authoring-error-display";

test("Unity heap growth failure during startup keeps the original allocation error", () => {
  const show = jest.fn(), report = jest.fn();
  const fail = unityFailureHandler(show, report);
  const cause = 'abort("OOM") at Error\n    at abort (webgl.framework.js:1)';
  fail("unity.boot", cause);
  fail("unity.runtime", "Maximum call stack size exceeded");
  expect(show).toHaveBeenCalledWith(expect.stringContaining("ran out of memory"));
  expect(show.mock.calls[0][0]).toBe(sanitizeWorkshopErrorText(cause));
  expect(report).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledWith("unity.boot", cause);
});

const abort = "abort(InternalError: out of memory) at abort@https://s3-builds.appmana.com/Build/webgl.framework.js?token=secret";
test("a loader abort reaches the UI once without an exception, stack or URL", () => {
  expect(sanitizeWorkshopErrorText("Exception while fetching data (/startAuthoringMatch) : null", "match")).toContain("could not start");
  const show = jest.fn(),
    report = jest.fn();
  const fail = unityFailureHandler(show, report);
  expect(fail("unity.runtime", "ResizeObserver loop completed with undelivered notifications.")).toBe(true);
  expect(report).not.toHaveBeenCalled();
  expect(fail("unity.runtime", abort)).toBe(true);
  fail("unity.boot", new Error(abort));
  fail("unity.context", "context lost");
  expect(show).toHaveBeenCalledTimes(1);
  expect(show.mock.calls[0][0]).toBe(sanitizeWorkshopErrorText(abort));
  expect(show.mock.calls[0][0]).not.toMatch(/abort|InternalError|https/);
  expect(report).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledWith("unity.runtime", abort);
});

test("the source span owns the exception and match trace, even across catch and rethrow", async () => {
  const exporter = new InMemorySpanExporter();
  setupTracing({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  try {
    const error = new Error("failure in GraphQL");
    await expect(
      runWithChildSpan("turn", {}, async () => {
        try {
          await runWithChildSpan("graphql", {}, async () => {
            throw error;
          });
        } catch (cause) {
          recordFailure(cause);
          throw cause;
        }
      })
    ).rejects.toBe(error);
    const reply = { status: jest.fn().mockReturnThis(), end: jest.fn() };
    await runWithChildSpan("match", {}, async () => {
      await handler({ method: "POST", headers: { "content-type": "application/json" }, body: { source: "unity.runtime", name: "InternalError", message: abort, stack: abort, width: 1551, height: 1360, dpr: 2 } } as NextApiRequest, reply as unknown as NextApiResponse);
    });
    expect(reply.status).toHaveBeenCalledWith(204);
    const spans = exporter.getFinishedSpans();
    const child = spans.find((s) => s.name === "spellsource.client.unity.runtime")!;
    expect(child.spanContext().traceId).toBe(spans.find((s) => s.name === "match")!.spanContext().traceId);
    expect(JSON.stringify(child.events)).toContain("webgl.framework.js");
    expect(JSON.stringify(child.events)).not.toContain("secret");
    expect(spans.filter((s) => s.events.some((e) => e.name === "exception")).map((s) => s.name)).toEqual(["graphql", child.name]);
    for (const span of spans.filter((s) => s.name !== "match")) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes.error).toBe(true);
    }
  } finally {
    await stopTracing();
    trace.disable();
  }
});
