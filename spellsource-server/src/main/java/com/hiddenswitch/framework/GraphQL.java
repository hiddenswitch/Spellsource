package com.hiddenswitch.framework;

import com.hiddenswitch.framework.impl.GraphQLMutationResolverImpl;
import com.hiddenswitch.framework.impl.GraphQLQueryResolverImpl;
import com.hiddenswitch.framework.impl.GraphQLSubscriptionResolverImpl;
import com.hiddenswitch.framework.impl.RogueManager;
import com.hiddenswitch.framework.impl.SqlCachedCardCatalogue;
import com.hiddenswitch.framework.virtual.VirtualThreadRoutingContextHandler;
import com.hiddenswitch.framework.virtual.concurrent.AbstractVirtualThreadVerticle;
import graphql.kickstart.tools.SchemaParser;
import graphql.kickstart.tools.SchemaParserOptions;
import graphql.language.IntValue;
import graphql.language.StringValue;
import graphql.scalars.ExtendedScalars;
import graphql.schema.Coercing;
import graphql.schema.CoercingParseLiteralException;
import graphql.schema.CoercingParseValueException;
import graphql.schema.CoercingSerializeException;
import graphql.schema.GraphQLScalarType;
import io.vertx.core.Future;
import io.vertx.core.http.HttpServerOptions;
import io.vertx.core.json.JsonObject;
import io.vertx.ext.auth.User;
import io.vertx.ext.auth.authentication.TokenCredentials;
import io.vertx.ext.auth.jwt.JWTAuth;
import io.vertx.ext.web.Router;
import io.vertx.ext.web.handler.BodyHandler;
import io.vertx.ext.web.handler.HttpException;
import io.vertx.ext.web.handler.JWTAuthHandler;
import io.vertx.ext.web.handler.graphql.GraphiQLHandler;
import io.vertx.ext.web.handler.graphql.GraphiQLHandlerOptions;
import io.vertx.ext.web.handler.graphql.ws.GraphQLWSHandler;
import io.vertx.rxjava3.ext.web.RoutingContext;
import io.vertx.rxjava3.ext.web.handler.graphql.GraphQLHandler;

import static io.vertx.await.Async.await;


public class GraphQL extends AbstractVirtualThreadVerticle {
	public static int defaultPort() {
		return Environment.getConfiguration().getGraphql().getPort();
	}


	@Override
	public void startVirtual() throws Exception {
		RogueManager.initCardCatalogue();
		RogueManager.fillMissingBossPreviews();
		var cardCatalogue = new SqlCachedCardCatalogue();
		cardCatalogue.subscribe();
		cardCatalogue.invalidateAllAndRefresh();

		var router = Router.router(vertx);
		var jwtAuth = JWTAuth.create(vertx, Accounts.jwtAuthOptions());
		var realm = await(Accounts.realm());

		var schema = SchemaParser.newParser()
				.file("schema.graphqls")
				.options(new SchemaParserOptions.Builder()
						.genericWrappers(SchemaParserOptions.GenericWrapper.withTransformer(
								Future.class, 0, Future::toCompletionStage, type -> type))
						.build())
				.resolvers(new GraphQLQueryResolverImpl(cardCatalogue), new GraphQLMutationResolverImpl(cardCatalogue), new GraphQLSubscriptionResolverImpl())
				.scalars(
						GraphQLScalarType.newScalar()
								.name("BigInt")
								.description("A 64-bit integer serialized as a string for JavaScript compatibility")
								.coercing(new Coercing<Long, String>() {
									@Override
									public String serialize(Object input) throws CoercingSerializeException {
										if (input instanceof Long l) return l.toString();
										if (input instanceof Integer i) return Integer.toString(i);
										if (input instanceof Number n) return Long.toString(n.longValue());
										if (input instanceof String s) return s;
										throw new CoercingSerializeException("Cannot serialize " + input + " as BigInt");
									}

									@Override
									public Long parseValue(Object input) throws CoercingParseValueException {
										if (input instanceof Long l) return l;
										if (input instanceof Integer i) return i.longValue();
										if (input instanceof Number n) return n.longValue();
										if (input instanceof String s) return Long.parseLong(s);
										throw new CoercingParseValueException("Cannot parse " + input + " as BigInt");
									}

									@Override
									public Long parseLiteral(Object input) throws CoercingParseLiteralException {
										if (input instanceof IntValue v) return v.getValue().longValueExact();
										if (input instanceof StringValue v) return Long.parseLong(v.getValue());
										throw new CoercingParseLiteralException("Cannot parse literal " + input + " as BigInt");
									}
								})
								.build(),
						ExtendedScalars.DateTime,
						ExtendedScalars.Json
				)
				.build()
				.makeExecutableSchema();

		var gql = graphql.GraphQL.newGraphQL(schema)
				.defaultDataFetcherExceptionHandler(new graphql.execution.SimpleDataFetcherExceptionHandler() {
					@Override
					protected void logException(graphql.ExceptionWhileDataFetching error, Throwable cause) {
						// GraphQL returns HTTP 200 for failed fields, so HTTP instrumentation
						// alone misses resolver exceptions (including those with null messages).
						var span = io.opentracing.util.GlobalTracer.get().activeSpan();
						if (span != null) {
							span.setTag("error", true);
							span.log(java.util.Map.of("event", "error", "error.object", cause,
									"error.kind", cause.getClass().getName(), "message", cause.toString(),
									"graphql.path", String.valueOf(error.getPath())));
						}
						super.logException(error, cause);
					}
				})
				.build();

		var handler = GraphQLHandler.create(gql);
		var tracedGraphQLHandler = VirtualThreadRoutingContextHandler.create(ctx -> handler.handle(RoutingContext.newInstance(ctx)));

		router.post("/graphql")
				.handler(BodyHandler.create().setBodyLimit(10 * 1024 * 1024))
				.handler(JWTAuthHandler.create(jwtAuth, realm.toRepresentation().getRealm()))
				.handler(tracedGraphQLHandler)
				.failureHandler(ctx -> {
					if (ctx.failed() && ctx.failure() instanceof HttpException httpException && httpException.getMessage().contains("Unauthorized")) {
						// Allow unauthenticated requests through to the GraphQL handler.
						// Resolvers that require auth check Accounts.userId() and return
						// appropriate errors. This lets createAccount, login, introspection
						// and other public operations work without a token.
						tracedGraphQLHandler.handle(ctx);
						return;
					}

					ctx.next();
				});

		io.vertx.core.Handler<io.vertx.ext.web.RoutingContext> tracesCorsHandler = ctx -> {
			ctx.response()
					.putHeader("Access-Control-Allow-Origin", "*")
					.putHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, uber-trace-id, traceparent, tracestate, baggage")
					.putHeader("Access-Control-Allow-Methods", "POST, OPTIONS")
					.setStatusCode(204)
					.end();
		};
		io.vertx.core.Handler<io.vertx.ext.web.RoutingContext> tracesIngestHandler = ctx -> {
			ctx.response()
					.putHeader("Access-Control-Allow-Origin", "*")
					.putHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, uber-trace-id, traceparent, tracestate, baggage")
					.putHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
			JsonObject body;
			try {
				body = ctx.body() != null ? ctx.body().asJsonObject() : null;
			} catch (Exception e) {
				ctx.response().setStatusCode(400)
						.putHeader("Content-Type", "application/json")
						.end(new JsonObject().put("error", "invalid JSON").encode());
				return;
			}
			int accepted = com.hiddenswitch.diagnostics.Tracing.ingestClientSpans(body);
			ctx.response().setStatusCode(202)
					.putHeader("Content-Type", "application/json")
					.end(new JsonObject().put("accepted", accepted).encode());
		};
		router.options("/traces").handler(tracesCorsHandler);
		router.options("/graphql/traces").handler(tracesCorsHandler);
		router.post("/traces")
				.handler(BodyHandler.create().setBodyLimit(2 * 1024 * 1024))
				.handler(tracesIngestHandler);
		router.post("/graphql/traces")
				.handler(BodyHandler.create().setBodyLimit(2 * 1024 * 1024))
				.handler(tracesIngestHandler);


		// WebSocket handler for GraphQL subscriptions (graphql-ws protocol)
		// Authenticate via connection_init payload: { "Authorization": "Bearer <token>" }
		var wsHandler = GraphQLWSHandler.builder(gql)
				.onConnectionInit(event -> {
					var msg = event.message();
					var payload = msg.message().getJsonObject("payload");
					if (payload != null) {
						var authHeader = payload.getString("Authorization");
						if (authHeader != null && authHeader.startsWith("Bearer ")) {
							var token = authHeader.substring(7);
							jwtAuth.authenticate(new TokenCredentials(token))
									.onSuccess(event::complete)
									.onFailure(t -> event.complete(null));
							return;
						}
					}
					event.complete(null);
				})
				.beforeExecute(handler1 -> {
					// Set up VirtualThreadRoutingContextHandler thread-local so
					// Accounts.userId() works inside subscription resolvers, and always
					// clear stale HTTP RoutingContext / previous WS user overrides.
					VirtualThreadRoutingContextHandler.clearContext();
					var connParams = handler1.context().connectionParams();
					if (connParams instanceof User user) {
						VirtualThreadRoutingContextHandler.setUser(user);
					} else {
						VirtualThreadRoutingContextHandler.clearUser();
					}
				})
				.build();
		router.route("/graphql").handler(wsHandler);
		router.route("/subscriptions").handler(wsHandler);

		router.route("/graphiql*").subRouter(GraphiQLHandler.create(vertx, new GraphiQLHandlerOptions().setEnabled(true)).router());
		Environment.registerArtRoutes(router);


		var server = vertx.createHttpServer(new HttpServerOptions()
				.setPort(defaultPort())
				.setWebSocketSubProtocols(java.util.List.of("graphql-transport-ws")));
		server.requestHandler(router);
		await(server.listen());
	}

}
