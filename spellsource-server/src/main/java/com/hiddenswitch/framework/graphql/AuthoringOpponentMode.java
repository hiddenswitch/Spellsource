package com.hiddenswitch.framework.graphql;

public enum AuthoringOpponentMode {

    AI_AUTO("AI_AUTO"),
    PAUSE_ON_TURN("PAUSE_ON_TURN"),
    FORCE_ACTION_INDEX("FORCE_ACTION_INDEX");

    private final String graphqlName;

    private AuthoringOpponentMode(String graphqlName) {
        this.graphqlName = graphqlName;
    }

    @Override
    public String toString() {
        return this.graphqlName;
    }

}
