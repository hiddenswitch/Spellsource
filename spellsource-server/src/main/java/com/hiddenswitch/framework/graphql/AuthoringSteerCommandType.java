package com.hiddenswitch.framework.graphql;

public enum AuthoringSteerCommandType {

    DRAW_OR_INJECT_CARD("DRAW_OR_INJECT_CARD"),
    SET_PLAYER_RESOURCES("SET_PLAYER_RESOURCES"),
    REMOVE_OR_DAMAGE_ENTITY("REMOVE_OR_DAMAGE_ENTITY"),
    SET_OPPONENT_MODE("SET_OPPONENT_MODE"),
    ADVANCE_BOT_STEP("ADVANCE_BOT_STEP");

    private final String graphqlName;

    private AuthoringSteerCommandType(String graphqlName) {
        this.graphqlName = graphqlName;
    }

    @Override
    public String toString() {
        return this.graphqlName;
    }

}
