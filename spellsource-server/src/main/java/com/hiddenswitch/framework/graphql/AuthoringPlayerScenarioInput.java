package com.hiddenswitch.framework.graphql;


public class AuthoringPlayerScenarioInput implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private String heroClass;
    private String heroCardId;
    private String heroPowerCardId;
    private Integer hp;
    private Integer maxHp;
    private Integer armor;
    private Integer mana;
    private Integer maxMana;
    private java.util.List<String> handCardIds;
    private java.util.List<AuthoringBoardMinionInput> boardMinions;
    private java.util.List<String> deckCardIds;
    private java.util.List<String> graveyardCardIds;
    private java.util.List<String> equipmentCardIds;

    public AuthoringPlayerScenarioInput() {
    }

    public AuthoringPlayerScenarioInput(String heroClass, String heroCardId, String heroPowerCardId, Integer hp, Integer maxHp, Integer armor, Integer mana, Integer maxMana, java.util.List<String> handCardIds, java.util.List<AuthoringBoardMinionInput> boardMinions, java.util.List<String> deckCardIds, java.util.List<String> graveyardCardIds, java.util.List<String> equipmentCardIds) {
        this.heroClass = heroClass;
        this.heroCardId = heroCardId;
        this.heroPowerCardId = heroPowerCardId;
        this.hp = hp;
        this.maxHp = maxHp;
        this.armor = armor;
        this.mana = mana;
        this.maxMana = maxMana;
        this.handCardIds = handCardIds;
        this.boardMinions = boardMinions;
        this.deckCardIds = deckCardIds;
        this.graveyardCardIds = graveyardCardIds;
        this.equipmentCardIds = equipmentCardIds;
    }

    public String getHeroClass() {
        return heroClass;
    }
    public void setHeroClass(String heroClass) {
        this.heroClass = heroClass;
    }

    public String getHeroCardId() {
        return heroCardId;
    }
    public void setHeroCardId(String heroCardId) {
        this.heroCardId = heroCardId;
    }

    public String getHeroPowerCardId() {
        return heroPowerCardId;
    }
    public void setHeroPowerCardId(String heroPowerCardId) {
        this.heroPowerCardId = heroPowerCardId;
    }

    public Integer getHp() {
        return hp;
    }
    public void setHp(Integer hp) {
        this.hp = hp;
    }

    public Integer getMaxHp() {
        return maxHp;
    }
    public void setMaxHp(Integer maxHp) {
        this.maxHp = maxHp;
    }

    public Integer getArmor() {
        return armor;
    }
    public void setArmor(Integer armor) {
        this.armor = armor;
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

    public java.util.List<String> getHandCardIds() {
        return handCardIds;
    }
    public void setHandCardIds(java.util.List<String> handCardIds) {
        this.handCardIds = handCardIds;
    }

    public java.util.List<AuthoringBoardMinionInput> getBoardMinions() {
        return boardMinions;
    }
    public void setBoardMinions(java.util.List<AuthoringBoardMinionInput> boardMinions) {
        this.boardMinions = boardMinions;
    }

    public java.util.List<String> getDeckCardIds() {
        return deckCardIds;
    }
    public void setDeckCardIds(java.util.List<String> deckCardIds) {
        this.deckCardIds = deckCardIds;
    }

    public java.util.List<String> getGraveyardCardIds() {
        return graveyardCardIds;
    }
    public void setGraveyardCardIds(java.util.List<String> graveyardCardIds) {
        this.graveyardCardIds = graveyardCardIds;
    }

    public java.util.List<String> getEquipmentCardIds() {
        return equipmentCardIds;
    }
    public void setEquipmentCardIds(java.util.List<String> equipmentCardIds) {
        this.equipmentCardIds = equipmentCardIds;
    }



    public static AuthoringPlayerScenarioInput.Builder builder() {
        return new AuthoringPlayerScenarioInput.Builder();
    }

    public static class Builder {

        private String heroClass;
        private String heroCardId;
        private String heroPowerCardId;
        private Integer hp;
        private Integer maxHp;
        private Integer armor;
        private Integer mana;
        private Integer maxMana;
        private java.util.List<String> handCardIds;
        private java.util.List<AuthoringBoardMinionInput> boardMinions;
        private java.util.List<String> deckCardIds;
        private java.util.List<String> graveyardCardIds;
        private java.util.List<String> equipmentCardIds;

        public Builder() {
        }

        public Builder setHeroClass(String heroClass) {
            this.heroClass = heroClass;
            return this;
        }

        public Builder setHeroCardId(String heroCardId) {
            this.heroCardId = heroCardId;
            return this;
        }

        public Builder setHeroPowerCardId(String heroPowerCardId) {
            this.heroPowerCardId = heroPowerCardId;
            return this;
        }

        public Builder setHp(Integer hp) {
            this.hp = hp;
            return this;
        }

        public Builder setMaxHp(Integer maxHp) {
            this.maxHp = maxHp;
            return this;
        }

        public Builder setArmor(Integer armor) {
            this.armor = armor;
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

        public Builder setHandCardIds(java.util.List<String> handCardIds) {
            this.handCardIds = handCardIds;
            return this;
        }

        public Builder setBoardMinions(java.util.List<AuthoringBoardMinionInput> boardMinions) {
            this.boardMinions = boardMinions;
            return this;
        }

        public Builder setDeckCardIds(java.util.List<String> deckCardIds) {
            this.deckCardIds = deckCardIds;
            return this;
        }

        public Builder setGraveyardCardIds(java.util.List<String> graveyardCardIds) {
            this.graveyardCardIds = graveyardCardIds;
            return this;
        }

        public Builder setEquipmentCardIds(java.util.List<String> equipmentCardIds) {
            this.equipmentCardIds = equipmentCardIds;
            return this;
        }


        public AuthoringPlayerScenarioInput build() {
            return new AuthoringPlayerScenarioInput(heroClass, heroCardId, heroPowerCardId, hp, maxHp, armor, mana, maxMana, handCardIds, boardMinions, deckCardIds, graveyardCardIds, equipmentCardIds);
        }

    }
}
