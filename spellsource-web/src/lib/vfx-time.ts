export const CEL_FPS = 12;
export const MOTION_FPS = 60;

// Integer Aseprite durations need a repeating 83, 84, 83 ms pattern.
export function celDurationMs(index: number): number {
  return Math.round((index + 1) * 1000 / CEL_FPS) - Math.round(index * 1000 / CEL_FPS);
}
