import { reasoningKey, type ActivityTiming, type ArtProgress, type ArtStage, type AuthoringMessageMetadata } from "./authoring-chat-stream";

type Input = Record<string, unknown> | undefined;
export type ActivityIcon = "search" | "read" | "file" | "terminal" | "check" | "tool";
interface Activity { icon: ActivityIcon; running: string; done: string; detail?: (input: Input) => unknown }

const fileName = (input: Input) => typeof input?.path === "string" ? input.path.replace(/^\/workspace\//, "") : undefined;

/** Tools whose work belongs in the thinking steps. Every other tool shows its own reply. */
const ACTIVITIES: Record<string, Activity> = {
  inspect_project_and_catalogue: { icon: "read", running: "Reviewing the project", done: "Reviewed the project" },
  search_spellsource: { icon: "search", running: "Searching Spellsource", done: "Searched Spellsource", detail: input => input?.query },
  read_spellsource_source: { icon: "file", running: "Reading source", done: "Read source", detail: fileName },
  search_workshop_artifacts: { icon: "search", running: "Searching your work", done: "Searched your work", detail: input => input?.query },
  read_workshop_artifact: { icon: "read", running: "Reading your work", done: "Read your work" },
  search_reference_art: {
    icon: "search",
    running: "Searching reference art",
    done: "Searched reference art",
    detail: input => input?.query ?? input?.subject,
  },
  run_workspace_gradle: {
    icon: "terminal",
    running: "Running Gradle",
    done: "Ran Gradle",
    detail: input => Array.isArray(input?.tasks) ? input.tasks.join(" ") : undefined,
  },
  run_workspace_python: { icon: "terminal", running: "Running Python", done: "Ran Python" },
  inspect_comfy: { icon: "search", running: "Checking image nodes", done: "Checked image nodes", detail: input => input?.query },
  skill: { icon: "read", running: "Reading a guide", done: "Read a guide", detail: input => input?.name },
  skill_read: { icon: "read", running: "Reading a guide", done: "Read a guide", detail: fileName },
  skill_search: { icon: "search", running: "Searching guides", done: "Searched guides", detail: input => input?.query },
  mastra_workspace_execute_command: { icon: "terminal", running: "Running a command", done: "Ran a command", detail: input => input?.command },
  mastra_workspace_read_file: { icon: "file", running: "Reading a file", done: "Read a file", detail: fileName },
  mastra_workspace_write_file: { icon: "file", running: "Writing a file", done: "Wrote a file", detail: fileName },
  mastra_workspace_edit_file: { icon: "file", running: "Editing a file", done: "Edited a file", detail: fileName },
  mastra_workspace_list_files: { icon: "file", running: "Listing files", done: "Listed files", detail: fileName },
  mastra_workspace_search: { icon: "search", running: "Searching files", done: "Searched files", detail: input => input?.query },
  mastra_workspace_grep: { icon: "search", running: "Searching files", done: "Searched files", detail: input => input?.pattern },
};

export function toolActivity(toolName: string, input?: Input): Activity | undefined {
  if (
    toolName === "generate_card_art_variations" &&
    input?.purpose === "reference_only"
  ) {
    return {
      icon: "search",
      running: "Generating reference art",
      done: "Generated reference art",
      detail: (args) => args?.brief,
    };
  }
  return Object.hasOwn(ACTIVITIES, toolName) ? ACTIVITIES[toolName]
    : toolName.startsWith("mastra_workspace_") ? { icon: "tool", running: "Using the workspace", done: "Used the workspace" } : undefined;
}

export function activityDetail(activity: Activity, input: Input): string | undefined {
  const detail = activity.detail?.(input);
  return typeof detail === "string" && detail.trim() ? detail.trim() : undefined;
}

/** A model titles each thought with a bold first line. */
export function thoughtTitle(text: string): string | undefined {
  return [...text.matchAll(/^\*\*(.+?)\*\*\s*$/gm)].at(-1)?.[1];
}

export function durationLabel(milliseconds: number): string {
  const seconds = Math.round(milliseconds / 1000);
  if (seconds < 1) return "less than a second";
  if (seconds < 60) return seconds === 1 ? "1 second" : seconds + " seconds";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const STAGES: Record<ArtStage, string> = {
  waiting: "Waiting for a GPU", loading: "Loading the model", drawing: "Drawing", finishing: "Finishing", saving: "Saving",
};

export function progressLabels({ stage, done, total }: ArtProgress): string[] {
  return [...(total && total > 1 ? [`${(done ?? 0) + 1} of ${total}`] : []), ...(stage ? [STAGES[stage]] : [])];
}

/** The recorded time of one part of a message. */
export function partTiming(content: readonly { type: string; toolCallId?: string }[], index: number,
  activity: AuthoringMessageMetadata["activity"]): ActivityTiming | undefined {
  const part = content[index];
  if (part?.type === "tool-call" && part.toolCallId) return activity?.[part.toolCallId];
  if (part?.type === "reasoning") return activity?.[reasoningKey(content.slice(0, index).filter(other => other.type === "reasoning").length)];
  return undefined;
}

/** Time from the first start to the last finish, or undefined while any part lacks one. */
export function activitySpan(timings: (ActivityTiming | undefined)[]): number | undefined {
  const known = timings.filter(timing => timing !== undefined);
  if (!known.length || known.some(({ startedAt, finishedAt }) => !startedAt || !finishedAt)) return undefined;
  return Math.max(...known.map(timing => timing.finishedAt!)) - Math.min(...known.map(timing => timing.startedAt!));
}
