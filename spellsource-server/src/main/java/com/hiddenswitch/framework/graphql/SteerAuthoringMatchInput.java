package com.hiddenswitch.framework.graphql;


public class SteerAuthoringMatchInput implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private String sessionId;
    private String gameId;
    private AuthoringSteerCommandType command;
    private Integer playerIndex;
    private String cardId;
    private String cardDescJson;
    private AuthoringSteerZone zone;
    private Integer mana;
    private Integer maxMana;
    private Integer hp;
    private Integer armor;
    private Integer targetEntityId;
    private Integer damage;
    private Boolean destroy;
    private AuthoringOpponentMode opponentMode;
    private Integer forcedActionIndex;

    public SteerAuthoringMatchInput() {
    }

    public SteerAuthoringMatchInput(String sessionId, String gameId, AuthoringSteerCommandType command, Integer playerIndex, String cardId, String cardDescJson, AuthoringSteerZone zone, Integer mana, Integer maxMana, Integer hp, Integer armor, Integer targetEntityId, Integer damage, Boolean destroy, AuthoringOpponentMode opponentMode, Integer forcedActionIndex) {
        this.sessionId = sessionId;
        this.gameId = gameId;
        this.command = command;
        this.playerIndex = playerIndex;
        this.cardId = cardId;
        this.cardDescJson = cardDescJson;
        this.zone = zone;
        this.mana = mana;
        this.maxMana = maxMana;
        this.hp = hp;
        this.armor = armor;
        this.targetEntityId = targetEntityId;
        this.damage = damage;
        this.destroy = destroy;
        this.opponentMode = opponentMode;
        this.forcedActionIndex = forcedActionIndex;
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

    public AuthoringSteerCommandType getCommand() {
        return command;
    }
    public void setCommand(AuthoringSteerCommandType command) {
        this.command = command;
    }

    public Integer getPlayerIndex() {
        return playerIndex;
    }
    public void setPlayerIndex(Integer playerIndex) {
        this.playerIndex = playerIndex;
    }

    public String getCardId() {
        return cardId;
    }
    public void setCardId(String cardId) {
        this.cardId = cardId;
    }

    public String getCardDescJson() {
        return cardDescJson;
    }
    public void setCardDescJson(String cardDescJson) {
        this.cardDescJson = cardDescJson;
    }

    public AuthoringSteerZone getZone() {
        return zone;
    }
    public void setZone(AuthoringSteerZone zone) {
        this.zone = zone;
    }

    public Integer getMana() {
        return mana;
    }
    public void setMana(Integer mana) {
        this.mana = mana;
    }

    public Integer getMaxMana() {
        return maxMana;
    }
    public void setMaxMana(Integer maxMana) {
        this.maxMana = maxMana;
    }

    public Integer getHp() {
        return hp;
    }
    public void setHp(Integer hp) {
        this.hp = hp;
    }

    public Integer getArmor() {
        return armor;
    }
    public void setArmor(Integer armor) {
        this.armor = armor;
    }

    public Integer getTargetEntityId() {
        return targetEntityId;
    }
    public void setTargetEntityId(Integer targetEntityId) {
        this.targetEntityId = targetEntityId;
    }

    public Integer getDamage() {
        return damage;
    }
    public void setDamage(Integer damage) {
        this.damage = damage;
    }

    public Boolean getDestroy() {
        return destroy;
    }
    public void setDestroy(Boolean destroy) {
        this.destroy = destroy;
    }

    public AuthoringOpponentMode getOpponentMode() {
        return opponentMode;
    }
    public void setOpponentMode(AuthoringOpponentMode opponentMode) {
        this.opponentMode = opponentMode;
    }

    public Integer getForcedActionIndex() {
        return forcedActionIndex;
    }
    public void setForcedActionIndex(Integer forcedActionIndex) {
        this.forcedActionIndex = forcedActionIndex;
    }



    public static SteerAuthoringMatchInput.Builder builder() {
        return new SteerAuthoringMatchInput.Builder();
    }

    public static class Builder {

        private String sessionId;
        private String gameId;
        private AuthoringSteerCommandType command;
        private Integer playerIndex;
        private String cardId;
        private String cardDescJson;
        private AuthoringSteerZone zone;
        private Integer mana;
        private Integer maxMana;
        private Integer hp;
        private Integer armor;
        private Integer targetEntityId;
        private Integer damage;
        private Boolean destroy;
        private AuthoringOpponentMode opponentMode;
        private Integer forcedActionIndex;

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

        public Builder setCommand(AuthoringSteerCommandType command) {
            this.command = command;
            return this;
        }

        public Builder setPlayerIndex(Integer playerIndex) {
            this.playerIndex = playerIndex;
            return this;
        }

        public Builder setCardId(String cardId) {
            this.cardId = cardId;
            return this;
        }

        public Builder setCardDescJson(String cardDescJson) {
            this.cardDescJson = cardDescJson;
            return this;
        }

        public Builder setZone(AuthoringSteerZone zone) {
            this.zone = zone;
            return this;
        }

        public Builder setMana(Integer mana) {
            this.mana = mana;
            return this;
        }

        public Builder setMaxMana(Integer maxMana) {
            this.maxMana = maxMana;
            return this;
        }

        public Builder setHp(Integer hp) {
            this.hp = hp;
            return this;
        }

        public Builder setArmor(Integer armor) {
            this.armor = armor;
            return this;
        }

        public Builder setTargetEntityId(Integer targetEntityId) {
            this.targetEntityId = targetEntityId;
            return this;
        }

        public Builder setDamage(Integer damage) {
            this.damage = damage;
            return this;
        }

        public Builder setDestroy(Boolean destroy) {
            this.destroy = destroy;
            return this;
        }

        public Builder setOpponentMode(AuthoringOpponentMode opponentMode) {
            this.opponentMode = opponentMode;
            return this;
        }

        public Builder setForcedActionIndex(Integer forcedActionIndex) {
            this.forcedActionIndex = forcedActionIndex;
            return this;
        }


        public SteerAuthoringMatchInput build() {
            return new SteerAuthoringMatchInput(sessionId, gameId, command, playerIndex, cardId, cardDescJson, zone, mana, maxMana, hp, armor, targetEntityId, damage, destroy, opponentMode, forcedActionIndex);
        }

    }
}
