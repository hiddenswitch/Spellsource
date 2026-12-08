package com.hiddenswitch.framework.schema.spellsource.tables.mappers;

import io.vertx.sqlclient.Row;
import java.util.function.Function;

public class RowMappers {

        private RowMappers(){}

        public static Function<Row,com.hiddenswitch.framework.schema.spellsource.tables.pojos.BannedDraftCards> getBannedDraftCardsMapper() {
                return row -> {
                        com.hiddenswitch.framework.schema.spellsource.tables.pojos.BannedDraftCards pojo = new com.hiddenswitch.framework.schema.spellsource.tables.pojos.BannedDraftCards();
                        pojo.setCardId(row.getString("card_id"));
                        return pojo;
                };
        }

        public static Function<Row,com.hiddenswitch.framework.schema.spellsource.tables.pojos.BotUsers> getBotUsersMapper() {
                return row -> {
                        com.hiddenswitch.framework.schema.spellsource.tables.pojos.BotUsers pojo = new com.hiddenswitch.framework.schema.spellsource.tables.pojos.BotUsers();
                        pojo.setId(row.getString("id"));
                        return pojo;
                };
        }

        public static Function<Row,com.hiddenswitch.framework.schema.spellsource.tables.pojos.Cards> getCardsMapper() {
                return row -> {
                        com.hiddenswitch.framework.schema.spellsource.tables.pojos.Cards pojo = new com.hiddenswitch.framework.schema.spellsource.tables.pojos.Cards();
                        pojo.setId(row.getString("id"));
                        pojo.setCreatedBy(row.getString("created_by"));
                        pojo.setUri(row.getString("uri"));
                        pojo.setBlocklyWorkspace(row.getJsonObject("blockly_workspace"));
                        pojo.setCardScript(row.getJsonObject("card_script"));
                        pojo.setCreatedAt(row.getOffsetDateTime("created_at"));
                        pojo.setLastModified(row.getOffsetDateTime("last_modified"));
                        pojo.setIsArchived(row.getBoolean("is_archived"));
                        pojo.setIsPublished(row.getBoolean("is_published"));
                        pojo.setSuccession(row.getLong("succession"));
                        return pojo;
                };
        }

        public static Function<Row,com.hiddenswitch.framework.schema.spellsource.tables.pojos.CardsInDeck> getCardsInDeckMapper() {
                return row -> {
                        com.hiddenswitch.framework.schema.spellsource.tables.pojos.CardsInDeck pojo = new com.hiddenswitch.framework.schema.spellsource.tables.pojos.CardsInDeck();
                        pojo.setId(row.getLong("id"));
                        pojo.setDeckId(row.getString("deck_id"));
                        pojo.setCardId(row.getString("card_id"));
                        return pojo;
                };
        }

        public static Function<Row,com.hiddenswitch.framework.schema.spellsource.tables.pojos.DeckPlayerAttributeTuples> getDeckPlayerAttributeTuplesMapper() {
                return row -> {
                        com.hiddenswitch.framework.schema.spellsource.tables.pojos.DeckPlayerAttributeTuples pojo = new com.hiddenswitch.framework.schema.spellsource.tables.pojos.DeckPlayerAttributeTuples();
                        pojo.setId(row.getLong("id"));
                        pojo.setDeckId(row.getString("deck_id"));
                        pojo.setAttribute(row.getInteger("attribute"));
                        pojo.setStringValue(row.getString("string_value"));
                        return pojo;
                };
        }

        public static Function<Row,com.hiddenswitch.framework.schema.spellsource.tables.pojos.DeckShares> getDeckSharesMapper() {
                return row -> {
                        com.hiddenswitch.framework.schema.spellsource.tables.pojos.DeckShares pojo = new com.hiddenswitch.framework.schema.spellsource.tables.pojos.DeckShares();
                        pojo.setDeckId(row.getString("deck_id"));
                        pojo.setShareRecipientId(row.getString("share_recipient_id"));
                        pojo.setTrashedByRecipient(row.getBoolean("trashed_by_recipient"));
                        return pojo;
                };
        }

        public static Function<Row,com.hiddenswitch.framework.schema.spellsource.tables.pojos.Decks> getDecksMapper() {
                return row -> {
                        com.hiddenswitch.framework.schema.spellsource.tables.pojos.Decks pojo = new com.hiddenswitch.framework.schema.spellsource.tables.pojos.Decks();
                        pojo.setId(row.getString("id"));
                        pojo.setCreatedBy(row.getString("created_by"));
                        pojo.setLastEditedBy(row.getString("last_edited_by"));
                        pojo.setName(row.getString("name"));
                        pojo.setHeroClass(row.getString("hero_class"));
                        pojo.setTrashed(row.getBoolean("trashed"));
                        pojo.setFormat(row.getString("format"));
                        pojo.setDeckType(row.getInteger("deck_type"));
                        pojo.setIsPremade(row.getBoolean("is_premade"));
                        pojo.setPermittedToDuplicate(row.getBoolean("permitted_to_duplicate"));
                        return pojo;
                };
        }

        public static Function<Row,com.hiddenswitch.framework.schema.spellsource.tables.pojos.Friends> getFriendsMapper() {
                return row -> {
                        com.hiddenswitch.framework.schema.spellsource.tables.pojos.Friends pojo = new com.hiddenswitch.framework.schema.spellsource.tables.pojos.Friends();
                        pojo.setId(row.getString("id"));
                        pojo.setFriend(row.getString("friend"));
                        pojo.setCreatedAt(row.getOffsetDateTime("created_at"));
                        return pojo;
                };
        }

        public static Function<Row,com.hiddenswitch.framework.schema.spellsource.tables.pojos.GameUsers> getGameUsersMapper() {
                return row -> {
                        com.hiddenswitch.framework.schema.spellsource.tables.pojos.GameUsers pojo = new com.hiddenswitch.framework.schema.spellsource.tables.pojos.GameUsers();
                        pojo.setPlayerIndex(row.getShort("player_index"));
                        pojo.setGameId(row.getLong("game_id"));
                        pojo.setUserId(row.getString("user_id"));
                        pojo.setDeckId(row.getString("deck_id"));
                        pojo.setVictoryStatus(java.util.Arrays.stream(com.hiddenswitch.framework.schema.spellsource.enums.GameUserVictoryEnum.values()).filter(td -> td.getLiteral().equals(row.getString("victory_status"))).findFirst().orElse(null));
                        return pojo;
                };
        }

        public static Function<Row,com.hiddenswitch.framework.schema.spellsource.tables.pojos.Games> getGamesMapper() {
                return row -> {
                        com.hiddenswitch.framework.schema.spellsource.tables.pojos.Games pojo = new com.hiddenswitch.framework.schema.spellsource.tables.pojos.Games();
                        pojo.setId(row.getLong("id"));
                        pojo.setStatus(java.util.Arrays.stream(com.hiddenswitch.framework.schema.spellsource.enums.GameStateEnum.values()).filter(td -> td.getLiteral().equals(row.getString("status"))).findFirst().orElse(null));
                        pojo.setGitHash(row.getString("git_hash"));
                        pojo.setTrace(row.getJsonObject("trace"));
                        pojo.setCreatedAt(row.getOffsetDateTime("created_at"));
                        return pojo;
                };
        }

        public static Function<Row,com.hiddenswitch.framework.schema.spellsource.tables.pojos.Guests> getGuestsMapper() {
                return row -> {
                        com.hiddenswitch.framework.schema.spellsource.tables.pojos.Guests pojo = new com.hiddenswitch.framework.schema.spellsource.tables.pojos.Guests();
                        pojo.setId(row.getLong("id"));
                        pojo.setUserId(row.getString("user_id"));
                        return pojo;
                };
        }

        public static Function<Row,com.hiddenswitch.framework.schema.spellsource.tables.pojos.HardRemovalCards> getHardRemovalCardsMapper() {
                return row -> {
                        com.hiddenswitch.framework.schema.spellsource.tables.pojos.HardRemovalCards pojo = new com.hiddenswitch.framework.schema.spellsource.tables.pojos.HardRemovalCards();
                        pojo.setCardId(row.getString("card_id"));
                        return pojo;
                };
        }

        public static Function<Row,com.hiddenswitch.framework.schema.spellsource.tables.pojos.MatchmakingQueues> getMatchmakingQueuesMapper() {
                return row -> {
                        com.hiddenswitch.framework.schema.spellsource.tables.pojos.MatchmakingQueues pojo = new com.hiddenswitch.framework.schema.spellsource.tables.pojos.MatchmakingQueues();
                        pojo.setId(row.getString("id"));
                        pojo.setName(row.getString("name"));
                        pojo.setBotOpponent(row.getBoolean("bot_opponent"));
                        pojo.setPrivateLobby(row.getBoolean("private_lobby"));
                        pojo.setStartsAutomatically(row.getBoolean("starts_automatically"));
                        pojo.setStillConnectedTimeout(row.getLong("still_connected_timeout"));
                        pojo.setEmptyLobbyTimeout(row.getLong("empty_lobby_timeout"));
                        pojo.setAwaitingLobbyTimeout(row.getLong("awaiting_lobby_timeout"));
                        pojo.setOnce(row.getBoolean("once"));
                        pojo.setAutomaticallyClose(row.getBoolean("automatically_close"));
                        pojo.setLobbySize(row.getInteger("lobby_size"));
                        pojo.setQueueCreatedAt(row.getOffsetDateTime("queue_created_at"));
                        return pojo;
                };
        }

        public static Function<Row,com.hiddenswitch.framework.schema.spellsource.tables.pojos.MatchmakingTickets> getMatchmakingTicketsMapper() {
                return row -> {
                        com.hiddenswitch.framework.schema.spellsource.tables.pojos.MatchmakingTickets pojo = new com.hiddenswitch.framework.schema.spellsource.tables.pojos.MatchmakingTickets();
                        pojo.setTicketId(row.getLong("ticket_id"));
                        pojo.setQueueId(row.getString("queue_id"));
                        pojo.setUserId(row.getString("user_id"));
                        pojo.setDeckId(row.getString("deck_id"));
                        pojo.setBotDeckId(row.getString("bot_deck_id"));
                        pojo.setCreatedAt(row.getOffsetDateTime("created_at"));
                        return pojo;
                };
        }

        public static Function<Row,com.hiddenswitch.framework.schema.spellsource.tables.pojos.PublishedCards> getPublishedCardsMapper() {
                return row -> {
                        com.hiddenswitch.framework.schema.spellsource.tables.pojos.PublishedCards pojo = new com.hiddenswitch.framework.schema.spellsource.tables.pojos.PublishedCards();
                        pojo.setId(row.getString("id"));
                        pojo.setSuccession(row.getLong("succession"));
                        return pojo;
                };
        }

        public static Function<Row,com.hiddenswitch.framework.schema.spellsource.tables.pojos.RogueChoice> getRogueChoiceMapper() {
                return row -> {
                        com.hiddenswitch.framework.schema.spellsource.tables.pojos.RogueChoice pojo = new com.hiddenswitch.framework.schema.spellsource.tables.pojos.RogueChoice();
                        pojo.setId(row.getLong("id"));
                        pojo.setRogueRun(row.getLong("rogue_run"));
                        // Omitting unrecognized type DataType [ t=ARRAY; p=0; s=0; u="pg_catalog"."_text"; j=null ] (java.lang.String[]) for column cards!
                        pojo.setCanPick(row.getInteger("can_pick"));
                        pojo.setIndex(row.getInteger("index"));
                        pojo.setCanReroll(row.getBoolean("can_reroll"));
                        pojo.setRepopulate(row.getBoolean("repopulate"));
                        pojo.setType(java.util.Arrays.stream(com.hiddenswitch.framework.schema.spellsource.enums.RogueChoiceType.values()).filter(td -> td.getLiteral().equals(row.getString("type"))).findFirst().orElse(null));
                        pojo.setPackSize(row.getInteger("pack_size"));
                        return pojo;
                };
        }

        public static Function<Row,com.hiddenswitch.framework.schema.spellsource.tables.pojos.RogueRun> getRogueRunMapper() {
                return row -> {
                        com.hiddenswitch.framework.schema.spellsource.tables.pojos.RogueRun pojo = new com.hiddenswitch.framework.schema.spellsource.tables.pojos.RogueRun();
                        pojo.setId(row.getLong("id"));
                        pojo.setPlayer(row.getString("player"));
                        pojo.setStartedAt(row.getOffsetDateTime("started_at"));
                        pojo.setEndedAt(row.getOffsetDateTime("ended_at"));
                        pojo.setHeroClass(row.getString("hero_class"));
                        pojo.setDeck(row.getString("deck"));
                        pojo.setBossesDefeated(row.getInteger("bosses_defeated"));
                        pojo.setState(java.util.Arrays.stream(com.hiddenswitch.framework.schema.spellsource.enums.RogueRunState.values()).filter(td -> td.getLiteral().equals(row.getString("state"))).findFirst().orElse(null));
                        pojo.setGame(row.getLong("game"));
                        pojo.setOpponentDeck(row.getString("opponent_deck"));
                        pojo.setSeed(row.getLong("seed"));
                        pojo.setSeedState(row.getLong("seed_state"));
                        pojo.setGold(row.getInteger("gold"));
                        pojo.setLives(row.getInteger("lives"));
                        return pojo;
                };
        }

}
