package com.hiddenswitch.framework.graphql;


public class AuthoringRogueEncounterInput implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private String bossHeroCardId;
    private String bossHeroClass;
    private String bossHeroPowerCardId;
    private String scalingEnchantmentCardId;
    private java.util.List<String> bossDeckCardIds;
    private String playerHeroClass;
    private java.util.List<String> playerDeckCardIds;
    private java.util.List<String> playerEquipmentCardIds;
    private java.lang.Long seed;

    public AuthoringRogueEncounterInput() {
    }

    public AuthoringRogueEncounterInput(String bossHeroCardId, String bossHeroClass, String bossHeroPowerCardId, String scalingEnchantmentCardId, java.util.List<String> bossDeckCardIds, String playerHeroClass, java.util.List<String> playerDeckCardIds, java.util.List<String> playerEquipmentCardIds, java.lang.Long seed) {
        this.bossHeroCardId = bossHeroCardId;
        this.bossHeroClass = bossHeroClass;
        this.bossHeroPowerCardId = bossHeroPowerCardId;
        this.scalingEnchantmentCardId = scalingEnchantmentCardId;
        this.bossDeckCardIds = bossDeckCardIds;
        this.playerHeroClass = playerHeroClass;
        this.playerDeckCardIds = playerDeckCardIds;
        this.playerEquipmentCardIds = playerEquipmentCardIds;
        this.seed = seed;
    }

    public String getBossHeroCardId() {
        return bossHeroCardId;
    }
    public void setBossHeroCardId(String bossHeroCardId) {
        this.bossHeroCardId = bossHeroCardId;
    }

    public String getBossHeroClass() {
        return bossHeroClass;
    }
    public void setBossHeroClass(String bossHeroClass) {
        this.bossHeroClass = bossHeroClass;
    }

    public String getBossHeroPowerCardId() {
        return bossHeroPowerCardId;
    }
    public void setBossHeroPowerCardId(String bossHeroPowerCardId) {
        this.bossHeroPowerCardId = bossHeroPowerCardId;
    }

    public String getScalingEnchantmentCardId() {
        return scalingEnchantmentCardId;
    }
    public void setScalingEnchantmentCardId(String scalingEnchantmentCardId) {
        this.scalingEnchantmentCardId = scalingEnchantmentCardId;
    }

    public java.util.List<String> getBossDeckCardIds() {
        return bossDeckCardIds;
    }
    public void setBossDeckCardIds(java.util.List<String> bossDeckCardIds) {
        this.bossDeckCardIds = bossDeckCardIds;
    }

    public String getPlayerHeroClass() {
        return playerHeroClass;
    }
    public void setPlayerHeroClass(String playerHeroClass) {
        this.playerHeroClass = playerHeroClass;
    }

    public java.util.List<String> getPlayerDeckCardIds() {
        return playerDeckCardIds;
    }
    public void setPlayerDeckCardIds(java.util.List<String> playerDeckCardIds) {
        this.playerDeckCardIds = playerDeckCardIds;
    }

    public java.util.List<String> getPlayerEquipmentCardIds() {
        return playerEquipmentCardIds;
    }
    public void setPlayerEquipmentCardIds(java.util.List<String> playerEquipmentCardIds) {
        this.playerEquipmentCardIds = playerEquipmentCardIds;
    }

    public java.lang.Long getSeed() {
        return seed;
    }
    public void setSeed(java.lang.Long seed) {
        this.seed = seed;
    }



    public static AuthoringRogueEncounterInput.Builder builder() {
        return new AuthoringRogueEncounterInput.Builder();
    }

    public static class Builder {

        private String bossHeroCardId;
        private String bossHeroClass;
        private String bossHeroPowerCardId;
        private String scalingEnchantmentCardId;
        private java.util.List<String> bossDeckCardIds;
        private String playerHeroClass;
        private java.util.List<String> playerDeckCardIds;
        private java.util.List<String> playerEquipmentCardIds;
        private java.lang.Long seed;

        public Builder() {
        }

        public Builder setBossHeroCardId(String bossHeroCardId) {
            this.bossHeroCardId = bossHeroCardId;
            return this;
        }

        public Builder setBossHeroClass(String bossHeroClass) {
            this.bossHeroClass = bossHeroClass;
            return this;
        }

        public Builder setBossHeroPowerCardId(String bossHeroPowerCardId) {
            this.bossHeroPowerCardId = bossHeroPowerCardId;
            return this;
        }

        public Builder setScalingEnchantmentCardId(String scalingEnchantmentCardId) {
            this.scalingEnchantmentCardId = scalingEnchantmentCardId;
            return this;
        }

        public Builder setBossDeckCardIds(java.util.List<String> bossDeckCardIds) {
            this.bossDeckCardIds = bossDeckCardIds;
            return this;
        }

        public Builder setPlayerHeroClass(String playerHeroClass) {
            this.playerHeroClass = playerHeroClass;
            return this;
        }

        public Builder setPlayerDeckCardIds(java.util.List<String> playerDeckCardIds) {
            this.playerDeckCardIds = playerDeckCardIds;
            return this;
        }

        public Builder setPlayerEquipmentCardIds(java.util.List<String> playerEquipmentCardIds) {
            this.playerEquipmentCardIds = playerEquipmentCardIds;
            return this;
        }

        public Builder setSeed(java.lang.Long seed) {
            this.seed = seed;
            return this;
        }


        public AuthoringRogueEncounterInput build() {
            return new AuthoringRogueEncounterInput(bossHeroCardId, bossHeroClass, bossHeroPowerCardId, scalingEnchantmentCardId, bossDeckCardIds, playerHeroClass, playerDeckCardIds, playerEquipmentCardIds, seed);
        }

    }
}
