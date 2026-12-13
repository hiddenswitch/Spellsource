import React from "react";
import type {Meta, StoryObj} from "@storybook/nextjs-vite";
import {nativeStoryMeta} from "./native-controls";
import {NativeViewport} from "./NativeViewport";
import {fullBoard} from "./full-board";
import combat from "./fixtures/06_board_3v3_combat.json";
import crowd from "./fixtures/09_board_7v7_overload_999plus.json";
const meta = {title: "Unity/Battlefield", ...nativeStoryMeta} satisfies Meta;
export default meta;
export const ThreeOnThreeWithHeroesAndPowers: StoryObj<typeof meta> = {render: () => <NativeViewport message={combat} />};
export const SevenOnSevenWithWeaponsAndStatuses: StoryObj<typeof meta> = {render: () => <NativeViewport message={crowd} />};

function FullBoardHand({handSize}:{handSize:number}) {
  const message = React.useMemo(()=>fullBoard(handSize),[handSize]);
  return <div data-hand-size={handSize}><NativeViewport message={message} /></div>;
}

export const FullBoardWithGraveyards: StoryObj<{handSize:number}> = {
  args:{handSize:10},
  argTypes:{handSize:{name:"Local cards",control:{type:"range",min:0,max:10,step:1}}},
  render:({handSize})=><FullBoardHand handSize={Math.min(10,Math.max(0,Math.round(handSize)))}/>,
};
