package com.hiddenswitch.framework.impl;

import com.hiddenswitch.framework.Accounts;
import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.Matchmaking;
import com.hiddenswitch.framework.graphql.*;
import graphql.kickstart.tools.GraphQLSubscriptionResolver;
import io.vertx.core.Future;
import io.vertx.core.Vertx;
import io.vertx.core.eventbus.MessageConsumer;
import io.vertx.core.json.JsonObject;
import io.vertx.sqlclient.Tuple;
import org.reactivestreams.Publisher;
import org.reactivestreams.Subscriber;
import org.reactivestreams.Subscription;

import javax.naming.AuthenticationException;
import java.util.concurrent.atomic.AtomicBoolean;

import static com.hiddenswitch.framework.Environment.withDslContext;
import static com.hiddenswitch.framework.Matchmaking.MATCHMAKING_WAKE;
import static com.hiddenswitch.framework.schema.spellsource.Tables.MATCHMAKING_TICKETS;

/**
 * GraphQL subscription resolver.
 * <p>
 * Note: The codegen generates {@code Future<T>} return types, but graphql-java subscriptions
 * require {@code Publisher<T>}. The {@code gameMessages()} method returns a {@code Publisher}
 * that the schema parser will accept because of the genericWrappers configuration.
 * For the remaining subscriptions, they return Future stubs until properly wired.
 */
public class GraphQLSubscriptionResolverImpl implements SubscriptionResolver, GraphQLSubscriptionResolver {

	/**
	 * Streams game messages for the authenticated user's active game.
	 * <p>
	 * This bridges the Vert.x event bus (where the game engine publishes
	 * ServerToClientMessage) to a reactive Publisher that graphql-java
	 * can use for subscription streaming.
	 */
	@Override
	public Publisher<ServerGameMessage> gameMessages(String connectionId) throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			throw new AuthenticationException("must be authenticated");
		}
		// Return the publisher directly - graphql-kickstart handles Publisher returns
		// from subscription resolvers natively.
		return GraphQLGameBridge.gameMessagesPublisher(userId, connectionId);
	}

	/**
	 * Emits a {@link MatchFound} when the matchmaking system creates a game for the
	 * authenticated user. Listens on the event bus address
	 * {@code matchmaking:enqueue:{userId}} which is published to by
	 * {@link Matchmaking#notifyGameReady(String, String)}.
	 */
	@Override
	public Publisher<MatchFound> matchFound() throws Exception {
		var userId = Accounts.userId();
		if (userId == null) {
			throw new AuthenticationException("must be authenticated");
		}
		return new MatchFoundPublisher(userId);
	}

	@Override
	public Publisher<Friend> friendUpdated() throws Exception {
		return SocialInvites.updates("social.friend." + SocialInvites.me(), Friend.class);
	}

	@Override
	public Publisher<Invite> inviteUpdated() throws Exception {
		return SocialInvites.updates("social.invite." + SocialInvites.me(), Invite.class);
	}

	@Override
	public Publisher<ChatMessage> chatMessageReceived() throws Exception {
		return SocialInvites.updates("chat.message." + SocialInvites.me(), ChatMessage.class);
	}

	@Override
	public Publisher<EditableCard> editableCardUpdated() throws Exception {
		return SocialInvites.updates("card.edit." + SocialInvites.me(), EditableCard.class);
	}

	@Override
	public Publisher<AuthoringArtJobPayload> artJobUpdated(String projectId) throws Exception {
		return ArtBrokerService.artJobUpdatedPublisher(SocialInvites.me(), projectId);
	}

	@Override
	public Publisher<AuthoringProjectRevisionEvent> projectRevisionUpdated(String projectId) throws Exception {
		return ArtBrokerService.projectRevisionUpdatedPublisher(SocialInvites.me(), projectId);
	}

	@Override
	public Publisher<AuthoringThreadStreamEvent> authoringThreadEvents(String threadId, Integer afterSeq) throws Exception {
		return ArtBrokerService.authoringThreadEventsPublisher(SocialInvites.me(), threadId, afterSeq);
	}

	private static final java.util.Map<String, MatchFoundSubscription> ACTIVE_SUBSCRIPTIONS = new java.util.concurrent.ConcurrentHashMap<>();

	/**
	 * A Publisher that listens on the event bus for matchmaking notifications and emits
	 * {@link MatchFound} when the user is matched into a game.
	 * <p>
	 * The event bus message body is the gameId string. The publisher replies to the
	 * event bus message to acknowledge receipt (the matchmaker waits for this reply
	 * before proceeding).
	 */
	private static class MatchFoundPublisher implements Publisher<MatchFound> {
		private final String userId;

		MatchFoundPublisher(String userId) {
			this.userId = userId;
		}

		@Override
		public void subscribe(Subscriber<? super MatchFound> subscriber) {
			var sub = new MatchFoundSubscription(userId, subscriber);
			sub.start();
		}
	}

	private static final class MatchFoundSubscription implements Subscription {
		private final String userId;
		private final Subscriber<? super MatchFound> subscriber;
		private final AtomicBoolean cancelled = new AtomicBoolean(false);
		private final AtomicBoolean matched = new AtomicBoolean(false);
		private final MessageConsumer<String> consumer;
		private final MessageConsumer<String> prepareConsumer;

		MatchFoundSubscription(String userId, Subscriber<? super MatchFound> subscriber) {
			this.userId = userId;
			this.subscriber = subscriber;
			var eventBus = Vertx.currentContext().owner().eventBus();
			this.consumer = eventBus.consumer(Matchmaking.MATCHMAKING_ENQUEUE + userId);
			this.prepareConsumer = eventBus.consumer(Matchmaking.MATCHMAKING_PREPARE + userId);
		}

		void start() {
			var previous = ACTIVE_SUBSCRIPTIONS.put(userId, this);
			if (previous != null) {
				previous.cleanup();
			}
			subscriber.onSubscribe(this);
			prepareConsumer.handler(message -> message.reply("ok"));
			consumer.handler(message -> {
				matched.set(true);
				cleanup();

				var gameId = message.body();
				message.reply("ok");

				var matchFound = MatchFound.builder()
						.setGameId(gameId)
						.setUrl("")
						.setPlayerKey("")
						.setPlayerSecret("")
						.build();

				subscriber.onNext(matchFound);
				subscriber.onComplete();
			});
		}

		void cleanup() {
			if (cancelled.compareAndSet(false, true)) {
				boolean isCurrent = ACTIVE_SUBSCRIPTIONS.remove(userId, this);
				consumer.unregister();
				prepareConsumer.unregister();
				if (isCurrent && !matched.get()) {
					Matchmaking.finishTicketSpanCancelled(userId, "cancelled");
					SocialInvites.leaveMatchmaking(userId).onFailure(Environment.onFailure());
				}
			}
		}

		@Override
		public void request(long n) {
			// backpressure not needed; match events are rare
		}

		@Override
		public void cancel() {
			cleanup();
		}
	}
}
