// Same-origin WebAssembly libwebp lossless VP8L encoder for browsers whose
// <canvas>.toDataURL("image/webp", 1) falls back to PNG or lossy VP8 (Safari / WebKit).

import type { EncodeOptions } from "@jsquash/webp/meta.js";
import type { WebPModule } from "@jsquash/webp/codec/enc/webp_enc.js";

const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8,
  0, 65, 0, 253, 15, 253, 98, 11,
]);

type NodeBuiltinProcess = NodeJS.Process & {
  getBuiltinModule?: <T = unknown>(id: string) => T | undefined;
};

let encoderModulePromise: Promise<WebPModule> | null = null;

function supportsWasmSimd(): boolean {
  try {
    return typeof WebAssembly !== "undefined" && WebAssembly.validate(SIMD_PROBE);
  } catch {
    return false;
  }
}

async function tryLoadNodeLocalWasm(
  wasmFile: string
): Promise<WebAssembly.Module | null> {
  if (typeof process === "undefined" || !process.versions?.node) {
    return null;
  }
  // In a real browser context process.versions.node is undefined; in Jest jsdom
  // location.port is empty so there is no HTTP server serving /static/wasm/.
  if (
    typeof window !== "undefined" &&
    typeof location !== "undefined" &&
    Boolean(location.port)
  ) {
    return null;
  }
  const proc = process as NodeBuiltinProcess;
  const fs = proc.getBuiltinModule?.<typeof import("node:fs")>("node:fs");
  const path = proc.getBuiltinModule?.<typeof import("node:path")>("node:path");
  if (!fs || !path) {
    return null;
  }
  const cwd = process.cwd();
  const candidates = [
    path.resolve(cwd, "public/static/wasm", wasmFile),
    path.resolve(cwd, "spellsource-web/public/static/wasm", wasmFile),
    path.resolve(cwd, "node_modules/@jsquash/webp/codec/enc", wasmFile),
    path.resolve(cwd, "../node_modules/@jsquash/webp/codec/enc", wasmFile),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const bytes = fs.readFileSync(candidate);
      return WebAssembly.compile(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      );
    }
  }
  return null;
}

async function loadWasmModule(wasmFile: string): Promise<WebAssembly.Module> {
  const localModule = await tryLoadNodeLocalWasm(wasmFile);
  if (localModule) {
    return localModule;
  }

  const response = await fetch(`/static/wasm/${wasmFile}`, {
    credentials: "same-origin",
  });
  if (!response.ok) {
    throw new Error(`Failed to load WebP encoder WASM (${response.status}).`);
  }
  if (typeof WebAssembly.compileStreaming === "function") {
    try {
      return await WebAssembly.compileStreaming(response.clone());
    } catch {
      // Fall back to ArrayBuffer compilation when Content-Type is non-wasm.
    }
  }
  return WebAssembly.compile(await response.arrayBuffer());
}

/**
 * Compiles and asynchronously instantiates the libwebp WASM module without
 * blocking or hitting main-thread >4KB synchronous WebAssembly.Instance limits.
 */
export function ensureLosslessWebpWasmEncoder(): Promise<WebPModule> {
  if (!encoderModulePromise) {
    encoderModulePromise = (async () => {
      const useSimd = supportsWasmSimd();
      const wasmFile = useSimd ? "webp_enc_simd.wasm" : "webp_enc.wasm";
      const [wasmModule, factoryMod] = await Promise.all([
        loadWasmModule(wasmFile),
        useSimd
          ? import("@jsquash/webp/codec/enc/webp_enc_simd.js")
          : import("@jsquash/webp/codec/enc/webp_enc.js"),
      ]);

      let instantiateError: unknown = null;
      const emModule = await factoryMod.default({
        noInitialRun: true,
        instantiateWasm(
          imports: WebAssembly.Imports,
          callback: (
            instance: WebAssembly.Instance,
            mod: WebAssembly.Module
          ) => void
        ) {
          void WebAssembly.instantiate(wasmModule, imports).then(
            (instance) => {
              callback(instance, wasmModule);
            },
            (err) => {
              instantiateError = err;
            }
          );
          return {};
        },
      });
      if (instantiateError) {
        throw instantiateError;
      }
      return emModule;
    })().catch((err) => {
      encoderModulePromise = null;
      throw err;
    });
  }
  return encoderModulePromise;
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined" && typeof Buffer.from === "function") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
      "base64"
    );
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

const LOSSLESS_ENCODE_OPTIONS: EncodeOptions = {
  quality: 75,
  target_size: 0,
  target_PSNR: 0,
  method: 1,
  sns_strength: 50,
  filter_strength: 60,
  filter_sharpness: 0,
  filter_type: 1,
  partitions: 0,
  segments: 4,
  pass: 1,
  show_compressed: 0,
  preprocessing: 0,
  autofilter: 0,
  partition_limit: 0,
  alpha_compression: 1,
  alpha_filtering: 1,
  alpha_quality: 100,
  lossless: 1,
  exact: 1,
  image_hint: 0,
  emulate_jpeg_size: 0,
  thread_level: 0,
  low_memory: 0,
  near_lossless: 100,
  use_delta_palette: 0,
  use_sharp_yuv: 0,
  qmin: 0,
  qmax: 100,
};

/**
 * Encodes an RGBA pixel buffer into a bit-exact lossless VP8L WebP data URL
 * (`data:image/webp;base64,...`) suitable for `animatedBattlefield()`.
 */
export async function encodeLosslessWebpDataUrl(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Promise<string> {
  const emModule = await ensureLosslessWebpWasmEncoder();
  const encoded = emModule.encode(
    rgba as unknown as BufferSource,
    width,
    height,
    LOSSLESS_ENCODE_OPTIONS
  );
  if (!encoded || !encoded.byteLength) {
    throw new Error("Could not encode lossless WebP frame.");
  }
  const view = new Uint8Array(
    encoded.buffer,
    encoded.byteOffset,
    encoded.byteLength
  );
  return `data:image/webp;base64,${uint8ToBase64(view)}`;
}
