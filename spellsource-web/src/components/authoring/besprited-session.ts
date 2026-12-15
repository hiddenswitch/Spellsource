import {
  type BespritedIframeConnection,
  connectPollingEditorSession,
} from "@hiddenswitch/besprited-mcp/browser";
import type { ArtworkRef } from "./BespritedArtwork";

/** Connect only the live same-origin editor. Historical tool replies never replay a brush stroke. */
export function connectEditorOperations(
  target: BespritedIframeConnection | MessagePort,
  ref: ArtworkRef,
  onError: (message: string) => void
) {
  return connectPollingEditorSession({
    target,
    ref,
    endpoint: "/api/authoring/besprited",
    onError,
  });
}
