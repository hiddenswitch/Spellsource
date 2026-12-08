package com.hiddenswitch.framework.graphql;

/**
 * ─── Authoring Workspace Gameplay, Snapshots & Art Broker ─────
 */
public enum AuthoringMatchMode {

    BOT("BOT"),
    HOTSEAT_STEERED("HOTSEAT_STEERED"),
    ROGUE_ENCOUNTER("ROGUE_ENCOUNTER");

    private final String graphqlName;

    private AuthoringMatchMode(String graphqlName) {
        this.graphqlName = graphqlName;
    }

    @Override
    public String toString() {
        return this.graphqlName;
    }

}
