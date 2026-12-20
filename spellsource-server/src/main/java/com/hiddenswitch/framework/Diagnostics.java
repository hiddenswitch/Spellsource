package com.hiddenswitch.framework;

import com.google.common.base.Throwables;
import com.google.common.collect.ConcurrentHashMultiset;
import com.google.common.collect.Multiset;
import com.google.protobuf.Empty;
import com.hiddenswitch.diagnostics.Tracing;
import io.vertx.core.Future;
import io.vertx.core.Vertx;
import io.vertx.core.buffer.Buffer;
import io.vertx.core.json.JsonObject;
import io.vertx.core.http.HttpServerOptions;
import io.vertx.ext.web.Router;
import io.vertx.ext.web.client.WebClient;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public class Diagnostics {
	private final static Logger LOGGER = LoggerFactory.getLogger(Diagnostics.class);
	private final static Multiset<String> MESSAGES = ConcurrentHashMultiset.create();

	public static void post(String message) {
		MESSAGES.add(message);
	}

	public static void post(String message, int count) {
		MESSAGES.add(message, count);
	}

	public static Future<Void> routes(Vertx vertx) {
		var configuration = Environment.getConfiguration();
		var router = Router.router(vertx);
		var webClient = WebClient.create(vertx);
		router.get(configuration.getMetrics().getLivenessRoute())
				.handler(routingContext -> routingContext.end(Buffer.buffer("OK")));

		router.get(configuration.getMetrics().getReadinessRoute())
				.handler(routingContext -> {
					var client = new Client(vertx);

					var protos = client.unauthenticated().getConfiguration(Empty.getDefaultInstance()).eventually(client::closeFut);
					// Works for single-server, sentinel, cluster, and replication — issues a lightweight
					// EXISTS against an arbitrary key. Avoids Redisson.getRedisNodes() which is typed per
					// topology and throws on the wrong configuration.
					var redis = Future.fromCompletionStage(Environment.redisson().getBucket("_healthz").isExistsAsync().toCompletableFuture());
					var graphql = webClient.post(GraphQL.defaultPort(), "127.0.0.1", "/graphql")
							.timeout(2000)
							.sendJsonObject(new JsonObject().put("query", "{ configuration { __typename } }"))
							.map(response -> {
								if (response.statusCode() != 200) return false;
								var json = response.bodyAsJsonObject();
								return json != null && !json.containsKey("errors") && "ClientConfiguration".equals(json
									.getJsonObject("data", new JsonObject()).getJsonObject("configuration", new JsonObject())
									.getString("__typename"));
							})
							.compose(ok -> ok ? Future.succeededFuture() : Future.failedFuture("GraphQL configuration unavailable"));
					var postgres = Environment.sqlClient().query("""
									select success
									     from hiddenswitch.flyway_schema_history
									     order by installed_rank desc
									     limit 1
									     """)
							.execute()
							.compose(res -> res.size() == 0 || !Boolean.TRUE.equals(res.iterator().next().getBoolean("success")) ? Future.failedFuture("migration not complete") : Future.succeededFuture());

					Future.all(redis, protos, postgres, graphql)
							.onSuccess(v -> routingContext.end(Buffer.buffer("OK")))
							.onFailure(t -> {
								routingContext.response().setStatusCode(503);
								routingContext.end(Buffer.buffer("health check failed with error:\n" + Throwables.getStackTraceAsString(t)));
							});
				});

		router.get(configuration.getMetrics().getMetricsRoute())
				.handler(io.vertx.micrometer.PrometheusScrapingHandler.create(Environment.prometheusMeterRegistry()));

		var server = vertx.createHttpServer(new HttpServerOptions().setPort(configuration.getMetrics().getPort()));
		server.requestHandler(router);
		return server.listen().mapEmpty();
	}

	public static Future<Void> tracing(Vertx vertx) {
		Tracing.configureTelemetry(Environment.getConfiguration().getTelemetry().getOtlpEndpoint());
		return Future.succeededFuture(Tracing.tracing(vertx)).mapEmpty();
	}
}
