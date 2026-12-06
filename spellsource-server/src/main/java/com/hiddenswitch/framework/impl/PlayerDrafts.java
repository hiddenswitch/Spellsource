package com.hiddenswitch.framework.impl;

import com.hiddenswitch.framework.Accounts;
import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.graphql.DraftState;
import com.hiddenswitch.framework.graphql.Entity;
import com.hiddenswitch.spellsource.draft.DraftContext;
import com.hiddenswitch.spellsource.draft.DraftStatus;
import com.hiddenswitch.spellsource.draft.PublicDraftState;
import io.vertx.core.Future;
import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import io.vertx.sqlclient.SqlConnection;
import io.vertx.sqlclient.Tuple;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.cards.Card;
import net.demilich.metastone.game.cards.CardCatalogue;

import java.util.UUID;
import java.util.function.Function;

final class PlayerDrafts {
	enum Action { READ, START, RETIRE, HERO, CARD }

	static Future<DraftState> run(CardCatalogue catalogue, Action action, int index, Integer expectedRound) {
		var user = Accounts.userId();
		if (user == null) return Future.failedFuture("Sign in to draft");
		if (catalogue == null) return Future.failedFuture("Card catalogue is unavailable");
		return Environment.transactionPool().withTransaction(conn -> conn.preparedQuery("""
				insert into spellsource.draft_sessions(user_id) values ($1) on conflict do nothing
				""").execute(Tuple.of(user)).compose(v -> conn.preparedQuery("""
				select public_state, card_choices from spellsource.draft_sessions where user_id = $1 for update
				""").execute(Tuple.of(user))).compose(rows -> {
			var row = rows.iterator().next();
			var ctx = new DraftContext(catalogue);
			var saved = row.getJsonObject("public_state");
			if (saved != null) {
				ctx.setPublicState(saved.mapTo(PublicDraftState.class));
				var rounds = row.getJsonArray("card_choices");
				if (rounds != null) ctx.getPrivateState().setCards(rounds.stream().map(r ->
						((JsonArray) r).stream().map(String.class::cast).toList()).toList());
			}
			var state = ctx.getPublicState();
			Future<?> deckChange = Future.succeededFuture();
			switch (action) {
				case START -> {
					if (state.getStatus() != DraftStatus.NOT_STARTED && state.getStatus() != DraftStatus.RETIRED)
						return view(conn, catalogue, state);
					ctx.setPublicState(new PublicDraftState());
					ctx.getPublicState().setDeckId(UUID.randomUUID().toString());
					ctx.getLogic().initializeDraft();
				}
				case RETIRE -> {
					state.setStatus(DraftStatus.RETIRED);
					deckChange = conn.preparedQuery("update spellsource.decks set trashed=true where id=$1 and created_by=$2")
							.execute(Tuple.of(state.getDeckId(), user));
				}
				case HERO -> {
					if (state.getStatus() != DraftStatus.SELECT_HERO || index < 0 || index >= state.getHeroClassChoices().size())
						return Future.failedFuture("Choose an available hero");
					ctx.getLogic().startDraft(state.getHeroClassChoices().get(index));
					deckChange = conn.preparedQuery("""
							insert into spellsource.decks(id,created_by,last_edited_by,name,hero_class,format,deck_type)
							values ($1,$2,$2,'Draft',$3,'Spellsource',0)
							""").execute(Tuple.of(state.getDeckId(), user, state.getHeroClass()));
				}
				case CARD -> {
					if (expectedRound != null && expectedRound != state.getDraftIndex())
						return Future.failedFuture("Draft round changed");
					ctx.getLogic().selectCard(index);
					var cards = state.getSelectedCards();
					deckChange = conn.preparedQuery("insert into spellsource.cards_in_deck(deck_id, card_id) values ($1,$2)")
							.execute(Tuple.of(state.getDeckId(), cards.get(cards.size()-1)));
				}
				case READ -> { return view(conn, catalogue, state); }
			}
			var current = ctx.getPublicState();
			var choices = ctx.getPrivateState().getCards();
			return deckChange.compose(v -> conn.preparedQuery("""
					update spellsource.draft_sessions set public_state=$2, card_choices=$3 where user_id=$1
					""").execute(Tuple.of(user, JsonObject.mapFrom(current), choices == null ? null : new JsonArray(choices))))
					.compose(v -> view(conn, catalogue, current));
		}));
	}

	private static Future<DraftState> view(SqlConnection conn, CardCatalogue catalogue, PublicDraftState state) {
		var game = new GameContext(catalogue, catalogue.spellsource());
		Function<Card, Entity> entity = card -> GraphQLQueryResolverImpl.protoToGraphqlEntity(ModelConversions.getEntity(game, card, 0).build());
		var heroChoices = state.getHeroClassChoices().stream().map(catalogue::getHeroCard).map(entity).toList();
		var cardChoices = state.getCurrentCardChoices().stream().map(catalogue::getCardById).map(entity).toList();
		var hero = state.getHeroClass() == null ? null : entity.apply(catalogue.getHeroCard(state.getHeroClass()));
		var status = state.getStatus() == DraftStatus.NOT_STARTED ? DraftStatus.RETIRED : state.getStatus();
		return conn.preparedQuery("""
				select count(*) filter (where victory_status='WON') as wins,
				       count(*) filter (where victory_status in ('LOST','CONCEDED','DISCONNECTED')) as losses
				from spellsource.game_users where deck_id=$1
				""").execute(Tuple.of(state.getDeckId())).map(rows -> {
			var totals = rows.iterator().next();
			return new DraftState(state.getCardsRemaining(), cardChoices, state.getDeckId() == null ? "" : state.getDeckId(),
					state.getDraftIndex(), hero, heroChoices, totals.getLong("losses").intValue(), state.getSelectedCards(),
					com.hiddenswitch.framework.graphql.DraftStatus.valueOf(status.name()), totals.getLong("wins").intValue());
		});
	}
}
