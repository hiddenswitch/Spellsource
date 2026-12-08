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
}
