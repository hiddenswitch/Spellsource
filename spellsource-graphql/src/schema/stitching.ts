import type {
  GatewayInterface,
  GatewayLoadResult,
  GatewaySchemaLoadOrUpdateCallback,
} from "@apollo/server-gateway-interface";
import { createSpellsourceSchema } from "./spellsource";
import { createAuthoringAgentSchema } from "./authoring-agent";
import { stitchSchemas } from "@graphql-tools/stitch";
import type { GraphQLSchema } from "graphql";
import { printSchema } from "graphql/utilities";
import { writeFile } from "node:fs/promises";
import { createPostgraphileSchema } from "./postgraphile";
import { authoringAgentGraphqlUrl, isProduction } from "../config";

function buildStitchedSchema(params: {
  postgraphile?: GraphQLSchema | null;
  spellsource: GraphQLSchema;
  authoringAgent: GraphQLSchema | null;
}): GraphQLSchema {
  return stitchSchemas({
    subschemas: [
      ...(params.postgraphile
        ? [
            {
              schema: params.postgraphile,
              merge: {
                RogueRun: {
                  selectionSet: "{ id }",
                  fieldName: "rogueRunById",
                  args: ({ id }: { id: unknown }) => ({ id }),
                },
              },
            },
          ]
        : []),
      {
        schema: params.spellsource,
      },
      ...(params.authoringAgent ? [{ schema: params.authoringAgent }] : []),
    ],
  });
}

export const createFullSchema = async () => {
  const postgraphile = await createPostgraphileSchema();
  const spellsource = await createSpellsourceSchema();
  const authoringAgent = await createAuthoringAgentSchema();

  const schema = buildStitchedSchema({ postgraphile, spellsource, authoringAgent });

  if (!isProduction) {
    await writeFile("schema.graphql", printSchema(schema));
  }

  return schema;
};

export interface LiveSchemaGateway extends GatewayInterface {
  getCurrentSchema(): GraphQLSchema;
}

export function createLiveSchemaGateway(options?: {
  pollIntervalMs?: number;
  loadBaseSchemas?: () => Promise<{
    postgraphile?: GraphQLSchema | null;
    spellsource: GraphQLSchema;
  }>;
  loadAuthoringSchema?: (isPoll: boolean) => Promise<GraphQLSchema | null>;
}): LiveSchemaGateway {
  const listeners = new Set<GatewaySchemaLoadOrUpdateCallback>();
  let currentSchema: GraphQLSchema | null = null;
  let currentAuthoringSdl = "";
  let timer: NodeJS.Timeout | null = null;
  let polling = false;

  const pollIntervalMs =
    options?.pollIntervalMs ??
    parseInt(process.env.AUTHORING_SCHEMA_POLL_INTERVAL_MS || "15000", 10);

  const loadAuthoring =
    options?.loadAuthoringSchema ??
    ((isPoll: boolean) =>
      createAuthoringAgentSchema(
        isPoll ? { retryAttempts: 1, retryDelayMs: 250 } : undefined
      ));

  const notify = (apiSchema: GraphQLSchema) => {
    for (const cb of listeners) {
      cb({ apiSchema, coreSupergraphSdl: "" });
    }
  };

  return {
    getCurrentSchema(): GraphQLSchema {
      if (!currentSchema) {
        throw new Error("LiveSchemaGateway has not loaded its initial schema yet.");
      }
      return currentSchema;
    },
    onSchemaLoadOrUpdate(callback: GatewaySchemaLoadOrUpdateCallback) {
      listeners.add(callback);
      if (currentSchema) {
        callback({ apiSchema: currentSchema, coreSupergraphSdl: "" });
      }
      return () => {
        listeners.delete(callback);
      };
    },
    async load(): Promise<GatewayLoadResult> {
      const base = options?.loadBaseSchemas
        ? await options.loadBaseSchemas()
        : {
            postgraphile: await createPostgraphileSchema(),
            spellsource: await createSpellsourceSchema(),
          };
      const authoringAgent = await loadAuthoring(false);
      currentAuthoringSdl = authoringAgent ? printSchema(authoringAgent) : "";
      currentSchema = buildStitchedSchema({
        postgraphile: base.postgraphile,
        spellsource: base.spellsource,
        authoringAgent,
      });

      if (!isProduction && !options?.loadBaseSchemas) {
        await writeFile("schema.graphql", printSchema(currentSchema));
      }

      notify(currentSchema);

      const shouldPoll =
        pollIntervalMs > 0 &&
        (Boolean(options?.loadAuthoringSchema) || Boolean(authoringAgentGraphqlUrl));

      if (shouldPoll) {
        timer = setInterval(() => {
          if (polling) return;
          polling = true;
          void (async () => {
            try {
              const nextAuthoring = await loadAuthoring(true);
              if (!nextAuthoring) return;
              const nextSdl = printSchema(nextAuthoring);
              if (nextSdl === currentAuthoringSdl) return;
              const nextSchema = buildStitchedSchema({
                postgraphile: base.postgraphile,
                spellsource: base.spellsource,
                authoringAgent: nextAuthoring,
              });
              currentAuthoringSdl = nextSdl;
              currentSchema = nextSchema;
              console.log(
                "[spellsource-graphql] Hot-reloaded updated authoring-agent subgraph schema"
              );
              notify(nextSchema);
            } catch (err) {
              console.warn(
                "[spellsource-graphql] Authoring schema hot-reload check failed:",
                err instanceof Error ? err.message : String(err)
              );
            } finally {
              polling = false;
            }
          })();
        }, pollIntervalMs);
        timer.unref?.();
      }

      return { executor: null };
    },
    async stop(): Promise<void> {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
  };
}
