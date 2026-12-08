package com.hiddenswitch.framework.graphql;


public class StartAuthoringMatchInput implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private String projectId;
    private String revisionId;
    private AuthoringMatchMode mode;
    private ScenarioInput scenario;
    private AuthoringRogueEncounterInput rogueEncounter;
    private String fromSnapshotId;
    private AuthoringSnapshotCompatibilityMode compatibilityMode;
    private java.lang.Object draftCardsOverride;

    public StartAuthoringMatchInput() {
    }

    public StartAuthoringMatchInput(String projectId, String revisionId, AuthoringMatchMode mode, ScenarioInput scenario, AuthoringRogueEncounterInput rogueEncounter, String fromSnapshotId, AuthoringSnapshotCompatibilityMode compatibilityMode, java.lang.Object draftCardsOverride) {
        this.projectId = projectId;
        this.revisionId = revisionId;
        this.mode = mode;
        this.scenario = scenario;
        this.rogueEncounter = rogueEncounter;
        this.fromSnapshotId = fromSnapshotId;
        this.compatibilityMode = compatibilityMode;
        this.draftCardsOverride = draftCardsOverride;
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

    public AuthoringMatchMode getMode() {
        return mode;
    }
    public void setMode(AuthoringMatchMode mode) {
        this.mode = mode;
    }

    public ScenarioInput getScenario() {
        return scenario;
    }
    public void setScenario(ScenarioInput scenario) {
        this.scenario = scenario;
    }

    public AuthoringRogueEncounterInput getRogueEncounter() {
        return rogueEncounter;
    }
    public void setRogueEncounter(AuthoringRogueEncounterInput rogueEncounter) {
        this.rogueEncounter = rogueEncounter;
    }

    public String getFromSnapshotId() {
        return fromSnapshotId;
    }
    public void setFromSnapshotId(String fromSnapshotId) {
        this.fromSnapshotId = fromSnapshotId;
    }

    public AuthoringSnapshotCompatibilityMode getCompatibilityMode() {
        return compatibilityMode;
    }
    public void setCompatibilityMode(AuthoringSnapshotCompatibilityMode compatibilityMode) {
        this.compatibilityMode = compatibilityMode;
    }

    public java.lang.Object getDraftCardsOverride() {
        return draftCardsOverride;
    }
    public void setDraftCardsOverride(java.lang.Object draftCardsOverride) {
        this.draftCardsOverride = draftCardsOverride;
    }



    public static StartAuthoringMatchInput.Builder builder() {
        return new StartAuthoringMatchInput.Builder();
    }

    public static class Builder {

        private String projectId;
        private String revisionId;
        private AuthoringMatchMode mode;
        private ScenarioInput scenario;
        private AuthoringRogueEncounterInput rogueEncounter;
        private String fromSnapshotId;
        private AuthoringSnapshotCompatibilityMode compatibilityMode;
        private java.lang.Object draftCardsOverride;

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

        public Builder setMode(AuthoringMatchMode mode) {
            this.mode = mode;
            return this;
        }

        public Builder setScenario(ScenarioInput scenario) {
            this.scenario = scenario;
            return this;
        }

        public Builder setRogueEncounter(AuthoringRogueEncounterInput rogueEncounter) {
            this.rogueEncounter = rogueEncounter;
            return this;
        }

        public Builder setFromSnapshotId(String fromSnapshotId) {
            this.fromSnapshotId = fromSnapshotId;
            return this;
        }

        public Builder setCompatibilityMode(AuthoringSnapshotCompatibilityMode compatibilityMode) {
            this.compatibilityMode = compatibilityMode;
            return this;
        }

        public Builder setDraftCardsOverride(java.lang.Object draftCardsOverride) {
            this.draftCardsOverride = draftCardsOverride;
            return this;
        }


        public StartAuthoringMatchInput build() {
            return new StartAuthoringMatchInput(projectId, revisionId, mode, scenario, rogueEncounter, fromSnapshotId, compatibilityMode, draftCardsOverride);
        }

    }
}
