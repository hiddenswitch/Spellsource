package com.hiddenswitch.framework.graphql;


public class AuthoringMatchSteerResult implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private String sessionId;
    private String gameId;
    private boolean applied;
    private AuthoringOpponentMode opponentMode;
    private int pendingBotActionsCount;
    private int turnNumber;
    private int activePlayerId;
    private String summary;
    private GameState gameState;

    public AuthoringMatchSteerResult() {
    }

    public AuthoringMatchSteerResult(String sessionId, String gameId, boolean applied, AuthoringOpponentMode opponentMode, int pendingBotActionsCount, int turnNumber, int activePlayerId, String summary, GameState gameState) {
        this.sessionId = sessionId;
        this.gameId = gameId;
        this.applied = applied;
        this.opponentMode = opponentMode;
        this.pendingBotActionsCount = pendingBotActionsCount;
        this.turnNumber = turnNumber;
        this.activePlayerId = activePlayerId;
        this.summary = summary;
        this.gameState = gameState;
    }

    public String getSessionId() {
        return sessionId;
    }
    public void setSessionId(String sessionId) {
        this.sessionId = sessionId;
    }

    public String getGameId() {
        return gameId;
    }
    public void setGameId(String gameId) {
        this.gameId = gameId;
    }

    public boolean getApplied() {
        return applied;
    }
    public void setApplied(boolean applied) {
        this.applied = applied;
    }

    public AuthoringOpponentMode getOpponentMode() {
        return opponentMode;
    }
    public void setOpponentMode(AuthoringOpponentMode opponentMode) {
        this.opponentMode = opponentMode;
    }

    public int getPendingBotActionsCount() {
        return pendingBotActionsCount;
    }
    public void setPendingBotActionsCount(int pendingBotActionsCount) {
        this.pendingBotActionsCount = pendingBotActionsCount;
    }

    public int getTurnNumber() {
        return turnNumber;
    }
    public void setTurnNumber(int turnNumber) {
        this.turnNumber = turnNumber;
    }

    public int getActivePlayerId() {
        return activePlayerId;
    }
    public void setActivePlayerId(int activePlayerId) {
        this.activePlayerId = activePlayerId;
    }

    public String getSummary() {
        return summary;
    }
    public void setSummary(String summary) {
        this.summary = summary;
    }

    public GameState getGameState() {
        return gameState;
    }
    public void setGameState(GameState gameState) {
        this.gameState = gameState;
    }



    public static AuthoringMatchSteerResult.Builder builder() {
        return new AuthoringMatchSteerResult.Builder();
    }

    public static class Builder {

        private String sessionId;
        private String gameId;
        private boolean applied;
        private AuthoringOpponentMode opponentMode;
        private int pendingBotActionsCount;
        private int turnNumber;
        private int activePlayerId;
        private String summary;
        private GameState gameState;

        public Builder() {
        }

        public Builder setSessionId(String sessionId) {
            this.sessionId = sessionId;
            return this;
        }

        public Builder setGameId(String gameId) {
            this.gameId = gameId;
            return this;
        }

        public Builder setApplied(boolean applied) {
            this.applied = applied;
            return this;
        }

        public Builder setOpponentMode(AuthoringOpponentMode opponentMode) {
            this.opponentMode = opponentMode;
            return this;
        }

        public Builder setPendingBotActionsCount(int pendingBotActionsCount) {
            this.pendingBotActionsCount = pendingBotActionsCount;
            return this;
        }

        public Builder setTurnNumber(int turnNumber) {
            this.turnNumber = turnNumber;
            return this;
        }

        public Builder setActivePlayerId(int activePlayerId) {
            this.activePlayerId = activePlayerId;
            return this;
        }

        public Builder setSummary(String summary) {
            this.summary = summary;
            return this;
        }

        public Builder setGameState(GameState gameState) {
            this.gameState = gameState;
            return this;
        }


        public AuthoringMatchSteerResult build() {
            return new AuthoringMatchSteerResult(sessionId, gameId, applied, opponentMode, pendingBotActionsCount, turnNumber, activePlayerId, summary, gameState);
        }

    }
}
