package com.hiddenswitch.framework.impl;

import com.hiddenswitch.framework.Accounts;
import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.Games;
import com.hiddenswitch.framework.graphql.*;
import com.hiddenswitch.spellsource.rpc.Spellsource;
import com.hiddenswitch.framework.schema.keycloak.tables.daos.UserEntityDao;
import graphql.kickstart.tools.GraphQLMutationResolver;
import io.vertx.core.Future;
import io.vertx.core.Vertx;
import io.vertx.ext.web.client.WebClient;
import net.demilich.metastone.game.decks.DeckCreateRequest;
import org.keycloak.TokenVerifier;
import org.keycloak.representations.AccessToken;

import java.util.List;
import java.util.stream.Collectors;

import static com.hiddenswitch.framework.Environment.withDslContext;
import static com.hiddenswitch.framework.Environment.withExecutor;
import static com.hiddenswitch.framework.schema.spellsource.Tables.MATCHMAKING_TICKETS;

public class GraphQLMutationResolverImpl implements MutationResolver, GraphQLMutationResolver {

	private final SqlCachedCardCatalogue cardCatalogue;

	public GraphQLMutationResolverImpl() {
		this.cardCatalogue = null;
	}

	public GraphQLMutationResolverImpl(SqlCachedCardCatalogue cardCatalogue) {
		this.cardCatalogue = cardCatalogue;
	}

	@Override
	public Future<ChatMessage> sendChatMessage(String friendId, String message, String clientMessageId) {
		return DirectMessages.send(friendId, message, clientMessageId);
	}

	// ── auth ─────────────────────────────────────────────────

	@Override
	public Future<LoginOrCreateReply> createAccount(CreateAccountInput input) throws Exception {
		var webClient = WebClient.create(Vertx.currentContext().owner());
		var client = new com.hiddenswitch.framework.Client(Vertx.currentContext().owner(), webClient);
		var decks = input.getDecks() != null ? input.getDecks() : true;
		var guest = input.getGuest() != null ? input.getGuest() : false;

		Future<com.hiddenswitch.framework.schema.keycloak.tables.pojos.UserEntity> createFut;
		String email = input.getEmail();
		String password = input.getPassword();

		if (guest) {
			email = java.util.UUID.randomUUID() + "@spellsource.com";
			password = java.util.UUID.randomUUID().toString();
			createFut = Accounts.createUser(email, Accounts.GUEST_PREFIX + System.currentTimeMillis(), password, new Accounts.UserAttributes(true));
		} else {
			createFut = Accounts.createUser(email, input.getUsername(), password, new Accounts.UserAttributes(decks));
		}

		var finalEmail = email;
		var finalPassword = password;
		return createFut.compose(userEntity -> client.login(finalEmail, finalPassword)
				.map(accessTokenResponse -> buildLoginReply(accessTokenResponse.getToken(), userEntity)));
	}

	@Override
	public Future<LoginOrCreateReply> login(LoginInput input) throws Exception {
		var webClient = WebClient.create(Vertx.currentContext().owner());
		var client = new com.hiddenswitch.framework.Client(Vertx.currentContext().owner(), webClient);
		return client.login(input.getUsernameOrEmail(), input.getPassword())
				.compose(accessTokenResponse -> {
					try {
						var token = TokenVerifier.create(accessTokenResponse.getToken(), AccessToken.class);
						var userId = token.getToken().getSubject();
						var dao = new UserEntityDao(Environment.jooqAkaDaoConfiguration(), Environment.sqlClient());
						return dao.findOneById(userId)
								.map(userEntity -> buildLoginReply(accessTokenResponse.getToken(), userEntity));
					} catch (Exception e) {
						return Future.failedFuture(e);
					}
				});
	}

	private static LoginOrCreateReply buildLoginReply(
			@org.jetbrains.annotations.Nullable String token,
			com.hiddenswitch.framework.schema.keycloak.tables.pojos.UserEntity userEntity
	) {
		var builder = new LoginOrCreateReply.Builder()
				.setUserEntity(new UserEntity.Builder()
						.setId(userEntity.getId())
						.setEmail(userEntity.getEmail())
						.setUsername(userEntity.getUsername())
						.setPrivacyToken("")
						.build());
		if (token != null) {
			builder.setAccessToken(new com.hiddenswitch.framework.graphql.AccessToken.Builder()
					.setToken(token)
					.build());
		}
		return builder.build();
	}

	@Override
	public Future<LoginOrCreateReply> changePassword(String newPassword) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		return Accounts.realm()
				.compose(realm -> Environment.executeBlocking(() -> {
					realm.users().get(userId).resetPassword(
							new org.keycloak.representations.idm.CredentialRepresentation() {{
								setType(org.keycloak.representations.idm.CredentialRepresentation.PASSWORD);
								setValue(newPassword);
								setTemporary(false);
							}});
					return null;
				}))
				.compose(v -> Accounts.user(userId))
				.map(userEntity -> buildLoginReply(null, userEntity));
	}

	@Override
	public Future<Boolean> requestPasswordResetEmail() throws Exception {
		// Keycloak handles password reset emails via its own flow
		return Future.succeededFuture(true);
	}

	// ── decks ────────────────────────────────────────────────

	@Override
	public Future<DecksPutResponse> createDeck(DecksPutInput input) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		if (cardCatalogue == null) {
			return Future.failedFuture("card catalogue not initialized");
		}

		DeckCreateRequest createRequest;
		if (input.getDeckList() != null && !input.getDeckList().isEmpty()) {
			createRequest = DeckCreateRequest.fromDeckList(input.getDeckList(), cardCatalogue);
		} else {
			createRequest = new DeckCreateRequest()
					.withName(input.getName())
					.withFormat(input.getFormat() != null && !input.getFormat().isBlank() ? input.getFormat() : "Spellsource")
					.withCardIds(input.getCardIds() != null ? input.getCardIds() : List.of())
					.withHeroClass(input.getHeroClass());
		}

		return DeckMutations.create(cardCatalogue, userId, createRequest)
				.map(proto -> {
					var coll = proto.getCollection();
					return new DecksPutResponse.Builder()
							.setDeckId(coll.getId())
							.setCollection(GraphQLGameBridge.protoToGraphqlCollection(coll))
							.build();
				});
	}

	@Override
	public Future<DecksGetResponse> updateDeck(DecksUpdateInput input) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		if (cardCatalogue == null) {
			return Future.failedFuture("card catalogue not initialized");
		}

		return DeckMutations.update(cardCatalogue, userId, input).map(GraphQLGameBridge::protoToGraphqlDeck);
	}

	@Override
	public Future<Boolean> deleteDeck(String deckId) {
		var userId = Accounts.userId();
		if (userId == null) return Future.failedFuture("must be authenticated");
		return DeckMutations.delete(userId, deckId);
	}

	@Override
	public Future<DecksGetResponse> duplicateDeck(String deckId) {
		var userId = Accounts.userId();
		if (userId == null) return Future.failedFuture("must be authenticated");
		if (cardCatalogue == null) return Future.failedFuture("card catalogue not initialized");
		return DeckMutations.duplicate(cardCatalogue, userId, deckId).map(GraphQLGameBridge::protoToGraphqlDeck);
	}

	// ── drafts ───────────────────────────────────────────────

	@Override
	public Future<DraftState> startOrModifyDraft(DraftsPostInput input) throws Exception {
		var action = Boolean.TRUE.equals(input.getRetireEarly()) ? PlayerDrafts.Action.RETIRE
				: Boolean.TRUE.equals(input.getStartDraft()) ? PlayerDrafts.Action.START : PlayerDrafts.Action.READ;
		return PlayerDrafts.run(cardCatalogue, action, 0, null);
	}

	@Override
	public Future<DraftState> draftsChooseHero(int heroIndex) throws Exception {
		return PlayerDrafts.run(cardCatalogue, PlayerDrafts.Action.HERO, heroIndex, null);
	}

	@Override
	public Future<DraftState> draftsChooseCard(int cardIndex, Integer expectedRound) throws Exception {
		return PlayerDrafts.run(cardCatalogue, PlayerDrafts.Action.CARD, cardIndex, expectedRound);
	}

	// ── friends ──────────────────────────────────────────────

	@Override
	public Future<Friend> addFriend(String friendId, String usernameWithToken) throws Exception {
		// Old clients call addFriend directly. Preserve their return type while routing
		// the request through the same consent flow as sendInvite.
		return SocialInvites.send(cardCatalogue, SocialInvites.me(), new InvitePostInput(friendId, usernameWithToken, null, null, true, null))
				.map(reply -> new Friend(reply.getInvite().getToUserId(), reply.getInvite().getToName(), Presence.UNKNOWN, System.currentTimeMillis()));
	}

	@Override
	public Future<Boolean> removeFriend(String friendId) throws Exception {
		return SocialInvites.remove(SocialInvites.me(), friendId);
	}

	// ── invites ──────────────────────────────────────────────

	@Override
	public Future<InviteResponse> sendInvite(InvitePostInput input) throws Exception {
		return SocialInvites.send(cardCatalogue, SocialInvites.me(), input);
	}

	@Override
	public Future<InviteResponse> acceptInvite(AcceptInviteInput input) throws Exception {
		return SocialInvites.respond(cardCatalogue, SocialInvites.me(), input.getInviteId(), input.getDeckId(), true);
	}

	@Override
	public Future<InviteResponse> deleteInvite(String inviteId) throws Exception {
		return SocialInvites.respond(cardCatalogue, SocialInvites.me(), inviteId, null, false);
	}

	// ── matchmaking ──────────────────────────────────────────

	@Override
	public Future<Boolean> enqueueMatchmaking(MatchmakingEnqueueInput input) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		if (input.getQueueId().startsWith(SocialInvites.PRIVATE_QUEUE_PREFIX)) {
			return Future.failedFuture("Accept the invitation to join this queue");
		}
		com.hiddenswitch.framework.Matchmaking.startTicketSpan(
				userId,
				input.getQueueId(),
				input.getDeckId(),
				input.getBotDeckId());
		return withDslContext(dsl -> dsl.insertInto(MATCHMAKING_TICKETS,
						MATCHMAKING_TICKETS.USER_ID,
						MATCHMAKING_TICKETS.DECK_ID,
						MATCHMAKING_TICKETS.QUEUE_ID,
						MATCHMAKING_TICKETS.BOT_DECK_ID)
				.values(userId,
						input.getDeckId(),
						input.getQueueId(),
						input.getBotDeckId())
				.onConflict(MATCHMAKING_TICKETS.USER_ID)
				.doUpdate()
				.set(MATCHMAKING_TICKETS.DECK_ID, input.getDeckId())
				.set(MATCHMAKING_TICKETS.QUEUE_ID, input.getQueueId())
				.set(MATCHMAKING_TICKETS.BOT_DECK_ID, input.getBotDeckId()))
				.onSuccess(rows -> Vertx.currentContext().owner().eventBus().publish(com.hiddenswitch.framework.Matchmaking.MATCHMAKING_WAKE, input.getQueueId()))
				.onFailure(err -> com.hiddenswitch.framework.Matchmaking.finishTicketSpanCancelled(userId, "error"))
				.map(rows -> true);
	}

	@Override
	public Future<Boolean> cancelMatchmaking() throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		com.hiddenswitch.framework.Matchmaking.finishTicketSpanCancelled(userId, "cancelled");
		return withDslContext(dsl -> dsl.deleteFrom(MATCHMAKING_TICKETS)
				.where(MATCHMAKING_TICKETS.USER_ID.eq(userId)))
				.map(deleted -> deleted > 0);
	}

	// ── game actions ─────────────────────────────────────────

	@Override
	public Future<Boolean> connectToGame(String playerKey, String playerSecret, String connectionId) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		var firstMessageBuilder = Spellsource.ClientToServerMessage.FirstMessageMessage.newBuilder();
		if (playerKey != null) {
			firstMessageBuilder.setPlayerKey(playerKey);
		}
		if (playerSecret != null) {
			firstMessageBuilder.setPlayerSecret(playerSecret);
		}
		var firstMessage = Spellsource.ClientToServerMessage.newBuilder()
				.setMessageType(Spellsource.MessageTypeMessage.MessageType.FIRST_MESSAGE)
				.setFirstMessage(firstMessageBuilder)
				.build();
		return GraphQLGameBridge.awaitGameMessagesSubscriber(userId, connectionId)
				.compose(ignored -> playerKey != null && playerKey.startsWith("authoring-")
						? AuthoringMatchManager.connectSeat(userId, playerKey, playerSecret)
						: GraphQLGameBridge.sendClientMessage(userId, firstMessage))
				.map(true);
	}

	@Override
	public Future<Boolean> gameHeartbeat(String nonce) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) return Future.failedFuture("must be authenticated");
		if (nonce == null || !nonce.matches("[a-zA-Z0-9-]{1,96}")) return Future.failedFuture("invalid heartbeat nonce");
		return GraphQLGameBridge.sendClientMessage(userId, Spellsource.ClientToServerMessage.newBuilder()
				.setMessageType(Spellsource.MessageTypeMessage.MessageType.PINGPONG)
				.setRepliesTo(nonce).build()).map(true);
	}

	@Override
	public Future<Boolean> sendGameAction(int actionIndex, String repliesTo) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		var message = Spellsource.ClientToServerMessage.newBuilder()
				.setMessageType(Spellsource.MessageTypeMessage.MessageType.UPDATE_ACTION)
				.setActionIndex(actionIndex)
				.setRepliesTo(repliesTo)
				.build();
		return GraphQLGameBridge.sendClientMessage(userId, message).map(true);
	}

	@Override
	public Future<Boolean> sendMulligan(List<Integer> discardedCardIndices, String repliesTo) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		var message = Spellsource.ClientToServerMessage.newBuilder()
				.setMessageType(Spellsource.MessageTypeMessage.MessageType.UPDATE_MULLIGAN)
				.addAllDiscardedCardIndices(discardedCardIndices)
				.setRepliesTo(repliesTo)
				.build();
		return GraphQLGameBridge.sendClientMessage(userId, message).map(true);
	}

	@Override
	public Future<Boolean> sendEmote(int entityId, EmoteType message) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		var msg = Spellsource.ClientToServerMessage.newBuilder()
				.setMessageType(Spellsource.MessageTypeMessage.MessageType.EMOTE)
				.setEmote(Spellsource.Emote.newBuilder()
						.setEntityId(entityId)
						.setMessage(Spellsource.Emote.EmoteMessage.valueOf(message.name())))
				.build();
		return GraphQLGameBridge.sendClientMessage(userId, msg).map(true);
	}

	@Override
	public Future<Boolean> concedeGame() throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		return Games.concedeGame(userId);
	}

	@Override
	public Future<Boolean> touchEntity(int entityId) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		var message = Spellsource.ClientToServerMessage.newBuilder()
				.setMessageType(Spellsource.MessageTypeMessage.MessageType.TOUCH)
				.setEntityTouch(entityId)
				.build();
		return GraphQLGameBridge.sendClientMessage(userId, message).map(true);
	}

	@Override
	public Future<Boolean> untouchEntity(int entityId) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		var message = Spellsource.ClientToServerMessage.newBuilder()
				.setMessageType(Spellsource.MessageTypeMessage.MessageType.TOUCH)
				.setEntityUntouch(entityId)
				.build();
		return GraphQLGameBridge.sendClientMessage(userId, message).map(true);
	}

	// ── cards (editable) ─────────────────────────────────────

	@Override
	public Future<PutCardResult> putCard(PutCardInput input) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}

		var cardId = input.getEditableCardId();
		var source = input.getSource();
		if ((cardId == null || cardId.isEmpty()) && source.isBlank()) source = "{}";
		var savedSource = source;
		var errors = new java.util.ArrayList<String>();

		// Parse the card source as JSON
		io.vertx.core.json.JsonObject cardScript;
		try {
			cardScript = new io.vertx.core.json.JsonObject(source);
		} catch (Exception e) {
			return Future.succeededFuture(new PutCardResult.Builder()
					.setCardId("")
					.setEditableCardId(cardId != null ? cardId : "")
					.setCardScriptErrors(List.of("invalid JSON: " + e.getMessage()))
					.build());
		}

		var isNew = cardId == null || cardId.isEmpty();
		var resolvedCardId = isNew
				? userId + "_" + java.util.UUID.randomUUID()
				: cardId;

		return withExecutor(queryExecutor -> {
			if (isNew) {
				return queryExecutor.execute(dsl -> dsl
						.insertInto(com.hiddenswitch.framework.schema.spellsource.tables.Cards.CARDS,
								com.hiddenswitch.framework.schema.spellsource.tables.Cards.CARDS.ID,
								com.hiddenswitch.framework.schema.spellsource.tables.Cards.CARDS.CREATED_BY,
								com.hiddenswitch.framework.schema.spellsource.tables.Cards.CARDS.CARD_SCRIPT)
						.values(resolvedCardId, userId, cardScript));
			} else {
				return queryExecutor.execute(dsl -> dsl
						.update(com.hiddenswitch.framework.schema.spellsource.tables.Cards.CARDS)
						.set(com.hiddenswitch.framework.schema.spellsource.tables.Cards.CARDS.CARD_SCRIPT, cardScript)
						.set(com.hiddenswitch.framework.schema.spellsource.tables.Cards.CARDS.LAST_MODIFIED,
								java.time.OffsetDateTime.now())
						.where(com.hiddenswitch.framework.schema.spellsource.tables.Cards.CARDS.ID.eq(resolvedCardId)
								.and(com.hiddenswitch.framework.schema.spellsource.tables.Cards.CARDS.CREATED_BY.eq(userId))
								.and(com.hiddenswitch.framework.schema.spellsource.tables.Cards.CARDS.IS_ARCHIVED.isFalse())
								.and(com.hiddenswitch.framework.schema.spellsource.tables.Cards.CARDS.IS_PUBLISHED.isFalse())));
			}
		}).compose(count -> count > 0 ? Future.succeededFuture() : Future.failedFuture("Editable card unavailable"))
				.onSuccess(v -> publishCardChange(resolvedCardId, userId, savedSource))
				.map(v -> new PutCardResult.Builder()
				.setCardId(resolvedCardId)
				.setEditableCardId(resolvedCardId)
				.setCardScriptErrors(errors)
				.build());
	}

	@Override
	public Future<Boolean> deleteCard(String editableCardId) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		return withDslContext(dsl -> dsl
				.update(com.hiddenswitch.framework.schema.spellsource.tables.Cards.CARDS)
				.set(com.hiddenswitch.framework.schema.spellsource.tables.Cards.CARDS.IS_ARCHIVED, true)
				.where(com.hiddenswitch.framework.schema.spellsource.tables.Cards.CARDS.ID.eq(editableCardId)
						.and(com.hiddenswitch.framework.schema.spellsource.tables.Cards.CARDS.CREATED_BY.eq(userId))
						.and(com.hiddenswitch.framework.schema.spellsource.tables.Cards.CARDS.IS_PUBLISHED.isFalse())
						.and(com.hiddenswitch.framework.schema.spellsource.tables.Cards.CARDS.IS_ARCHIVED.isFalse())))
				.map(deleted -> deleted > 0)
				.onSuccess(deleted -> { if (deleted) publishCardChange(editableCardId, userId, ""); });
	}

	private static void publishCardChange(String id, String owner, String source) {
		Vertx.currentContext().owner().eventBus().publish("card.edit." + owner,
				io.vertx.core.json.JsonObject.mapFrom(new EditableCard(id, owner, source)));
	}

	// ── rogue (existing) ─────────────────────────────────────

	@Override
	public Future<RogueRun> startRogueRun(String heroClass, Long seed) throws Exception {
		return RogueManager.startRogueRun(heroClass, seed, Accounts.userId()).map(RogueRun::new);
	}

	@Override
	public Future<RogueRun> makeRogueChoice(Long choiceId, List<Integer> choices) throws Exception {
		var userId = Accounts.userId();
		return RogueManager.verifyRogueChoiceOwner(choiceId, userId)
				.compose(v -> RogueManager.makeRogueChoice(choiceId, choices))
				.map(RogueRun::new);
	}

	@Override
	public Future<AuthorRogueChoiceCardPayload> authorRogueChoiceCard(AuthorRogueChoiceCardInput input) throws Exception {
		var userId = Accounts.userId();
		if (input == null || input.getChoiceId() == null) {
			return Future.failedFuture("Choice not found");
		}
		return RogueManager.verifyRogueChoiceOwner(input.getChoiceId(), userId)
				.compose(v -> RogueManager.authorRogueChoiceCard(userId, input, cardCatalogue));
	}

	@Override
	public Future<RogueRun> reroll(Long choiceId) throws Exception {
		var userId = Accounts.userId();
		return RogueManager.verifyRogueChoiceOwner(choiceId, userId)
				.compose(v -> RogueManager.reroll(choiceId))
				.map(RogueRun::new);
	}

	@Override
	public Future<RogueRun> trashCard(Long rogueId, String cardId) throws Exception {
		var userId = Accounts.userId();
		return RogueManager.verifyRogueRunOwner(rogueId, userId)
				.compose(v -> RogueManager.trashCard(rogueId, cardId))
				.map(RogueRun::new);
	}

	@Override
	public Future<RogueRun> skipBoss(Long rogueId) throws Exception {
		var userId = Accounts.userId();
		return RogueManager.verifyRogueRunOwner(rogueId, userId)
				.compose(v -> RogueManager.skipBoss(rogueId))
				.map(r -> new RogueRun(r.getId()));
	}

	@Override
	public Future<RogueRun> upgradeCard(Long rogueId, String cardId) throws Exception {
		var userId = Accounts.userId();
		return RogueManager.verifyRogueRunOwner(rogueId, userId)
				.compose(v -> RogueManager.upgradeCard(rogueId, cardId))
				.map(RogueRun::new);
	}

	// ── authoring workspace ──────────────────────────────────

	@Override
	public Future<AuthoringMatchConnection> startAuthoringMatch(StartAuthoringMatchInput input) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		return AuthoringMatchManager.requireAvailableWorkshopTransport(userId)
				.compose(v -> AuthoringMatchManager.startAuthoringMatch(userId, input, cardCatalogue));
	}

	@Override
	public Future<String> inviteAuthoringOpponent(String sessionId) {
		return AuthoringMatchManager.inviteOpponent(Accounts.userId(), sessionId);
	}

	@Override
	public Future<AuthoringMatchConnection> joinAuthoringOpponent(String ticket) {
		var user = Accounts.userId();
		if (user == null) return Future.failedFuture("A play session is required.");
		return AuthoringMatchManager.requireAvailableWorkshopTransport(user, ticket)
				.compose(v -> AuthoringMatchManager.joinOpponent(user, ticket));
	}

	@Override
	public Future<AuthoringMatchConnection> startSharedSnapshotMatch(String token) {
		var user = Accounts.userId();
		return AuthoringMatchManager.requireAvailableWorkshopTransport(user)
				.compose(v -> AuthoringMatchManager.startSharedSnapshotMatch(token, user));
	}

	@Override
	public Future<AuthoringMatchConnection> startSharedAuthoringMatch(String projectId, String cardKey) throws Exception {
		var userId = Accounts.userId();
		return AuthoringMatchManager.requireAvailableWorkshopTransport(userId)
				.compose(v -> AuthoringMatchManager.startSharedAuthoringMatch(userId, projectId, cardKey, cardCatalogue));
	}

	@Override
	public Future<String> previewAuthoringCombat(String projectId, String scenario) {
		return AuthoringMatchManager.previewCombat(Accounts.userId(), projectId, scenario, cardCatalogue);
	}

	@Override
	public Future<Boolean> retireAuthoringMatch(String sessionId, String playerSecret) {
		var user = Accounts.userId();
		return user == null ? Future.failedFuture("must be authenticated") : AuthoringMatchManager.retireSeat(user, sessionId, playerSecret);
	}

	@Override
	public Future<AuthoringMatchSteerResult> playAuthoringMatchAction(String sessionId, String playerSecret, int actionIndex) throws Exception {
		var userId = Accounts.userId();
		return AuthoringMatchManager.playAuthoringMatchAction(userId, sessionId, playerSecret, actionIndex);
	}

	@Override
	public Future<AuthoringMatchSteerResult> steerAuthoringMatch(SteerAuthoringMatchInput input) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		return AuthoringMatchManager.steerAuthoringMatch(userId, input);
	}

	@Override
	public Future<AuthoringGameSnapshotPayload> saveAuthoringSnapshot(SaveAuthoringSnapshotInput input) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		return AuthoringMatchManager.saveAuthoringSnapshot(userId, input);
	}

	@Override
	public Future<AuthoringArtJobPayload> requestAuthoringArtGeneration(RequestAuthoringArtInput input) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		return ArtBrokerService.requestArtGeneration(userId, input);
	}

	@Override
	public Future<AuthoringArtUploadPayload> registerAuthoringArt(String projectId, String cardKey, String pngBase64) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			return Future.failedFuture("must be authenticated");
		}
		if (projectId == null || projectId.isBlank()) {
			return Future.failedFuture("projectId is required");
		}
		java.util.UUID projectUuid;
		try {
			projectUuid = java.util.UUID.fromString(projectId.trim());
		} catch (IllegalArgumentException e) {
			return Future.failedFuture("projectId must be a valid UUID");
		}
		if (pngBase64 == null || pngBase64.isBlank()) {
			return Future.failedFuture("pngBase64 is required");
		}
		var clean = pngBase64.trim();
		int commaIdx = clean.indexOf(',');
		if (commaIdx >= 0 && clean.regionMatches(true, 0, "data:", 0, 5)) {
			clean = clean.substring(commaIdx + 1);
		}
		byte[] pngBytes;
		try {
			pngBytes = java.util.Base64.getDecoder().decode(clean);
		} catch (IllegalArgumentException e) {
			return Future.failedFuture("Invalid base64 PNG payload");
		}
		if (pngBytes.length < 24
				|| (pngBytes[0] & 0xFF) != 0x89
				|| pngBytes[1] != 0x50
				|| pngBytes[2] != 0x4E
				|| pngBytes[3] != 0x47) {
			return Future.failedFuture("Uploaded art must be a valid PNG image");
		}
		if (pngBytes.length > 4 * 1024 * 1024) {
			return Future.failedFuture("Uploaded PNG exceeds 4 MiB limit");
		}
		byte[] sanitizedPng = ComfyArtClient.withoutPngText(pngBytes);
		return Environment.sqlClient()
				.preparedQuery("""
						SELECT NOT spellsource.is_guest_subject($1)
						   AND EXISTS (
						     SELECT 1 FROM spellsource.authoring_projects p
						      WHERE p.id = $2
						        AND p.is_archived = false
						        AND (
						          p.owner_sub = $1
						          OR EXISTS (
						            SELECT 1 FROM spellsource.authoring_project_members pm
						             WHERE pm.project_id = p.id
						               AND pm.user_sub = $1
						               AND pm.role IN ('OWNER', 'EDITOR')
						          )
						          OR EXISTS (
						            SELECT 1 FROM spellsource.authoring_thread_members tm
						             WHERE tm.project_id = p.id
						               AND tm.user_sub = $1
						               AND tm.role = 'EDITOR'
						          )
						        )
						   ) AS allowed
						""")
				.execute(io.vertx.sqlclient.Tuple.of(userId, projectUuid))
				.compose(rows -> {
					var it = rows.iterator();
					boolean allowed = it.hasNext() && Boolean.TRUE.equals(it.next().getBoolean("allowed"));
					if (!allowed) {
						return Future.failedFuture("FORBIDDEN: Write access to project required to register art.");
					}
					// Register strictly by content-addressed SHA-256 hash (`name = null`) so user art never overwrites global card sprites.
					return Environment.registerArtDurable(null, sanitizedPng)
							.map(hash -> new AuthoringArtUploadPayload(hash, "/art/" + hash + ".png"));
				});
	}
}
