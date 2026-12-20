package com.hiddenswitch.framework;

import com.github.marschall.micrometer.jfr.JfrMeterRegistry;
import com.google.common.base.Throwables;
import com.google.common.collect.Streams;
import com.google.common.hash.Hashing;
import com.hiddenswitch.diagnostics.Tracing;
import com.hiddenswitch.framework.impl.*;
import com.hiddenswitch.framework.rpc.Hiddenswitch.ServerConfiguration;
import com.hiddenswitch.protos.Serialization;
import io.github.jklingsporn.vertx.jooq.classic.reactivepg.ReactiveClassicGenericQueryExecutor;
import io.grpc.Status;
import io.grpc.StatusRuntimeException;
import io.grpc.internal.KeepAliveManager;
import io.micrometer.core.instrument.Metrics;
import io.micrometer.prometheusmetrics.PrometheusMeterRegistry;
import io.opentracing.util.GlobalTracer;
import io.vertx.core.*;
import io.vertx.core.Context;
import io.vertx.core.buffer.Buffer;
import io.vertx.core.http.HttpConnection;
import io.vertx.core.impl.cpu.CpuCoreSensor;
import io.vertx.core.json.Json;
// ClusterManager removed
// TracingOptions removed
import io.vertx.micrometer.MicrometerMetricsOptions;
import io.vertx.micrometer.VertxPrometheusOptions;
import io.vertx.micrometer.backends.PrometheusBackendRegistry;
import io.vertx.pgclient.PgBuilder;
import io.vertx.pgclient.PgConnectOptions;
import io.vertx.sqlclient.*;
// OpenTracingOptions removed in Vert.x 5
import net.demilich.metastone.game.cards.CardCatalogueRecord;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.output.MigrateResult;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;
import org.jooq.*;
import org.jooq.Configuration;
import org.jooq.Query;
import org.jooq.Record;
import org.jooq.exception.DataAccessException;
import org.jooq.impl.DSL;
import org.jooq.impl.DefaultConfiguration;
import org.redisson.Redisson;
import org.redisson.api.RedissonClient;
import org.redisson.config.Config;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.net.Inet4Address;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.net.URI;
import java.nio.charset.Charset;
import java.nio.file.FileSystems;
import java.nio.file.FileVisitOption;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.DriverManager;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Function;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import io.vertx.ext.web.Router;

import static com.hiddenswitch.protos.Serialization.configureSerialization;
import static io.vertx.await.Async.await;

public class Environment {
	private final static Logger LOGGER = LoggerFactory.getLogger(Environment.class);

	private static final PrometheusBackendRegistry prometheusRegistry = new PrometheusBackendRegistry(new VertxPrometheusOptions()
			.setEnabled(true)
			.setPublishQuantiles(true));
	private static final AtomicBoolean prometheusInited = new AtomicBoolean();
	private static final AtomicReference<Configuration> jooqConfiguration = new AtomicReference<>();
	private static final String CONFIGURATION_NAME_TOKEN = "spellsource";
	private static final AtomicReference<ServerConfiguration> cachedConfiguration = new AtomicReference<>();
	private static ServerConfiguration programmaticConfiguration = ServerConfiguration.newBuilder().build();
	private static final WeakVertxMap<SqlClient> sqlClients = new WeakVertxMap<>(Environment::sharedClient);
	private static final WeakVertxMap<Pool> transactionPools = new WeakVertxMap<>(Environment::sharedPool);
	private static final WeakVertxMap<RedissonClient> redissonClients = new WeakVertxMap<>(Environment::redissonClientConstructor);

	static {
		// An opportunity to configure Vertx's JSON
		configureSerialization();
		// metrics
		metrics();
	}

	private static RedissonClient redissonClientConstructor(Vertx vertx) {
		var redisConf = getConfiguration().getRedis();
		var config = new Config();
		switch (redisConf.getConnectionCase()) {
			case SENTINELSERVERS -> {
				var sentinel = redisConf.getSentinelServers();
				var sentinelConf = config.useSentinelServers()
						.setMasterName(sentinel.getMasterName())
						.setReadMode(org.redisson.config.ReadMode.MASTER);
				sentinel.getSentinelAddressesList().forEach(sentinelConf::addSentinelAddress);
			}
			case HOSTPORTUSER -> {
				var hpu = redisConf.getHostPortUser();
				config.useSingleServer().setAddress("redis://" + hpu.getHost() + ":" + hpu.getPort());
			}
			case URI, CONNECTION_NOT_SET -> config.useSingleServer().setAddress(redisConf.getUri());
		}
		return Redisson.create(config);
	}

	private static Pool pool(Vertx vertx) {
		var args = pgArgs();
		return PgBuilder.pool().using(vertx).connectingTo(args.connectionOptions()).with(args.poolOptions()).build();
	}

	private static Pool sharedPool(Vertx vertx) {
		var args = pgArgs();
		var options = sharedOptions("sharedPools__", vertx, args.poolOptions());
		return Pool.pool(vertx, args.connectionOptions(), options);
	}

	private static SqlClient client(Vertx vertx) {
		var args = pgArgs();
		return PgBuilder
				.client()
				.using(vertx)
				.with(args.poolOptions())
				.connectingTo(args.connectionOptions()).build();
	}

	private static PoolOptions sharedOptions(String prefix, Vertx vertx, PoolOptions options) {
		return options
				.setName(prefix + (vertx == null ? "null" : vertx.toString()))
				.setShared(true)
				.setEventLoopSize(CpuCoreSensor.availableProcessors());
	}

	private static SqlClient sharedClient(Vertx vertx) {
		var args = pgArgs();
		var options = sharedOptions("sharedClient__", vertx, args.poolOptions());
		return PgBuilder.client().using(vertx).connectingTo(args.connectionOptions()).with(options).build();
	}

	@NotNull
	public static PgArgs pgArgs() {
		var connectionOptions = PgConnectOptions.fromEnv();
		var cachedConfiguration = getConfiguration();
		if (cachedConfiguration.hasPg()) {
			var pg = cachedConfiguration.getPg();
			if (pg.getPort() != 0) {
				connectionOptions.setPort(pg.getPort());
			}
			if (!pg.getHost().isEmpty()) {
				connectionOptions.setHost(pg.getHost());
			}
			if (!pg.getPassword().isEmpty()) {
				connectionOptions.setPassword(pg.getPassword());

			}
			if (!pg.getDatabase().isEmpty()) {
				connectionOptions.setDatabase(pg.getDatabase());
			}
			if (!pg.getUser().isEmpty()) {
				connectionOptions.setUser(pg.getUser());
			}
			if (!pg.getPassword().isEmpty()) {
				connectionOptions.setPassword(pg.getPassword());
			}
		}

		var poolOptions = new PoolOptions()
				.setMaxSize(Math.min(CpuCoreSensor.availableProcessors(), 8));
		return new PgArgs(connectionOptions, poolOptions);
	}

	public static void metrics() {
		if (prometheusInited.compareAndSet(false, true)) {
			Metrics.addRegistry(new JfrMeterRegistry());
			Metrics.addRegistry(prometheusRegistry.getMeterRegistry());
			prometheusRegistry.init();
		}
	}

	public static SqlClient sqlClient() {
		return sqlClients.get();
	}

	public static Pool transactionPool() {
		return transactionPools.get();
	}

	public static Future<Integer> withDslContext(Function<DSLContext, ? extends Query> handler) {
		return withExecutor(executor -> executor.execute(handler));
	}

	public static Future<RowSet<io.vertx.sqlclient.Row>> query(Function<DSLContext, ? extends Query> handler) {
		return withExecutor(executor -> executor.executeAny(handler));
	}

	public static <T> Future<T> withExecutor(Function<ReactiveClassicGenericQueryExecutor, Future<T>> handler) {
		var conn = Environment.sqlClient();
		var executor = new ReactiveClassicGenericQueryExecutor(Environment.jooqAkaDaoConfiguration(), conn);
		return handler.apply(executor);
	}
	
	public static <R> RoutineCaller.ForField<?, R> callRoutine(Field<R> called) {
		return new RoutineCaller.ForField<>(called);
	}

	public static <R extends Record> RoutineCaller.ForTable<?, R> callRoutine(Table<R> called) {
		return new RoutineCaller.ForTable<>(called);
	}
	
	public static <T> Future<T> withConnection(Function<SqlConnection, Future<T>> handler) {
		return Environment.transactionPool()
				.getConnection()
				.compose(conn -> handler.apply(conn)
						.onComplete(v -> conn.close()));
	}

	public static Handler<Throwable> onFailure() {
		return onFailure("");
	}

	public static Handler<Throwable> onFailure(String optionalMessage) {
		var here = new Throwable(optionalMessage);
		var span = GlobalTracer.get().activeSpan();
		return t -> {
			t.setStackTrace(concatAndFilterStackTrace(t, here));
			Tracing.error(t, span, true);
		};
	}

	public static StackTraceElement[] concatAndFilterStackTrace(Throwable... throwables) {
		var length = 0;
		for (var i = 0; i < throwables.length; i++) {
			length += throwables[i].getStackTrace().length;
		}
		var newStack = new ArrayList<StackTraceElement>(length);
		for (var throwable : throwables) {
			var stack = throwable.getStackTrace();
			for (var i = 0; i < stack.length; i++) {
				if (stack[i].getClassName().startsWith("co.paralleluniverse.fibers.") ||
						stack[i].getClassName().startsWith("co.paralleluniverse.strands.") ||
						stack[i].getClassName().startsWith("io.vertx.ext.sync.") ||
						stack[i].getClassName().startsWith("io.vertx.core.impl.future.") ||
						stack[i].getClassName().startsWith("io.vertx.core.Promise") ||
						stack[i].getClassName().startsWith("io.netty.") ||
						stack[i].getClassName().startsWith("io.vertx.core.impl.") ||
						stack[i].getClassName().startsWith("sun.nio.") ||
						stack[i].getClassName().startsWith("java.base/java.util.concurrent") ||
						stack[i].getClassName().startsWith("java.base/java.lang.Thread") ||
						stack[i].getClassName().startsWith("java.util.concurrent")) {
					continue;
				}
				newStack.add(stack[i]);
			}
		}
		return newStack.toArray(new StackTraceElement[0]);
	}

	public static Future<Void> sleep(Vertx vertx, long milliseconds) {
		if (vertx == null) {
			if (Vertx.currentContext() == null) {
				return Future.failedFuture(new IllegalArgumentException("not on context, can't sleep"));
			}
			vertx = Vertx.currentContext().owner();
		}
		var promise = Promise.<Long>promise();
		vertx.setTimer(milliseconds, promise::tryComplete);
		return promise.future().mapEmpty();
	}

	public static Future<Void> sleep(long milliseconds) {
		return sleep(null, milliseconds);
	}

	public static Configuration jooqAkaDaoConfiguration() {
		return jooqConfiguration.updateAndGet(existing -> {
			if (existing != null) {
				return existing;
			}
			var defaultConfiguration = new DefaultConfiguration();
			defaultConfiguration.setSQLDialect(SQLDialect.POSTGRES);
			return defaultConfiguration;
		});
	}

	public static RedissonClient redisson() {
		return redissonClients.get();
	}

	public static Future<MigrateResult> migrate(String url, String username, String password) {
		var context = Vertx.currentContext();
		if (context != null && !Thread.currentThread().isVirtual()) {
			var result = new AtomicReference<MigrateResult>();
			var owner = context.owner();
			// Java migrations await Vert.x operations, which cannot run on a worker thread.
			return owner.deployVerticle(new com.hiddenswitch.framework.virtual.concurrent.AbstractVirtualThreadVerticle() {
				@Override
				public void startVirtual() {
					result.set(await(migrate(url, username, password)));
				}
			}, new DeploymentOptions().setThreadingModel(ThreadingModel.VIRTUAL_THREAD))
					// Migration-created clients are cached for this Vertx instance. Keep their
					// owning context alive until Vertx shuts down with the application.
					.map(id -> result.get());
		}
		return executeBlocking((Context) null, () -> {
			var shortenedUrl = url;
			var jdbcPrefix = "jdbc:";
			if (shortenedUrl.startsWith(jdbcPrefix)) {
				shortenedUrl = shortenedUrl.substring(jdbcPrefix.length());
			}
			var uri = new URI(shortenedUrl);
			var databaseName = uri.getPath();
			if (databaseName.startsWith("/")) {
				databaseName = databaseName.substring(1);
			}

			if (!databaseName.equals("postgres")) {
				var noDbiUrl = url.replaceFirst(uri.getPath() + "$", "/postgres");
				try (var conn = DriverManager.getConnection(noDbiUrl, username, password)) {
					conn.setAutoCommit(true);
					// We cannot use JOOQ directly because of https://stackoverflow.com/a/66442831
					var dsl = DSL.using(conn, SQLDialect.POSTGRES);
					dsl.createDatabase(databaseName).execute();
				} catch (DataAccessException alreadyExists) {
					// Continue
				}
			}


			var flyway = Flyway.configure()
					// Historical Java migrations require autocommit. Keep each SQL migration transactional.
					.group(false)
					.mixed(true)
					.schemas("hiddenswitch")
					.locations("classpath:db/migration", "classpath:com/hiddenswitch/framework/migrations")
					// repair() below realigns every checksum it can, so validation would only ever fail on
					// java migration checksums, which flyway 9 repair does not realign - historical databases
					// recorded V7 with load-state-dependent values and would never start otherwise. repeatable
					// migrations still rerun on checksum changes, that is planning, not validation
					.validateOnMigrate(false)
					.dataSource(url, username, password)
					.load();
			flyway.repair();
			var result = flyway.migrate();
			var packaged = com.hiddenswitch.framework.impl.PackagedCardCatalogue.releasePayload();
			try (var conn = DriverManager.getConnection(url, username, password);
			     var install = conn.prepareStatement("select spellsource.install_packaged_catalogue(?::jsonb)")) {
				install.setString(1, packaged.encode());
				install.execute();
			}
			return result;
		});
	}

	public static Future<MigrateResult> migrate(ServerConfiguration serverConfiguration) {
		var pg = serverConfiguration.getPg();
		return migrate("jdbc:postgresql://" + pg.getHost() + ":" + pg.getPort() + "/" + pg.getDatabase(), pg.getUser(), pg.getPassword());
	}

	public static Future<Integer> migrate() {
		return Environment.migrate(getConfiguration()).map(v -> v.migrationsExecuted);
	}

	public static VertxOptions vertxOptions() {
		var configuration = getConfiguration();
		return new VertxOptions()
				.setEventLoopPoolSize(Math.max(CpuCoreSensor.availableProcessors() * 2, 8))
				.setInternalBlockingPoolSize(Math.max(CpuCoreSensor.availableProcessors() * 4, 16))
				.setWorkerPoolSize(Math.max(CpuCoreSensor.availableProcessors() * 2, 8))
				.setMetricsOptions(
						new MicrometerMetricsOptions()
								.setEnabled(true));
	}

	public static <T> Future<T> executeBlocking(Callable<T> blockingCallable) {
		return executeBlocking(Vertx.currentContext(), blockingCallable);
	}

	public static <T> Future<T> executeBlocking(Vertx vertx, Callable<T> blockingCallable) {
		return executeBlocking(vertx.getOrCreateContext(), blockingCallable);
	}

	public static <T> Future<T> timeout(Future<T> future, long milliseconds) {
		return timeout(future, milliseconds, null);
	}

	public static <T> Future<T> timeout(Future<T> future, long milliseconds, @Nullable Vertx vertx) {
		var here = new Throwable();
		var promise = Promise.<T>promise();
		Environment.sleep(vertx, milliseconds)
				.onComplete(v -> {
					if (!promise.future().isComplete()) {
						var t = new TimeoutException();
						t.setStackTrace(Environment.concatAndFilterStackTrace(t, here));
						promise.fail(t);
					}
				});

		future.onComplete(res -> {
			if (res.succeeded()) {
				promise.tryComplete(res.result());
			}
			if (res.failed()) {
				promise.tryFail(res.cause());
			}
		});

		return promise.future();
	}

	public static <T> Future<T> executeBlocking(Context context, Callable<T> blockingCallable) {
		var parentSpan = GlobalTracer.get().activeSpan();
		Callable<T> tracedCallable = () -> {
			try (var ignored = parentSpan != null ? GlobalTracer.get().activateSpan(parentSpan) : null) {
				return blockingCallable.call();
			}
		};
		if (context != null) {
			return context.executeBlocking(tracedCallable, false);
		} else {
			try {
				return Future.succeededFuture(tracedCallable.call());
			} catch (Throwable t) {
				return Future.failedFuture(t);
			}
		}
	}

	public static ServerConfiguration getConfiguration() {
		return cachedConfiguration.updateAndGet(existing -> {
			if (existing != null) {
				return existing;
			}

			var defaultConfiguration = defaultConfiguration();
			var filesConfiguration = fileConfigurations();
			// todo: pods have weird environment variables, must test this more
			// var environmentConfiguration = environmentConfiguration();
			var configuration = Streams.concat(
					Stream.of(defaultConfiguration),
					filesConfiguration,
					// Stream.of(environmentConfiguration),
					Stream.of(programmaticConfiguration)
			).reduce((s1, s2) -> s1.toBuilder().mergeFrom(s2).build());
			return configuration.orElseThrow();
		});
	}

	public static void setConfiguration(ServerConfiguration configuration) {
		cachedConfiguration.set(null);
		programmaticConfiguration = configuration;
		synchronized (Environment.class) {
			s3ArtStorageInitialized = false;
			s3ArtStorage = null;
		}
		Tracing.configureTelemetry(getConfiguration().getTelemetry().getOtlpEndpoint());
	}

	@NotNull
	public static ServerConfiguration environmentConfiguration() {
		return ModelConversions.fromStringMap(ServerConfiguration.getDefaultInstance(), CONFIGURATION_NAME_TOKEN.toLowerCase(), "_", System.getenv());
	}

	public static Stream<ServerConfiguration> fileConfigurations() {
		var currentWorkingDirectoryPath = FileSystems.getDefault().getPath("conf");
		Stream<Path> filesystemConfigurationIterable = null;
		try {
			filesystemConfigurationIterable = Files.walk(currentWorkingDirectoryPath, 1, FileVisitOption.FOLLOW_LINKS);
		} catch (IOException e) {
			LOGGER.error("No configuration directory found at {}/, using default configuration", currentWorkingDirectoryPath);
			filesystemConfigurationIterable = Stream.empty();
		}
		var pattern = Pattern.compile("^.*" + CONFIGURATION_NAME_TOKEN + ".*\\.ya?ml$");
		var filesConfiguration = filesystemConfigurationIterable
				.map(Path::toFile)
				.filter(f -> pattern.asPredicate().test(f.getName().toLowerCase(Locale.ROOT)))
				.map(f -> {
					try {
						return Serialization.yamlMapper().readValue(f, ServerConfiguration.class);
					} catch (IOException e) {
						throw new RuntimeException(e);
					}
				});
		return filesConfiguration;
	}

	public static ServerConfiguration defaultConfiguration() {
		return ServerConfiguration.newBuilder()
				.setPg(ServerConfiguration.PostgresConfiguration.newBuilder()
						.setHost("localhost")
						.setDatabase("spellsource")
						.setUser("postgres")
						.setPassword("password")
						.build())
				.setKeycloak(ServerConfiguration.KeycloakConfiguration.newBuilder()
						.setAuthUrl("http://localhost:9090/")
						.setPublicAuthUrl("http://localhost:9090/")
						.setAdminUsername("admin")
						.setAdminPassword("password")
						.setRealmId("hiddenswitch")
						.setClientSecret("secret")
						.setClientId("clientid")
						.build())
				.setRedis(ServerConfiguration.RedisConfiguration.newBuilder()
						.setUri("redis://localhost:6379")
						.build())
				.setGrpcConfiguration(ServerConfiguration.GrpcConfiguration.newBuilder()
						.setPort(8081)
						.setServerKeepAliveTimeMillis(400)
						.setServerKeepAliveTimeoutMillis(8000)
						.setServerPermitKeepAliveWithoutCalls(true)
						.build())
				.setMatchmaking(ServerConfiguration.MatchmakingConfiguration.newBuilder()
						.setEnqueueLockTimeoutMillis(200)
						.setScanFrequencyMillis(2000)
						.setMaxTicketsToProcess(100)
						.build())
				.setDecks(ServerConfiguration.DecksConfiguration.newBuilder()
						.setCachedDeckTimeToLiveMinutes(60)
						.build())
				.setApplication(ServerConfiguration.ApplicationConfiguration.newBuilder()
						.setUseBroadcaster(false)
						.build())
				.setMigration(ServerConfiguration.MigrationConfiguration.newBuilder()
						.setShouldMigrate(false)
						.build())
				.setMetrics(ServerConfiguration.MetricsConfiguration.newBuilder()
						.setPort(8080)
						.setLivenessRoute("/liveness")
						.setReadinessRoute("/readiness")
						.setMetricsRoute("/metrics")
						.build())
				.setRateLimiter(ServerConfiguration.RateLimiterConfiguration.newBuilder()
						.setEnabled(false)
						.build())
				.setJaeger(ServerConfiguration.JaegerConfiguration.newBuilder()
						.setEnabled(false)
						.build())
				.setVertx(ServerConfiguration.VertxConfiguration.newBuilder()
						.setUseInfinispanClusterManager(false)
						.setInfinspanPort(7800)
						.build())
				.setGraphql(ServerConfiguration.GraphQLConfiguration.newBuilder()
						.setPort(4000)
						.build())
				.setArtStorage(ServerConfiguration.ArtStorageConfiguration.newBuilder()
						.setRegion("us-east-1")
						.setBucket("")
						.build())
				.setComfy(ServerConfiguration.ComfyConfiguration.newBuilder()
						.setUrl("http://127.0.0.1:8188")
						.setServiceTokenFile("")
						.build())
				.setSteam(ServerConfiguration.SteamConfiguration.newBuilder()
						.setWebApiKey("")
						.build())
				.setTelemetry(ServerConfiguration.TelemetryConfiguration.newBuilder()
						.setServiceName("spellsource-server")
						.setOtlpEndpoint("")
						.build())
				.build();
	}

	/**
	 * Heuristically retrieves the primary networking interface for this device.
	 *
	 * @return A Java {@link NetworkInterface} object that can be used by {@link io.vertx.core.Vertx}.
	 */
	public static NetworkInterface mainInterface() {
		ArrayList<NetworkInterface> interfaces;
		try {
			interfaces = Collections.list(NetworkInterface.getNetworkInterfaces());
		} catch (SocketException e) {
			throw new RuntimeException(e);
		}
		return interfaces.stream().filter(ni -> {
			var isLoopback = false;
			var supportsMulticast = false;
			var isVirtualbox = false;
			var isSelfAssigned = false;
			var isHyperV = false;
			var isMacOSBridgeNet = false;
			var isTailscale = false;
			var isDocker = false;
			try {
				if (!ni.isUp()) {
					return false;
				}
				isSelfAssigned = ni.inetAddresses().anyMatch(i -> i.getHostAddress().startsWith("169"));
				isLoopback = ni.isLoopback();
				supportsMulticast = ni.supportsMulticast();
				isVirtualbox = ni.getDisplayName().contains("VirtualBox") || ni.getDisplayName().contains("Host-Only");
				isHyperV = ni.getDisplayName().contains("Hyper-V");
				isMacOSBridgeNet = ni.getDisplayName().startsWith("bridge");
				isTailscale = ni.getDisplayName().toLowerCase().contains("tailscale");
				isDocker = ni.getName().equals("docker0") || ni.getName().startsWith("br-") || ni.getName().startsWith("veth");
			} catch (IOException failure) {
				return false;
			}
			var hasIPv4 = ni.getInterfaceAddresses().stream().anyMatch(ia -> ia.getAddress() instanceof Inet4Address);
			return supportsMulticast && !isSelfAssigned && !isLoopback && !ni.isVirtual() && hasIPv4 && !isVirtualbox && !isHyperV && !isMacOSBridgeNet && !isTailscale && !isDocker;
		}).sorted(Comparator.comparing(NetworkInterface::getName)).findFirst().orElse(null);
	}

	/**
	 * Retrieves a local-network-accessible IPv4 address for this instance by heuristically picking the "primary" network interface on this device.
	 *
	 * @return A string in the form of "192.168.0.1"
	 */
	@NotNull
	public static String getHostIpAddress() {
		try {
			var hostAddress = mainInterface().getInterfaceAddresses().stream().filter(ia -> ia.getAddress() instanceof Inet4Address).findFirst().orElse(null);
			if (hostAddress == null) {
				return "127.0.0.1";
			}
			return hostAddress.getAddress().getHostAddress();
		} catch (Throwable ex) {
			throw new VertxException(ex);
		}
	}

	public static <T> Function<Throwable, Future<T>> onGrpcFailure() {
		return t -> {
			if (t instanceof StatusRuntimeException) {
				return Future.failedFuture(t);
			}

			return Future.failedFuture(Status.INTERNAL
					.augmentDescription(Throwables.getRootCause(t).getMessage() + "\n" + Throwables.getStackTraceAsString(Throwables.getRootCause(t)))
					.withCause(t)
					.asRuntimeException());
		};
	}

	public static <T extends UpdatableRecord<T>> Insert<T> upsert(final DSLContext dslContext, final UpdatableRecord<T> record) {
		return dslContext.insertInto(record.getTable())
				.set(record)
				.onDuplicateKeyUpdate()
				.set(record);
	}

	public static PrometheusBackendRegistry registry() {
		return prometheusRegistry;
	}

	public static PrometheusMeterRegistry prometheusMeterRegistry() {
		return (PrometheusMeterRegistry) prometheusRegistry.getMeterRegistry();
	}

	public static KeepAliveManager keepAliveManager(HttpConnection connection, Handler<Void> failHandler, boolean reply) {
		var configuration = Environment.getConfiguration().getGrpcConfiguration();
		var managerRef = new AtomicReference<KeepAliveManager>();
		var keepAliveManager = new KeepAliveManager(new KeepAliveManager.KeepAlivePinger() {

			@Override
			public void ping() {
				Future<Buffer> pingFuture;
				try {
					pingFuture = connection.ping(Buffer.buffer(new byte[]{0, 1, 2, 3, 4, 5, 6, 7}));
				} catch (UnsupportedOperationException e) {
					var manager = managerRef.get();
					if (manager != null) {
						manager.onDataReceived();
					}
					return;
				} catch (Throwable t) {
					failHandler.handle(null);
					return;
				}
				pingFuture
						.onSuccess(pong -> {
							var manager = managerRef.get();
							if (manager != null) {
								manager.onDataReceived();
							}
						})
						.onFailure(t -> {
							if (t instanceof UnsupportedOperationException) {
								var manager = managerRef.get();
								if (manager != null) {
									manager.onDataReceived();
								}
							} else {
								failHandler.handle(null);
							}
						});
			}

			@Override
			public void onPingTimeout() {
				failHandler.handle(null);
			}
		}, new KeepAliveManagerVertxScheduler(Vertx.currentContext()),
				TimeUnit.MILLISECONDS.toNanos(configuration.getServerKeepAliveTimeMillis()),
				TimeUnit.MILLISECONDS.toNanos(configuration.getServerKeepAliveTimeoutMillis()),
				configuration.getServerPermitKeepAliveWithoutCalls());
		managerRef.set(keepAliveManager);

		connection.pingHandler(ping -> keepAliveManager.onDataReceived());

		return keepAliveManager;
	}

	/**
	 * Retrieves the user ID of the user that owns the cards from GitHub. Represents a "system" user.
	 *
	 * @return
	 */
	public static String getSpellsourceUserId() {
		var realm = await(Accounts.realm());
		// todo: is this an exact match? could be bad
		return realm.users().search("Spellsource").stream().findFirst().get().getId();
	}

	/**
	 * Computes a checksum on the cards in git
	 *
	 * @return
	 */
	public static int cardsChecksum() {
		// the checksum must be a function of the cards alone, not of whatever happens to be loaded
		// when flyway resolves a migration - apply-time and validate-time calls see different states
		// otherwise, which permanently fails validation on persistent databases
		ClasspathCardCatalogue.INSTANCE.loadCardsFromPackage();
		var checksum = Hashing.crc32().newHasher();
		ClasspathCardCatalogue.INSTANCE.getRecords().values().stream()
				.sorted(Comparator.comparing(CardCatalogueRecord::getId))
				.map(CardCatalogueRecord::getDesc)
				.map(Json::encode)
				.forEach(str -> checksum.putString(str, Charset.defaultCharset()));
		return checksum.hash().asInt();
	}

	private static final ConcurrentHashMap<String, byte[]> ART_BY_HASH = new ConcurrentHashMap<>();
	private static final ConcurrentHashMap<String, String> ART_HASH_BY_NAME = new ConcurrentHashMap<>();
	private static final java.util.concurrent.atomic.AtomicLong ART_REVISION = new java.util.concurrent.atomic.AtomicLong();
	private static final AtomicBoolean ART_INDEX_INITIALIZED = new AtomicBoolean(false);
	private static boolean s3ArtStorageInitialized;
	private static S3ArtStorage s3ArtStorage;

	public static synchronized @Nullable S3ArtStorage resolveS3ArtStorage() {
		if (!s3ArtStorageInitialized) {
			var cfg = S3ArtStorage.Config.fromConfiguration(getConfiguration().getArtStorage());
			s3ArtStorage = cfg == null ? null : new S3ArtStorage(cfg);
			s3ArtStorageInitialized = true;
		}
		return s3ArtStorage;
	}

	public static synchronized void setS3ArtStorageForTesting(@Nullable S3ArtStorage storage) {
		s3ArtStorage = storage;
		s3ArtStorageInitialized = true;
	}

	public static void evictArtFromMemoryCacheForTesting(@NotNull String hash) {
		ART_BY_HASH.remove(hash.toLowerCase(Locale.ROOT));
		ART_REVISION.incrementAndGet();
	}

	public static void ensureArtIndexInitialized() {
		if (!ART_INDEX_INITIALIZED.compareAndSet(false, true)) {
			return;
		}
		var candidateRoots = List.of(
				Path.of("spellsource-web/public/static/card-images/art"),
				Path.of("../spellsource-web/public/static/card-images/art"),
				Path.of("art")
		);
		for (var root : candidateRoots) {
			if (!Files.isDirectory(root)) {
				continue;
			}
			try (var walk = Files.walk(root, FileVisitOption.FOLLOW_LINKS)) {
				walk.filter(Files::isRegularFile)
						.filter(p -> p.getFileName().toString().toLowerCase(Locale.ROOT).endsWith(".png"))
						.forEach(path -> {
							try {
								var bytes = Files.readAllBytes(path);
								var fileName = path.getFileName().toString();
								var spriteName = fileName.substring(0, fileName.length() - 4);
								var hash = Hashing.sha256().hashBytes(bytes).toString();
								ART_BY_HASH.put(hash, bytes);
								ART_HASH_BY_NAME.putIfAbsent(spriteName, hash);
							} catch (IOException e) {
								LOGGER.warn("Failed to index art file {}", path, e);
							}
						});
			} catch (IOException e) {
				LOGGER.warn("Failed to walk art directory {}", root, e);
			}
		}
	}

	public static String registerArt(String name, byte[] pngBytes) {
		ensureArtIndexInitialized();
		var hash = Hashing.sha256().hashBytes(pngBytes).toString();
		indexRegisteredArt(name, pngBytes, hash);
		var s3 = resolveS3ArtStorage();
		if (s3 != null) {
			Thread.ofVirtual().name("s3-art-upload-" + hash).start(() -> {
				try {
					persistArtToS3WithRetry(s3, hash, pngBytes);
				} catch (IOException e) {
					LOGGER.warn("Failed to persist art sha256/{}.png", hash, e);
				} catch (InterruptedException e) {
					Thread.currentThread().interrupt();
				}
			});
		}
		return hash;
	}

	public static Future<String> registerArtDurable(@Nullable String name, byte @NotNull [] pngBytes) {
		ensureArtIndexInitialized();
		var hash = Hashing.sha256().hashBytes(pngBytes).toString();
		var s3 = resolveS3ArtStorage();
		if (s3 == null) {
			indexRegisteredArt(name, pngBytes, hash);
			return Future.succeededFuture(hash);
		}
		return executeBlocking(() -> {
			persistArtToS3WithRetry(s3, hash, pngBytes);
			indexRegisteredArt(name, pngBytes, hash);
			return hash;
		});
	}

	private static void indexRegisteredArt(@Nullable String name, byte[] pngBytes, String hash) {
		ART_BY_HASH.put(hash, pngBytes);
		if (name != null && !name.isEmpty()) {
			ART_HASH_BY_NAME.put(name, hash);
		}
		ART_REVISION.incrementAndGet();
	}

	private static void persistArtToS3WithRetry(S3ArtStorage s3, String hash, byte[] pngBytes)
			throws IOException, InterruptedException {
		for (int attempt = 1; ; attempt++) {
			try {
				s3.putArt(hash, pngBytes);
				return;
			} catch (IOException e) {
				if (attempt == 3) throw e;
				Thread.sleep(100L * attempt);
			}
		}
	}

	public static long getArtRevision() {
		return ART_REVISION.get();
	}

	public static @Nullable String getArtHashByName(@Nullable String name) {
		if (name == null || name.isEmpty()) {
			return null;
		}
		ensureArtIndexInitialized();
		return ART_HASH_BY_NAME.get(name);
	}

	public static @Nullable byte[] getArtBytesByHash(@Nullable String hash) {
		if (hash == null || hash.isEmpty()) {
			return null;
		}
		ensureArtIndexInitialized();
		var normalized = hash.toLowerCase(Locale.ROOT);
		var inMemory = ART_BY_HASH.get(normalized);
		if (inMemory != null) {
			return inMemory;
		}
		if (!S3ArtStorage.isValidSha256(normalized)) {
			return null;
		}
		var s3 = resolveS3ArtStorage();
		if (s3 == null) {
			return null;
		}
		var fetched = s3.getArt(normalized);
		if (fetched == null) {
			return null;
		}
		var actualHash = Hashing.sha256().hashBytes(fetched).toString();
		if (!actualHash.equals(normalized)) {
			LOGGER.error("S3 read-through content-hash mismatch for expected {} vs actual {}", normalized, actualHash);
			return null;
		}
		ART_BY_HASH.putIfAbsent(normalized, fetched);
		ART_REVISION.incrementAndGet();
		return fetched;
	}

	public static void registerArtRoutes(Router router) {
		router.get("/art/:file").handler(ctx -> {
			var file = ctx.pathParam("file");
			if (file == null || !file.toLowerCase(Locale.ROOT).endsWith(".png")) {
				ctx.response().setStatusCode(404).end();
				return;
			}
			var hash = file.substring(0, file.length() - 4).toLowerCase(Locale.ROOT);
			var etag = "\"" + hash + "\"";
			var ifNoneMatch = ctx.request().getHeader("If-None-Match");

			ensureArtIndexInitialized();
			var inMemory = ART_BY_HASH.get(hash);
			if (inMemory != null) {
				writeArtHttpResponse(ctx, hash, etag, ifNoneMatch, inMemory);
				return;
			}

			executeBlocking(ctx.vertx(), () -> getArtBytesByHash(hash))
					.onSuccess(bytes -> {
						if (bytes == null) {
							ctx.response().setStatusCode(404).end();
							return;
						}
						writeArtHttpResponse(ctx, hash, etag, ifNoneMatch, bytes);
					})
					.onFailure(err -> {
						LOGGER.warn("Error serving /art/{}.png", hash, err);
						ctx.response().setStatusCode(500).end();
					});
		});
	}

	private static void writeArtHttpResponse(
			io.vertx.ext.web.RoutingContext ctx,
			String hash,
			String etag,
			@Nullable String ifNoneMatch,
			byte[] bytes
	) {
		ctx.response()
				.putHeader("Cache-Control", "public, max-age=31536000, immutable")
				.putHeader("ETag", etag)
				.putHeader("Content-Type", "image/png");
		if (ifNoneMatch != null && (ifNoneMatch.equals(etag) || ifNoneMatch.equals(hash) || ifNoneMatch.equals("W/" + etag))) {
			ctx.response().setStatusCode(304).end();
			return;
		}
		ctx.response().setStatusCode(200).end(Buffer.buffer(bytes));
	}

	public record PgArgs(PgConnectOptions connectionOptions, PoolOptions poolOptions) {
	}

}
