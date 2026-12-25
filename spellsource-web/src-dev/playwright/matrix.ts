export type InputModality = "mouse+keyboard" | "touch" | "touch+keyboard";

export interface TargetViewportProfile {
  id: string;
  label: string;
  viewport: { width: number; height: number };
  deviceScaleFactor: number;
  hasTouch: boolean;
  isMobile: boolean;
  modality: InputModality;
  orientation: "portrait" | "landscape";
}

/**
 * Representative target resolutions and input modalities for Spellsource web,
 * Collection, Authoring Workshop, and embedded/fullscreen Unity WebGL verification.
 */
export const TARGET_VIEWPORT_MATRIX: readonly TargetViewportProfile[] = [
  {
    id: "mobile-portrait-390",
    label: "Mobile Portrait (iPhone 14/15 class, 390x844 @3x, touch)",
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    hasTouch: true,
    isMobile: true,
    modality: "touch",
    orientation: "portrait",
  },
  {
    id: "mobile-landscape-844",
    label: "Mobile Landscape (844x390 @2x, touch)",
    viewport: { width: 844, height: 390 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    modality: "touch",
    orientation: "landscape",
  },
  {
    id: "tablet-portrait-768",
    label: "Tablet Portrait (768x1024 @2x, touch+keyboard)",
    viewport: { width: 768, height: 1024 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: false,
    modality: "touch+keyboard",
    orientation: "portrait",
  },
  {
    id: "desktop-1280",
    label: "Laptop Desktop (1280x800 @1x, mouse+keyboard)",
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    hasTouch: false,
    isMobile: false,
    modality: "mouse+keyboard",
    orientation: "landscape",
  },
  {
    id: "desktop-1920",
    label: "Wide Desktop (1920x1080 @1x, mouse+keyboard)",
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
    hasTouch: false,
    isMobile: false,
    modality: "mouse+keyboard",
    orientation: "landscape",
  },
] as const;
