package com.hiddenswitch.framework.graphql;


public class AuthoringMatchConnection implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private String sessionId;
    private String gameId;
    private String playerKey;
    private String playerSecret;
    private String activeRevisionId;
    private AuthoringSnapshotCompatibilityMode appliedCompatibilityTier;
    private String behavioralDiffSummary;
    private int turnNumber;
    private int activePlayerId;
    private GameState gameState;
    private GameActions actions;
    private GameOver gameOver;

    public AuthoringMatchConnection() {
    }

    public AuthoringMatchConnection(String sessionId, String gameId, String playerKey, String playerSecret, String activeRevisionId, AuthoringSnapshotCompatibilityMode appliedCompatibilityTier, String behavioralDiffSummary, int turnNumber, int activePlayerId, GameState gameState) {
        this(sessionId, gameId, playerKey, playerSecret, activeRevisionId, appliedCompatibilityTier, behavioralDiffSummary, turnNumber, activePlayerId, gameState, null, null);
    }

    public AuthoringMatchConnection(String sessionId, String gameId, String playerKey, String playerSecret, String activeRevisionId, AuthoringSnapshotCompatibilityMode appliedCompatibilityTier, String behavioralDiffSummary, int turnNumber, int activePlayerId, GameState gameState, GameActions actions, GameOver gameOver) {
        this.sessionId = sessionId;
        this.gameId = gameId;
        this.playerKey = playerKey;
        this.playerSecret = playerSecret;
        this.activeRevisionId = activeRevisionId;
        this.appliedCompatibilityTier = appliedCompatibilityTier;
        this.behavioralDiffSummary = behavioralDiffSummary;
        this.turnNumber = turnNumber;
        this.activePlayerId = activePlayerId;
        this.gameState = gameState;
        this.actions = actions;
        this.gameOver = gameOver;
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

    public String getPlayerKey() {
        return playerKey;
    }
    public void setPlayerKey(String playerKey) {
        this.playerKey = playerKey;
    }

    public String getPlayerSecret() {
        return playerSecret;
    }
    public void setPlayerSecret(String playerSecret) {
        this.playerSecret = playerSecret;
    }

    public String getActiveRevisionId() {
        return activeRevisionId;
    }
    public void setActiveRevisionId(String activeRevisionId) {
        this.activeRevisionId = activeRevisionId;
    }

    public AuthoringSnapshotCompatibilityMode getAppliedCompatibilityTier() {
        return appliedCompatibilityTier;
    }
    public void setAppliedCompatibilityTier(AuthoringSnapshotCompatibilityMode appliedCompatibilityTier) {
        this.appliedCompatibilityTier = appliedCompatibilityTier;
    }

    public String getBehavioralDiffSummary() {
        return behavioralDiffSummary;
    }
    public void setBehavioralDiffSummary(String behavioralDiffSummary) {
        this.behavioralDiffSummary = behavioralDiffSummary;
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

    public GameState getGameState() {
        return gameState;
    }
    public void setGameState(GameState gameState) {
        this.gameState = gameState;
    }

    public GameActions getActions() {
        return actions;
    }
    public void setActions(GameActions actions) {
        this.actions = actions;
    }

    public GameOver getGameOver() {
        return gameOver;
    }
    public void setGameOver(GameOver gameOver) {
        this.gameOver = gameOver;
    }



    public static AuthoringMatchConnection.Builder builder() {
        return new AuthoringMatchConnection.Builder();
    }

    public static class Builder {

        private String sessionId;
        private String gameId;
        private String playerKey;
        private String playerSecret;
        private String activeRevisionId;
        private AuthoringSnapshotCompatibilityMode appliedCompatibilityTier;
        private String behavioralDiffSummary;
        private int turnNumber;
        private int activePlayerId;
        private GameState gameState;
        private GameActions actions;
        private GameOver gameOver;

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

        public Builder setPlayerKey(String playerKey) {
            this.playerKey = playerKey;
            return this;
        }

        public Builder setPlayerSecret(String playerSecret) {
            this.playerSecret = playerSecret;
            return this;
        }

        public Builder setActiveRevisionId(String activeRevisionId) {
            this.activeRevisionId = activeRevisionId;
            return this;
        }

        public Builder setAppliedCompatibilityTier(AuthoringSnapshotCompatibilityMode appliedCompatibilityTier) {
            this.appliedCompatibilityTier = appliedCompatibilityTier;
            return this;
        }

        public Builder setBehavioralDiffSummary(String behavioralDiffSummary) {
            this.behavioralDiffSummary = behavioralDiffSummary;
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

        public Builder setGameState(GameState gameState) {
            this.gameState = gameState;
            return this;
        }

        public Builder setActions(GameActions actions) {
            this.actions = actions;
            return this;
        }

        public Builder setGameOver(GameOver gameOver) {
            this.gameOver = gameOver;
            return this;
        }


        public AuthoringMatchConnection build() {
            return new AuthoringMatchConnection(sessionId, gameId, playerKey, playerSecret, activeRevisionId, appliedCompatibilityTier, behavioralDiffSummary, turnNumber, activePlayerId, gameState, actions, gameOver);
        }

    }
}
