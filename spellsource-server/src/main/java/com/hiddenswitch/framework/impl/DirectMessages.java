package com.hiddenswitch.framework.impl;

import com.hiddenswitch.framework.Accounts;
import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.graphql.ChatMessage;
import io.vertx.core.Future;
import io.vertx.sqlclient.Row;
import io.vertx.sqlclient.Tuple;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

final class DirectMessages {
	private static final String MUTUAL_FRIENDS = """
			exists (select 1 from spellsource.friends where id = $1 and friend = $2)
			and exists (select 1 from spellsource.friends where id = $2 and friend = $1)
			""";

	static Future<List<ChatMessage>> history(String friendId) {
		var user = Accounts.userId();
		if (user == null) return Future.failedFuture("Sign in to read messages");
		var query = """
				select * from (
				    select id, sender, recipient, message from spellsource.direct_messages
				    where least(sender, recipient) = least($1::text, $2::text)
				    and greatest(sender, recipient) = greatest($1::text, $2::text)
				    and %s order by id desc limit 50
				) recent order by id
				""".formatted(MUTUAL_FRIENDS);
		return Environment.sqlClient().preparedQuery(query).execute(Tuple.of(user, friendId)).map(rows -> {
			List<ChatMessage> messages = new ArrayList<>();
			rows.forEach(row -> messages.add(toMessage(row)));
			return messages;
		});
	}

	static Future<ChatMessage> send(String friendId, String message, String clientMessageId) {
		var user = Accounts.userId();
		if (user == null) return Future.failedFuture("Sign in to send messages");
		if (message == null || message.isBlank() || message.codePointCount(0, message.length()) > 2000)
			return Future.failedFuture("Messages must contain 1 to 2000 characters");
		UUID request;
		try {
			request = UUID.fromString(clientMessageId);
		} catch (IllegalArgumentException e) {
			return Future.failedFuture("Invalid client message ID");
		}
		var query = """
				insert into spellsource.direct_messages as m (sender, recipient, client_message_id, message)
				select $1::text, $2::text, $3::uuid, $4::text where %s
				on conflict (sender, client_message_id) do update set message = excluded.message
				where m.recipient = excluded.recipient and m.message = excluded.message
				returning id, sender, recipient, message
				""".formatted(MUTUAL_FRIENDS);
		return Environment.sqlClient().preparedQuery(query).execute(Tuple.of(user, friendId, request, message))
				.compose(rows -> rows.size() == 0 ? Future.failedFuture("Message could not be sent")
						: Future.succeededFuture(toMessage(rows.iterator().next())))
				.onSuccess(sent -> {
					var bus = io.vertx.core.Vertx.currentContext().owner().eventBus();
					var event = io.vertx.core.json.JsonObject.mapFrom(sent);
					bus.publish("chat.message." + user, event);
					bus.publish("chat.message." + friendId, event);
				});
	}

	private static ChatMessage toMessage(Row row) {
		return new ChatMessage(Long.toString(row.getLong("id")), row.getString("sender"), row.getString("recipient"), row.getString("message"));
	}
}
