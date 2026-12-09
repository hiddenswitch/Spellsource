package com.hiddenswitch.framework.graphql;

public enum AuthoringSteerZone {

    HAND("HAND"),
    BATTLEFIELD("BATTLEFIELD"),
    TOP_OF_DECK("TOP_OF_DECK"),
    GRAVEYARD("GRAVEYARD");

    private final String graphqlName;

    private AuthoringSteerZone(String graphqlName) {
        this.graphqlName = graphqlName;
    }

    @Override
    public String toString() {
        return this.graphqlName;
    }

}
