import React, {createContext, useContext} from "react";
import type {Decorator} from "@storybook/nextjs-vite";
import screens from "./viewports.json";

export type ScreenSize = keyof typeof screens | "auto";
export type PointerMode = "auto" | "mouse" | "touch";
const NativeControls = createContext<{screenSize: ScreenSize; pointerMode: PointerMode}>({screenSize:"auto",pointerMode:"auto"});
export const useNativeControls = () => useContext(NativeControls);

const deviceDecorator: Decorator = (Story, context) => {
  const isScreen = (value: unknown): value is keyof typeof screens => typeof value === "string" && Object.hasOwn(screens,value);
  const screenSize = isScreen(context.args.screenSize) ? context.args.screenSize : "auto";
  const input = context.args.pointerMode;
  const pointerMode = input === "mouse" || input === "touch" ? input : "auto";
  return <NativeControls.Provider value={{screenSize,pointerMode}}><Story/></NativeControls.Provider>;
};

export const nativeStoryMeta = {
  parameters: {layout:"fullscreen", fullWorkspace:true},
  decorators:[deviceDecorator],
  args:{screenSize:"auto", pointerMode:"auto"},
  argTypes:{
    screenSize:{name:"Screen size",options:["auto",...Object.keys(screens)],control:{
      type:"select" as const,labels:{auto:"Use preview viewport",...Object.fromEntries(Object.entries(screens).map(([id,s])=>[id,s.name]))},
    }},
    pointerMode:{name:"Pointer",options:["auto","mouse","touch"],control:{
      type:"inline-radio" as const,labels:{auto:"Use device",mouse:"Mouse",touch:"Touch"},
    }},
  },
};
