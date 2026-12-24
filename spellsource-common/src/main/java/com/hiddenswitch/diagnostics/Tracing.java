package com.hiddenswitch.diagnostics;

import com.google.common.base.Throwables;
import com.google.common.collect.ImmutableMap;
import com.hiddenswitch.spellsource.core.Version;
import io.opentelemetry.api.baggage.Baggage;
import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.trace.StatusCode;
import io.opentelemetry.api.trace.propagation.W3CTraceContextPropagator;
import io.opentelemetry.context.Context;
import io.opentelemetry.context.propagation.ContextPropagators;
import io.opentelemetry.context.propagation.TextMapPropagator;
import io.opentelemetry.exporter.otlp.http.trace.OtlpHttpSpanExporter;
import io.opentelemetry.extension.trace.propagation.JaegerPropagator;
import io.opentelemetry.opentracingshim.OpenTracingShim;
import io.opentelemetry.sdk.OpenTelemetrySdk;
import io.opentelemetry.sdk.common.CompletableResultCode;
import io.opentelemetry.sdk.resources.Resource;
import io.opentelemetry.sdk.trace.ReadWriteSpan;
import io.opentelemetry.sdk.trace.ReadableSpan;
import io.opentelemetry.sdk.trace.SdkTracerProvider;
import io.opentelemetry.sdk.trace.SpanProcessor;
import io.opentelemetry.sdk.trace.data.EventData;
import io.opentelemetry.sdk.trace.data.LinkData;
import io.opentelemetry.sdk.trace.data.SpanData;
import io.opentelemetry.sdk.trace.export.BatchSpanProcessor;
import io.opentelemetry.sdk.trace.samplers.Sampler;
import io.opentelemetry.api.baggage.propagation.W3CBaggagePropagator;
import io.opentracing.References;
import io.opentracing.Scope;
import io.opentracing.ScopeManager;
import io.opentracing.Span;
import io.opentracing.SpanContext;
import io.opentracing.Tracer;
import io.opentracing.log.Fields;
import io.opentracing.noop.NoopSpan;
import io.opentracing.propagation.Format;
import io.opentracing.propagation.TextMap;
import io.opentracing.tag.Tags;
import io.opentracing.util.GlobalTracer;
import io.vertx.core.Handler;
import io.vertx.core.Vertx;
import io.vertx.core.eventbus.EventBus;
import io.vertx.core.eventbus.Message;
import io.vertx.core.eventbus.MessageConsumer;
import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import org.jetbrains.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.time.Duration;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.Deque;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.WeakHashMap;
import java.util.ArrayDeque;
import java.util.function.BiConsumer;

public class Tracing {
	private static final Logger LOGGER = LoggerFactory.getLogger(Tracing.class);
	private static final Set<EventBus> INSTRUMENTED_BUSES = Collections.synchronizedSet(Collections.newSetFromMap(new WeakHashMap<>()));
	private static final int MAX_RECORDED_SPANS = 4096;
	private static final Deque<RecordedSpan> RECORDED_SPANS = new ArrayDeque<>(MAX_RECORDED_SPANS);
	private static final ThreadLocal<Boolean> SUPPRESS_SPAN_RECORDING = ThreadLocal.withInitial(() -> false);
	private static final ConfigurableOtlpSpanProcessor OTLP_PROCESSOR = new ConfigurableOtlpSpanProcessor();
	private static volatile OpenTelemetrySdk openTelemetrySdk;

	public record RecordedReference(String type, String traceId, String spanId) {
	}

	public record RecordedSpan(
			String traceId,
			String spanId,
			String parentSpanId,
			String operationName,
			long startTimeMicros,
			long durationMicros,
			Map<String, Object> tags,
			List<Map<String, Object>> logs,
			List<RecordedReference> references) {
	}

	static {
		tracing();
	}

	public static Tracer tracing() {
		GlobalTracer.registerIfAbsent(() -> initialize(resolveDefaultServiceName()));
		return GlobalTracer.get();
	}

	public static Tracer tracing(Vertx vertx) {
		tracing();
		if (vertx != null) {
			eventBus(vertx);
			vertx.exceptionHandler(Tracing::error);
		}
		try {
			Thread.setDefaultUncaughtExceptionHandler((a, b) -> error(b));
		} catch (NoClassDefFoundError compileOnlyDependency) {
		}
		return GlobalTracer.get();
	}

	public static OpenTelemetrySdk openTelemetry() {
		tracing();
		return openTelemetrySdk;
	}

	/**
	 * Configures or updates the OTLP HTTP exporter endpoint from {@code ServerConfiguration.telemetry}
	 * (falling back to {@code OTEL_EXPORTER_OTLP_TRACES_ENDPOINT} / {@code OTEL_EXPORTER_OTLP_ENDPOINT}).
	 */
	public static void configureTelemetry(@Nullable String configuredOtlpEndpoint) {
		tracing();
		String effective = resolveOtlpTracesEndpoint(configuredOtlpEndpoint);
		OTLP_PROCESSOR.configureEndpoint(effective);
	}

	static String resolveOtlpTracesEndpoint(@Nullable String configuredEndpoint) {
		String raw = configuredEndpoint;
		if (raw == null || raw.isBlank()) {
			raw = System.getenv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT");
		}
		if (raw == null || raw.isBlank()) {
			raw = System.getenv("OTEL_EXPORTER_OTLP_ENDPOINT");
		}
		if (raw == null || raw.isBlank()) {
			return "";
		}
		String trimmed = raw.trim().replaceAll("/+$", "");
		if (trimmed.endsWith("/v1/traces")) {
			return trimmed;
		}
		return trimmed + "/v1/traces";
	}

	private static String resolveDefaultServiceName() {
		String envName = System.getenv("OTEL_SERVICE_NAME");
		if (envName != null && !envName.isBlank()) {
			return envName.trim();
		}
		return "spellsource-server";
	}

	public static List<RecordedSpan> getRecordedSpans() {
		synchronized (RECORDED_SPANS) {
			return List.copyOf(RECORDED_SPANS);
		}
	}

	public static void clearRecordedSpans() {
		synchronized (RECORDED_SPANS) {
			RECORDED_SPANS.clear();
		}
	}

	private static void addRecordedSpan(RecordedSpan recordedSpan) {
		// Keep insertion and eviction atomic and constant-time on the span completion path.
		synchronized (RECORDED_SPANS) {
			if (RECORDED_SPANS.size() == MAX_RECORDED_SPANS) RECORDED_SPANS.removeFirst();
			RECORDED_SPANS.addLast(recordedSpan);
		}
	}

	private static void recordOtelSpan(SpanData spanData) {
		if (Boolean.TRUE.equals(SUPPRESS_SPAN_RECORDING.get())) {
			return;
		}
		var traceId = spanData.getTraceId();
		var spanId = spanData.getSpanId();
		var parentCtx = spanData.getParentSpanContext();
		var parentSpanId = parentCtx.isValid() ? spanData.getParentSpanId() : "0";

		var tags = new LinkedHashMap<String, Object>();
		spanData.getAttributes().forEach((key, value) -> tags.put(key.getKey(), value));
		if (spanData.getStatus().getStatusCode() == StatusCode.ERROR) {
			tags.putIfAbsent("error", Boolean.TRUE);
		}

		var logs = new ArrayList<Map<String, Object>>();
		for (EventData event : spanData.getEvents()) {
			var map = new LinkedHashMap<String, Object>();
			map.put("timestampMicros", event.getEpochNanos() / 1_000L);
			if (event.getName() != null && !event.getName().isEmpty()) {
				map.put(Fields.EVENT, event.getName());
			}
			event.getAttributes().forEach((k, v) -> map.put(k.getKey(), v));
			logs.add(Collections.unmodifiableMap(map));
		}

		var refs = new ArrayList<RecordedReference>();
		if (parentCtx.isValid()) {
			refs.add(new RecordedReference(
					References.CHILD_OF,
					parentCtx.getTraceId(),
					spanData.getParentSpanId()));
		}
		for (LinkData link : spanData.getLinks()) {
			if (link.getSpanContext().isValid()) {
				refs.add(new RecordedReference(
						References.FOLLOWS_FROM,
						link.getSpanContext().getTraceId(),
						link.getSpanContext().getSpanId()));
			}
		}

		long startMicros = spanData.getStartEpochNanos() / 1_000L;
		long durationMicros = Math.max(0L, (spanData.getEndEpochNanos() - spanData.getStartEpochNanos()) / 1_000L);

		addRecordedSpan(new RecordedSpan(
				traceId,
				spanId,
				parentSpanId,
				spanData.getName(),
				startMicros,
				durationMicros,
				Collections.unmodifiableMap(tags),
				Collections.unmodifiableList(logs),
				Collections.unmodifiableList(refs)));
	}

	private static boolean isPropagatedBaggageAttribute(String key) {
		return "enduser.id".equals(key) || (key != null && key.startsWith("spellsource."));
	}

	private static final class BaggageAttributesSpanProcessor implements SpanProcessor {
		@Override
		public void onStart(Context parentContext, ReadWriteSpan span) {
			Baggage baggage = Baggage.fromContext(parentContext);
			if (baggage.isEmpty()) {
				baggage = Baggage.current();
			}
			baggage.forEach((key, entry) -> {
				if (isPropagatedBaggageAttribute(key)) {
					String value = entry.getValue();
					if (value != null && !value.isEmpty()) {
						span.setAttribute(key, value);
					}
				}
			});
		}

		@Override
		public boolean isStartRequired() {
			return true;
		}

		@Override
		public void onEnd(ReadableSpan span) {
		}

		@Override
		public boolean isEndRequired() {
			return false;
		}
	}

	private static final class RecordingSpanProcessor implements SpanProcessor {
		@Override
		public void onStart(Context parentContext, ReadWriteSpan span) {
		}

		@Override
		public boolean isStartRequired() {
			return false;
		}

		@Override
		public void onEnd(ReadableSpan span) {
			recordOtelSpan(span.toSpanData());
		}

		@Override
		public boolean isEndRequired() {
			return true;
		}
	}

	private static final class ConfigurableOtlpSpanProcessor implements SpanProcessor {
		private volatile String activeEndpoint = "";
		private volatile SpanProcessor delegate;

		synchronized void configureEndpoint(@Nullable String endpoint) {
			String normalized = endpoint == null ? "" : endpoint.trim();
			if (Objects.equals(normalized, activeEndpoint)) {
				return;
			}
			SpanProcessor previous = delegate;
			activeEndpoint = normalized;
			if (normalized.isEmpty()) {
				delegate = null;
			} else {
				var exporter = OtlpHttpSpanExporter.builder()
						.setEndpoint(normalized)
						.setTimeout(Duration.ofSeconds(5))
						.build();
				delegate = BatchSpanProcessor.builder(exporter)
						.setMaxQueueSize(2048)
						.setMaxExportBatchSize(512)
						.build();
			}
			if (previous != null) {
				previous.shutdown();
			}
		}

		@Override
		public void onStart(Context parentContext, ReadWriteSpan span) {
			var current = delegate;
			if (current != null) {
				current.onStart(parentContext, span);
			}
		}

		@Override
		public boolean isStartRequired() {
			return true;
		}

		@Override
		public void onEnd(ReadableSpan span) {
			var current = delegate;
			if (current != null) {
				current.onEnd(span);
			}
		}

		@Override
		public boolean isEndRequired() {
			return true;
		}

		@Override
		public CompletableResultCode forceFlush() {
			var current = delegate;
			return current != null ? current.forceFlush() : CompletableResultCode.ofSuccess();
		}

		@Override
		public CompletableResultCode shutdown() {
			var current = delegate;
			delegate = null;
			activeEndpoint = "";
			return current != null ? current.shutdown() : CompletableResultCode.ofSuccess();
		}
	}

	public static EventBus eventBus(Vertx vertx) {
		var eb = vertx.eventBus();
		if (INSTRUMENTED_BUSES.add(eb)) {
			eb.addOutboundInterceptor(ctx -> {
				var active = GlobalTracer.get().activeSpan();
				if (active != null) {
					var headers = ctx.message().headers();
					GlobalTracer.get().inject(active.context(), Format.Builtin.TEXT_MAP, new TextMap() {
						@Override
						public Iterator<Map.Entry<String, String>> iterator() {
							return Collections.emptyIterator();
						}

						@Override
						public void put(String key, String value) {
							headers.set(key, value);
						}
					});
				}
				ctx.next();
			});
		}
		return eb;
	}

	private static final class TracedMessageHandler<T> implements Handler<Message<T>> {
		private final String address;
		private final Handler<Message<T>> delegate;

		private TracedMessageHandler(String address, Handler<Message<T>> delegate) {
			this.address = address;
			this.delegate = delegate;
		}

		@Override
		public void handle(Message<T> msg) {
			var tracer = tracing();
			var headers = msg.headers();
			var parent = headers.isEmpty() ? null : extractFromHeaders(headers.entries());
			if (parent == null && tracer.activeSpan() != null) {
				parent = tracer.activeSpan().context();
			}
			var span = tracer.buildSpan("EventBus/" + address).asChildOf(parent).start();
			try (var ignored = tracer.activateSpan(span)) {
				delegate.handle(msg);
			} finally {
				span.finish();
			}
		}
	}

	public static <T> Handler<Message<T>> wrapMessageHandler(String address, Handler<Message<T>> handler) {
		if (handler == null || handler instanceof TracedMessageHandler<?>) {
			return handler;
		}
		return new TracedMessageHandler<>(address, handler);
	}

	public static <T> MessageConsumer<T> consumer(EventBus eb, String address, Handler<Message<T>> handler) {
		return eb.consumer(address, wrapMessageHandler(address, handler));
	}

	public static <T> MessageConsumer<T> handler(MessageConsumer<T> consumer, Handler<Message<T>> handler) {
		return consumer.handler(wrapMessageHandler(consumer.address(), handler));
	}

	public static Scope enterSpan(String operationName, SpanContext fallbackParent) {
		var tracer = tracing();
		var active = tracer.activeSpan();
		var parent = active != null ? active.context() : fallbackParent;
		var span = tracer.buildSpan(operationName).asChildOf(parent).start();
		var scope = tracer.activateSpan(span);
		return () -> {
			try {
				span.finish();
			} finally {
				scope.close();
			}
		};
	}

	public static Scope enterSpanWithLinks(String operationName, Collection<SpanContext> linkedContexts) {
		var tracer = tracing();
		var builder = tracer.buildSpan(operationName);
		SpanContext primaryParent = null;
		if (linkedContexts != null) {
			for (var ctx : linkedContexts) {
				if (ctx != null) {
					if (primaryParent == null) {
						primaryParent = ctx;
						builder.asChildOf(ctx);
					}
					builder.addReference(References.FOLLOWS_FROM, ctx);
				}
			}
		}
		if (primaryParent == null && tracer.activeSpan() != null) {
			builder.asChildOf(tracer.activeSpan().context());
		}
		var span = builder.start();
		var scope = tracer.activateSpan(span);
		return () -> {
			try {
				span.finish();
			} finally {
				scope.close();
			}
		};
	}

	public static SpanContext activeSpanContext() {
		var active = GlobalTracer.get().activeSpan();
		return active != null ? active.context() : null;
	}

	public static String injectToString(SpanContext context) {
		if (context == null) {
			return "";
		}
		var map = new HashMap<String, String>(4);
		tracing().inject(context, Format.Builtin.TEXT_MAP, new TextMap() {
			@Override
			public Iterator<Map.Entry<String, String>> iterator() {
				return Collections.emptyIterator();
			}

			@Override
			public void put(String key, String value) {
				map.put(key.toLowerCase(Locale.ROOT), value);
			}
		});
		return map.getOrDefault("traceparent", map.getOrDefault("uber-trace-id", ""));
	}

	public static void injectToHeaders(SpanContext context, BiConsumer<String, String> headerSetter) {
		if (context == null || headerSetter == null) {
			return;
		}
		tracing().inject(context, Format.Builtin.HTTP_HEADERS, new TextMap() {
			@Override
			public Iterator<Map.Entry<String, String>> iterator() {
				return Collections.emptyIterator();
			}

			@Override
			public void put(String key, String value) {
				headerSetter.accept(key, value);
			}
		});
	}

	public static SpanContext extractFromString(String serialized) {
		if (serialized == null || serialized.isBlank()) {
			return null;
		}
		var trimmed = serialized.trim();
		String headerName = (!trimmed.contains(":") && trimmed.contains("-")) ? "traceparent" : "uber-trace-id";
		return tracing().extract(Format.Builtin.TEXT_MAP, new TextMap() {
			@Override
			public Iterator<Map.Entry<String, String>> iterator() {
				return Map.of(headerName, trimmed).entrySet().iterator();
			}

			@Override
			public void put(String key, String value) {
			}
		});
	}

	public static SpanContext extractFromHeaders(Iterable<Map.Entry<String, String>> headers) {
		if (headers == null) {
			return null;
		}
		var normalized = new HashMap<String, String>();
		for (var entry : headers) {
			if (entry.getKey() != null && entry.getValue() != null) {
				normalized.put(entry.getKey().toLowerCase(Locale.ROOT), entry.getValue());
			}
		}
		if (normalized.isEmpty()) {
			return null;
		}
		return tracing().extract(Format.Builtin.HTTP_HEADERS, new TextMap() {
			@Override
			public Iterator<Map.Entry<String, String>> iterator() {
				return normalized.entrySet().iterator();
			}

			@Override
			public void put(String key, String value) {
			}
		});
	}

	public static String normalizeTraceId(String rawTraceId) {
		if (rawTraceId == null || rawTraceId.isBlank()) {
			return "";
		}
		String hex = rawTraceId.trim().toLowerCase(Locale.ROOT);
		if (hex.chars().allMatch(c -> c == '0')) {
			return "";
		}
		if (hex.length() < 32) {
			return "0".repeat(32 - hex.length()) + hex;
		}
		if (hex.length() > 32) {
			return hex.substring(hex.length() - 32);
		}
		return hex;
	}

	public static String normalizeSpanId(String rawSpanId) {
		if (rawSpanId == null || rawSpanId.isBlank()) {
			return "0";
		}
		String hex = rawSpanId.trim().toLowerCase(Locale.ROOT);
		if (hex.chars().allMatch(c -> c == '0')) {
			return "0";
		}
		if (hex.length() < 16) {
			return "0".repeat(16 - hex.length()) + hex;
		}
		if (hex.length() > 16) {
			return hex.substring(hex.length() - 16);
		}
		return hex;
	}

	/**
	 * Ingests a batch of client OpenTracing spans (e.g. from the Unity client via {@code POST /traces})
	 * into the server's OpenTelemetry collector and recorded span store.
	 */
	public static int ingestClientSpans(JsonObject payload) {
		if (payload == null) {
			return 0;
		}
		JsonArray spansArray = payload.getJsonArray("spans");
		if (spansArray == null) {
			if (payload.containsKey("operationName") && payload.containsKey("traceId")) {
				spansArray = new JsonArray().add(payload);
			} else {
				return 0;
			}
		}
		var tracer = tracing();
		int count = 0;
		for (int i = 0; i < spansArray.size(); i++) {
			var item = spansArray.getValue(i);
			if (!(item instanceof JsonObject spanJson)) {
				continue;
			}
			var rawTraceId = spanJson.getString("traceId", "");
			var rawSpanId = spanJson.getString("spanId", "0");
			var rawParentSpanId = spanJson.getString("parentSpanId", "0");
			var operationName = spanJson.getString("operationName", "Client/span");
			if (rawTraceId.isBlank()) {
				continue;
			}
			var traceId = normalizeTraceId(rawTraceId);
			if (traceId.isEmpty()) {
				continue;
			}
			var spanId = normalizeSpanId(rawSpanId);
			var parentSpanId = normalizeSpanId(rawParentSpanId);
			long startTimeMicros = spanJson.getLong("startTimeMicros", System.currentTimeMillis() * 1000L);
			long durationMicros = Math.max(0L, spanJson.getLong("durationMicros", 0L));

			var tagsMap = new LinkedHashMap<String, Object>();
			tagsMap.put("component", "unity-client");
			var tagsJson = spanJson.getJsonObject("tags");
			if (tagsJson != null) {
				tagsJson.getMap().forEach((k, v) -> {
					if (v != null) {
						tagsMap.put(k, v);
					}
				});
			}

			var logsList = new ArrayList<Map<String, Object>>();
			var logsJson = spanJson.getJsonArray("logs");
			if (logsJson != null) {
				for (int j = 0; j < logsJson.size(); j++) {
					if (logsJson.getValue(j) instanceof JsonObject logObj) {
						var logEntry = new LinkedHashMap<String, Object>();
						logEntry.put("timestampMicros", logObj.getLong("timestampMicros", startTimeMicros));
						var fieldsObj = logObj.getJsonObject("fields");
						if (fieldsObj != null) {
							logEntry.putAll(fieldsObj.getMap());
						}
						logsList.add(Collections.unmodifiableMap(logEntry));
					}
				}
			}

			var refsList = new ArrayList<RecordedReference>();
			var refsJson = spanJson.getJsonArray("references");
			if (refsJson != null) {
				for (int j = 0; j < refsJson.size(); j++) {
					if (refsJson.getValue(j) instanceof JsonObject refObj) {
						refsList.add(new RecordedReference(
								refObj.getString("type", References.CHILD_OF),
								normalizeTraceId(refObj.getString("traceId", traceId)),
								normalizeSpanId(refObj.getString("spanId", parentSpanId))));
					}
				}
			} else if (!"0".equals(parentSpanId)) {
				refsList.add(new RecordedReference(References.CHILD_OF, traceId, parentSpanId));
			}

			addRecordedSpan(new RecordedSpan(
					traceId,
					spanId,
					parentSpanId,
					operationName,
					startTimeMicros,
					durationMicros,
					Collections.unmodifiableMap(tagsMap),
					Collections.unmodifiableList(logsList),
					Collections.unmodifiableList(refsList)));

			// Also report to the underlying OTel tracer for external OTLP collector export
			SUPPRESS_SPAN_RECORDING.set(true);
			try {
				String effectiveParentSpanId = "0".equals(parentSpanId) ? ("0".equals(spanId) ? "0000000000000001" : spanId) : parentSpanId;
				var parentCtx = extractFromString("00-" + traceId + "-" + effectiveParentSpanId + "-01");
				var builder = tracer.buildSpan(operationName)
						.withStartTimestamp(startTimeMicros);
				if (parentCtx != null) {
					builder.asChildOf(parentCtx);
				}
				var span = builder.start();
				for (var tagEntry : tagsMap.entrySet()) {
					var val = tagEntry.getValue();
					if (val instanceof Boolean b) {
						span.setTag(tagEntry.getKey(), b);
					} else if (val instanceof Number n) {
						span.setTag(tagEntry.getKey(), n);
					} else if (val != null) {
						span.setTag(tagEntry.getKey(), val.toString());
					}
				}
				for (var logEntry : logsList) {
					long ts = logEntry.get("timestampMicros") instanceof Number n ? n.longValue() : startTimeMicros;
					span.log(ts, logEntry);
				}
				span.finish(startTimeMicros + durationMicros);
			} finally {
				SUPPRESS_SPAN_RECORDING.set(false);
			}
			count++;
		}
		return count;
	}

	static void error(Throwable throwable, Span span) {
		error(throwable, span, true);
	}

	public static void error(Throwable throwable, Span span, boolean finish) {
		if (span instanceof NoopSpan || span == null) {
			LOGGER.error("{}\n{}", throwable.getMessage(), Throwables.getStackTraceAsString(throwable));
			return;
		}

		Tags.ERROR.set(span, true);
		Tags.SAMPLING_PRIORITY.set(span, 1);
		span.log(ImmutableMap.of(
				Fields.EVENT, "error",
				Fields.ERROR_OBJECT, throwable,
				Fields.MESSAGE, throwable.getMessage() == null ? "(no message)" : throwable.getMessage(),
				Fields.STACK, Throwables.getStackTraceAsString(throwable)));
		if (finish) {
			span.finish();
		}
	}

	public static void error(Throwable throwable) {
		error(throwable, GlobalTracer.get().activeSpan(), true);
	}

	static synchronized Tracer initialize(String serviceName) {
		OTLP_PROCESSOR.configureEndpoint(resolveOtlpTracesEndpoint(null));
		var resource = Resource.getDefault().merge(Resource.create(Attributes.of(
				AttributeKey.stringKey("service.name"), serviceName,
				AttributeKey.stringKey("service.version"), Version.version())));

		var tracerProvider = SdkTracerProvider.builder()
				.setResource(resource)
				.setSampler(Sampler.parentBased(Sampler.alwaysOn()))
				.addSpanProcessor(new BaggageAttributesSpanProcessor())
				.addSpanProcessor(new RecordingSpanProcessor())
				.addSpanProcessor(OTLP_PROCESSOR)
				.build();

		var propagators = ContextPropagators.create(TextMapPropagator.composite(
				JaegerPropagator.getInstance(),
				W3CTraceContextPropagator.getInstance(),
				W3CBaggagePropagator.getInstance()));

		openTelemetrySdk = OpenTelemetrySdk.builder()
				.setTracerProvider(tracerProvider)
				.setPropagators(propagators)
				.build();

		Runtime.getRuntime().addShutdownHook(new Thread(openTelemetrySdk::close, "spellsource-otel-shutdown"));
		return new BaggageTaggingTracer(OpenTracingShim.createTracerShim(openTelemetrySdk));
	}

	private static void applyBaggageTagsFromContext(@Nullable SpanContext ctx, Span target) {
		if (ctx == null || target == null) {
			return;
		}
		var items = ctx.baggageItems();
		if (items == null) {
			return;
		}
		for (var entry : items) {
			String key = entry.getKey();
			String val = entry.getValue();
			if (isPropagatedBaggageAttribute(key) && val != null && !val.isEmpty()) {
				target.setTag(key, val);
			}
		}
	}

	private static final class BaggageTaggingTracer implements Tracer {
		private final Tracer delegate;

		private BaggageTaggingTracer(Tracer delegate) {
			this.delegate = delegate;
		}

		@Override
		public ScopeManager scopeManager() {
			return delegate.scopeManager();
		}

		@Override
		public Span activeSpan() {
			return delegate.activeSpan();
		}

		@Override
		public Scope activateSpan(Span span) {
			return delegate.activateSpan(span);
		}

		@Override
		public SpanBuilder buildSpan(String operationName) {
			return new BaggageTaggingSpanBuilder(delegate, delegate.buildSpan(operationName));
		}

		@Override
		public <C> void inject(SpanContext spanContext, Format<C> format, C carrier) {
			delegate.inject(spanContext, format, carrier);
		}

		@Override
		public <C> SpanContext extract(Format<C> format, C carrier) {
			return delegate.extract(format, carrier);
		}

		@Override
		public void close() {
			delegate.close();
		}
	}

	private static final class BaggageTaggingSpanBuilder implements Tracer.SpanBuilder {
		private final Tracer tracer;
		private final Tracer.SpanBuilder delegate;
		private final List<SpanContext> explicitParents = new ArrayList<>(2);
		private boolean ignoreActiveSpan;

		private BaggageTaggingSpanBuilder(Tracer tracer, Tracer.SpanBuilder delegate) {
			this.tracer = tracer;
			this.delegate = delegate;
		}

		@Override
		public Tracer.SpanBuilder asChildOf(SpanContext parent) {
			if (parent != null) {
				explicitParents.add(parent);
			}
			delegate.asChildOf(parent);
			return this;
		}

		@Override
		public Tracer.SpanBuilder asChildOf(Span parent) {
			if (parent != null && parent.context() != null) {
				explicitParents.add(parent.context());
			}
			delegate.asChildOf(parent);
			return this;
		}

		@Override
		public Tracer.SpanBuilder addReference(String referenceType, SpanContext referencedContext) {
			if (referencedContext != null) {
				explicitParents.add(referencedContext);
			}
			delegate.addReference(referenceType, referencedContext);
			return this;
		}

		@Override
		public Tracer.SpanBuilder ignoreActiveSpan() {
			this.ignoreActiveSpan = true;
			delegate.ignoreActiveSpan();
			return this;
		}

		@Override
		public Tracer.SpanBuilder withTag(String key, String value) {
			delegate.withTag(key, value);
			return this;
		}

		@Override
		public Tracer.SpanBuilder withTag(String key, boolean value) {
			delegate.withTag(key, value);
			return this;
		}

		@Override
		public Tracer.SpanBuilder withTag(String key, Number value) {
			delegate.withTag(key, value);
			return this;
		}

		@Override
		public <T> Tracer.SpanBuilder withTag(io.opentracing.tag.Tag<T> tag, T value) {
			delegate.withTag(tag, value);
			return this;
		}

		@Override
		public Tracer.SpanBuilder withStartTimestamp(long microseconds) {
			delegate.withStartTimestamp(microseconds);
			return this;
		}

		@Override
		public Span start() {
			Span activeBeforeStart = !ignoreActiveSpan ? tracer.activeSpan() : null;
			Span started = delegate.start();
			if (!explicitParents.isEmpty()) {
				for (SpanContext parent : explicitParents) {
					applyBaggageTagsFromContext(parent, started);
				}
			} else if (activeBeforeStart != null) {
				applyBaggageTagsFromContext(activeBeforeStart.context(), started);
			}
			return started;
		}
	}
}
