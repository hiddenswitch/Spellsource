import { Mastra } from "@mastra/core";
import { Agent, type MastraLanguageModel, type ToolsInput } from "@mastra/core/agent";
import { RequestContext } from "@mastra/core/request-context";
import { InMemoryStore } from "@mastra/core/storage";
import type { Workspace } from "@mastra/core/workspace";
import { Observability } from "@mastra/observability";
import { OtelBridge } from "@mastra/otel-bridge";
import { getAuthoringModelRegistry } from "../authoring/model-registry";
import { AUTHORING_SYSTEM_PROMPT } from "../authoring/tools";
import { getServerConfig } from "../config";
import {
  createSpellsourceAuthoringWorkspace,
  MASTRA_CTX_MODEL,
  MASTRA_CTX_PROJECT_ID,
  MASTRA_CTX_THREAD_ID,
  MASTRA_CTX_TOOLS,
  MASTRA_CTX_USER_SUB,
} from "./workspace";

export const SPELLSOURCE_AUTHORING_AGENT_KEY = "spellsourceAuthoring" as const;
export const SPELLSOURCE_AUTHORING_AGENT_ID = "spellsource-authoring" as const;

export interface BuildAuthoringRequestContextParams {
  userSub: string;
  projectId: string;
  threadId: string;
  model: MastraLanguageModel | string;
  tools: ToolsInput;
}

export function buildAuthoringRequestContext(
  params: BuildAuthoringRequestContextParams
): RequestContext {
  const ctx = new RequestContext();
  ctx.set(MASTRA_CTX_USER_SUB, params.userSub);
  ctx.set(MASTRA_CTX_PROJECT_ID, params.projectId);
  ctx.set(MASTRA_CTX_THREAD_ID, params.threadId);
  ctx.set(MASTRA_CTX_MODEL, params.model);
  ctx.set(MASTRA_CTX_TOOLS, params.tools);
  return ctx;
}

export interface SpellsourceMastraBundle {
  mastra: Mastra;
  agent: Agent;
  workspace: Workspace;
}

let singletonBundle: SpellsourceMastraBundle | null = null;
let initPromise: Promise<SpellsourceMastraBundle> | null = null;

export function createSpellsourceMastraBundle(options?: {
  forceKubernetes?: boolean;
}): SpellsourceMastraBundle {
  const workspace = createSpellsourceAuthoringWorkspace(options);

  const agent = new Agent({
    id: SPELLSOURCE_AUTHORING_AGENT_ID,
    name: "Spellsource Authoring Architect",
    description:
      "Headless Mastra authoring agent for Spellsource cards, Hero Classes, Rogue encounters, -cv3 pixel art, 10-FPS spell VFX, sandbox tests, and live WebGL playtesting.",
    editor: false,
    instructions: AUTHORING_SYSTEM_PROMPT,
    workspace,
    model: ({ requestContext }) => {
      const injected = requestContext?.get(MASTRA_CTX_MODEL) as
        | MastraLanguageModel
        | undefined;
      if (injected) {
        return injected;
      }
      return getAuthoringModelRegistry().resolveModel().model as unknown as MastraLanguageModel;
    },
    tools: ({ requestContext }) => {
      const injected = requestContext?.get(MASTRA_CTX_TOOLS) as ToolsInput | undefined;
      return injected ?? {};
    },
  });

  const mastra = new Mastra({
    storage: new InMemoryStore(),
    workspace,
    observability: new Observability({
      configs: {
        default: {
          serviceName: getServerConfig().authoring.telemetry.serviceName,
          bridge: new OtelBridge(),
        },
      },
    }),
    agents: {
      [SPELLSOURCE_AUTHORING_AGENT_KEY]: agent,
    },
  });

  return { mastra, agent, workspace };
}

export async function getSpellsourceMastra(): Promise<SpellsourceMastraBundle> {
  if (singletonBundle) {
    return singletonBundle;
  }
  if (!initPromise) {
    initPromise = (async () => {
      const bundle = createSpellsourceMastraBundle();
      await bundle.workspace.init();
      singletonBundle = bundle;
      return bundle;
    })();
  }
  return initPromise;
}

export function resetSpellsourceMastraForTests(): void {
  singletonBundle = null;
  initPromise = null;
}

export * from "./skills-catalog";
export * from "./workspace";
