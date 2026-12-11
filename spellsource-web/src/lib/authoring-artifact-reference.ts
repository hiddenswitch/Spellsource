export interface ChatArtifactReference {
  messageId: string;
  toolCallId: string;
  artifactId: string;
  title: string;
  kind: string;
}

export function isArtifactReference(data: unknown): data is ChatArtifactReference {
  if (!data || typeof data !== "object") return false;
  const value = data as Record<string, unknown>;
  return ["messageId", "toolCallId", "artifactId", "title", "kind"].every(key =>
    typeof value[key] === "string" && value[key].length > 0 && value[key].length <= 4096);
}

export const artifactReferenceMediaType = "application/vnd.spellsource.artifact-reference";

export function referenceAttachment(data: ChatArtifactReference) {
  return {id: data.artifactId, type: "artifact", contentType: artifactReferenceMediaType, name: data.title,
    content: [{type: "data" as const, name: "artifactReference", data}]};
}
