package com.hiddenswitch.framework.graphql;


public class ArtSprite implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private String named;
    private String pivot;
    private Boolean flipX;
    private Boolean flipY;
    private Boolean overrideFlip;

    public ArtSprite() {
    }

    public ArtSprite(String named) {
        this.named = named;
    }

    public ArtSprite(String named, String pivot, Boolean flipX, Boolean flipY, Boolean overrideFlip) {
        this.named = named;
        this.pivot = pivot;
        this.flipX = flipX;
        this.flipY = flipY;
        this.overrideFlip = overrideFlip;
    }

    public String getNamed() {
        return named;
    }
    public void setNamed(String named) {
        this.named = named;
    }

    public String getPivot() {
        return pivot;
    }
    public void setPivot(String pivot) {
        this.pivot = pivot;
    }

    public Boolean getFlipX() {
        return flipX;
    }
    public void setFlipX(Boolean flipX) {
        this.flipX = flipX;
    }

    public Boolean getFlipY() {
        return flipY;
    }
    public void setFlipY(Boolean flipY) {
        this.flipY = flipY;
    }

    public Boolean getOverrideFlip() {
        return overrideFlip;
    }
    public void setOverrideFlip(Boolean overrideFlip) {
        this.overrideFlip = overrideFlip;
    }



    public static ArtSprite.Builder builder() {
        return new ArtSprite.Builder();
    }

    public static class Builder {

        private String named;
        private String pivot;
        private Boolean flipX;
        private Boolean flipY;
        private Boolean overrideFlip;

        public Builder() {
        }

        public Builder setNamed(String named) {
            this.named = named;
            return this;
        }

        public Builder setPivot(String pivot) {
            this.pivot = pivot;
            return this;
        }

        public Builder setFlipX(Boolean flipX) {
            this.flipX = flipX;
            return this;
        }

        public Builder setFlipY(Boolean flipY) {
            this.flipY = flipY;
            return this;
        }

        public Builder setOverrideFlip(Boolean overrideFlip) {
            this.overrideFlip = overrideFlip;
            return this;
        }


        public ArtSprite build() {
            return new ArtSprite(named, pivot, flipX, flipY, overrideFlip);
        }

    }
}
