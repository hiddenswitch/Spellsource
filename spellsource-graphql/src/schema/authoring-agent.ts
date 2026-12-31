import {
  authoringAgentGraphqlUrl,
  authoringAgentRequired,
  authoringAgentWsUrl,
} from "../config";
import { createRemoteSubschema } from "./remote-subschema";

export const createAuthoringAgentSchema = async (options?: {
  retryAttempts?: number;
  retryDelayMs?: number;
}) => {
  if (!authoringAgentGraphqlUrl) {
    return null;
  }
  try {
    return await createRemoteSubschema({
      name: "Spellsource authoring agent",
      httpEndpoint: authoringAgentGraphqlUrl,
      wsEndpoint: authoringAgentWsUrl,
      retryAttempts: options?.retryAttempts ?? (authoringAgentRequired ? 30 : 3),
      retryDelayMs: options?.retryDelayMs ?? 2000,
    });
  } catch (error) {
    if (authoringAgentRequired && !options) {
      throw error;
    }
    console.warn(
      `[spellsource-graphql] Authoring agent subgraph unavailable at ${authoringAgentGraphqlUrl}; continuing without it:`,
      error instanceof Error ? error.message : String(error)
    );
    return null;
  }
};
