import React from "react";
import { CardDesc } from "../../__generated__/spellsource-game";
import { DeepPartial } from "../../lib/deep-partial";
import { HandCardImage } from "../../lib/card-face/hand-card-image";
import type { AuthoringCardDesc } from "../../lib/authoring-types";
export { toRgbaString } from "../../lib/card-face/hand-entity";

type FixCardDesc<T> = T extends object
  ? {
      [K in keyof T as K extends `${infer name}_` ? name : K]: K extends "unknownFields" ? never : FixCardDesc<T[K]>;
    }
  : T;

export type CardDef = FixCardDesc<CardDesc>;

export default function CardDisplay({
  draft,
  imageUrl,
  maxWidth,
  ...card
}: DeepPartial<CardDef> & { draft?: boolean; imageUrl?: string; maxWidth?: number }) {
  return <HandCardImage card={card as AuthoringCardDesc} draft={draft} imageUrl={imageUrl} maxWidth={maxWidth} />;
}
