import { z } from "zod";

const component = z.number().int().min(0).max(255);
const index = z.number().int().min(0).max(65535);
export const editorActions = z.discriminatedUnion("action", [
  z.object({ action: z.literal("capture") }),
  z.object({
    action: z.literal("paint"),
    frame: index.optional(),
    layer: index.optional(),
    pixels: z
      .array(z.object({ x: index, y: index, rgba: z.tuple([component, component, component, component]) }))
      .min(1)
      .max(4096),
  }),
]);
export type EditorCommand = z.infer<typeof editorActions> & { id: string };
export const editorReference = z.object({ project: z.string().uuid(), asset: z.string().regex(/^[0-9a-f]{64}$/), card: z.string().max(256).optional() });
