import { spellsourceHost, spellsourcePort } from "../config";
import {
  buildUpstreamHeaders,
  createRemoteSubschema,
  createRemoteWsExecutor,
} from "./remote-subschema";

export { buildUpstreamHeaders };

export const wsExecutor = createRemoteWsExecutor(
  `ws://${spellsourceHost}:${spellsourcePort}/graphql`
);

export const createSpellsourceSchema = async () =>
  createRemoteSubschema({
    name: "Spellsource backend",
    httpEndpoint: `http://${spellsourceHost}:${spellsourcePort}/graphql`,
    wsEndpoint: `ws://${spellsourceHost}:${spellsourcePort}/graphql`,
  });
