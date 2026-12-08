package com.hiddenswitch.framework.impl;

import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.graphql.*;
import io.vertx.core.Future;
import io.vertx.core.Vertx;
import io.vertx.core.eventbus.MessageConsumer;
import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import io.vertx.pgclient.pubsub.PgSubscriber;
import io.vertx.sqlclient.Tuple;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;
import org.reactivestreams.Publisher;
import org.reactivestreams.Subscriber;
import org.reactivestreams.Subscription;
import org.redisson.api.RStream;
import org.redisson.api.RTopic;
import org.redisson.api.stream.StreamAddArgs;
import org.redisson.client.codec.StringCodec;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.time.Instant;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Brokers scale-from-0 {@code flux3-pixel} / {@code qwen_image21-pixel} / {@code krea2-pixel}
 * GPU art generation jobs onto Redis Stream {@code spellsource:art:jobs} ({@code XADD} for KEDA + Kueue)
 * and bridges real-time art, revision, and conversational thread stream events over GraphQL Subscriptions.
 */
public final class ArtBrokerService {
	private static final Logger LOGGER = LoggerFactory.getLogger(ArtBrokerService.class);

	public static final String REDIS_ART_JOBS_STREAM = "spellsource:art:jobs";
	public static final String REDIS_ART_EVENTS_TOPIC = "spellsource:art:events";
	public static final String PG_REVISION_CHANNEL = "spellsource_authoring_revision_v1";
	public static final String PG_THREAD_STREAM_CHANNEL = "spellsource_authoring_stream_v1";
	public static final String DEFAULT_MODEL_URI = "models:/flux3-pixel/56";

	@FunctionalInterface
	public interface StreamTransport {
		@NotNull String xadd(@NotNull String streamKey, @NotNull Map<String, String> fields);
	}

	private static final ConcurrentHashMap<String, AuthoringArtJobPayload> JOBS_BY_ID = new ConcurrentHashMap<>();
	private static final ConcurrentHashMap<String, String> IDEMPOTENCY_TO_JOB_ID = new ConcurrentHashMap<>();
	private static final ConcurrentHashMap<String, AtomicInteger> THREAD_BATCH_COUNTER = new ConcurrentHashMap<>();
	private static final AtomicLong SYNTHETIC_STREAM_SEQ = new AtomicLong(1L);
	private static final AtomicBoolean REDIS_EVENTS_SUBSCRIBED = new AtomicBoolean(false);
	private static volatile @Nullable StreamTransport customTransportForTesting;

	private ArtBrokerService() {
	}

	public static void setStreamTransportForTesting(@Nullable StreamTransport transport) {
		customTransportForTesting = transport;
	}

	public static void clearStateForTesting() {
		JOBS_BY_ID.clear();
		IDEMPOTENCY_TO_JOB_ID.clear();
		THREAD_BATCH_COUNTER.clear();
		customTransportForTesting = null;
	}

	public static @Nullable AuthoringArtJobPayload getJob(@NotNull String jobId) {
		return JOBS_BY_ID.get(jobId);
	}

	public static Future<AuthoringArtJobPayload> requestArtGeneration(
			@NotNull String userId,
			@NotNull RequestAuthoringArtInput input
	) {
		var prompt = input.getPrompt() != null ? input.getPrompt().trim() : "";
		if (prompt.isEmpty()) {
			return Future.failedFuture("Art generation prompt must not be empty");
		}

		var requestedModel = (input.getModelUri() != null && !input.getModelUri().isBlank())
				? input.getModelUri().trim()
				: DEFAULT_MODEL_URI;
		var hasReference = input.getReferenceArtHash() != null && !input.getReferenceArtHash().isBlank();
		var modelUri = hasReference ? "models:/qwen_image21-edit-photoreal-rgba-s8-c512-cv3-r128/118" : requestedModel;
		var lowerModel = requestedModel.toLowerCase(Locale.ROOT);
		if (lowerModel.contains("minimax_h3") || lowerModel.contains("hunyuan_image3")) {
			return Future.failedFuture(
					"Model " + requestedModel + " is not production-ready; use models:/flux3-pixel/56, qwen_image21-pixel, or krea2-pixel");
		}

		int batchSize = input.getBatchSize() != null ? input.getBatchSize() : 4;
		if (batchSize < 1 || batchSize > 8) {
			return Future.failedFuture("batchSize must be between 1 and 8");
		}

		int scale = input.getScale() != null ? input.getScale() : (!hasReference && lowerModel.contains("qwen_image21-pixel") ? 16 : 8);
		int artW = input.getArtWidth() != null ? input.getArtWidth() : 64;
		int artH = input.getArtHeight() != null ? input.getArtHeight() : 64;
		if ((artW * scale) % 16 != 0 || (artH * scale) % 16 != 0) {
			return Future.failedFuture(String.format(
					"Canvas dimensions (%dx%d at %dx scale) must be multiples of 16", artW * scale, artH * scale, scale));
		}

		var referenceKeys = new JsonArray();
		for (String hash : new String[]{input.getReferenceArtHash(), input.getStyleSheetArtHash()}) {
			if (hash == null || hash.isBlank()) continue;
			if (!hash.matches("(?i)[0-9a-f]{64}")) return Future.failedFuture("Invalid art reference hash");
			var key = "sha256/" + hash.toLowerCase(Locale.ROOT) + ".png";
			if (!referenceKeys.contains(key)) referenceKeys.add(key);
		}

		if (input.getIdempotencyKey() != null && !input.getIdempotencyKey().isBlank()) {
			var existingJobId = IDEMPOTENCY_TO_JOB_ID.get(userId + ":" + input.getIdempotencyKey());
			if (existingJobId != null) {
				var existing = JOBS_BY_ID.get(existingJobId);
				if (existing != null) {
					return Future.succeededFuture(existing);
				}
			}
		}

		return verifyProjectWriteAccess(userId, input.getProjectId()).compose(v -> Environment.executeBlocking(() -> {
			ensureRedisEventsListener();

			var jobId = UUID.randomUUID().toString();
			var badgeScope = input.getThreadId() != null && !input.getThreadId().isBlank()
					? input.getThreadId()
					: input.getProjectId();
			int batchIdx = THREAD_BATCH_COUNTER.computeIfAbsent(badgeScope, k -> new AtomicInteger(0)).getAndIncrement();
			var badges = computeVariationBadges(batchIdx, batchSize);

			var jobJson = new JsonObject()
					.put("jobId", jobId)
					.put("projectId", input.getProjectId())
					.put("threadId", input.getThreadId())
					.put("cardKey", input.getCardKey())
					.put("ownerSub", userId)
					.put("prompt", prompt)
					.put("modelUri", modelUri)
					.put("batchSize", batchSize)
					.put("artWidth", artW)
					.put("artHeight", artH)
					.put("width", artW * scale)
					.put("height", artH * scale)
					.put("styleSheetS3Keys", referenceKeys)
					.put("canvasWidth", artW * scale)
					.put("canvasHeight", artH * scale)
					.put("scale", scale)
					.put("seed", input.getSeed() != null ? input.getSeed() : System.nanoTime() & 0x7FFF_FFFF_FFFF_FFFFL)
					.put("backgroundSource", input.getBackgroundSource() != null ? input.getBackgroundSource() : "border")
					.put("styleSheetArtHash", input.getStyleSheetArtHash())
					.put("referenceArtHash", input.getReferenceArtHash())
					.put("paletteHexes", input.getPaletteHexes() != null ? new JsonArray(input.getPaletteHexes()) : new JsonArray())
					.put("bboxesJson", input.getBboxesJson())
					.put("variationBadges", new JsonArray(badges))
					.put("createdAt", Instant.now().toString());

			var streamFields = Map.of(
					"jobId", jobId,
					"projectId", input.getProjectId(),
					"ownerSub", userId,
					"modelUri", modelUri,
					"batchSize", Integer.toString(batchSize),
					"payload", jobJson.encode()
			);

			String streamEntryId = enqueueToRedisStream(streamFields);

			var payload = new AuthoringArtJobPayload.Builder()
					.setJobId(jobId)
					.setStreamEntryId(streamEntryId)
					.setProjectId(input.getProjectId())
					.setThreadId(input.getThreadId())
					.setCardKey(input.getCardKey())
					.setStatus(AuthoringArtJobStatus.QUEUED)
					.setModelUri(modelUri)
					.setBatchSize(batchSize)
					.setVariationBadges(badges)
					.setArtHashes(List.of())
					.build();

			JOBS_BY_ID.put(jobId, payload);
			if (input.getIdempotencyKey() != null && !input.getIdempotencyKey().isBlank()) {
				IDEMPOTENCY_TO_JOB_ID.put(userId + ":" + input.getIdempotencyKey(), jobId);
			}

			recordUsageLedgerBestEffort(userId, input.getProjectId(), modelUri, batchSize, input.getIdempotencyKey());
			publishArtEventLocal(payload);
			return payload;
		}));
	}

	public static List<String> computeVariationBadges(int batchIndex, int batchSize) {
		String prefix = toSpreadsheetColumnLetters(batchIndex);
		var out = new ArrayList<String>(batchSize);
		for (int i = 1; i <= batchSize; i++) {
			out.add(prefix + i);
		}
		return out;
	}

	private static String toSpreadsheetColumnLetters(int index) {
		var sb = new StringBuilder();
		int n = index;
		while (n >= 0) {
			sb.insert(0, (char) ('A' + (n % 26)));
			n = (n / 26) - 1;
		}
		return sb.toString();
	}

	private static String enqueueToRedisStream(Map<String, String> fields) {
		var custom = customTransportForTesting;
		if (custom != null) {
			return custom.xadd(REDIS_ART_JOBS_STREAM, fields);
		}
		RStream<String, String> stream = Environment.redisson().getStream(REDIS_ART_JOBS_STREAM, StringCodec.INSTANCE);
		var id = stream.add(StreamAddArgs.entries(fields));
		return id != null ? id.toString() : (System.currentTimeMillis() + "-" + SYNTHETIC_STREAM_SEQ.getAndIncrement());
	}

	private static void ensureRedisEventsListener() {
		if (customTransportForTesting != null || Vertx.currentContext() == null) {
			return;
		}
		if (!REDIS_EVENTS_SUBSCRIBED.compareAndSet(false, true)) {
			return;
		}
		try {
			var vertx = Vertx.currentContext().owner();
			RTopic topic = Environment.redisson().getTopic(REDIS_ART_EVENTS_TOPIC, StringCodec.INSTANCE);
			topic.addListener(String.class, (channel, msg) -> {
				try {
					var json = new JsonObject(msg);
					var jobId = json.getString("jobId", json.getString("job_id"));
					if (jobId == null) return;
					var existing = jobId != null ? JOBS_BY_ID.get(jobId) : null;
					var projectId = json.getString("projectId", json.getString("project_id", existing != null ? existing.getProjectId() : ""));
					var statusStr = json.getString("status", json.getString("event", "RUNNING"));
					if ("STARTED".equals(statusStr)) statusStr = "RUNNING";
					var hashesArr = json.getJsonArray("artHashes", new JsonArray());
					var hashes = new ArrayList<String>(hashesArr.size());
					for (int i = 0; i < hashesArr.size(); i++) {
						hashes.add(hashesArr.getString(i));
					}
					for (var variation : json.getJsonArray("variations", new JsonArray())) {
						hashes.add(((JsonObject) variation).getString("sha256"));
					}
					var badgesArr = json.getJsonArray("variationBadges");
					List<String> badges;
					if (badgesArr != null) {
						badges = new ArrayList<>(badgesArr.size());
						for (int i = 0; i < badgesArr.size(); i++) {
							badges.add(badgesArr.getString(i));
						}
					} else if (existing != null) {
						badges = existing.getVariationBadges();
					} else {
						badges = List.of();
					}

					var updated = new AuthoringArtJobPayload.Builder()
							.setJobId(jobId != null ? jobId : "")
							.setStreamEntryId(json.getString("streamEntryId", existing != null ? existing.getStreamEntryId() : ""))
							.setProjectId(projectId)
							.setThreadId(json.getString("threadId", existing != null ? existing.getThreadId() : null))
							.setCardKey(json.getString("cardKey", existing != null ? existing.getCardKey() : null))
							.setStatus(AuthoringArtJobStatus.valueOf(statusStr))
							.setModelUri(json.getString("modelUri", existing != null ? existing.getModelUri() : DEFAULT_MODEL_URI))
							.setBatchSize(json.getInteger("batchSize", existing != null ? existing.getBatchSize() : hashes.size()))
							.setVariationBadges(badges)
							.setArtHashes(hashes)
							.setContactSheetHash(json.getString("contactSheetHash", json.getString("grid_sha256")))
							.setErrorMessage(json.getString("errorMessage", json.getString("error")))
							.build();

					if (jobId != null) {
						JOBS_BY_ID.put(jobId, updated);
					}
					vertx.eventBus().publish("authoring.art." + projectId, JsonObject.mapFrom(updated));
				} catch (Exception e) {
					LOGGER.warn("Malformed message on {}", REDIS_ART_EVENTS_TOPIC, e);
				}
			});
		} catch (Exception e) {
			REDIS_EVENTS_SUBSCRIBED.set(false);
			LOGGER.debug("Redis art events listener deferred: {}", e.getMessage());
		}
	}

	public static void publishArtEventLocal(@NotNull AuthoringArtJobPayload payload) {
		JOBS_BY_ID.put(payload.getJobId(), payload);
		if (Vertx.currentContext() != null) {
			Vertx.currentContext().owner().eventBus()
					.publish("authoring.art." + payload.getProjectId(), JsonObject.mapFrom(payload));
		}
	}

	// ─── GraphQL Subscriptions (Art Jobs, Revision CAS, Thread Stream Events) ──

	public static Publisher<AuthoringArtJobPayload> artJobUpdatedPublisher(
			@NotNull String userId,
			@NotNull String projectId
	) {
		var vertx = Vertx.currentContext().owner();
		return subscriber -> verifyProjectReadAccess(userId, projectId)
				.onFailure(err -> {
					subscriber.onSubscribe(noopSubscription());
					subscriber.onError(err);
				})
				.onSuccess(v -> {
					ensureRedisEventsListener();
					MessageConsumer<JsonObject> consumer = vertx.eventBus().consumer("authoring.art." + projectId);
					bindEventBusConsumer(subscriber, consumer, ArtBrokerService::decodeArtJobPayload);
				});
	}

	private static AuthoringArtJobPayload decodeArtJobPayload(JsonObject json) {
		var badgesArr = json.getJsonArray("variationBadges", new JsonArray());
		var badges = new ArrayList<String>(badgesArr.size());
		for (int i = 0; i < badgesArr.size(); i++) {
			badges.add(badgesArr.getString(i));
		}
		var hashesArr = json.getJsonArray("artHashes", new JsonArray());
		var hashes = new ArrayList<String>(hashesArr.size());
		for (int i = 0; i < hashesArr.size(); i++) {
			hashes.add(hashesArr.getString(i));
		}
		return new AuthoringArtJobPayload.Builder()
				.setJobId(json.getString("jobId", ""))
				.setStreamEntryId(json.getString("streamEntryId", ""))
				.setProjectId(json.getString("projectId", ""))
				.setThreadId(json.getString("threadId"))
				.setCardKey(json.getString("cardKey"))
				.setStatus(AuthoringArtJobStatus.valueOf(json.getString("status", "QUEUED")))
				.setModelUri(json.getString("modelUri", DEFAULT_MODEL_URI))
				.setBatchSize(json.getInteger("batchSize", 1))
				.setVariationBadges(badges)
				.setArtHashes(hashes)
				.setContactSheetHash(json.getString("contactSheetHash"))
				.setErrorMessage(json.getString("errorMessage"))
				.build();
	}

	public static Publisher<AuthoringProjectRevisionEvent> projectRevisionUpdatedPublisher(
			@NotNull String userId,
			@NotNull String projectId
	) {
		var vertx = Vertx.currentContext().owner();
		return subscriber -> verifyProjectReadAccess(userId, projectId)
				.onFailure(err -> {
					subscriber.onSubscribe(noopSubscription());
					subscriber.onError(err);
				})
				.onSuccess(v -> {
					var pgSub = PgSubscriber.subscriber(vertx, Environment.pgArgs().connectionOptions());
					var busConsumer = vertx.eventBus().<JsonObject>consumer("authoring.revision." + projectId);
					var cancelled = new AtomicBoolean(false);

					subscriber.onSubscribe(new Subscription() {
						@Override
						public void request(long n) {
						}

						@Override
						public void cancel() {
							if (cancelled.compareAndSet(false, true)) {
								busConsumer.unregister();
								pgSub.close();
							}
						}
					});

					busConsumer.handler(msg -> {
						if (!cancelled.get()) {
							subscriber.onNext(msg.body().mapTo(AuthoringProjectRevisionEvent.class));
						}
					});

					pgSub.channel(PG_REVISION_CHANNEL).handler(payload -> {
						if (cancelled.get()) {
							return;
						}
						try {
							var json = new JsonObject(payload);
							if (projectId.equals(json.getString("projectId"))) {
								var evt = new AuthoringProjectRevisionEvent.Builder()
										.setProjectId(projectId)
										.setRevisionId(json.getString("revisionId", ""))
										.setRevisionNumber(json.getInteger("revisionNumber", 0))
										.setAutoMerged(json.getBoolean("autoMerged", false))
										.build();
								subscriber.onNext(evt);
							}
						} catch (Exception e) {
							LOGGER.warn("Failed to decode {} notification", PG_REVISION_CHANNEL, e);
						}
					});
					pgSub.connect().onFailure(err -> LOGGER.debug("PgSubscriber {} connect failed: {}", PG_REVISION_CHANNEL, err.getMessage()));
				});
	}

	public static Publisher<AuthoringThreadStreamEvent> authoringThreadEventsPublisher(
			@NotNull String userId,
			@NotNull String threadId,
			@Nullable Integer afterSeq
	) {
		var vertx = Vertx.currentContext().owner();
		int minSeq = afterSeq != null ? afterSeq : 0;

		return subscriber -> verifyThreadReadAccess(userId, threadId)
				.onFailure(err -> {
					subscriber.onSubscribe(noopSubscription());
					subscriber.onError(err);
				})
				.onSuccess(projectId -> {
					var pgSub = PgSubscriber.subscriber(vertx, Environment.pgArgs().connectionOptions());
					var cancelled = new AtomicBoolean(false);
					var deliveredIds = Collections.newSetFromMap(new ConcurrentHashMap<Long, Boolean>());

					subscriber.onSubscribe(new Subscription() {
						@Override
						public void request(long n) {
						}

						@Override
						public void cancel() {
							if (cancelled.compareAndSet(false, true)) {
								pgSub.close();
							}
						}
					});

					pgSub.channel(PG_THREAD_STREAM_CHANNEL).handler(payload -> {
						if (cancelled.get()) {
							return;
						}
						try {
							var note = new JsonObject(payload);
							if (!threadId.equals(note.getString("threadId"))) {
								return;
							}
							int seq = note.getInteger("seq", 0);
							if (seq <= minSeq) {
								return;
							}
							Long eventId = note.getLong("id");
							if (eventId != null && !deliveredIds.add(eventId)) {
								return;
							}
							fetchStreamEventsFromDb(threadId, eventId, seq)
									.onSuccess(events -> {
										for (var ev : events) {
											if (!cancelled.get() && (eventId != null || deliveredIds.add(ev.getId()))) {
												subscriber.onNext(ev);
											}
										}
									});
						} catch (Exception e) {
							LOGGER.warn("Failed to process {} notification", PG_THREAD_STREAM_CHANNEL, e);
						}
					});

					pgSub.connect()
							.eventually(() -> replayBufferedThreadEvents(threadId, minSeq)
									.onSuccess(buffered -> {
										for (var ev : buffered) {
											if (!cancelled.get() && deliveredIds.add(ev.getId())) {
												subscriber.onNext(ev);
											}
										}
									}));
				});
	}

	private static Future<List<AuthoringThreadStreamEvent>> replayBufferedThreadEvents(String threadId, int afterSeq) {
		return Environment.sqlClient().preparedQuery("""
				SELECT id, thread_id, project_id, message_id, seq, chunk_json
				FROM spellsource.authoring_stream_events
				WHERE thread_id = $1 AND seq > $2
				ORDER BY id ASC
				""")
				.execute(Tuple.of(UUID.fromString(threadId), afterSeq))
				.map(rows -> {
					var list = new ArrayList<AuthoringThreadStreamEvent>();
					for (var row : rows) {
						list.add(rowToStreamEvent(row));
					}
					return list;
				});
	}

	private static Future<List<AuthoringThreadStreamEvent>> fetchStreamEventsFromDb(
			String threadId,
			@Nullable Long eventId,
			int seq
	) {
		String sql = eventId != null
				? "SELECT id, thread_id, project_id, message_id, seq, chunk_json FROM spellsource.authoring_stream_events WHERE id = $1"
				: "SELECT id, thread_id, project_id, message_id, seq, chunk_json FROM spellsource.authoring_stream_events WHERE thread_id = $1 AND seq = $2 ORDER BY id ASC";
		Tuple tuple = eventId != null
				? Tuple.of(eventId)
				: Tuple.of(UUID.fromString(threadId), seq);
		return Environment.sqlClient().preparedQuery(sql).execute(tuple).map(rows -> {
			var list = new ArrayList<AuthoringThreadStreamEvent>();
			for (var row : rows) {
				list.add(rowToStreamEvent(row));
			}
			return list;
		});
	}

	private static AuthoringThreadStreamEvent rowToStreamEvent(io.vertx.sqlclient.Row row) {
		var chunk = row.getJsonObject("chunk_json");
		return new AuthoringThreadStreamEvent.Builder()
				.setId(row.getLong("id"))
				.setThreadId(row.getUUID("thread_id").toString())
				.setProjectId(row.getUUID("project_id").toString())
				.setMessageId(row.getUUID("message_id").toString())
				.setSeq(row.getInteger("seq"))
				.setChunkJson(chunk != null ? chunk.getMap() : Map.of())
				.build();
	}

	// ─── Access Checks & Helpers ───────────────────────────────────────────────

	private static Future<Void> verifyProjectWriteAccess(String userId, String projectId) {
		if (customTransportForTesting != null || Vertx.currentContext() == null) {
			return Future.succeededFuture();
		}
		UUID projectUuid;
		try {
			projectUuid = UUID.fromString(projectId);
		} catch (IllegalArgumentException e) {
			return Future.failedFuture("Invalid projectId UUID: " + projectId);
		}
		return Environment.sqlClient().preparedQuery("""
				SELECT 1 FROM spellsource.authoring_project_members
				WHERE project_id = $1 AND user_sub = $2 AND role IN ('OWNER', 'EDITOR')
				""")
				.execute(Tuple.of(projectUuid, userId))
				.compose(rows -> rows.size() > 0
						? Future.succeededFuture()
						: Future.failedFuture("Not authorized to generate art in project " + projectId));
	}

	private static Future<Void> verifyProjectReadAccess(String userId, String projectId) {
		if (customTransportForTesting != null || Vertx.currentContext() == null) {
			return Future.succeededFuture();
		}
		UUID projectUuid;
		try {
			projectUuid = UUID.fromString(projectId);
		} catch (IllegalArgumentException e) {
			return Future.failedFuture("Invalid projectId UUID: " + projectId);
		}
		return Environment.sqlClient().preparedQuery("""
				SELECT 1 FROM spellsource.authoring_project_members
				WHERE project_id = $1 AND user_sub = $2
				""")
				.execute(Tuple.of(projectUuid, userId))
				.compose(rows -> rows.size() > 0
						? Future.succeededFuture()
						: Future.failedFuture("Not authorized to subscribe to project " + projectId));
	}

	private static Future<String> verifyThreadReadAccess(String userId, String threadId) {
		UUID threadUuid;
		try {
			threadUuid = UUID.fromString(threadId);
		} catch (IllegalArgumentException e) {
			return Future.failedFuture("Invalid threadId UUID: " + threadId);
		}
		return Environment.sqlClient().preparedQuery("""
				SELECT t.project_id
				FROM spellsource.authoring_chat_threads t
				JOIN spellsource.authoring_project_members m ON m.project_id = t.project_id
				WHERE t.id = $1 AND m.user_sub = $2
				""")
				.execute(Tuple.of(threadUuid, userId))
				.compose(rows -> rows.size() > 0
						? Future.succeededFuture(rows.iterator().next().getUUID("project_id").toString())
						: Future.failedFuture("Not authorized to subscribe to thread " + threadId));
	}

	private static void recordUsageLedgerBestEffort(
			String userId,
			String projectId,
			String modelUri,
			int gpuImages,
			@Nullable String idempotencyKey
	) {
		if (customTransportForTesting != null || Vertx.currentContext() == null) {
			return;
		}
		try {
			Environment.sqlClient().preparedQuery("""
					INSERT INTO spellsource.authoring_usage_ledger (
					  user_sub, project_id, kind, model_or_queue, gpu_images, idempotency_key
					) VALUES ($1, $2, 'ART_GEN', $3, $4, $5)
					ON CONFLICT (idempotency_key) DO NOTHING
					""")
					.execute(Tuple.of(userId, UUID.fromString(projectId), modelUri, gpuImages, idempotencyKey))
					.onFailure(err -> LOGGER.debug("Skipping usage ledger insert: {}", err.getMessage()));
		} catch (Exception ignored) {
		}
	}

	private static Subscription noopSubscription() {
		return new Subscription() {
			@Override
			public void request(long n) {
			}

			@Override
			public void cancel() {
			}
		};
	}

	private static <T> void bindEventBusConsumer(
			Subscriber<? super T> subscriber,
			MessageConsumer<JsonObject> consumer,
			java.util.function.Function<JsonObject, T> mapper
	) {
		var cancelled = new AtomicBoolean(false);
		subscriber.onSubscribe(new Subscription() {
			@Override
			public void request(long n) {
			}

			@Override
			public void cancel() {
				if (cancelled.compareAndSet(false, true)) {
					consumer.unregister();
				}
			}
		});
		consumer.handler(msg -> {
			if (!cancelled.get()) {
				subscriber.onNext(mapper.apply(msg.body()));
			}
		});
	}
}
