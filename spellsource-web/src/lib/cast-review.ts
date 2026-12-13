export interface CastFrame {
  url: string;
  ms: number;
  target?: number;
  visible?: boolean;
  completed?: number;
}

// Keep the selected frame. Spend the other three image slots on the beginning,
// middle and end of the same visible cast, falling back to the recording bounds.
export function reviewFrames(frames: CastFrame[], selected: number) {
  const anchor = frames[selected];
  if (!anchor) throw new Error("Select a recorded frame.");
  const visible = frames.filter(frame => frame.visible && frame.target === anchor.target &&
    frame.completed === anchor.completed);
  const sequence = visible.length >= 3 ? visible : frames;
  return [...new Set([sequence[0],sequence[Math.floor(sequence.length/2)],sequence.at(-1)!,anchor])]
    .sort((a,b)=>a.ms-b.ms);
}

export function reviewPrompt(frames: CastFrame[], card: string, previous: boolean, sourceId: number) {
  const times = frames.map(f=>f.ms+" ms (target "+(f.target ?? "unknown")+")").join(", ");
  return [
    "Critique the "+(previous ? "previous" : "current")+" effect on "+card+" in these native Unity battlefield captures.",
    "Recorded source entity "+sourceId+". Samples in order from recording start are "+times+".",
    "Target IDs are sampled game state. Judge the actual position from the pixels.",
    "Check cast, flight, impact and any persistent status against the brief. Report which phases are visible.",
    "Identify one visible defect by timestamp and entity if present and suggest the smallest correction.",
    "Do not change the project. Flag any missing evidence instead of inferring unseen motion.",
  ].join(" ");
}
