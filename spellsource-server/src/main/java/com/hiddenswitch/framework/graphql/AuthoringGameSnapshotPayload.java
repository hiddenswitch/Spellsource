package com.hiddenswitch.framework.graphql;


public class AuthoringGameSnapshotPayload implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private String snapshotId;
    private String projectId;
    private String pinnedRevisionId;
    private String label;
    private int turnNumber;
    private int activePlayerId;
    private java.lang.Object traceJson;
    private java.lang.Object gameStateJson;
    private java.lang.Object cardsManifestJson;

    public AuthoringGameSnapshotPayload() {
    }

    public AuthoringGameSnapshotPayload(String snapshotId, String projectId, String pinnedRevisionId, String label, int turnNumber, int activePlayerId, java.lang.Object traceJson, java.lang.Object gameStateJson, java.lang.Object cardsManifestJson) {
        this.snapshotId = snapshotId;
        this.projectId = projectId;
        this.pinnedRevisionId = pinnedRevisionId;
        this.label = label;
        this.turnNumber = turnNumber;
        this.activePlayerId = activePlayerId;
        this.traceJson = traceJson;
        this.gameStateJson = gameStateJson;
        this.cardsManifestJson = cardsManifestJson;
    }

    public String getSnapshotId() {
        return snapshotId;
    }
    public void setSnapshotId(String snapshotId) {
        this.snapshotId = snapshotId;
    }

    public String getProjectId() {
        return projectId;
    }
    public void setProjectId(String projectId) {
        this.projectId = projectId;
    }

    public String getPinnedRevisionId() {
        return pinnedRevisionId;
    }
    public void setPinnedRevisionId(String pinnedRevisionId) {
        this.pinnedRevisionId = pinnedRevisionId;
    }

    public String getLabel() {
        return label;
    }
    public void setLabel(String label) {
        this.label = label;
    }

    public int getTurnNumber() {
        return turnNumber;
    }
    public void setTurnNumber(int turnNumber) {
        this.turnNumber = turnNumber;
    }

    public int getActivePlayerId() {
        return activePlayerId;
    }
    public void setActivePlayerId(int activePlayerId) {
        this.activePlayerId = activePlayerId;
    }

    public java.lang.Object getTraceJson() {
        return traceJson;
    }
    public void setTraceJson(java.lang.Object traceJson) {
        this.traceJson = traceJson;
    }

    public java.lang.Object getGameStateJson() {
        return gameStateJson;
    }
    public void setGameStateJson(java.lang.Object gameStateJson) {
        this.gameStateJson = gameStateJson;
    }

    public java.lang.Object getCardsManifestJson() {
        return cardsManifestJson;
    }
    public void setCardsManifestJson(java.lang.Object cardsManifestJson) {
        this.cardsManifestJson = cardsManifestJson;
    }



    public static AuthoringGameSnapshotPayload.Builder builder() {
        return new AuthoringGameSnapshotPayload.Builder();
    }

    public static class Builder {

        private String snapshotId;
        private String projectId;
        private String pinnedRevisionId;
        private String label;
        private int turnNumber;
        private int activePlayerId;
        private java.lang.Object traceJson;
        private java.lang.Object gameStateJson;
        private java.lang.Object cardsManifestJson;

        public Builder() {
        }

        public Builder setSnapshotId(String snapshotId) {
            this.snapshotId = snapshotId;
            return this;
        }

        public Builder setProjectId(String projectId) {
            this.projectId = projectId;
            return this;
        }

        public Builder setPinnedRevisionId(String pinnedRevisionId) {
            this.pinnedRevisionId = pinnedRevisionId;
            return this;
        }

        public Builder setLabel(String label) {
            this.label = label;
            return this;
        }

        public Builder setTurnNumber(int turnNumber) {
            this.turnNumber = turnNumber;
            return this;
        }

        public Builder setActivePlayerId(int activePlayerId) {
            this.activePlayerId = activePlayerId;
            return this;
        }

        public Builder setTraceJson(java.lang.Object traceJson) {
            this.traceJson = traceJson;
            return this;
        }

        public Builder setGameStateJson(java.lang.Object gameStateJson) {
            this.gameStateJson = gameStateJson;
            return this;
        }

        public Builder setCardsManifestJson(java.lang.Object cardsManifestJson) {
            this.cardsManifestJson = cardsManifestJson;
            return this;
        }


        public AuthoringGameSnapshotPayload build() {
            return new AuthoringGameSnapshotPayload(snapshotId, projectId, pinnedRevisionId, label, turnNumber, activePlayerId, traceJson, gameStateJson, cardsManifestJson);
        }

    }
}
