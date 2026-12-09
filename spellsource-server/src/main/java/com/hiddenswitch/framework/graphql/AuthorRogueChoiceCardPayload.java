package com.hiddenswitch.framework.graphql;


public class AuthorRogueChoiceCardPayload implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private RogueRun rogueRun;
    private String cardId;
    private String cardJson;

    public AuthorRogueChoiceCardPayload() {
    }

    public AuthorRogueChoiceCardPayload(RogueRun rogueRun, String cardId, String cardJson) {
        this.rogueRun = rogueRun;
        this.cardId = cardId;
        this.cardJson = cardJson;
    }

    public RogueRun getRogueRun() {
        return rogueRun;
    }
    public void setRogueRun(RogueRun rogueRun) {
        this.rogueRun = rogueRun;
    }

    public String getCardId() {
        return cardId;
    }
    public void setCardId(String cardId) {
        this.cardId = cardId;
    }

    public String getCardJson() {
        return cardJson;
    }
    public void setCardJson(String cardJson) {
        this.cardJson = cardJson;
    }



    public static AuthorRogueChoiceCardPayload.Builder builder() {
        return new AuthorRogueChoiceCardPayload.Builder();
    }

    public static class Builder {

        private RogueRun rogueRun;
        private String cardId;
        private String cardJson;

        public Builder() {
        }

        public Builder setRogueRun(RogueRun rogueRun) {
            this.rogueRun = rogueRun;
            return this;
        }

        public Builder setCardId(String cardId) {
            this.cardId = cardId;
            return this;
        }

        public Builder setCardJson(String cardJson) {
            this.cardJson = cardJson;
            return this;
        }


        public AuthorRogueChoiceCardPayload build() {
            return new AuthorRogueChoiceCardPayload(rogueRun, cardId, cardJson);
        }

    }
}
