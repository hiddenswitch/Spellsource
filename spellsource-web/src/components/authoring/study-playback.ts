import {CEL_FPS} from "../../lib/vfx-time";
export interface StudyFile {
  src: string;
  name: string;
  label: string;
  tab?: string;
  caption?: string;
  animationSize?: {width: number; height: number};
}

export function studyLabel(file: StudyFile) {
  if (file.tab) return file.tab;
  const name = file.name.toLowerCase();
  if (name.endsWith(".zip")) return "Source";
  if (name.includes("filmstrip")) return "Filmstrip";
  if (name.endsWith(".gif") && name.includes("fragment")) return "Fragments";
  if (/\.(webp|gif|apng)$/.test(name) || /animat(ed|ion)/i.test(file.label)) return "Animation";
  if (/strip|sheet/.test(name)) return "Sprite strip";
  if (/detail|close-up/.test(name)) return "Close-ups";
  if (/comparison|compare/.test(name)) return "Comparison";
  if (/cels/.test(name)) return "Cels";
  if (/preview|enlarged|zoom|compact|\d+x/.test(name)) return "Preview";
  return "Sprite";
}

export function studyTitle(file: StudyFile) {
  if (file.caption) return file.caption;
  if (/^(?:open|view|watch|download|play)\b/i.test(file.label)) return studyLabel(file);
  return file.label || file.name;
}

export function studyOrder(file: StudyFile) {
  switch (studyLabel(file)) {
    case "Animation": return 0;
    case "Fragments": return 1;
    case "Sprite strip": return 3;
    case "Filmstrip": return 4;
    case "Card": return 5;
    case "Source": return 6;
    default: return 2;
  }
}

export type StudySequence = {
  width: number;
  height: number;
  frames: (VideoFrame | ImageBitmap)[];
  // Cumulative end times in milliseconds, one per cel, including a fully transparent last cel.
  ends: number[];
  strip: boolean;
};

// The renderer can coalesce identical frames. Use encoded durations instead of assuming 60 Hz.
export function frameAt(ends: number[], time: number) {
  const cursor = time % ends[ends.length - 1];
  return ends.findIndex(end => cursor < end);
}

export function studyScale(width: number, height: number, availableWidth: number, availableHeight: number, dpr: number, maxScale = 24) {
  const fit = Math.min(availableWidth / width, availableHeight / height);
  return Math.max(1, Math.floor(Math.min(fit, maxScale) * dpr));
}

function isCelStrip(file: StudyFile, width: number, height: number) {
  // Only the named, single-row 8 px workshop format implies cel geometry.
  return height === 8 && width > 8 && width % 8 === 0 && width <= 8 * 64 &&
    /strip|sheet|cels/i.test(file.name) && !/filmstrip/i.test(file.name);
}

// A Unity contact sheet has a 16 px timing label above each 256×192 panel. Reflow
// intact labeled panels in narrow chats, leaving nonstandard sheets untouched.
export function filmstripLayout(file: StudyFile, width: number, height: number, available: number) {
  if (studyLabel(file) !== "Filmstrip" || width % 256 || height % 208 || !width || !height) return;
  const across = width / 256;
  const count = across * (height / 208);
  const columns = Math.min(across, Math.max(1, Math.floor(available / 256)));
  if (columns === across) return;
  return {across, count, columns, width: columns * 256, height: Math.ceil(count / columns) * 208};
}

export function closeSequence(sequence: StudySequence) {
  for (const frame of sequence.frames) frame.close();
}

// Keep each visible preview bounded. Large clips and browsers without ImageDecoder can still
// play the original with the browser's native image element, without buffering every frame.
export async function decodeStudy(file: StudyFile, signal: AbortSignal): Promise<StudySequence | null> {
  if (!file.src.startsWith("/api/authoring/uploads?") && !file.src.startsWith("/art/") &&
      !/^data:image\/(png|webp|gif);base64,/.test(file.src)) return null;
  if (typeof ImageDecoder === "undefined" && (typeof createImageBitmap === "undefined" || !/strip|sheet|cels/i.test(file.name))) return null;
  const response = await fetch(file.src, {signal, credentials: "same-origin", redirect: "error"});
  if (!response.ok) throw new Error("Preview unavailable");
  const blob = await response.blob();
  const frames: StudySequence["frames"] = [];
  const ends: number[] = [];
  let decoder: ImageDecoder | undefined;
  try {
    if (typeof ImageDecoder !== "undefined" && await ImageDecoder.isTypeSupported(blob.type)) {
      decoder = new ImageDecoder({data: await blob.arrayBuffer(), type: blob.type, preferAnimation: true});
      await decoder.tracks.ready;
      const count = decoder.tracks.selectedTrack?.frameCount ?? 0;
      if (!count || count > 300) return null;
      for (let i = 0; i < count; i++) {
        if (signal.aborted) throw new Error("Preview cancelled");
        const {image} = await decoder.decode({frameIndex: i});
        frames.push(image);
        if (image.displayWidth * image.displayHeight * count > 8_388_608) throw new Error("Use native playback");
        ends.push((ends[i - 1] ?? 0) + (image.duration ? image.duration / 1000 : 1000 / CEL_FPS));
      }
    } else {
      const bitmap = await createImageBitmap(blob);
      frames.push(bitmap);
      if (!file.name.endsWith(".png")) throw new Error("Use native playback");
    }
    if (signal.aborted) throw new Error("Preview cancelled");
    const first = frames[0];
    const width = "displayWidth" in first ? first.displayWidth : first.width;
    const height = "displayHeight" in first ? first.displayHeight : first.height;
    const strip = frames.length === 1 && isCelStrip(file, width, height);
    return {width, height, frames, strip, ends: strip
      ? Array.from({length: width / 8}, (_, i) => (i + 1) * 1000 / CEL_FPS) : ends};
  } catch {
    for (const frame of frames) frame.close();
    return null;
  } finally {
    decoder?.close();
  }
}
