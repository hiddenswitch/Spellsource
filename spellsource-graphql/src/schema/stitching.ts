import { createSpellsourceSchema } from "./spellsource";
import { stitchSchemas } from "@graphql-tools/stitch";
import { printSchema } from "graphql/utilities";
import { writeFile } from "node:fs/promises";
import { createPostgraphileSchema } from "./postgraphile";
import { isProduction } from "../config";

export const createFullSchema = async () => {
  const postgraphile = await createPostgraphileSchema();

  const spellsource = await createSpellsourceSchema();

  const schema = stitchSchemas({
    subschemas: [
      {
        schema: postgraphile,
        merge: {
          RogueRun: {
            selectionSet: "{ id }",
            fieldName: "rogueRunById",
            args: ({ id }) => ({ id }),
          },
        },
      },
      {
        schema: spellsource,
      },
    ],
  });

  if (!isProduction) {
    await writeFile("schema.graphql", printSchema(schema));
  }

  return schema;
};
