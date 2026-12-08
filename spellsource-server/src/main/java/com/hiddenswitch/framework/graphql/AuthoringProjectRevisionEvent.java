package com.hiddenswitch.framework.graphql;


public class AuthoringProjectRevisionEvent implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private String projectId;
    private String revisionId;
    private int revisionNumber;
    private boolean autoMerged;

    public AuthoringProjectRevisionEvent() {
    }

    public AuthoringProjectRevisionEvent(String projectId, String revisionId, int revisionNumber, boolean autoMerged) {
        this.projectId = projectId;
        this.revisionId = revisionId;
        this.revisionNumber = revisionNumber;
        this.autoMerged = autoMerged;
    }

    public String getProjectId() {
        return projectId;
    }
    public void setProjectId(String projectId) {
        this.projectId = projectId;
    }

    public String getRevisionId() {
        return revisionId;
    }
    public void setRevisionId(String revisionId) {
        this.revisionId = revisionId;
    }

    public int getRevisionNumber() {
        return revisionNumber;
    }
    public void setRevisionNumber(int revisionNumber) {
        this.revisionNumber = revisionNumber;
    }

    public boolean getAutoMerged() {
        return autoMerged;
    }
    public void setAutoMerged(boolean autoMerged) {
        this.autoMerged = autoMerged;
    }



    public static AuthoringProjectRevisionEvent.Builder builder() {
        return new AuthoringProjectRevisionEvent.Builder();
    }

    public static class Builder {

        private String projectId;
        private String revisionId;
        private int revisionNumber;
        private boolean autoMerged;

        public Builder() {
        }

        public Builder setProjectId(String projectId) {
            this.projectId = projectId;
            return this;
        }

        public Builder setRevisionId(String revisionId) {
            this.revisionId = revisionId;
            return this;
        }

        public Builder setRevisionNumber(int revisionNumber) {
            this.revisionNumber = revisionNumber;
            return this;
        }

        public Builder setAutoMerged(boolean autoMerged) {
            this.autoMerged = autoMerged;
            return this;
        }


        public AuthoringProjectRevisionEvent build() {
            return new AuthoringProjectRevisionEvent(projectId, revisionId, revisionNumber, autoMerged);
        }

    }
}
