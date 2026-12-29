package com.hiddenswitch.framework.impl;

import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import org.jetbrains.annotations.Nullable;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Lightweight OpenFGA v1 client for Spellsource Java services (`spellsource-server`).
 * Mirrors the exact `AUTHORING_FGA_DSL` v2 `match_session` / `thread` / `project` relations
 * so web and Java enforce one unified authorization graph with zero drift.
 */
public interface OpenFgaClient {
	record TupleKey(String user, String relation, String object) {}

	boolean check(TupleKey tuple);

	void writeTuples(List<TupleKey> writes, List<TupleKey> deletes);

	static String user(String userSub) {
		return "*".equals(userSub) ? "user:*" : "user:" + userSub;
	}

	static String project(String projectId) {
		return "project:" + projectId;
	}

	static String thread(String threadId) {
		return "thread:" + threadId;
	}

	static String matchSession(String sessionId) {
		return "match_session:" + sessionId;
	}

	static OpenFgaClient http(String apiUrl, String storeId, @Nullable String modelId) {
		return new HttpClientImpl(apiUrl, storeId, modelId);
	}

	static InMemory inMemory() {
		return new InMemory();
	}

	final class HttpClientImpl implements OpenFgaClient {
		private final String baseUrl;
		private final String storeId;
		private final @Nullable String modelId;
		private final HttpClient http;

		HttpClientImpl(String apiUrl, String storeId, @Nullable String modelId) {
			this.baseUrl = apiUrl.replaceAll("/+$", "");
			this.storeId = storeId;
			this.modelId = modelId;
			this.http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
		}

		private JsonObject post(String path, JsonObject payload) {
			try {
				var req = HttpRequest.newBuilder(URI.create(baseUrl + path))
						.timeout(Duration.ofSeconds(5))
						.header("Content-Type", "application/json")
						.POST(HttpRequest.BodyPublishers.ofString(payload.encode()))
						.build();
				var resp = http.send(req, HttpResponse.BodyHandlers.ofString());
				if (resp.statusCode() < 200 || resp.statusCode() >= 300) {
					throw new IllegalStateException("OpenFGA " + path + " failed (" + resp.statusCode() + "): " + resp.body());
				}
				return resp.body() == null || resp.body().isBlank() ? new JsonObject() : new JsonObject(resp.body());
			} catch (IllegalStateException e) {
				throw e;
			} catch (Exception e) {
				throw new IllegalStateException("OpenFGA request failed for " + path, e);
			}
		}

		@Override
		public boolean check(TupleKey tuple) {
			var body = new JsonObject().put("tuple_key", toJson(tuple));
			if (modelId != null && !modelId.isBlank()) body.put("authorization_model_id", modelId);
			return Boolean.TRUE.equals(post("/stores/" + storeId + "/check", body).getBoolean("allowed"));
		}

		@Override
		public void writeTuples(List<TupleKey> writes, List<TupleKey> deletes) {
			if (writes.isEmpty() && deletes.isEmpty()) return;
			var body = new JsonObject();
			if (!writes.isEmpty()) {
				var arr = new JsonArray();
				writes.forEach(t -> arr.add(toJson(t)));
				body.put("writes", new JsonObject().put("tuple_keys", arr));
			}
			if (!deletes.isEmpty()) {
				var arr = new JsonArray();
				deletes.forEach(t -> arr.add(toJson(t)));
				body.put("deletes", new JsonObject().put("tuple_keys", arr));
			}
			if (modelId != null && !modelId.isBlank()) body.put("authorization_model_id", modelId);
			post("/stores/" + storeId + "/write", body);
		}

		private static JsonObject toJson(TupleKey t) {
			return new JsonObject().put("user", t.user()).put("relation", t.relation()).put("object", t.object());
		}
	}

	/** Deterministic in-memory evaluator matching `AUTHORING_FGA_DSL` v2 for tests & local dev. */
	final class InMemory implements OpenFgaClient {
		private final Set<TupleKey> tuples = ConcurrentHashMap.newKeySet();

		@Override
		public void writeTuples(List<TupleKey> writes, List<TupleKey> deletes) {
			deletes.forEach(tuples::remove);
			tuples.addAll(writes);
		}

		@Override
		public boolean check(TupleKey tuple) {
			return eval(tuple.user(), tuple.relation(), tuple.object(), 0);
		}

		private boolean hasDirect(String user, String relation, String object, boolean allowWildcard) {
			if (tuples.contains(new TupleKey(user, relation, object))) return true;
			return allowWildcard && tuples.contains(new TupleKey("user:*", relation, object));
		}

		private List<String> parentsOf(String object, String relation) {
			return tuples.stream()
					.filter(t -> t.object().equals(object) && t.relation().equals(relation))
					.map(TupleKey::user)
					.toList();
		}

		private boolean eval(String user, String relation, String object, int depth) {
			if (depth > 8) return false;
			int colon = object.indexOf(':');
			if (colon <= 0) return false;
			String type = object.substring(0, colon);
			return switch (type) {
				case "project" -> switch (relation) {
					case "owner", "can_manage_sharing" -> hasDirect(user, "owner", object, false);
					case "editor", "can_edit" -> hasDirect(user, "editor", object, false) || eval(user, "owner", object, depth + 1);
					case "viewer", "can_view", "can_fork" -> hasDirect(user, "viewer", object, true) || eval(user, "editor", object, depth + 1);
					default -> false;
				};
				case "thread" -> {
					var projects = parentsOf(object, "project");
					yield switch (relation) {
						case "owner", "can_manage_sharing", "can_delete_any_message", "can_stop_any_run" ->
								hasDirect(user, "owner", object, false) || projects.stream().anyMatch(p -> eval(user, "owner", p, depth + 1));
						case "editor", "can_edit", "can_steer" ->
								hasDirect(user, "editor", object, false) || eval(user, "owner", object, depth + 1)
										|| projects.stream().anyMatch(p -> eval(user, "editor", p, depth + 1));
						case "viewer", "can_view" ->
								hasDirect(user, "viewer", object, true) || eval(user, "editor", object, depth + 1)
										|| projects.stream().anyMatch(p -> eval(user, "viewer", p, depth + 1));
						default -> false;
					};
				}
				case "match_session" -> {
					var projects = parentsOf(object, "project");
					var threads = parentsOf(object, "thread");
					yield switch (relation) {
						case "owner", "can_manage_match" ->
								hasDirect(user, "owner", object, false) || projects.stream().anyMatch(p -> eval(user, "owner", p, depth + 1));
						case "dual_controller", "can_control_seat0" ->
								hasDirect(user, "dual_controller", object, false) || eval(user, "owner", object, depth + 1)
										|| threads.stream().anyMatch(th -> eval(user, "editor", th, depth + 1));
						case "opponent", "can_control_seat1" -> hasDirect(user, "opponent", object, false);
						case "both_hands_viewer", "can_view_both_hands" ->
								hasDirect(user, "both_hands_viewer", object, true) || eval(user, "owner", object, depth + 1);
						case "spectator" ->
								hasDirect(user, "spectator", object, true)
										|| threads.stream().anyMatch(th -> eval(user, "viewer", th, depth + 1))
										|| projects.stream().anyMatch(p -> eval(user, "viewer", p, depth + 1));
						case "can_spectate" ->
								eval(user, "spectator", object, depth + 1)
										|| eval(user, "dual_controller", object, depth + 1)
										|| eval(user, "opponent", object, depth + 1);
						default -> false;
					};
				}
				default -> false;
			};
		}
	}
}
