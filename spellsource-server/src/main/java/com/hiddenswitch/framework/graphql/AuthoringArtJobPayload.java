package com.hiddenswitch.framework.graphql;


public class AuthoringArtJobPayload implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private String jobId;
    private String streamEntryId;
    private String projectId;
    private String threadId;
    private String cardKey;
    private AuthoringArtJobStatus status;
    private String modelUri;
    private int batchSize;
    private java.util.List<String> variationBadges;
    private java.util.List<String> artHashes;
    private String contactSheetHash;
    private String errorMessage;

    public AuthoringArtJobPayload() {
    }

    public AuthoringArtJobPayload(String jobId, String streamEntryId, String projectId, String threadId, String cardKey, AuthoringArtJobStatus status, String modelUri, int batchSize, java.util.List<String> variationBadges, java.util.List<String> artHashes, String contactSheetHash, String errorMessage) {
        this.jobId = jobId;
        this.streamEntryId = streamEntryId;
        this.projectId = projectId;
        this.threadId = threadId;
        this.cardKey = cardKey;
        this.status = status;
        this.modelUri = modelUri;
        this.batchSize = batchSize;
        this.variationBadges = variationBadges;
        this.artHashes = artHashes;
        this.contactSheetHash = contactSheetHash;
        this.errorMessage = errorMessage;
    }

    public String getJobId() {
        return jobId;
    }
    public void setJobId(String jobId) {
        this.jobId = jobId;
    }

    public String getStreamEntryId() {
        return streamEntryId;
    }
    public void setStreamEntryId(String streamEntryId) {
        this.streamEntryId = streamEntryId;
    }

    public String getProjectId() {
        return projectId;
    }
    public void setProjectId(String projectId) {
        this.projectId = projectId;
    }

    public String getThreadId() {
        return threadId;
    }
    public void setThreadId(String threadId) {
        this.threadId = threadId;
    }

    public String getCardKey() {
        return cardKey;
    }
    public void setCardKey(String cardKey) {
        this.cardKey = cardKey;
    }

    public AuthoringArtJobStatus getStatus() {
        return status;
    }
    public void setStatus(AuthoringArtJobStatus status) {
        this.status = status;
    }

    public String getModelUri() {
        return modelUri;
    }
    public void setModelUri(String modelUri) {
        this.modelUri = modelUri;
    }

    public int getBatchSize() {
        return batchSize;
    }
    public void setBatchSize(int batchSize) {
        this.batchSize = batchSize;
    }

    public java.util.List<String> getVariationBadges() {
        return variationBadges;
    }
    public void setVariationBadges(java.util.List<String> variationBadges) {
        this.variationBadges = variationBadges;
    }

    public java.util.List<String> getArtHashes() {
        return artHashes;
    }
    public void setArtHashes(java.util.List<String> artHashes) {
        this.artHashes = artHashes;
    }

    public String getContactSheetHash() {
        return contactSheetHash;
    }
    public void setContactSheetHash(String contactSheetHash) {
        this.contactSheetHash = contactSheetHash;
    }

    public String getErrorMessage() {
        return errorMessage;
    }
    public void setErrorMessage(String errorMessage) {
        this.errorMessage = errorMessage;
    }



    public static AuthoringArtJobPayload.Builder builder() {
        return new AuthoringArtJobPayload.Builder();
    }

    public static class Builder {

        private String jobId;
        private String streamEntryId;
        private String projectId;
        private String threadId;
        private String cardKey;
        private AuthoringArtJobStatus status;
        private String modelUri;
        private int batchSize;
        private java.util.List<String> variationBadges;
        private java.util.List<String> artHashes;
        private String contactSheetHash;
        private String errorMessage;

        public Builder() {
        }

        public Builder setJobId(String jobId) {
            this.jobId = jobId;
            return this;
        }

        public Builder setStreamEntryId(String streamEntryId) {
            this.streamEntryId = streamEntryId;
            return this;
        }

        public Builder setProjectId(String projectId) {
            this.projectId = projectId;
            return this;
        }

        public Builder setThreadId(String threadId) {
            this.threadId = threadId;
            return this;
        }

        public Builder setCardKey(String cardKey) {
            this.cardKey = cardKey;
            return this;
        }

        public Builder setStatus(AuthoringArtJobStatus status) {
            this.status = status;
            return this;
        }

        public Builder setModelUri(String modelUri) {
            this.modelUri = modelUri;
            return this;
        }

        public Builder setBatchSize(int batchSize) {
            this.batchSize = batchSize;
            return this;
        }

        public Builder setVariationBadges(java.util.List<String> variationBadges) {
            this.variationBadges = variationBadges;
            return this;
        }

        public Builder setArtHashes(java.util.List<String> artHashes) {
            this.artHashes = artHashes;
            return this;
        }

        public Builder setContactSheetHash(String contactSheetHash) {
            this.contactSheetHash = contactSheetHash;
            return this;
        }

        public Builder setErrorMessage(String errorMessage) {
            this.errorMessage = errorMessage;
            return this;
        }


        public AuthoringArtJobPayload build() {
            return new AuthoringArtJobPayload(jobId, streamEntryId, projectId, threadId, cardKey, status, modelUri, batchSize, variationBadges, artHashes, contactSheetHash, errorMessage);
        }

    }
}
