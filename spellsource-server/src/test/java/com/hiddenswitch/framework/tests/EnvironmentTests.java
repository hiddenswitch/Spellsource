package com.hiddenswitch.framework.tests;

import com.hiddenswitch.framework.Application;
import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.Diagnostics;
import com.hiddenswitch.framework.GraphQL;
import com.hiddenswitch.framework.schema.spellsource.tables.daos.GamesDao;
import com.hiddenswitch.framework.schema.spellsource.tables.pojos.Games;
import com.hiddenswitch.framework.tests.impl.FrameworkTestBase;
import io.vertx.core.Future;
import io.vertx.core.Promise;
import io.vertx.core.Vertx;
import io.vertx.core.buffer.Buffer;
import io.vertx.ext.web.client.HttpResponse;
import io.vertx.ext.web.client.WebClient;
import io.vertx.junit5.VertxTestContext;
import org.junit.jupiter.api.Test;

import static com.hiddenswitch.framework.schema.spellsource.Tables.GAMES;
import static io.vertx.await.Async.await;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

public class EnvironmentTests extends FrameworkTestBase {
	// The GraphQL sub-probe can take 2 seconds. Kubernetes allows 5 seconds for readiness.
	private static final int READINESS_TIMEOUT_MS = 4500;


	@Test
	public void testMigrationsAreIdempotent(Vertx vertx, VertxTestContext vertxTestContext) {
		vertx.runOnContext(ignored -> Environment.migrate()
				.compose(first -> Environment.migrate())
				.onComplete(vertxTestContext.succeeding(migrationsExecuted -> {
					vertxTestContext.verify(() -> assertEquals(0, migrationsExecuted));
					vertxTestContext.completeNow();
				})));
	}

	@Test
	public void testPgPool(VertxTestContext vertxTestContext) {
		var vertx = Vertx.vertx();
		var promise = Promise.<Void>promise();
		vertx.runOnContext(v -> {
			var pool = Environment.sqlClient();
			pool.close().onComplete(promise);
		});
		promise.future().compose(v -> vertx.close()).onComplete(vertxTestContext.succeedingThenComplete());
	}

	@Test
	public void testPgPool2(VertxTestContext vertxTestContext) {
		var vertx = Vertx.vertx();
		var promise = Promise.<Void>promise();
		vertx.runOnContext(v -> {
			var dao = new GamesDao(Environment.jooqAkaDaoConfiguration(), Environment.sqlClient());
			dao.insert(new Games()).map((Void) null).onComplete(promise);
		});
		promise.future().compose(v -> vertx.close()).onComplete(vertxTestContext.succeedingThenComplete());
	}

	@Test
	public void testPgPool3(VertxTestContext vertxTestContext) {
		var vertx = Vertx.vertx();
		var promise = Promise.<Void>promise();
		vertx.runOnContext(v -> {
			var dao = new GamesDao(Environment.jooqAkaDaoConfiguration(), Environment.transactionPool());
			var transaction = dao.queryExecutor().beginTransaction();
			transaction.compose(res -> res.execute(dsl -> dsl.insertInto(GAMES).defaultValues()))
					.compose(v1 -> transaction.result().commit())
					.map((Void) null)
					.onComplete(promise);
		});
		promise.future().compose(v -> vertx.close()).onComplete(vertxTestContext.succeedingThenComplete());
	}

	@Test
	public void testPgPool4(VertxTestContext vertxTestContext) {
		var vertx = Vertx.vertx();
		var promise = Promise.<Void>promise();
		vertx.runOnContext(v -> {
			var dao = new GamesDao(Environment.jooqAkaDaoConfiguration(), Environment.transactionPool());
			var transaction = dao.queryExecutor().beginTransaction();
			transaction.onSuccess(res -> res.execute(dsl -> dsl.insertInto(GAMES).defaultValues()))
					.compose(v2 -> Environment.sleep(vertx, 8000L))
					.onComplete(promise);

		});
		promise.future().compose(v -> vertx.close()).onComplete(vertxTestContext.succeedingThenComplete());
	}

	@Test
	public void testPgPool5(VertxTestContext vertxTestContext) {
		var vertx = Vertx.vertx();
		var promise = Promise.<Void>promise();
		vertx.runOnContext(v -> {
			var dao = new GamesDao(Environment.jooqAkaDaoConfiguration(), Environment.transactionPool());
			var transaction = dao.queryExecutor().beginTransaction();
			transaction.onSuccess(res -> res.execute(dsl -> dsl.insertInto(GAMES).defaultValues()));
		});
		vertx.runOnContext(v -> {
			var dao = new GamesDao(Environment.jooqAkaDaoConfiguration(), Environment.transactionPool());
			var transaction = dao.queryExecutor().beginTransaction();
			transaction.onSuccess(res -> res.execute(dsl -> dsl.insertInto(GAMES).defaultValues()))
					.compose(v2 -> Environment.sleep(vertx, 8000L))
					.onComplete(promise);
		});
		promise.future().compose(v -> vertx.close()).onComplete(vertxTestContext.succeedingThenComplete());
	}

	@Test
	public void readinessTracksGraphqlWhileLivenessRemainsAvailable(Vertx vertx, VertxTestContext ctx) {
		testVirtual(vertx, ctx, () -> {
			await(startGateway(vertx));
			await(Diagnostics.routes(vertx));
			var client = WebClient.create(vertx);
			var ready = client.get(Environment.getConfiguration().getMetrics().getPort(), "127.0.0.1", "/readiness");
			assertEquals(503, await(ready.send()).statusCode(), "GraphQL has no listener");
			var response = new java.util.concurrent.atomic.AtomicReference<>("{\"errors\":[{\"message\":\"resolver failed\"}]}");
			var server = await(vertx.createHttpServer().requestHandler(req -> {
				var body = response.get();
				if (body != null) req.response().putHeader("Content-Type", "application/json").end(body);
			}).listen(GraphQL.defaultPort()));
			try {
				assertEquals(503, await(ready.send()).statusCode(), "GraphQL errors can arrive with HTTP 200");
				assertEquals(200, await(client.get(Environment.getConfiguration().getMetrics().getPort(), "127.0.0.1", "/liveness").send()).statusCode());
				response.set(null);
				assertEquals(503, await(ready.timeout(READINESS_TIMEOUT_MS).send()).statusCode(), "A stalled resolver must fail within the kubelet deadline");
				response.set("{\"data\":{\"configuration\":{\"__typename\":\"ClientConfiguration\"}}}");
				assertEquals(200, await(ready.send()).statusCode());
			} finally {
				client.close();
				await(server.close());
			}
		});
	}

	@Test
	public void testReadinessProbes(Vertx vertx, VertxTestContext vertxTestContext) {
		var application = new Application() {
			@Override
			protected Future<Vertx> getVertx() {
				return Future.succeededFuture(vertx);
			}
		};
		application.deploy()
				.compose(v -> {
					var webClient = WebClient.create(vertx);
					return Future.all(webClient.get(Environment.getConfiguration().getMetrics().getPort(), Environment.getHostIpAddress(), "/liveness")
									.timeout(900)
									.send(),
							webClient.get(Environment.getConfiguration().getMetrics().getPort(), Environment.getHostIpAddress(), "/readiness")
									.timeout(READINESS_TIMEOUT_MS)
									.send(),
							webClient.get(Environment.getConfiguration().getMetrics().getPort(), Environment.getHostIpAddress(), "/metrics")
									.timeout(900)
									.send())
						.map(responses -> {
							HttpResponse<Buffer> live = responses.resultAt(0);
							HttpResponse<Buffer> ready = responses.resultAt(1);
							assertEquals(200, live.statusCode());
							assertEquals(200, ready.statusCode(), ready.bodyAsString());
							HttpResponse<Buffer> metrics = responses.resultAt(2);
							assertEquals(200, metrics.statusCode());
							assertTrue(metrics.bodyAsString().contains("# HELP"));
							return v;
						});
				})
				.onSuccess(vx -> vx.close())
				.onComplete(vertxTestContext.succeedingThenComplete());
	}
}
