package com.hiddenswitch.framework.graphql;


public class SaveAuthoringSnapshotInput implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private String projectId;
    private String sessionId;
    private String gameId;
    private String parentSnapshotId;
    private String label;

    public SaveAuthoringSnapshotInput() {
    }

    public SaveAuthoringSnapshotInput(String projectId, String sessionId, String gameId, String parentSnapshotId, String label) {
        this.projectId = projectId;
        this.sessionId = sessionId;
        this.gameId = gameId;
        this.parentSnapshotId = parentSnapshotId;
        this.label = label;
    }

    public String getProjectId() {
        return projectId;
    }
    public void setProjectId(String projectId) {
        this.projectId = projectId;
    }

    public String getSessionId() {
        return sessionId;
    }
    public void setSessionId(String sessionId) {
        this.sessionId = sessionId;
    }

    public String getGameId() {
        return gameId;
    }
    public void setGameId(String gameId) {
        this.gameId = gameId;
    }

    public String getParentSnapshotId() {
        return parentSnapshotId;
    }
    public void setParentSnapshotId(String parentSnapshotId) {
        this.parentSnapshotId = parentSnapshotId;
    }

    public String getLabel() {
        return label;
    }
    public void setLabel(String label) {
        this.label = label;
    }



    public static SaveAuthoringSnapshotInput.Builder builder() {
        return new SaveAuthoringSnapshotInput.Builder();
    }

    public static class Builder {

        private String projectId;
        private String sessionId;
        private String gameId;
        private String parentSnapshotId;
        private String label;

        public Builder() {
        }

        public Builder setProjectId(String projectId) {
            this.projectId = projectId;
            return this;
        }

        public Builder setSessionId(String sessionId) {
            this.sessionId = sessionId;
            return this;
        }

        public Builder setGameId(String gameId) {
            this.gameId = gameId;
            return this;
        }

        public Builder setParentSnapshotId(String parentSnapshotId) {
            this.parentSnapshotId = parentSnapshotId;
            return this;
        }

        public Builder setLabel(String label) {
            this.label = label;
            return this;
        }


        public SaveAuthoringSnapshotInput build() {
            return new SaveAuthoringSnapshotInput(projectId, sessionId, gameId, parentSnapshotId, label);
        }

    }
}
