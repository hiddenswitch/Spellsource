import { type FunctionComponent } from "react";
import Seo from "../components/seo";
import SpellsourceWebGLCanvas from "../components/webgl/SpellsourceWebGLCanvas";

const GamePage: FunctionComponent = () => (
  <>
    <Seo viewport="width=device-width, height=device-height, initial-scale=1, user-scalable=no, viewport-fit=cover" />
    <style jsx global>{`
      html,
      body,
      #__next {
        width: 100%;
        height: 100%;
        margin: 0;
        overflow: hidden;
        background: #000;
      }
    `}</style>
    <SpellsourceWebGLCanvas
      layout="fullscreen"
      showDefaultLoadingOverlay
      showSessionRecoveryOverlay
    />
  </>
);

export default GamePage;
