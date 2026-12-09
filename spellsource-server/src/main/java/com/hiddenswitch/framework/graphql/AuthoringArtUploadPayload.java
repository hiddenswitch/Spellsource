package com.hiddenswitch.framework.graphql;


public class AuthoringArtUploadPayload implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private String sha256;
    private String artUrl;

    public AuthoringArtUploadPayload() {
    }

    public AuthoringArtUploadPayload(String sha256, String artUrl) {
        this.sha256 = sha256;
        this.artUrl = artUrl;
    }

    public String getSha256() {
        return sha256;
    }
    public void setSha256(String sha256) {
        this.sha256 = sha256;
    }

    public String getArtUrl() {
        return artUrl;
    }
    public void setArtUrl(String artUrl) {
        this.artUrl = artUrl;
    }



    public static AuthoringArtUploadPayload.Builder builder() {
        return new AuthoringArtUploadPayload.Builder();
    }

    public static class Builder {

        private String sha256;
        private String artUrl;

        public Builder() {
        }

        public Builder setSha256(String sha256) {
            this.sha256 = sha256;
            return this;
        }

        public Builder setArtUrl(String artUrl) {
            this.artUrl = artUrl;
            return this;
        }


        public AuthoringArtUploadPayload build() {
            return new AuthoringArtUploadPayload(sha256, artUrl);
        }

    }
}
