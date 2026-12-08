package com.hiddenswitch.framework.graphql;

public class AuthorRogueChoiceCardInput implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private Long choiceId;
    private String name;
    private String cardType;
    private Integer manaCost;
    private Integer attack;
    private Integer hp;
    private String description;
    private String artSpriteNamed;

    public AuthorRogueChoiceCardInput() {
    }

    public AuthorRogueChoiceCardInput(
            Long choiceId,
            String name,
            String cardType,
            Integer manaCost,
            Integer attack,
            Integer hp,
            String description,
            String artSpriteNamed) {
        this.choiceId = choiceId;
        this.name = name;
        this.cardType = cardType;
        this.manaCost = manaCost;
        this.attack = attack;
        this.hp = hp;
        this.description = description;
        this.artSpriteNamed = artSpriteNamed;
    }

    public Long getChoiceId() {
        return choiceId;
    }

    public void setChoiceId(Long choiceId) {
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
}
