package com.hiddenswitch.framework.graphql;

public enum AuthoringArtJobStatus {

    QUEUED("QUEUED"),
    RUNNING("RUNNING"),
    COMPLETED("COMPLETED"),
    FAILED("FAILED");

    private final String graphqlName;

    private AuthoringArtJobStatus(String graphqlName) {
        this.graphqlName = graphqlName;
    }

    @Override
    public String toString() {
        return this.graphqlName;
    }

}
