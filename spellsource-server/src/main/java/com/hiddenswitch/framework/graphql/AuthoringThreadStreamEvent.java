package com.hiddenswitch.framework.graphql;


public class AuthoringThreadStreamEvent implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private java.lang.Long id;
    private String threadId;
    private String projectId;
    private String messageId;
    private int seq;
    private java.lang.Object chunkJson;

    public AuthoringThreadStreamEvent() {
    }

    public AuthoringThreadStreamEvent(java.lang.Long id, String threadId, String projectId, String messageId, int seq, java.lang.Object chunkJson) {
        this.id = id;
        this.threadId = threadId;
        this.projectId = projectId;
        this.messageId = messageId;
        this.seq = seq;
        this.chunkJson = chunkJson;
    }

    public java.lang.Long getId() {
        return id;
    }
    public void setId(java.lang.Long id) {
        this.id = id;
    }

    public String getThreadId() {
        return threadId;
    }
    public void setThreadId(String threadId) {
        this.threadId = threadId;
    }

    public String getProjectId() {
        return projectId;
    }
    public void setProjectId(String projectId) {
        this.projectId = projectId;
    }

    public String getMessageId() {
        return messageId;
    }
    public void setMessageId(String messageId) {
        this.messageId = messageId;
    }

    public int getSeq() {
        return seq;
    }
    public void setSeq(int seq) {
        this.seq = seq;
    }

    public java.lang.Object getChunkJson() {
        return chunkJson;
    }
    public void setChunkJson(java.lang.Object chunkJson) {
        this.chunkJson = chunkJson;
    }



    public static AuthoringThreadStreamEvent.Builder builder() {
        return new AuthoringThreadStreamEvent.Builder();
    }

    public static class Builder {

        private java.lang.Long id;
        private String threadId;
        private String projectId;
        private String messageId;
        private int seq;
        private java.lang.Object chunkJson;

        public Builder() {
        }

        public Builder setId(java.lang.Long id) {
            this.id = id;
            return this;
        }

        public Builder setThreadId(String threadId) {
            this.threadId = threadId;
            return this;
        }

        public Builder setProjectId(String projectId) {
            this.projectId = projectId;
            return this;
        }

        public Builder setMessageId(String messageId) {
            this.messageId = messageId;
            return this;
        }

        public Builder setSeq(int seq) {
            this.seq = seq;
            return this;
        }

        public Builder setChunkJson(java.lang.Object chunkJson) {
            this.chunkJson = chunkJson;
            return this;
        }


        public AuthoringThreadStreamEvent build() {
            return new AuthoringThreadStreamEvent(id, threadId, projectId, messageId, seq, chunkJson);
        }

    }
}
