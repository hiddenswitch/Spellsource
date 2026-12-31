export type EffectLifecycleStage =
  | "cast"
  | "flight_departure"
  | "flight_midpoint"
  | "flight_arrival"
  | "impact"
  | "status_apply"
  | "status_loop_start"
  | "status_refresh"
  | "status_move"
  | "status_silhouette"
  | "status_loop_end"
  | "status_removed"
  | "status_reapplied"
  | "status_reconnected";

export interface RenderedFootprintSample {
  sourcePos?: [number, number, number];
  targetPos?: [number, number, number];
  effectPos?: [number, number, number];
  effectFootprint?: [number, number];
  targetFootprint?: [number, number];
  tangentDeg?: number;
}

export interface CastFrame {
  url: string;
  ms: number;
  sourceId?: number;
  target?: number;
  targetIds?: number[];
  visible?: boolean;
  issued?: number;
  completed?: number;
  phase?: EffectLifecycleStage | (string & {});
  targetDisappeared?: boolean;
  statusKind?: "frozen" | "shield" | "ongoing" | (string & {});
  stacks?: number;
  providers?: string[];
  hostSlot?: number;
  hostSilhouette?: string;
  rendered?: RenderedFootprintSample;
}

function isStatusFrame(frame: CastFrame): boolean {
  return Boolean(
    frame.statusKind ||
      (typeof frame.phase === "string" && frame.phase.startsWith("status_"))
  );
}

/**
 * Keep the selected frame.
 * - For persistent enchantments / statuses (#2166), capture the first and last frames
 *   of the active loop plus the board after removal alongside the selected frame.
 * - For one-shot casts / flights / impacts, spend the other three image slots on the
 *   beginning, middle, and end of the same visible cast, falling back to recording bounds.
 */
export function reviewFrames(frames: CastFrame[], selected: number): CastFrame[] {
  const anchor = frames[selected];
  if (!anchor) throw new Error("Select a recorded frame.");

  if (frames.some(isStatusFrame)) {
    const loopStart =
      frames.find((f) => f.phase === "status_loop_start") ??
      frames.find((f) => f.visible !== false && f.phase !== "status_removed") ??
      frames[0];
    const activeLoopFrames = frames.filter(
      (f) => f.visible !== false && f.phase !== "status_removed"
    );
    const loopEnd =
      [...frames].reverse().find((f) => f.phase === "status_loop_end") ??
      activeLoopFrames.at(-1) ??
      frames.at(-1)!;
    const loopEndIdx = frames.lastIndexOf(loopEnd);
    const afterRemoval =
      frames.find((f) => f.phase === "status_removed") ??
      frames.slice(Math.max(0, loopEndIdx + 1)).find((f) => f.visible === false);

    const orderedCandidates = [
      anchor,
      loopStart,
      loopEnd,
      ...(afterRemoval ? [afterRemoval] : []),
    ];
    const unique: CastFrame[] = [];
    for (const candidate of orderedCandidates) {
      if (candidate && !unique.includes(candidate) && unique.length < 4) {
        unique.push(candidate);
      }
    }
    return unique.sort((a, b) => a.ms - b.ms);
  }

  // Completing a punch or cast increments the completion counter before
  // Unity holds the result on screen. Scrubbing that hold should still send
  // the wind-up, contact and follow-through, alongside the chosen frame.
  if (anchor.issued != null) {
    const issued = anchor.issued + Number(anchor.phase === "ready");
    const motion = frames.filter(frame => frame.issued === issued &&
      frame.phase !== "ready" && (frame.completed ?? 0) < issued);
    if (motion.length >= 3) {
      const at = (fraction: number) => motion[Math.floor(fraction * motion.length)];
      return [...new Set([at(0.1), at(0.5), at(0.85), anchor])].sort((a, b) => a.ms - b.ms);
    }
  }

  const sameTargets = (a: CastFrame, b: CastFrame) => {
    if (a.target !== b.target) return false;
    if (a.targetIds || b.targetIds) {
      return (a.targetIds ?? []).join(",") === (b.targetIds ?? []).join(",");
    }
    return true;
  };

  const visible = frames.filter(
    (frame) =>
      frame.visible &&
      sameTargets(frame, anchor) &&
      frame.completed === anchor.completed
  );
  const sequence = visible.length >= 3 ? visible : frames;
  return [
    ...new Set([
      sequence[0],
      sequence[Math.floor(sequence.length / 2)],
      sequence.at(-1)!,
      anchor,
    ]),
  ].sort((a, b) => a.ms - b.ms);
}

function formatVec2(pair?: [number, number]): string | undefined {
  if (!pair || pair.length < 2) return undefined;
  const fmt = (n: number) => Number(n.toFixed(2)).toString();
  return `${fmt(pair[0])}×${fmt(pair[1])}`;
}

function formatFrameSample(f: CastFrame): string {
  const targetDesc =
    f.targetIds && f.targetIds.length > 0
      ? `targets ${f.targetIds.join(", ")}`
      : `target ${f.target ?? "unknown"}`;
  const details: string[] = [];
  if (f.phase) details.push(`phase=${f.phase}`);
  if (typeof f.rendered?.tangentDeg === "number") {
    details.push(`tangent=${Math.round(f.rendered.tangentDeg)}°`);
  }
  const effFp = formatVec2(f.rendered?.effectFootprint);
  const tgtFp = formatVec2(f.rendered?.targetFootprint);
  if (effFp && tgtFp) {
    details.push(`footprint=${effFp} vs actor=${tgtFp}`);
  } else if (effFp) {
    details.push(`footprint=${effFp}`);
  }
  if (f.targetDisappeared) {
    details.push("target disappeared before impact");
  }
  if (typeof f.stacks === "number") {
    details.push(`stacks=${f.stacks}`);
  }
  if (f.providers && f.providers.length > 0) {
    details.push(`providers=${f.providers.join("+")}`);
  }
  if (f.hostSilhouette) {
    details.push(`silhouette=${f.hostSilhouette}`);
  }
  return details.length > 0
    ? `${f.ms} ms (${targetDesc}; ${details.join(", ")})`
    : `${f.ms} ms (${targetDesc})`;
}

export function reviewPrompt(
  frames: CastFrame[],
  card: string,
  previous: boolean,
  sourceId: number
): string {
  const times = frames.map(formatFrameSample).join(", ");
  const hasMultiTarget = frames.some((f) => (f.targetIds?.length ?? 0) > 1);
  const hasDisappeared = frames.some((f) => f.targetDisappeared);
  const hasFootprint = frames.some(
    (f) => Boolean(f.rendered?.effectFootprint || f.rendered?.targetFootprint)
  );
  const hasFlightTangent = frames.some(
    (f) =>
      typeof f.rendered?.tangentDeg === "number" ||
      (typeof f.phase === "string" && f.phase.startsWith("flight"))
  );
  const statusKinds = new Set(
    frames
      .map((f) => (f.statusKind ?? "").toLowerCase())
      .filter((k) => k.length > 0)
  );
  const lowerCard = card.toLowerCase();
  const isFrozen =
    statusKinds.has("frozen") || lowerCard.includes("frozen");
  const isShield =
    statusKinds.has("shield") || lowerCard.includes("shield");
  const isPersistentStatus =
    isFrozen || isShield || frames.some(isStatusFrame);

  const lines = [
    `Critique the ${previous ? "previous" : "current"} effect on ${card} in these native Unity battlefield captures.`,
    `Recorded source entity ${sourceId}. Samples in order from recording start are ${times}.`,
    "Target IDs are sampled game state. Judge the actual position from the pixels.",
    "Check cast, flight, impact and any persistent status against the brief. Report which phases are visible.",
  ];

  if (hasMultiTarget) {
    lines.push(
      "Verify that a cast cue plays once at the source actor while each resolved target receives its own flight and impact."
    );
  }
  if (hasFlightTangent) {
    lines.push(
      "Verify projectile head orientation along the trajectory tangent across departure, midpoint, and arrival."
    );
  }
  if (hasDisappeared) {
    lines.push(
      "A target disappeared before impact: verify the projectile finishes cleanly at the resolved launch destination without snapping back to the source actor."
    );
  }
  if (hasFootprint) {
    lines.push(
      "Compare the rendered particle footprint against the affected target actor's silhouette and adjacent board actors."
    );
  }
  if (isPersistentStatus) {
    lines.push(
      "Check persistent status lifecycle across apply, refresh, host slot movement, silhouette changes, stacks or concurrent providers, first and last loop frames, and verify clean board state after removal, reapplication, and reconnect."
    );
  }
  if (isFrozen) {
    lines.push(
      "For Frozen, check the contact between the ice shell and the host silhouette."
    );
  }
  if (isShield) {
    lines.push(
      "For Shield, check that the outline stays attached and the creature and stat gems remain readable."
    );
  }

  lines.push(
    "Identify one visible defect by timestamp and entity if present and suggest the smallest correction.",
    "Do not change the project. Flag any missing evidence instead of inferring unseen motion."
  );

  return lines.join(" ");
}
