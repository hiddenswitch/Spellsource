package com.hiddenswitch.framework.impl;

import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.graphql.Friend;
import com.hiddenswitch.framework.graphql.Presence;
import io.vertx.core.Future;
import io.vertx.core.Vertx;
import io.vertx.ext.web.client.WebClient;
import io.vertx.sqlclient.Tuple;

import java.util.ArrayList;
import java.util.List;

/** Discover accounts using Steam's verified social graph. Sending a request still requires in-game consent. */
final class SteamFriends {
	static String webApiKey() {
		return Environment.getConfiguration().getSteam().getWebApiKey();
	}

	static Future<List<Friend>> linkedFriends(String userId) {
		return Environment.sqlClient().preparedQuery("""
				select f.federated_user_id from keycloak.federated_identity f
				join keycloak.realm r on r.id=f.realm_id
				where f.user_id=$1 and f.identity_provider='steam' and r.name='hiddenswitch'
				""").execute(Tuple.of(userId)).compose(rows -> {
			if (rows.size() == 0) return Future.failedFuture("Link your Steam account first.");
			String steamId = rows.iterator().next().getString(0);
			if (!steamId.matches("[0-9]{17}")) return Future.failedFuture("Invalid linked Steam identity.");
			String key = webApiKey();
			if (key == null || key.isBlank()) return Future.failedFuture("Steam friend discovery is unavailable.");
			var http = WebClient.create(Vertx.currentContext().owner());
			return http.getAbs("https://api.steampowered.com/ISteamUser/GetFriendList/v1/")
					.putHeader("x-webapi-key",key)
					.addQueryParam("steamid",steamId).addQueryParam("relationship","friend")
					.timeout(8000).send().eventually(() -> {http.close(); return Future.succeededFuture();})
					.compose(response -> {
						if (response.statusCode() == 401 || response.statusCode()==403) return Future.failedFuture("Steam did not share your friends list.");
						if (response.statusCode() != 200) return Future.failedFuture("Steam friend discovery is unavailable.");
						var ids = new ArrayList<String>();
						for (Object entry : response.bodyAsJsonObject().getJsonObject("friendslist").getJsonArray("friends")) {
							ids.add(((io.vertx.core.json.JsonObject)entry).getString("steamid"));
						}
						return Environment.sqlClient().preparedQuery("""
								select f.user_id,u.username from keycloak.federated_identity f
								join keycloak.user_entity u on u.id=f.user_id join keycloak.realm r on r.id=f.realm_id
								where f.identity_provider='steam' and r.name='hiddenswitch' and f.federated_user_id=any($1::text[])
								order by u.username
								""").execute(Tuple.of((Object)ids.toArray(String[]::new))).map(result -> {
							List<Friend> contacts = new ArrayList<>();
							for (var row : result) contacts.add(new Friend(row.getString(0),row.getString(1),Presence.UNKNOWN,0L));
							return contacts;
						});
					});
		});
	}
}
