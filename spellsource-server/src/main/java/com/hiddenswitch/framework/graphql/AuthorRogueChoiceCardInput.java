package com.hiddenswitch.framework.graphql;


public class AuthorRogueChoiceCardInput implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private java.lang.Long choiceId;
    private String name;
    private String cardType;
    private Integer manaCost;
    private Integer attack;
    private Integer hp;
    private String description;
    private String artSpriteNamed;

    public AuthorRogueChoiceCardInput() {
    }

    public AuthorRogueChoiceCardInput(java.lang.Long choiceId, String name, String cardType, Integer manaCost, Integer attack, Integer hp, String description, String artSpriteNamed) {
        this.choiceId = choiceId;
        this.name = name;
        this.cardType = cardType;
        this.manaCost = manaCost;
        this.attack = attack;
        this.hp = hp;
        this.description = description;
        this.artSpriteNamed = artSpriteNamed;
    }

    public java.lang.Long getChoiceId() {
        return choiceId;
    }
    public void setChoiceId(java.lang.Long choiceId) {
        this.choiceId = choiceId;
    }

    public String getName() {
        return name;
    }
    public void setName(String name) {
        this.name = name;
    }

    public String getCardType() {
        return cardType;
    }
    public void setCardType(String cardType) {
        this.cardType = cardType;
    }

    public Integer getManaCost() {
        return manaCost;
    }
    public void setManaCost(Integer manaCost) {
        this.manaCost = manaCost;
    }

    public Integer getAttack() {
        return attack;
    }
    public void setAttack(Integer attack) {
        this.attack = attack;
    }

    public Integer getHp() {
        return hp;
    }
    public void setHp(Integer hp) {
        this.hp = hp;
    }

    public String getDescription() {
        return description;
    }
    public void setDescription(String description) {
        this.description = description;
    }

    public String getArtSpriteNamed() {
        return artSpriteNamed;
    }
    public void setArtSpriteNamed(String artSpriteNamed) {
        this.artSpriteNamed = artSpriteNamed;
    }



    public static AuthorRogueChoiceCardInput.Builder builder() {
        return new AuthorRogueChoiceCardInput.Builder();
    }

    public static class Builder {

        private java.lang.Long choiceId;
        private String name;
        private String cardType;
        private Integer manaCost;
        private Integer attack;
        private Integer hp;
        private String description;
        private String artSpriteNamed;

        public Builder() {
        }

        public Builder setChoiceId(java.lang.Long choiceId) {
            this.choiceId = choiceId;
            return this;
        }

        public Builder setName(String name) {
            this.name = name;
            return this;
        }

        public Builder setCardType(String cardType) {
            this.cardType = cardType;
            return this;
        }

        public Builder setManaCost(Integer manaCost) {
            this.manaCost = manaCost;
            return this;
        }

        public Builder setAttack(Integer attack) {
            this.attack = attack;
            return this;
        }

        public Builder setHp(Integer hp) {
            this.hp = hp;
            return this;
        }

        public Builder setDescription(String description) {
            this.description = description;
            return this;
        }

        public Builder setArtSpriteNamed(String artSpriteNamed) {
            this.artSpriteNamed = artSpriteNamed;
            return this;
        }


        public AuthorRogueChoiceCardInput build() {
            return new AuthorRogueChoiceCardInput(choiceId, name, cardType, manaCost, attack, hp, description, artSpriteNamed);
        }

    }
}
