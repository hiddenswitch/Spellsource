package com.hiddenswitch.framework.graphql;


public class RequestAuthoringArtInput implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private String projectId;
    private String threadId;
    private String cardKey;
    private String prompt;
    private String modelUri;
    private Integer batchSize;
    private Integer artWidth;
    private Integer artHeight;
    private Integer scale;
    private java.lang.Long seed;
    private String backgroundSource;
    private String styleSheetArtHash;
    private String referenceArtHash;
    private java.util.List<String> paletteHexes;
    private java.lang.Object bboxesJson;
    private String idempotencyKey;

    public RequestAuthoringArtInput() {
    }

    public RequestAuthoringArtInput(String projectId, String threadId, String cardKey, String prompt, String modelUri, Integer batchSize, Integer artWidth, Integer artHeight, Integer scale, java.lang.Long seed, String backgroundSource, String styleSheetArtHash, String referenceArtHash, java.util.List<String> paletteHexes, java.lang.Object bboxesJson, String idempotencyKey) {
        this.projectId = projectId;
        this.threadId = threadId;
        this.cardKey = cardKey;
        this.prompt = prompt;
        this.modelUri = modelUri;
        this.batchSize = batchSize;
        this.artWidth = artWidth;
        this.artHeight = artHeight;
        this.scale = scale;
        this.seed = seed;
        this.backgroundSource = backgroundSource;
        this.styleSheetArtHash = styleSheetArtHash;
        this.referenceArtHash = referenceArtHash;
        this.paletteHexes = paletteHexes;
        this.bboxesJson = bboxesJson;
        this.idempotencyKey = idempotencyKey;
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

    public String getPrompt() {
        return prompt;
    }
    public void setPrompt(String prompt) {
        this.prompt = prompt;
    }

    public String getModelUri() {
        return modelUri;
    }
    public void setModelUri(String modelUri) {
        this.modelUri = modelUri;
    }

    public Integer getBatchSize() {
        return batchSize;
    }
    public void setBatchSize(Integer batchSize) {
        this.batchSize = batchSize;
    }

    public Integer getArtWidth() {
        return artWidth;
    }
    public void setArtWidth(Integer artWidth) {
        this.artWidth = artWidth;
    }

    public Integer getArtHeight() {
        return artHeight;
    }
    public void setArtHeight(Integer artHeight) {
        this.artHeight = artHeight;
    }

    public Integer getScale() {
        return scale;
    }
    public void setScale(Integer scale) {
        this.scale = scale;
    }

    public java.lang.Long getSeed() {
        return seed;
    }
    public void setSeed(java.lang.Long seed) {
        this.seed = seed;
    }

    public String getBackgroundSource() {
        return backgroundSource;
    }
    public void setBackgroundSource(String backgroundSource) {
        this.backgroundSource = backgroundSource;
    }

    public String getStyleSheetArtHash() {
        return styleSheetArtHash;
    }
    public void setStyleSheetArtHash(String styleSheetArtHash) {
        this.styleSheetArtHash = styleSheetArtHash;
    }

    public String getReferenceArtHash() {
        return referenceArtHash;
    }
    public void setReferenceArtHash(String referenceArtHash) {
        this.referenceArtHash = referenceArtHash;
    }

    public java.util.List<String> getPaletteHexes() {
        return paletteHexes;
    }
    public void setPaletteHexes(java.util.List<String> paletteHexes) {
        this.paletteHexes = paletteHexes;
    }

    public java.lang.Object getBboxesJson() {
        return bboxesJson;
    }
    public void setBboxesJson(java.lang.Object bboxesJson) {
        this.bboxesJson = bboxesJson;
    }

    public String getIdempotencyKey() {
        return idempotencyKey;
    }
    public void setIdempotencyKey(String idempotencyKey) {
        this.idempotencyKey = idempotencyKey;
    }



    public static RequestAuthoringArtInput.Builder builder() {
        return new RequestAuthoringArtInput.Builder();
    }

    public static class Builder {

        private String projectId;
        private String threadId;
        private String cardKey;
        private String prompt;
        private String modelUri;
        private Integer batchSize;
        private Integer artWidth;
        private Integer artHeight;
        private Integer scale;
        private java.lang.Long seed;
        private String backgroundSource;
        private String styleSheetArtHash;
        private String referenceArtHash;
        private java.util.List<String> paletteHexes;
        private java.lang.Object bboxesJson;
        private String idempotencyKey;

        public Builder() {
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

        public Builder setPrompt(String prompt) {
            this.prompt = prompt;
            return this;
        }

        public Builder setModelUri(String modelUri) {
            this.modelUri = modelUri;
            return this;
        }

        public Builder setBatchSize(Integer batchSize) {
            this.batchSize = batchSize;
            return this;
        }

        public Builder setArtWidth(Integer artWidth) {
            this.artWidth = artWidth;
            return this;
        }

        public Builder setArtHeight(Integer artHeight) {
            this.artHeight = artHeight;
            return this;
        }

        public Builder setScale(Integer scale) {
            this.scale = scale;
            return this;
        }

        public Builder setSeed(java.lang.Long seed) {
            this.seed = seed;
            return this;
        }

        public Builder setBackgroundSource(String backgroundSource) {
            this.backgroundSource = backgroundSource;
            return this;
        }

        public Builder setStyleSheetArtHash(String styleSheetArtHash) {
            this.styleSheetArtHash = styleSheetArtHash;
            return this;
        }

        public Builder setReferenceArtHash(String referenceArtHash) {
            this.referenceArtHash = referenceArtHash;
            return this;
        }

        public Builder setPaletteHexes(java.util.List<String> paletteHexes) {
            this.paletteHexes = paletteHexes;
            return this;
        }

        public Builder setBboxesJson(java.lang.Object bboxesJson) {
            this.bboxesJson = bboxesJson;
            return this;
        }

        public Builder setIdempotencyKey(String idempotencyKey) {
            this.idempotencyKey = idempotencyKey;
            return this;
        }


        public RequestAuthoringArtInput build() {
            return new RequestAuthoringArtInput(projectId, threadId, cardKey, prompt, modelUri, batchSize, artWidth, artHeight, scale, seed, backgroundSource, styleSheetArtHash, referenceArtHash, paletteHexes, bboxesJson, idempotencyKey);
        }

    }
}
