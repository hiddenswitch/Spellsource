import {FiAlertCircle} from "@react-icons/all-files/fi/FiAlertCircle";
import {FiBookOpen} from "@react-icons/all-files/fi/FiBookOpen";
import {FiCheck} from "@react-icons/all-files/fi/FiCheck";
import {FiChevronRight} from "@react-icons/all-files/fi/FiChevronRight";
import {FiFileText} from "@react-icons/all-files/fi/FiFileText";
import {FiSearch} from "@react-icons/all-files/fi/FiSearch";
import {FiTerminal} from "@react-icons/all-files/fi/FiTerminal";
import {FiTool} from "@react-icons/all-files/fi/FiTool";
import {useAuiState, type ThreadAssistantMessagePart} from "@assistant-ui/react";
import dynamic from "next/dynamic";
import React, {useEffect, useId, useState} from "react";
import {activityDetail, activitySpan, durationLabel, partTiming, progressLabels, thoughtTitle, toolActivity, type ActivityIcon} from "../../lib/authoring-activity";
import type {ActivityTiming, AuthoringMessageMetadata, CompactionProgress} from "../../lib/authoring-chat-stream";
import {sanitizeWorkshopErrorText} from "../../lib/authoring-error-display";
import styles from "./ThinkingSteps.module.css";

const ConversationMarkdown = dynamic(() => import("./ConversationMarkdown"));
const icons: Record<ActivityIcon, React.ComponentType<{"aria-hidden": true}>> = {
  search: FiSearch, read: FiBookOpen, file: FiFileText, terminal: FiTerminal, check: FiCheck, tool: FiTool,
};

function useMessageMetadata() {
  return useAuiState(state => state.message.metadata?.custom as AuthoringMessageMetadata | undefined);
}

function useMessageRunning() {
  return useAuiState(state => state.message.status?.type === "running");
}

type ToolPart = Extract<ThreadAssistantMessagePart, {type: "tool-call"}>;

export interface StepsViewProps {
  parts: readonly ThreadAssistantMessagePart[];
  timings: readonly (ActivityTiming | undefined)[];
  /** The response is still running, and these are its newest parts. */
  live: boolean;
}

export function CompactionProgressView({progress}: {progress: CompactionProgress}) {
  const running = progress.status === "running";
  const label = running
    ? "Compacting conversation context…"
    : progress.status === "done"
      ? progress.compactedMessages
        ? `Context compacted (${progress.compactedMessages} ${progress.compactedMessages === 1 ? "message" : "messages"} summarized)`
        : "Context compacted"
      : "Context compaction skipped";
  return (
    <div className={styles.steps} role="status" data-testid="compaction-progress" data-status={progress.status}>
      <div className={styles.summary}>
        {progress.status === "done" && <FiCheck aria-hidden />}
        <span>{label}</span>
      </div>
      {running && (
        <div className={styles.bar} data-indeterminate="true" role="progressbar" aria-label={label}>
          <div />
        </div>
      )}
    </div>
  );
}

/** A run of thoughts and behind-the-scenes tool calls, collapsed to one line with a unified progress bar. */
export function StepsView({parts, timings, live}: StepsViewProps) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const shown = parts.filter(part => part.type === "tool-call" || (part.type === "reasoning" && part.text.trim()));
  if (!shown.length && !live) return null;
  const label = live ? (open ? "Thinking" : liveLabel(parts.at(-1))) : finishedLabel(shown, timings);
  const text = <span>{label}</span>;
  if (!shown.length) {
    return (
      <div className={styles.steps} role="status">
        <div className={styles.summary}>{text}</div>
        {live && (
          <div className={styles.bar} data-indeterminate="true" role="progressbar" aria-label={label}>
            <div />
          </div>
        )}
      </div>
    );
  }
  return <div className={styles.steps}>
    <button type="button" className={styles.summary} aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
      {text}<FiChevronRight className={styles.chevron} aria-hidden/>
    </button>
    {live && (
      <div className={styles.bar} data-indeterminate="true" role="progressbar" aria-label={label}>
        <div />
      </div>
    )}
    {open && <div id={bodyId} className={styles.body}>
      {shown.map((part, index) => part.type === "reasoning"
        ? <div key={index} className={styles.thought}><ConversationMarkdown text={part.text}/></div>
        : part.type === "tool-call" && <ToolStep key={part.toolCallId} part={part} live={live}/>)}
    </div>}
  </div>;
}

function liveLabel(part: ThreadAssistantMessagePart | undefined) {
  if (part?.type === "reasoning") return thoughtTitle(part.text) ?? "Thinking";
  const activity =
    part?.type === "tool-call" && part.result === undefined
      ? toolActivity(part.toolName, part.args as Record<string, unknown> | undefined)
      : undefined;
  return activity ? activity.running : "Thinking";
}

function finishedLabel(parts: readonly ThreadAssistantMessagePart[], timings: StepsViewProps["timings"]) {
  const span = activitySpan([...timings]);
  const thought = parts.some(part => part.type === "reasoning");
  const only =
    parts.length === 1 && parts[0].type === "tool-call"
      ? toolActivity(parts[0].toolName, parts[0].args as Record<string, unknown> | undefined)
      : undefined;
  if (only) return only.done;
  const verb = thought ? "Thought" : "Worked";
  return span === undefined ? verb : `${verb} for ${durationLabel(span)}`;
}

function ToolStep({part, live}: {part: ToolPart; live: boolean}) {
  const activity = toolActivity(part.toolName, part.args as Record<string, unknown> | undefined);
  const running = live && part.result === undefined;
  const rawError =
    part.isError
      ? (part.result && typeof part.result === "object" && "error" in part.result
          ? (part.result as { error?: unknown }).error
          : part.result)
      : undefined;
  const error = rawError !== undefined ? sanitizeWorkshopErrorText(rawError, part.toolName) : undefined;
  if (!activity && !part.isError) return null;
  const detail = activity ? activityDetail(activity, part.args as Record<string, unknown>) : undefined;
  const label = activity
    ? (running ? activity.running : activity.done)
    : part.toolName.replace(/_/g, " ");
  const Icon = error || part.isError ? FiAlertCircle : icons[activity!.icon];
  return <div className={styles.step} data-tool-call-id={part.toolCallId}>
    <Icon aria-hidden/>
    <span className={running ? styles.activeStep : undefined}>{label}</span>
    {detail && <span className={styles.detail} title={detail}>{detail}</span>}
    {error && <span className={styles.error}>{error}</span>}
  </div>;
}

function isThinkingPart(part: ThreadAssistantMessagePart | undefined): boolean {
  if (!part) return false;
  if (part.type === "reasoning") return true;
  return (
    part.type === "tool-call" &&
    Boolean(toolActivity(part.toolName, part.args as Record<string, unknown> | undefined))
  );
}

export const ThinkingSteps = React.memo(function ThinkingSteps({indices}: {indices: readonly number[]}) {
  const content = useAuiState(state => state.message.content);
  const activity = useMessageMetadata()?.activity;
  const running = useMessageRunning();
  const hasRunningStep = indices.some(index => {
    const part = content[index];
    return part?.type === "tool-call" && part.result === undefined && !part.isError;
  });
  return <StepsView parts={indices.map(index => content[index] as ThreadAssistantMessagePart)}
    timings={indices.map(index => partTiming(content, index, activity))}
    live={running && (indices.at(-1) === content.length - 1 || hasRunningStep)}/>;
});

/** Shown before the first part, and whenever the response is still running without a live thinking or tool bar. */
export function WaitingForResponse() {
  const waiting = useAuiState(state => {
    if (state.message.status?.type !== "running") return false;
    const content = state.message.content as readonly ThreadAssistantMessagePart[];
    const last = content.at(-1);
    if (!last) return true;
    if (isThinkingPart(last)) return false;
    const hasRunningTool = content.some(
      part => part.type === "tool-call" && part.result === undefined && !part.isError
    );
    return !hasRunningTool;
  });
  return waiting ? <StepsView parts={[]} timings={[]} live/> : null;
}

export function ElapsedView({timing, now, immediate = false}: {timing: ActivityTiming; now: number; immediate?: boolean}) {
  const elapsed = timing.startedAt ? Math.max(0, now - timing.startedAt) : 0;
  const {progress} = timing;
  if (!immediate && elapsed < 800 && !progress) return null;
  const segments = progress ? progressLabels(progress) : [];
  const duration = elapsed >= 5000 ? durationLabel(elapsed) : undefined;
  const drawingSteps = progress?.stage === "drawing" && progress.steps ? progress.steps : undefined;
  const drawingStep = drawingSteps ? (progress?.step ?? 0) : undefined;
  const batchTotal = !drawingSteps && progress?.total && progress.total > 1 ? progress.total : undefined;
  const batchDone = batchTotal ? Math.min(batchTotal, progress?.done ?? 0) : undefined;
  const isDeterminate = Boolean(drawingSteps || (batchTotal && (batchDone ?? 0) > 0));
  const maxVal = drawingSteps ?? batchTotal;
  const nowVal = drawingSteps ? drawingStep : batchDone;
  const pct = isDeterminate && maxVal ? Math.max(4, Math.min(100, (Number(nowVal ?? 0) / maxVal) * 100)) : undefined;
  const barLabel = progress?.stage === "drawing" ? "Drawing" : segments.at(-1) ?? "Progress";

  return (
    <div className={styles.elapsed}>
      {(segments.length > 0 || duration) && (
        <div className={styles.elapsedRow}>
          {segments.map((seg, idx) => (
            <span key={idx} className={idx === 0 && segments.length > 1 ? styles.batchCount : undefined}>
              {seg}
            </span>
          ))}
          {duration && <span className={styles.duration}>{duration}</span>}
        </div>
      )}
      <div
        className={styles.bar}
        data-indeterminate={!isDeterminate ? "true" : undefined}
        role="progressbar"
        aria-label={barLabel}
        {...(isDeterminate && maxVal !== undefined
          ? { "aria-valuemin": 0, "aria-valuemax": maxVal, "aria-valuenow": nowVal }
          : {})}
      >
        <div style={pct !== undefined ? { width: `${pct}%` } : undefined} />
      </div>
    </div>
  );
}

/** How long a visible tool has been running. Image requests can wait for a free GPU. */
export function ToolElapsed({toolCallId, active}: {toolCallId: string; active?: boolean}) {
  const timing = useMessageMetadata()?.activity?.[toolCallId];
  const running = useMessageRunning() && (active ?? !timing?.finishedAt) && !timing?.finishedAt;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  if (!running) return null;
  return <ElapsedView timing={timing ?? {}} now={now} immediate={Boolean(active)}/>;
}

const outcomes = {
  stopped: "Stopped",
  failed: "The response failed before it finished.",
  interrupted: "The response was interrupted.",
};

export const WebsiteUpdateContext = React.createContext<string | null>(null);

export function ResponseOutcome() {
  const outcome = useMessageMetadata()?.outcome;
  const messageId = useAuiState(state => state.message.id);
  const updating = React.useContext(WebsiteUpdateContext);
  if (outcome === "failed" && updating === messageId) return null;
  return outcome ? <p className={styles.outcome}>{outcome !== "stopped" && <FiAlertCircle aria-hidden/>}{outcomes[outcome]}</p> : null;
}
