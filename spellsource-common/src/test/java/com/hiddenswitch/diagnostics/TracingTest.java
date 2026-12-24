package com.hiddenswitch.diagnostics;

import org.junit.jupiter.api.Test;

import java.util.LinkedHashMap;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

class TracingTest {

	@Test
	void recentSpansAreBoundedAndSnapshotsAreStable() {
		Tracing.clearRecordedSpans();
		try {
			for (int i = 0; i < 4100; i++) {
				Tracing.tracing().buildSpan("buffer/" + i).start().finish();
			}
			var snapshot = Tracing.getRecordedSpans();
			Tracing.clearRecordedSpans();
			assertTrue(Tracing.getRecordedSpans().isEmpty());
			assertEquals(4096, snapshot.size());
			assertEquals("buffer/4", snapshot.getFirst().operationName());
			assertEquals("buffer/4099", snapshot.getLast().operationName());
		} finally {
			Tracing.clearRecordedSpans();
		}
	}

	@Test
	void losslessW3cTraceparentWithLeadingZerosAndBaggageAttributes() {
		Tracing.clearRecordedSpans();
		var leadingZeroTraceId = "000030405060708090a0b0c0d0e0f001";
		var parentSpanId = "0011223344556677";
		var headers = Map.of(
				"traceparent", "00-" + leadingZeroTraceId + "-" + parentSpanId + "-01",
				"tracestate", "vendor=opaque",
				"baggage", "enduser.id=user-123,spellsource.thread_id=thread-456,unrelated.key=ignored"
		);

		var extracted = Tracing.extractFromHeaders(headers.entrySet());
		assertNotNull(extracted);

		var serverSpan = Tracing.tracing().buildSpan("GraphQL/TestOp").asChildOf(extracted).start();
		try (var ignored = Tracing.tracing().activateSpan(serverSpan)) {
			var childSpan = Tracing.tracing().buildSpan("Child/Op").start();
			var outboundHeaders = new LinkedHashMap<String, String>();
			Tracing.injectToHeaders(childSpan.context(), outboundHeaders::put);
			assertTrue(outboundHeaders.getOrDefault("traceparent", "").startsWith("00-" + leadingZeroTraceId + "-"));
			assertTrue(outboundHeaders.getOrDefault("baggage", "").contains("enduser.id=user-123"));
			assertTrue(outboundHeaders.getOrDefault("baggage", "").contains("spellsource.thread_id=thread-456"));
			childSpan.finish();
		} finally {
			serverSpan.finish();
		}

		var spans = Tracing.getRecordedSpans().stream()
				.filter(s -> leadingZeroTraceId.equals(s.traceId()))
				.toList();
		assertEquals(2, spans.size(), "Both spans must preserve the exact 32-char leading-zero traceId");

		var serverRecorded = spans.stream().filter(s -> "GraphQL/TestOp".equals(s.operationName())).findFirst().orElseThrow();
		var childRecorded = spans.stream().filter(s -> "Child/Op".equals(s.operationName())).findFirst().orElseThrow();

		assertEquals(parentSpanId, serverRecorded.parentSpanId());
		assertEquals(serverRecorded.spanId(), childRecorded.parentSpanId());
		assertEquals("user-123", serverRecorded.tags().get("enduser.id"));
		assertEquals("thread-456", serverRecorded.tags().get("spellsource.thread_id"));
		assertNull(serverRecorded.tags().get("unrelated.key"));
		assertEquals("user-123", childRecorded.tags().get("enduser.id"));
		assertEquals("thread-456", childRecorded.tags().get("spellsource.thread_id"));
	}

	@Test
	void otlpEndpointNormalizationAppendsV1TracesSuffix() {
		assertEquals("", Tracing.resolveOtlpTracesEndpoint(""));
		assertEquals("http://otel-collector:4318/v1/traces", Tracing.resolveOtlpTracesEndpoint("http://otel-collector:4318"));
		assertEquals("http://otel-collector:4318/v1/traces", Tracing.resolveOtlpTracesEndpoint("http://otel-collector:4318/"));
		assertEquals("http://otel-collector:4318/v1/traces", Tracing.resolveOtlpTracesEndpoint("http://otel-collector:4318/v1/traces"));
	}
}
