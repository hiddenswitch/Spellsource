import type {
  AuthoringProject,
  CardsMap,
  GenerationContextJson,
  RogueEncounterSpec,
  TestsMap,
} from "../../lib/authoring-types";
import type { AuthoringGraphQLDataClient } from "./graphql-data-client";

export interface LoadedProjectHeadState {
  headRevisionId: string;
  ownerSub: string;
  cardsMap: CardsMap;
  encounterSpec: RogueEncounterSpec | null;
  testsMap: TestsMap;
  generationContext: GenerationContextJson;
}

export function createProjectHeadStateLoader(options: {
  gqlClient: Pick<AuthoringGraphQLDataClient, "getProject">;
  projectId: string;
  initialGenerationContext?: GenerationContextJson | null;
  fallbackProject?: AuthoringProject;
  monotonicSeriesIndex?: boolean;
}): {
  getHeadState: () => Promise<LoadedProjectHeadState>;
  onGenerationContextUpdated: (nextCtx: GenerationContextJson) => Promise<void>;
  getGenerationContext: () => GenerationContextJson;
} {
  let generationContext: GenerationContextJson = options.initialGenerationContext ?? {
    nextSeriesIndex: 0,
    badges: {},
  };

  return {
    getGenerationContext: () => generationContext,
    getHeadState: async () => {
      const latest =
        (await options.gqlClient.getProject(options.projectId)) ?? options.fallbackProject;
      if (!latest) {
        throw new Error(`Project ${options.projectId} not found or access denied.`);
      }
      return {
        headRevisionId: latest.headRevisionId,
        ownerSub: latest.ownerSub,
        cardsMap: latest.headRevision?.cardsMap ?? {},
        encounterSpec: latest.headRevision?.encounterSpec ?? null,
        testsMap: latest.headRevision?.testsMap ?? {},
        generationContext,
      };
    },
    onGenerationContextUpdated: async (nextCtx: GenerationContextJson) => {
      if (
        !options.monotonicSeriesIndex ||
        nextCtx.nextSeriesIndex >= (generationContext.nextSeriesIndex ?? 0)
      ) {
        generationContext = nextCtx;
      }
    },
  };
}
