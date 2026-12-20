const PNG_SIGNATURE_HEX = "89504e470d0a1a0a";

export function decodePngDataUrlOrBase64(raw: string): Buffer {
  const trimmed = raw.trim();
  const commaIdx = trimmed.indexOf(",");
  const rawBase64 =
    commaIdx >= 0 && trimmed.toLowerCase().startsWith("data:")
      ? trimmed.slice(commaIdx + 1)
      : trimmed;
  const bytes = Buffer.from(rawBase64, "base64");
  if (bytes.length < 33 || bytes.toString("hex", 0, 8) !== PNG_SIGNATURE_HEX) {
    throw new Error("Invalid PNG header");
  }
  return bytes;
}

export function pngDimensions(bytes: Buffer): { width: number; height: number } {
  if (
    bytes.length < 33 ||
    bytes.toString("hex", 0, 8) !== PNG_SIGNATURE_HEX ||
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString("ascii", 12, 16) !== "IHDR"
  ) {
    throw new Error("Invalid PNG header");
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height || width > 0x7fffffff || height > 0x7fffffff) {
    throw new Error("Invalid PNG dimensions");
  }
  return { width, height };
}
