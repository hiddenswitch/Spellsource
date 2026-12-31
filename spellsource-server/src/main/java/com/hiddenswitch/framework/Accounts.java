package com.hiddenswitch.framework;

import com.google.common.base.Throwables;
import com.google.common.collect.ImmutableMap;
import com.google.common.collect.Lists;
import com.google.protobuf.BoolValue;
import com.google.protobuf.Empty;
import com.hiddenswitch.framework.impl.BindAll;
import com.hiddenswitch.framework.impl.VertxClientHttpEngine;
import com.hiddenswitch.framework.impl.WeakVertxMap;
import com.hiddenswitch.framework.migrations.V9_1__Change_Keycloak_registration;
import com.hiddenswitch.framework.rpc.Hiddenswitch.*;
import com.hiddenswitch.framework.rpc.Hiddenswitch.ClientConfiguration.AccountsConfiguration;
import com.hiddenswitch.framework.rpc.Hiddenswitch.UserEntity.Builder;
import com.hiddenswitch.framework.rpc.VertxAccountsGrpcServer.AccountsApi;
import com.hiddenswitch.framework.rpc.VertxUnauthenticatedGrpcServer.UnauthenticatedApi;
import com.hiddenswitch.framework.schema.keycloak.tables.daos.UserEntityDao;
import com.hiddenswitch.framework.schema.keycloak.tables.pojos.UserEntity;
import com.hiddenswitch.framework.schema.spellsource.tables.mappers.RowMappers;
import com.hiddenswitch.framework.virtual.VirtualThreadRoutingContextHandler;
import io.grpc.Status;
import io.vertx.core.Future;
import io.vertx.core.Vertx;
import io.vertx.core.json.JsonObject;
import io.vertx.ext.auth.JWTOptions;
import io.vertx.ext.auth.authentication.TokenCredentials;
import io.vertx.ext.auth.jwt.JWTAuth;
import io.vertx.ext.auth.jwt.JWTAuthOptions;
import io.vertx.ext.web.client.WebClient;
import io.vertx.ext.web.codec.BodyCodec;
import io.vertx.grpc.server.GrpcServerRequest;
import jakarta.ws.rs.NotFoundException;
import org.apache.commons.validator.routines.EmailValidator;
import org.jetbrains.annotations.NotNull;
import org.keycloak.TokenVerifier;
import org.keycloak.admin.client.JacksonProvider;
import org.keycloak.admin.client.Keycloak;
import org.keycloak.admin.client.KeycloakBuilder;
import org.keycloak.admin.client.resource.RealmResource;
import org.keycloak.admin.client.resource.UserResource;
import org.keycloak.admin.client.spi.ResteasyClientClassicProvider;
import org.keycloak.common.VerificationException;
import org.keycloak.common.enums.SslRequired;
import org.keycloak.credential.hash.Pbkdf2Sha512PasswordHashProviderFactory;
import org.keycloak.models.utils.ModelToRepresentation;
import org.keycloak.representations.AccessToken;
import org.keycloak.representations.idm.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.net.URI;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Collectors;

import static com.hiddenswitch.framework.Environment.query;
import static com.hiddenswitch.framework.Environment.withDslContext;
import static com.hiddenswitch.framework.schema.keycloak.Tables.USER_ENTITY;
import static com.hiddenswitch.framework.schema.spellsource.Tables.GUESTS;
import static io.vertx.await.Async.await;
import static java.util.stream.Collectors.toMap;

/**
 * Implements the account services from {@link AccountsApi} against Keycloak, the open source Java identity management application.
 * <p>
 * In the server, a {@link Keycloak} instance is used to create and manage user accounts.
 * <p>
 * The client creates an account with {@link com.hiddenswitch.framework.rpc.VertxUnauthenticatedGrpcClient}. The access token returned by the reply, {@link LoginOrCreateReply#getAccessTokenResponse()}'s {@link AccessTokenResponse#getToken()}
 * <p>
 * Keycloak manages the migration of the {@link com.hiddenswitch.framework.schema.keycloak.Keycloak} SQL schema. The {@link com.hiddenswitch.framework.schema.keycloak.tables.UserEntity} table's {@link com.hiddenswitch.framework.schema.keycloak.tables.UserEntity#ID} field is the user ID used throughout the application.
 */
public class Accounts {
	public static final String SHOW_PREMADE_DECKS = "showPremadeDecks";
	public static final String WITH_PREMADE_DECKS = "With Premade Decks";
	public static final String DEFAULTS = "Defaults";
	public static final String GUEST_PREFIX = "Guest_";
	protected static final String KEYCLOAK_LOGIN_PATH = "/realms/hiddenswitch/protocol/openid-connect/token";
	private static final Logger LOGGER = LoggerFactory.getLogger(Accounts.class);
	private static final WeakVertxMap<Keycloak> keycloakReference = new WeakVertxMap<>(Accounts::keycloakConstructor);
	private static final java.util.concurrent.ConcurrentHashMap<String, JWTAuthOptions> JWT_AUTH_OPTIONS_CACHE = new java.util.concurrent.ConcurrentHashMap<>();
	private static final Set<String> VERIFIED_REALMS = java.util.concurrent.ConcurrentHashMap.newKeySet();

	static <T> Future<T> executeKeycloak(java.util.concurrent.Callable<T> callable) {
		var ctx = Vertx.currentContext();
		if (ctx == null) {
			return Environment.executeBlocking(callable);
		}
		// Keycloak holds its token-manager monitor across a refresh HTTP call. A
		// second caller waiting on that monitor must not occupy the Vert.x context
		// that will deliver the refresh response or serve unrelated game requests.
		var completed = new CompletableFuture<T>();
		Thread.startVirtualThread(() -> {
			try {
				completed.complete(callable.call());
			} catch (Throwable e) {
				completed.completeExceptionally(e);
			}
		});
		return Future.fromCompletionStage(completed, ctx);
	}

	/**
	 * Gets the user associated with the GRPC context currently being executed.
	 * <p>
	 * This must be called first in the GRPC method implementation body:
	 * <pre>
	 *   {@code
	 *    Future<Empty> grpcMethodOverride(Empty request) {
	 *      var userRequest = Accounts.user();
	 *      userRequest
	 *        .compose(user -> ...)
	 *        .onComplete(request);
	 *    }
	 *   }
	 * </pre>
	 * <p>
	 * Since vertx code is typically async, the GRPC context's data is only valid in the first scope of the GRPC server implementation.
	 *
	 * @return A {@link UserEntity} SQL model of a user record
	 * @see #userId() when the user ID will suffice
	 */
	public static Future<UserEntity> user(String userId) {
		var dao = new UserEntityDao(Environment.jooqAkaDaoConfiguration(), Environment.sqlClient());
		return dao.findOneById(userId);
	}


	/**
	 * Retrieves the user ID in a GRPC context.
	 * <p>
	 * This must be called first in the GRPC method implementation body:
	 * <pre>
	 *   {@code
	 *    Future<Empty> grpcMethodOverride(Empty request) {
	 *      var userRequest = Accounts.user();
	 *      userRequest
	 *        .compose(user -> ...)
	 *        .onComplete(request);
	 *    }
	 *   }
	 * </pre>
	 * <p>
	 * Since vertx code is typically async, the GRPC context's data is only valid in the first scope of the GRPC server implementation.
	 *
	 * @return a user ID, or {@code null} if no token was retrieved
	 */
	public static String userId() {
		var user = VirtualThreadRoutingContextHandler.user();
		if (user == null) {
			return null;
		}

		return user.subject();
	}

	/**
	 * Creates a {@link UnauthenticatedApi} implementation that handles account creation and logins over GRPC.
	 * <p>
	 * Eventually, the client will be ported to use native OAuth2 account creation provided by Keycloak.
	 *
	 * @return a {@link BindAll} to apply to a {@link io.vertx.grpc.server.GrpcServer}
	 */
	public static BindAll<UnauthenticatedApi> unauthenticatedService() {
		var context = Vertx.currentContext();
		Objects.requireNonNull(context, "context");

		var webClient = WebClient.create(context.owner());

		return new UnauthenticatedApi() {
			private final JWTAuth auth = JWTAuth.create(Vertx.currentContext().owner(), Accounts.jwtAuthOptions());

			private LoginOrCreateReply handleAccessTokenUserEntityTuple(Object[] tuple) {
				var accessTokenResponse = (org.keycloak.representations.AccessTokenResponse) tuple[0];
				var userEntity = (UserEntity) tuple[1];
				return LoginOrCreateReply.newBuilder()
						.setUserEntity(toProto(userEntity))
						.setAccessTokenResponse(AccessTokenResponse.newBuilder().setToken(accessTokenResponse.getToken()).build()).build();
			}

			@Override
			public Future<LoginOrCreateReply> createAccount(CreateAccountRequest request) {
				Future<UserEntity> createUserEntity;
				var email = request.getEmail();
				var password = request.getPassword();
				if (request.getGuest()) {
					var uuid1 = UUID.randomUUID().toString();
					password = UUID.randomUUID().toString();
					email = uuid1 + "@spellsource.com";
					var finalEmail = email;
					var finalPassword = password;
					// todo: make this a longer transaction
					createUserEntity = query(dsl -> dsl.insertInto(GUESTS).defaultValues().returning())
							.map(rowSet -> Lists.newArrayList(rowSet.iterator()).stream().map(RowMappers.getGuestsMapper()).collect(Collectors.toList()))
							.compose(guestRow -> {
								var guestId = guestRow.get(0).getId();
								return createUser(finalEmail, GUEST_PREFIX + guestId, finalPassword, new UserAttributes(true))
										.compose(userEntity ->
												withDslContext(dsl ->
														dsl.update(GUESTS)
																.set(GUESTS.USER_ID, userEntity.getId())
																.where(GUESTS.ID.eq(guestId)))
														.map(userEntity));
							});
				} else {
					if (!EmailValidator.getInstance().isValid(email)) {
						return Future.failedFuture(Status.INVALID_ARGUMENT.withDescription("The e-mail address isn't valid.").asRuntimeException());
					}
					if (request.getUsername().length() <= 4) {
						return Future.failedFuture(Status.INVALID_ARGUMENT.withDescription("The username must be at least 4 characters.").asRuntimeException());
					}
					if (password.length() <= 4) {
						return Future.failedFuture(Status.INVALID_ARGUMENT.withDescription("The password must be at least 4 characters.").asRuntimeException());
					}

					final var finalEmail = email;
					final var finalPassword = password;
					var realmId = Environment.getConfiguration().getKeycloak().getRealmId();
					createUserEntity = new UserEntityDao(Environment.jooqAkaDaoConfiguration(), Environment.sqlClient())
							.queryExecutor()
							.findOneRow(dsl -> dsl.selectOne()
									.from(USER_ENTITY)
									.where(USER_ENTITY.REALM_ID.eq(realmId).and(USER_ENTITY.USERNAME.eq(request.getUsername().toLowerCase(Locale.ROOT)))))
							.compose(existingUser -> {
								if (existingUser != null) {
									return Future.failedFuture(Status.INVALID_ARGUMENT.withDescription("This username already exists.").asRuntimeException());
								}

								return createUser(finalEmail, request.getUsername(), finalPassword, new UserAttributes(request.getDecks()))
										.recover(t -> Future.failedFuture(Status.INVALID_ARGUMENT.withDescription("The username, e-mail or password are invalid. Please check them and try again.").asRuntimeException()));
							});
				}


				final var finalEmail = email;
				final var finalPassword = password;
				return createUserEntity.compose(userEntity -> {
							// Login here
							var client = new Client(context.owner(), webClient);
							return client.login(finalEmail, finalPassword).map(accessTokenResponse -> new Object[]{accessTokenResponse, userEntity});
						})
						.map(this::handleAccessTokenUserEntityTuple)
						.recover(Environment.onGrpcFailure());
			}

			@Override
			public Future<LoginOrCreateReply> login(LoginRequest request) {
				var client = new Client(context.owner(), webClient);
				return client.login(request.getUsernameOrEmail(), request.getPassword())
						.onComplete(v -> client.closeFut())
						.compose(accessTokenResponse -> {
							var token = TokenVerifier.create(accessTokenResponse.getToken(), AccessToken.class);
							try {
								var userId = token.getToken().getSubject();
								var userEntityRes = (new UserEntityDao(Environment.jooqAkaDaoConfiguration(), Environment.sqlClient()))
										.findOneById(userId);
								return userEntityRes.map(userEntity -> new Object[]{accessTokenResponse, userEntity});
							} catch (VerificationException e) {
								return Future.failedFuture(e);
							}
						})
						.map(this::handleAccessTokenUserEntityTuple)
						.recover(t -> Future.failedFuture(Status.INVALID_ARGUMENT.withDescription("The username, email or password are invalid.").asRuntimeException()));
			}

			@Override
			public Future<BoolValue> verifyToken(AccessTokenResponse request) {
				return auth.authenticate(new TokenCredentials()
								.setToken(request.getToken()))
						.map(user -> BoolValue.of(user != null))
						.recover(t -> Future.succeededFuture(BoolValue.of(false)));
			}

			@Override
			public Future<ClientConfiguration> getConfiguration(Empty request) {
				var config = Environment.getConfiguration();
				var realmUrl = publicRealmUrl();
				return Future.succeededFuture(ClientConfiguration.newBuilder()
						.setAccounts(AccountsConfiguration.newBuilder()
								.setKeycloakResetPasswordUrl(realmUrl.resolve("login-actions/reset-credentials").toString())
								.setKeycloakAccountManagementUrl(realmUrl.resolve("account/").toString())
								.build())
						.setGraphQl(ClientConfiguration.GraphQlConfiguration
								.newBuilder()
								.setGraphQlUrl(config.getGraphql().getUrl()))
						.build());
			}
		}::bindAll;
	}

	/**
	 * Creates a {@link AccountsApi} instance that handles account services for users that have logged in.
	 *
	 * @return a service for {@link io.vertx.grpc.server.GrpcServer}
	 */
	public static BindAll<AccountsApi> authenticatedService() {
		// Does not require vertx blocking service because it makes no blocking calls
		return new AccountsApi() {

			@Override
			public Future<LoginOrCreateReply> changePassword(GrpcServerRequest<ChangePasswordRequest, LoginOrCreateReply> grpcServerRequest, ChangePasswordRequest request) {
				var userId = grpcServerRequest.routingContext().user().subject();
				// for now we don't invalidate and refresh the old token
				var token = Accounts.token(grpcServerRequest.routingContext());
				if (token == null) {
					return Future.failedFuture("must log in with old password first");
				}
				return realm()
						.compose(realm -> executeKeycloak(() -> {
							realm.users().get(userId).resetPassword(getPasswordCredential(request.getNewPassword()));
							return null;
						}))
						.compose(v -> (new UserEntityDao(Environment.jooqAkaDaoConfiguration(), Environment.sqlClient()).findOneById(userId)))
						.map(userEntity -> LoginOrCreateReply.newBuilder()
								.setUserEntity(toProto(userEntity))
								.setAccessTokenResponse(AccessTokenResponse.newBuilder()
										.setToken(token)
										.build()).build())
						.recover(Environment.onGrpcFailure());
			}

			@Override
			public Future<GetAccountsReply> getAccount(GrpcServerRequest<Empty, GetAccountsReply> grpcServerRequest, Empty request) {
				var userId = grpcServerRequest.routingContext().user().subject();
				return user(userId)
						.compose(thisUser -> {
							if (thisUser == null) {
								return Future.failedFuture("must log in");
							}

							return Future.succeededFuture(GetAccountsReply.newBuilder().addUserEntities(
									com.hiddenswitch.framework.rpc.Hiddenswitch.UserEntity.newBuilder()
											.setUsername(thisUser.getUsername())
											.setEmail(thisUser.getEmail())
											.setId(thisUser.getId())
											.build()
							).build());
						})
						.recover(Environment.onGrpcFailure());
			}

			@Override
			public Future<GetAccountsReply> getAccounts(GrpcServerRequest<GetAccountsRequest, GetAccountsReply> grpcServerRequest, GetAccountsRequest request) {
				var userId = grpcServerRequest.routingContext().user().subject();
				return user(userId)
						.compose(thisUser -> {
							if (thisUser == null) {
								return Future.failedFuture("must log in");
							}

							if (request.getIdsCount() > 100) {
								return Future.failedFuture("Too many account IDs requested (max 100)");
							}

							// TODO: Join with friends
							return (new UserEntityDao(Environment.jooqAkaDaoConfiguration(), Environment.sqlClient()))
									.findManyByIds(request.getIdsList())
									.map(users ->
											GetAccountsReply.newBuilder()
													.addAllUserEntities(users.stream().map(ue -> {
														var build = com.hiddenswitch.framework.rpc.Hiddenswitch.UserEntity.newBuilder()
																.setUsername(ue.getUsername())
																.setId(ue.getId());

														if (ue.getId().equals(thisUser.getId())) {
															build.setEmail(ue.getEmail());
														}
														return build.build();
													}).collect(Collectors.toList())).build());
						})
						.recover(Environment.onGrpcFailure());
			}
		}::bindAll;
	}

	private static Builder toProto(UserEntity userEntity) {
		return com.hiddenswitch.framework.rpc.Hiddenswitch.UserEntity.newBuilder()
				.setEmail(userEntity.getEmail())
				.setUsername(userEntity.getUsername())
				.setId(userEntity.getId());
	}

	private static String token(io.vertx.ext.web.RoutingContext rc) {
		if (rc == null) {
			rc = VirtualThreadRoutingContextHandler.current();
		}
		if (rc == null) {
			return null;
		}
		var user = rc.user();
		if (user != null && user.get("access_token") != null) {
			return user.get("access_token");
		}
		var authHeader = rc.request() != null ? rc.request().getHeader("Authorization") : null;
		if (authHeader != null && authHeader.regionMatches(true, 0, "Bearer ", 0, 7)) {
			return authHeader.substring(7).trim();
		}
		return null;
	}

	public static Future<RealmResource> realm() {
		return createRealmIfAbsent();
	}

	public static Future<UserEntity> createUser(String email, String username, String password) {
		return createUser(email, username, password, new UserAttributes(true));
	}

	public static Future<UserEntity> createUser(String email, String username, String password, UserAttributes userAttributes) {
		return realm()
				.compose(realm -> {
					var user = new UserRepresentation();
					user.setEmail(email);
					user.setUsername(username);
					user.setEnabled(true);
					var credential = new CredentialRepresentation();
					credential.setType(CredentialRepresentation.PASSWORD);
					credential.setValue(password);
					credential.setTemporary(false);
					// todo: do we need to populate this with a username and email attribute? "username", List.of(username), "email", List.of("email")
					user.setAttributes(Map.of(SHOW_PREMADE_DECKS, List.of(userAttributes.showPremadeDecks() ? WITH_PREMADE_DECKS : DEFAULTS)));
					user.setCredentials(Collections.singletonList(credential));

					// TODO: Not sure yet how to get the ID of the user you just created
					return executeKeycloak(() -> {
						try (var response = realm.users().create(user)) {
							if (response.getStatus() >= 400) {
								throw new RuntimeException("Keycloak user create status " + response.getStatus());
							}
							var parts = response.getLocation().getPath().split("/");
							var id = parts[parts.length - 1];
							user.setId(id);
							return user;
						}
					});
				})
				.compose(userRepresentation -> {
					var users = new UserEntityDao(Environment.jooqAkaDaoConfiguration(), Environment.sqlClient());
					return users.findOneById(userRepresentation.getId());
				})
				.compose(userEntity -> {
					if (userEntity == null) {
						return Future.failedFuture(new ArrayIndexOutOfBoundsException("invalid user creation result"));
					}
					return Future.succeededFuture(userEntity);
				});
	}

	@NotNull
	private static CredentialRepresentation getPasswordCredential(String password) {
		var credential = new CredentialRepresentation();
		credential.setType(CredentialRepresentation.PASSWORD);
		credential.setValue(password);
		credential.setTemporary(false);
		return credential;
	}

	private static Keycloak keycloakConstructor(Vertx vertx) {
		var client = ResteasyClientClassicProvider.createClientBuilder()
				.register(JacksonProvider.class, 100);
		if (vertx != null) {
			var engine = new VertxClientHttpEngine(vertx);
			client.httpEngine(engine);
		} else {
			var engine = new VertxClientHttpEngine();
			client.httpEngine(engine);
		}
		var config = Environment.getConfiguration();

		return KeycloakBuilder.builder()
				.serverUrl(config.getKeycloak().getAuthUrl())
				.realm("master")
				.username(config.getKeycloak().getAdminUsername())
				.password(config.getKeycloak().getAdminPassword())
				.clientId("admin-cli")
				.grantType("password")
				.resteasyClient(client.build())
				.build();
	}

	public static Future<UserResource> disableUser(String userId) {
		return Accounts.realm()
				.compose(realm -> executeKeycloak(() -> {
					var userResource = realm.users().get(userId);
					userResource.disableCredentialType(Collections.singletonList(CredentialRepresentation.PASSWORD));
					var userRepresentation = userResource.toRepresentation();
					userRepresentation.setEnabled(false);
					userResource.update(userRepresentation);
					return userResource;
				}))
				.onFailure(Environment.onFailure());
	}

	public static Future<RealmResource> createRealmIfAbsent() {
		var configuration = Environment.getConfiguration();
		var realmId = configuration.getKeycloak().getRealmId();
		var cacheKey = configuration.getKeycloak().getAuthUrl() + "/" + realmId;
		var keycloak = keycloakReference.get();
		if (VERIFIED_REALMS.contains(cacheKey)) {
			return Future.succeededFuture(keycloak.realm(realmId));
		}
		return executeKeycloak(() -> {
					if (VERIFIED_REALMS.contains(cacheKey)) {
						return keycloak.realm(realmId);
					}

					try {
						var realm = keycloak.realm(realmId);
						var exists = realm.toRepresentation();
						if (exists.isEnabled()) {
							VERIFIED_REALMS.add(cacheKey);
							return realm;
						}
					} catch (Throwable t) {
						var root = Throwables.getRootCause(t);
						if (!(root instanceof NotFoundException)) {
							throw t;
						}
						LOGGER.trace("because an existing realm was not found, created realm {}", realmId);
					}

					// Create a default
					var realmRepresentation = new RealmRepresentation();
					realmRepresentation.setRealm(realmId);
					realmRepresentation.setDisplayName(configuration.getKeycloak().getRealmDisplayName());
					realmRepresentation.setSslRequired(SslRequired.EXTERNAL.toString());
					realmRepresentation.setEnabled(true);
					realmRepresentation.setPasswordPolicy("hashIterations(1)");
					// use scrypt provider
					LOGGER.trace("""
							realm password policy was NOT set to hashAlgorithm(scrypt), not compatible with ancient passwords.
							set realmRepresentation.setPasswordPolicy("hashAlgorithm(scrypt)") to make compatible""");

					realmRepresentation.setRegistrationAllowed(true);
					realmRepresentation.setResetPasswordAllowed(true);
					realmRepresentation.setResetCredentialsFlow("reset credentials");
					realmRepresentation.setRegistrationFlow("registration");
					realmRepresentation.setRememberMe(true);
					realmRepresentation.setEditUsernameAllowed(true);
					realmRepresentation.setVerifyEmail(false);
					realmRepresentation.setLoginWithEmailAllowed(true);
					realmRepresentation.setLoginTheme("spellsource-keycloak-theme");

					keycloak.realms().create(realmRepresentation);

					var realm = keycloak.realms().realm(realmId);
					realm.users().userProfile().update(V9_1__Change_Keycloak_registration.getUserProfileConfig());
					var flows = realm.flows().getFlows()
							.stream().collect(toMap(AuthenticationFlowRepresentation::getAlias, AuthenticationFlowRepresentation::getId));
					var client = new ClientRepresentation();
					client.setClientId(configuration.getKeycloak().getClientId());
					client.setDirectAccessGrantsEnabled(true);

					// Should now be confidential
					client.setClientAuthenticatorType("client-secret");
					client.setServiceAccountsEnabled(false);
					client.setStandardFlowEnabled(true);
					client.setSecret(configuration.getKeycloak().getClientSecret());
					client.setRedirectUris(List.of("/oauth2callback", "http://localhost:3000/*"));
					client.setRootUrl("http://localhost:3000");
					client.setBaseUrl("/home");
					client.setAuthenticationFlowBindingOverrides(ImmutableMap.of(
							"direct_grant", flows.get("direct grant"),
							"browser", flows.get("browser")
					));

					client.setWebOrigins(Collections.singletonList("+"));
					realm.clients().create(client);
					VERIFIED_REALMS.add(cacheKey);
					return realm;
				})
				.onFailure(Environment.onFailure());
	}

	public static URI publicRealmUrl() {
		var keycloak = Environment.getConfiguration().getKeycloak();
		return URI.create(keycloak.getPublicAuthUrl() + "/realms/" + keycloak.getRealmId() + "/").normalize();
	}

	public static String keycloakAuthUrl() {
		return Environment.getConfiguration().getKeycloak().getAuthUrl();
	}

	public static JWTAuthOptions jwtAuthOptions() {
		var issuer = keycloakAuthUrl();
		var cached = JWT_AUTH_OPTIONS_CACHE.get(issuer);
		if (cached != null) {
			return cached;
		}
		var vertx = Vertx.currentContext().owner();
		var webClient = WebClient.create(vertx);

		var fetched = await(jwtAuthOptions(webClient));
		JWT_AUTH_OPTIONS_CACHE.putIfAbsent(issuer, fetched);
		return fetched;
	}

	public static Future<JWTAuthOptions> jwtAuthOptions(WebClient webClient) {
		var issuer = keycloakAuthUrl();
		var cached = JWT_AUTH_OPTIONS_CACHE.get(issuer);
		if (cached != null) {
			return Future.succeededFuture(cached);
		}
		var issuerUri = URI.create(issuer);
		var jwksUri = URI.create(String.format("%s://%s:%d%s",
				issuerUri.getScheme(), issuerUri.getHost(), issuerUri.getPort(), issuerUri.getPath() + "realms/hiddenswitch/protocol/openid-connect/certs"));
		return webClient.get(jwksUri.getPort(), jwksUri.getHost(), jwksUri.getPath())
				.as(BodyCodec.jsonObject())
				.send()
				.compose(response -> {
					var jwksResponse = response.body();
					var keys = jwksResponse.getJsonArray("keys");

					// Configure JWT validation options
					var jwtOptions = new JWTOptions();
//		jwtOptions.setIssuer(issuer);

					// extract JWKS from keys array
					var jwks = ((List<Object>) keys.getList()).stream()
							.map(o -> new JsonObject((Map<String, Object>) o))
							.collect(Collectors.toList());
					// configure JWTAuth
					var jwtAuthOptions = new JWTAuthOptions();
					jwtAuthOptions.setJwks(jwks);
					jwtAuthOptions.setJWTOptions(jwtOptions);
					// setPermissionsClaimKey removed in Vert.x 5
					JWT_AUTH_OPTIONS_CACHE.putIfAbsent(issuer, jwtAuthOptions);
					return Future.succeededFuture(jwtAuthOptions);
				});
	}

	public record UserAttributes(boolean showPremadeDecks) {
	}
}
