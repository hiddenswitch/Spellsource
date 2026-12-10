import React from "react";
import { CardDesc } from "../../__generated__/spellsource-game";
import { DeepPartial } from "../../lib/deep-partial";
import { LargeCardFace, type FaceCard } from "../../lib/card-face/large-card";
export { toRgbaString } from "../../lib/card-face/large-card";

type FixCardDesc<T> = T extends object
  ? {
      [K in keyof T as K extends `${infer name}_` ? name : K]: K extends "unknownFields" ? never : FixCardDesc<T[K]>;
    }
  : T;

export type CardDef = FixCardDesc<CardDesc>;

export default function CardDisplay(props: DeepPartial<CardDef>) {
  return <LargeCardFace card={props as FaceCard} />;
}
