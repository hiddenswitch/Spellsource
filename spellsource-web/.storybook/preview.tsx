import React from "react";
import type {Preview} from "@storybook/nextjs-vite";
import "../src/global.scss";
import "bootstrap/dist/css/bootstrap.min.css";
import studio from "../src/components/authoring/Studio.module.css";
import {startStoryFixtures} from "../src-dev/stories/story-fixtures";

import sizes from "../src-dev/stories/viewports.json";
const viewports = Object.fromEntries(Object.entries(sizes).map(([id,v]) =>
  [id,{name:v.name,type:v.type,styles:{width:v.width+"px",height:v.height+"px"}}]));

const preview: Preview = {
  parameters: {layout:"fullscreen", viewport:{options:viewports}, nextjs:{router:{pathname:"/authoring/[projectId]",query:{projectId:"workshop"}}}},
  loaders: [async () => { await startStoryFixtures(); }],
  decorators: [(Story, context) => <div className={studio.workspace} data-workshop-story={context.id}>
    {context.parameters.fullWorkspace ? <Story/> : <main className={studio.viewport}><Story/></main>}
  </div>],
};
export default preview;
