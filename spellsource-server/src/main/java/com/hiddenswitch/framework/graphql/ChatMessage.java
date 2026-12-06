package com.hiddenswitch.framework.graphql;


public class ChatMessage implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private String id;
    private String senderUserId;
    private String recipientUserId;
    private String message;

    public ChatMessage() {
    }

    public ChatMessage(String id, String senderUserId, String recipientUserId, String message) {
        this.id = id;
        this.senderUserId = senderUserId;
        this.recipientUserId = recipientUserId;
        this.message = message;
    }

    public String getId() {
        return id;
    }
    public void setId(String id) {
        this.id = id;
    }

    public String getSenderUserId() {
        return senderUserId;
    }
    public void setSenderUserId(String senderUserId) {
        this.senderUserId = senderUserId;
    }

    public String getRecipientUserId() {
        return recipientUserId;
    }
    public void setRecipientUserId(String recipientUserId) {
        this.recipientUserId = recipientUserId;
    }

    public String getMessage() {
        return message;
    }
    public void setMessage(String message) {
        this.message = message;
    }



    public static ChatMessage.Builder builder() {
        return new ChatMessage.Builder();
    }

    public static class Builder {

        private String id;
        private String senderUserId;
        private String recipientUserId;
        private String message;

        public Builder() {
        }

        public Builder setId(String id) {
            this.id = id;
            return this;
        }

        public Builder setSenderUserId(String senderUserId) {
            this.senderUserId = senderUserId;
            return this;
        }

        public Builder setRecipientUserId(String recipientUserId) {
            this.recipientUserId = recipientUserId;
            return this;
        }

        public Builder setMessage(String message) {
            this.message = message;
            return this;
        }


        public ChatMessage build() {
            return new ChatMessage(id, senderUserId, recipientUserId, message);
        }

    }
}
