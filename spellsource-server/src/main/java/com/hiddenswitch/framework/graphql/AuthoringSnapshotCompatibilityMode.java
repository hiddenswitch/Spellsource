package com.hiddenswitch.framework.graphql;

public enum AuthoringSnapshotCompatibilityMode {

    PINNED("PINNED"),
    FAST_FORWARD("FAST_FORWARD"),
    TRANSPLANT("TRANSPLANT");

    private final String graphqlName;

    private AuthoringSnapshotCompatibilityMode(String graphqlName) {
        this.graphqlName = graphqlName;
    }

    @Override
    public String toString() {
        return this.graphqlName;
    }

}
