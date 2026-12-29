// Shared by the agent and the Workshop viewer. Each suggestion changes one visual variable.
const advice: Record<string, string> = {
  non_native_pitch: "Use cel width / 50 for startSize. Keep size over lifetime off and draw the taper in the cels.",
  undersized_effect: "Open the silhouette with longer rays or a wider emitter radius at the same pitch.",
  oversized_effect: "Pull in the outer marks or shorten the wake. Check the footprint on a second actor.",
  missing_cast: "Check that the Cast branch bursts at time zero.",
  missing_impact: "Trigger Hit on arrival and leave time for it to open.",
  static_projectile: "Bind the moving head to Missile and put its wake in World space.",
  too_fast_single_frame_flight: "Allow at least three distinct flight poses at 12 FPS (250 ms total).",
  flight_jump: "Reduce missile speed or ease more evenly near arrival.",
  clipped_effect: "Check the edges on a wider stage before changing the arc or burst.",
  actor_obscured: "Clear the face and torso. Place glints along the silhouette.",
  empty_loop_frame: "Check for an empty cel or a gap between loop bursts.",
  static_loop: "Add a moving glint or check the frame-over-time curve.",
  loop_seam: "Compare the first pose with the refresh pose and align the loop period.",
  lingers_after_end: "Stop emission on contact and shorten the lifetime of late particles.",
  no_visible_particles: "Check the frame references, initial burst and alpha.",
};

export function vfxCritique(warnings: readonly string[]) {
  return warnings.map(key => advice[key] ?? key.replaceAll("_", " "));
}
