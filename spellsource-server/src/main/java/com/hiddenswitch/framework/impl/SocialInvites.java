package com.hiddenswitch.framework.impl;

import com.hiddenswitch.framework.Accounts;
import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.Legacy;
import com.hiddenswitch.framework.Matchmaking;
import com.hiddenswitch.framework.graphql.*;
import io.vertx.core.Future;
import io.vertx.core.Vertx;
import io.vertx.core.json.JsonObject;
import io.vertx.sqlclient.*;
import net.demilich.metastone.game.cards.CardCatalogue;
import org.reactivestreams.Publisher;
import org.reactivestreams.Subscription;

import java.util.List;
import java.util.UUID;

/** Friend requests and private constructed challenges share the invitation inbox. */
public final class SocialInvites {
	private static final String INVITE_SELECT = """
			select i.*, s.username as sender_name, r.username as recipient_name,
			       case when i.status='PENDING' and i.expires_at<=now() then 'TIMEOUT' else i.status end as effective_status
			from spellsource.social_invites i
			join keycloak.user_entity s on s.id=i.sender
			left join keycloak.user_entity r on r.id=i.recipient
			""";
	static final String PRIVATE_QUEUE_PREFIX = "invite-";

	static String me() {
		String id = Accounts.userId();
		if (id == null) throw new IllegalStateException("must be authenticated");
		return id;
	}

	static Future<String> privacyToken(String userId) {
		return Environment.sqlClient().preparedQuery("""
				insert into spellsource.friend_codes as a (id) values ($1)
				on conflict(id) do update set last_seen_at=now()
				returning privacy_token
				""").execute(Tuple.of(userId)).map(rows -> rows.iterator().next().getString(0));
	}

	private static Invite invite(Row row) {
		String id = row.getUUID("id").toString();
		boolean friend = row.getBoolean("friend_request");
		String recipient = row.getString("recipient");
		return new Invite(id, row.getOffsetDateTime("expires_at").toInstant().toEpochMilli(),
				row.getString("sender_name"), row.getString("sender"), row.getString("recipient_name"),
				recipient == null ? "" : recipient, friend ? recipient : null, row.getString("message"),
				friend ? null : PRIVATE_QUEUE_PREFIX + id, InviteStatus.valueOf(row.getString("effective_status")));
	}

	static Future<List<Friend>> friends(String user) {
		return Environment.sqlClient().preparedQuery("""
				select f.friend, u.username, f.created_at,
				       case when presence.last_seen_at > now()-interval '45 seconds' then
				         case when exists(select 1 from spellsource.game_users gu
				                          join spellsource.games g on g.id=gu.game_id
				                          where gu.user_id=f.friend and g.status='STARTED')
				              then 'IN_GAME' else 'ONLINE' end
				       else 'OFFLINE' end as presence
				from spellsource.friends f
				join keycloak.user_entity u on u.id=f.friend
				left join spellsource.friend_codes presence on presence.id=f.friend
				where f.id=$1 order by u.username, u.id
				""").execute(Tuple.of(user)).map(rows -> java.util.stream.StreamSupport.stream(rows.spliterator(), false)
				.map(r -> new Friend(r.getString(0), r.getString(1), Presence.valueOf(r.getString("presence")),
						r.getOffsetDateTime(2).toInstant().toEpochMilli())).toList());
	}

	static Future<List<Invite>> list(String user) {
		return Environment.sqlClient().preparedQuery(INVITE_SELECT +
				" where (i.sender=$1 or i.recipient=$1) and i.expires_at>now() order by i.expires_at")
				.execute(Tuple.of(user)).map(rows -> java.util.stream.StreamSupport.stream(rows.spliterator(), false)
						.map(SocialInvites::invite).toList());
	}

	private static Future<Invite> get(SqlClient conn, String user, UUID id, boolean locked) {
		return conn.preparedQuery(INVITE_SELECT + """
				 where i.id=$1 and (i.sender=$2 or i.recipient=$2 or
				 (i.recipient is null and i.status='PENDING' and i.expires_at>now()))
				""" + (locked ? " for update of i" : ""))
				.execute(Tuple.of(id,user)).compose(rows -> rows.size() == 0
						? Future.failedFuture("Invitation unavailable") : Future.succeededFuture(invite(rows.iterator().next())));
	}

	static Future<InviteResponse> get(String user, String id) {
		var inviteId = UUID.fromString(id);
		// Opening a live challenge gives the recipient time to choose a deck. Inbox
		// polling must never renew an invitation or resurrect an expired link.
		return Environment.sqlClient().preparedQuery("""
				update spellsource.social_invites set expires_at=now()+interval '1 hour'
				where id=$1 and not friend_request and status='PENDING' and expires_at>now()
				  and sender<>$2 and (recipient is null or recipient=$2)
				""").execute(Tuple.of(inviteId,user))
				.compose(v -> get(Environment.sqlClient(), user, inviteId, false)).map(InviteResponse::new);
	}

	private static Future<String> recipient(SqlClient conn, InvitePostInput input) {
		if (input.getToUserNameWithToken() != null) {
			return conn.preparedQuery("""
					select u.id from keycloak.user_entity u join spellsource.friend_codes a on a.id=u.id
					join keycloak.realm r on r.id=u.realm_id
					where r.name='hiddenswitch' and lower(u.username)||'#'||a.privacy_token=lower($1)
					""").execute(Tuple.of(input.getToUserNameWithToken().strip()))
					.compose(rows -> rows.size()==1 ? Future.succeededFuture(rows.iterator().next().getString(0)) : Future.failedFuture("Friend code unavailable"));
		}
		return Future.succeededFuture(input.getToUserId());
	}


	static Future<InviteResponse> send(CardCatalogue catalogue, String user, InvitePostInput input) {
		boolean friend = Boolean.TRUE.equals(input.getFriend());
		Future<Void> deckReady = friend ? Future.succeededFuture() : Legacy.validateConstructedDeck(Environment.sqlClient(), catalogue, user, input.getDeckId());
		return deckReady.compose(ignored -> Environment.transactionPool().withTransaction(conn ->
				recipient(conn, input).compose(target -> createInvite(conn, user, target, input, friend))))
				.onSuccess(SocialInvites::notifyInvite)
				.map(InviteResponse::new);
	}

	private static Future<Invite> createInvite(SqlConnection conn, String user, String target, InvitePostInput input,
	                                           boolean friend) {
		if (user.equals(target) || (friend && target == null)) return Future.failedFuture("Choose another player");
		if (input.getMessage() != null && input.getMessage().length() > 500) return Future.failedFuture("Invitation message too long");
		String deck = friend ? null : input.getDeckId();
		// Serialize retries per sender. Reuse a still-pending invite with the same
		// recipient and deck, and bound how many different invites can be sent at once.
		return conn.preparedQuery("select pg_advisory_xact_lock(hashtextextended($1,0))").execute(Tuple.of(user))
				.compose(ignored -> conn.preparedQuery("""
						select id from spellsource.social_invites
						where sender=$1 and recipient is not distinct from $2 and sender_deck is not distinct from $3
						  and friend_request=$4 and status='PENDING' and expires_at>now()
						order by created_at desc limit 1
						""").execute(Tuple.of(user, target, deck, friend)))
				.compose(existing -> {
					if (existing.size() > 0) return get(conn, user, existing.iterator().next().getUUID(0), false);
					return conn.preparedQuery("""
							insert into spellsource.social_invites(sender,recipient,friend_request,sender_deck,message,expires_at)
							select $1,$2,$3,$4,$5,now()+case when $3 then interval '7 days' else interval '1 hour' end
							where (select count(*) from spellsource.social_invites where sender=$1 and created_at>now()-interval '15 minutes')<30
							returning id
							""").execute(Tuple.of(user, target, friend, deck, input.getMessage()))
							.compose(rows -> rows.size() == 0 ? Future.failedFuture("Too many invitations. Try again later.")
									: get(conn, user, rows.iterator().next().getUUID(0), false));
				});
	}

	static Future<InviteResponse> respond(CardCatalogue catalogue, String user, String id, String deck, boolean accept) {
		UUID key = UUID.fromString(id);
		return Environment.transactionPool().withTransaction(conn -> get(conn,user,key,true).compose(current -> {
			boolean sender = current.getFromUserId().equals(user);
			boolean open = current.getToUserId().isEmpty();
			if ((accept && sender) || (!accept && open && !sender)) return Future.failedFuture("Invitation unavailable");
			InviteStatus desired = accept ? InviteStatus.ACCEPTED : sender ? InviteStatus.CANCELLED : InviteStatus.REJECTED;
			if (current.getStatus() == desired) return Future.succeededFuture(current);
			if (current.getStatus() != InviteStatus.PENDING) return Future.failedFuture("Invitation is no longer pending");
			Future<?> action = Future.succeededFuture();
			if (accept && current.getFriendId() != null) {
				action = conn.preparedQuery("""
						insert into spellsource.friends(id,friend) values($1,$2),($2,$1) on conflict do nothing
						""").execute(Tuple.of(user,current.getFromUserId()));
			} else if (accept) {
				action = conn.preparedQuery("select sender_deck from spellsource.social_invites where id=$1").execute(Tuple.of(key))
						.compose(rows -> Future.all(
								Legacy.validateConstructedDeck(conn, catalogue, current.getFromUserId(), rows.iterator().next().getString(0)),
								Legacy.validateConstructedDeck(conn, catalogue, user, deck)))
						.compose(v -> conn.preparedQuery("""
						insert into spellsource.matchmaking_queues(id,name,private_lobby,once) values($1,'Constructed challenge',true,true)
						""").execute(Tuple.of(current.getQueueId())))
						.compose(v -> conn.preparedQuery("""
								insert into spellsource.matchmaking_tickets(user_id,queue_id,deck_id)
								select sender,$1,sender_deck from spellsource.social_invites where id=$2
								union all select $3,$1,$4
								""").execute(Tuple.of(current.getQueueId(),key,user,deck)));
			}
			return action.compose(v -> conn.preparedQuery("""
					update spellsource.social_invites set status=$2,
						expires_at=case when $4 and not friend_request then now()+interval '1 hour' else expires_at end,
						recipient=case when $4 then coalesce(recipient,$3) else recipient end where id=$1
					""").execute(Tuple.of(key,desired.name(),user,accept))).compose(v -> get(conn,user,key,false));
		})).onSuccess(invite -> {
			notifyInvite(invite);
			if (accept && invite.getQueueId()!=null) Vertx.currentContext().owner().eventBus().publish(Matchmaking.MATCHMAKING_WAKE,invite.getQueueId());
			if (accept && invite.getFriendId()!=null) {
				friendChange(user,invite.getFromUserId(),invite.getFromName());
				friendChange(invite.getFromUserId(),user,invite.getToName());
			}
		}).map(InviteResponse::new);
	}

	/** A private pair cannot be refilled from public matchmaking if either participant leaves. */
	public static Future<Void> abandonPrivateQueue(String queue) {
		if (queue == null || !queue.startsWith(PRIVATE_QUEUE_PREFIX)) return Future.succeededFuture();
		UUID id = UUID.fromString(queue.substring(PRIVATE_QUEUE_PREFIX.length()));
		return Environment.transactionPool().withTransaction(conn -> conn.preparedQuery("""
				update spellsource.social_invites set status='CANCELLED' where id=$1 and status='ACCEPTED' returning sender
				""").execute(Tuple.of(id)).compose(rows -> {
			if (rows.size() == 0) return Future.<Invite>succeededFuture(null);
			String sender = rows.iterator().next().getString(0);
			return conn.preparedQuery("delete from spellsource.matchmaking_queues where id=$1 and private_lobby and once")
					.execute(Tuple.of(queue)).compose(ignored -> get(conn, sender, id, false));
		})).onSuccess(invitation -> {
			if (invitation != null) notifyInvite(invitation);
		}).mapEmpty();
	}

	static Future<Void> leaveMatchmaking(String user) {
		return Environment.sqlClient().preparedQuery("delete from spellsource.matchmaking_tickets where user_id=$1 returning queue_id")
				.execute(Tuple.of(user)).compose(rows -> rows.size() == 0 ? Future.succeededFuture()
						: abandonPrivateQueue(rows.iterator().next().getString(0)));
	}

	static Future<Boolean> remove(String user,String friend) {
		return Environment.sqlClient().preparedQuery("""
				delete from spellsource.friends where (id=$1 and friend=$2) or (id=$2 and friend=$1)
				""").execute(Tuple.of(user,friend)).map(rows -> rows.rowCount()>0)
				.onSuccess(removed -> {
					if (removed) {friendChange(user,friend,""); friendChange(friend,user,"");}
				});
	}

	private static void friendChange(String user,String friend,String name) {
		Vertx.currentContext().owner().eventBus().publish("social.friend."+user,JsonObject.mapFrom(new Friend(friend,name,Presence.UNKNOWN,System.currentTimeMillis())));
	}

	private static void notifyInvite(Invite invite) {
		var bus = Vertx.currentContext().owner().eventBus();
		var payload = JsonObject.mapFrom(invite);
		bus.publish("social.invite."+invite.getFromUserId(),payload);
		if (!invite.getToUserId().isEmpty()) bus.publish("social.invite."+invite.getToUserId(),payload);
	}

	static <T> Publisher<T> updates(String address,Class<T> type) {
		var bus = Vertx.currentContext().owner().eventBus();
		return subscriber -> {
			var consumer = bus.<JsonObject>consumer(address);
			subscriber.onSubscribe(new Subscription() {
				long demand;
				boolean cancelled;
				public synchronized void request(long n) {
					if (cancelled) return;
					if (n<=0) {cancel(); subscriber.onError(new IllegalArgumentException("Positive demand required")); return;}
					demand = n > Long.MAX_VALUE-demand ? Long.MAX_VALUE : demand+n;
				}
				public synchronized void cancel() {if (!cancelled) {cancelled=true; consumer.unregister();}}
				{
					consumer.handler(message -> {
						synchronized (this) {
							if (cancelled || demand==0) return;
							if (demand!=Long.MAX_VALUE) demand--;
							subscriber.onNext(message.body().mapTo(type));
						}
					});
				}
			});
		};
	}
}
