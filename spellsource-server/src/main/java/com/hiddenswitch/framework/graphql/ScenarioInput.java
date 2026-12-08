package com.hiddenswitch.framework.graphql;


public class ScenarioInput implements java.io.Serializable {

    private static final long serialVersionUID = 1L;

    private AuthoringPlayerScenarioInput player0;
    private AuthoringPlayerScenarioInput player1;
    private java.lang.Long seed;

    public ScenarioInput() {
    }

    public ScenarioInput(AuthoringPlayerScenarioInput player0, AuthoringPlayerScenarioInput player1, java.lang.Long seed) {
        this.player0 = player0;
        this.player1 = player1;
        this.seed = seed;
    }

    public AuthoringPlayerScenarioInput getPlayer0() {
        return player0;
    }
    public void setPlayer0(AuthoringPlayerScenarioInput player0) {
        this.player0 = player0;
    }

    public AuthoringPlayerScenarioInput getPlayer1() {
        return player1;
    }
    public void setPlayer1(AuthoringPlayerScenarioInput player1) {
        this.player1 = player1;
    }

    public java.lang.Long getSeed() {
        return seed;
    }
    public void setSeed(java.lang.Long seed) {
        this.seed = seed;
    }



    public static ScenarioInput.Builder builder() {
        return new ScenarioInput.Builder();
    }

    public static class Builder {

        private AuthoringPlayerScenarioInput player0;
        private AuthoringPlayerScenarioInput player1;
        private java.lang.Long seed;

        public Builder() {
        }

        public Builder setPlayer0(AuthoringPlayerScenarioInput player0) {
            this.player0 = player0;
            return this;
        }

        public Builder setPlayer1(AuthoringPlayerScenarioInput player1) {
            this.player1 = player1;
            return this;
        }

        public Builder setSeed(java.lang.Long seed) {
            this.seed = seed;
            return this;
        }


        public ScenarioInput build() {
            return new ScenarioInput(player0, player1, seed);
        }

    }
}
