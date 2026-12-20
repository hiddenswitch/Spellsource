package com.hiddenswitch.framework.tests;

import com.hiddenswitch.diagnostics.Tracing;
import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.graphql.AuthoringMatchMode;
import com.hiddenswitch.framework.graphql.AuthoringSteerCommandType;
import com.hiddenswitch.framework.graphql.SaveAuthoringSnapshotInput;
import com.hiddenswitch.framework.graphql.StartAuthoringMatchInput;
import com.hiddenswitch.framework.graphql.SteerAuthoringMatchInput;
import com.hiddenswitch.framework.impl.AuthoringMatchManager;
import io.opentracing.util.GlobalTracer;
import io.vertx.core.Vertx;
import net.demilich.metastone.game.cards.desc.CardDesc;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import java.util.Map;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.*;

public class OpenTelemetryPropagationTest {

	private Vertx vertx;

	@AfterEach
	void tearDown() throws Exception {
		AuthoringMatchManager.clearInMemoryStateForTesting();
		if (vertx != null) {
			vertx.close().toCompletionStage().toCompletableFuture().get(10, TimeUnit.SECONDS);
			vertx = null;
		}
	}

	@Test
	void w3cTraceparentAndBaggagePropagateAcrossExecuteBlockingAndAuthoringMatchManager() throws Exception {
		vertx = Vertx.vertx();
		Tracing.clearRecordedSpans();

		var traceId = "00012030405060708090a0b0c0d0e0f2";
		var incomingSpanId = "00aabbccddeeff11";
		var headers = Map.of(
				"traceparent", "00-" + traceId + "-" + incomingSpanId + "-01",
				"baggage", "enduser.id=user-123,spellsource.thread_id=thread-456"
		);

		var extracted = Tracing.extractFromHeaders(headers.entrySet());
		assertNotNull(extracted);

		var requestSpan = Tracing.tracing(vertx).buildSpan("GraphQL/StartAuthoringMatch").asChildOf(extracted).start();
		String workerThreadName;
		try (var ignored = Tracing.tracing().activateSpan(requestSpan)) {
			workerThreadName = Environment.executeBlocking(vertx, () -> {
				var active = GlobalTracer.get().activeSpan();
				assertNotNull(active, "Active span must propagate into Environment.executeBlocking worker thread");
				var workerChild = Tracing.tracing().buildSpan("Worker/BlockingTask").start();
				try (var ignoredChild = Tracing.tracing().activateSpan(workerChild)) {
					return Thread.currentThread().getName();
				} finally {
					workerChild.finish();
				}
			}).toCompletionStage().toCompletableFuture().get(10, TimeUnit.SECONDS);

			AuthoringMatchManager.registerRevisionForTesting(
					"proj-otel-1",
					"rev-otel-1",
					"user-123",
					Map.<String, CardDesc>of(),
					null,
					true
			);
			var startInput = new StartAuthoringMatchInput.Builder()
					.setProjectId("proj-otel-1")
					.setRevisionId("rev-otel-1")
					.setMode(AuthoringMatchMode.BOT)
					.build();
			var conn = AuthoringMatchManager.startAuthoringMatch("user-123", startInput, null)
					.toCompletionStage().toCompletableFuture().get(20, TimeUnit.SECONDS);
			assertNotNull(conn.getSessionId());
			assertNotNull(conn.getGameId());

			var steerSpan = Tracing.tracing().buildSpan("GraphQL/SteerAuthoringMatch").start();
			try (var ignoredSteer = Tracing.tracing().activateSpan(steerSpan)) {
				var steerInput = new SteerAuthoringMatchInput.Builder()
						.setSessionId(conn.getSessionId())
						.setCommand(AuthoringSteerCommandType.SET_PLAYER_RESOURCES)
						.setPlayerIndex(0)
						.setHp(25)
						.build();
				AuthoringMatchManager.steerAuthoringMatch("user-123", steerInput)
						.toCompletionStage().toCompletableFuture().get(10, TimeUnit.SECONDS);
			} finally {
				steerSpan.finish();
			}

			var snapSpan = Tracing.tracing().buildSpan("GraphQL/SaveAuthoringSnapshot").start();
			try (var ignoredSnap = Tracing.tracing().activateSpan(snapSpan)) {
				var snapInput = new SaveAuthoringSnapshotInput.Builder()
						.setProjectId("proj-otel-1")
						.setSessionId(conn.getSessionId())
						.setLabel("OTel Snapshot")
						.build();
				AuthoringMatchManager.saveAuthoringSnapshot("user-123", snapInput)
						.toCompletionStage().toCompletableFuture().get(10, TimeUnit.SECONDS);
			} finally {
				snapSpan.finish();
			}
		} finally {
			requestSpan.finish();
		}

		assertNotNull(workerThreadName);

		var recorded = Tracing.getRecordedSpans().stream()
				.filter(s -> traceId.equals(s.traceId()))
				.toList();

		var startSpanRecorded = recorded.stream()
				.filter(s -> "GraphQL/StartAuthoringMatch".equals(s.operationName()))
				.findFirst()
				.orElseThrow();
		var workerSpanRecorded = recorded.stream()
				.filter(s -> "Worker/BlockingTask".equals(s.operationName()))
				.findFirst()
				.orElseThrow();
		var steerSpanRecorded = recorded.stream()
				.filter(s -> "GraphQL/SteerAuthoringMatch".equals(s.operationName()))
				.findFirst()
				.orElseThrow();
		var snapSpanRecorded = recorded.stream()
				.filter(s -> "GraphQL/SaveAuthoringSnapshot".equals(s.operationName()))
				.findFirst()
				.orElseThrow();

		assertEquals(incomingSpanId, startSpanRecorded.parentSpanId());
		assertEquals(startSpanRecorded.spanId(), workerSpanRecorded.parentSpanId());

		// Baggage attributes copied onto every span in the trace, including across executeBlocking
		assertEquals("user-123", workerSpanRecorded.tags().get("enduser.id"));
		assertEquals("thread-456", workerSpanRecorded.tags().get("spellsource.thread_id"));

		// AuthoringMatchManager domain attributes tagged on active spans
		for (var span : java.util.List.of(startSpanRecorded, steerSpanRecorded, snapSpanRecorded)) {
			assertEquals("user-123", span.tags().get("enduser.id"));
			assertEquals("proj-otel-1", span.tags().get("spellsource.project_id"));
			assertNotNull(span.tags().get("spellsource.session.id"));
			assertNotNull(span.tags().get("spellsource.game_id"));
		}
	}
}
