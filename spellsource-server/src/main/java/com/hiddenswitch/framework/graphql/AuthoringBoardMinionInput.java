package com.hiddenswitch.framework.graphql;


public class AuthoringBoardMinionInput implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private String cardId;
    private Integer attack;
    private Integer hp;
    private java.lang.Object attributes;

    public AuthoringBoardMinionInput() {
    }

    public AuthoringBoardMinionInput(String cardId, Integer attack, Integer hp, java.lang.Object attributes) {
        this.cardId = cardId;
        this.attack = attack;
        this.hp = hp;
        this.attributes = attributes;
    }

    public String getCardId() {
        return cardId;
    }
    public void setCardId(String cardId) {
        this.cardId = cardId;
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

    public java.lang.Object getAttributes() {
        return attributes;
    }
    public void setAttributes(java.lang.Object attributes) {
        this.attributes = attributes;
    }



    public static AuthoringBoardMinionInput.Builder builder() {
        return new AuthoringBoardMinionInput.Builder();
    }

    public static class Builder {

        private String cardId;
        private Integer attack;
        private Integer hp;
        private java.lang.Object attributes;

        public Builder() {
        }

        public Builder setCardId(String cardId) {
            this.cardId = cardId;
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

        public Builder setAttributes(java.lang.Object attributes) {
            this.attributes = attributes;
            return this;
        }


        public AuthoringBoardMinionInput build() {
            return new AuthoringBoardMinionInput(cardId, attack, hp, attributes);
        }

    }
}
