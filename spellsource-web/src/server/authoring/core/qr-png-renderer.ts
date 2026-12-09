import sharp from "sharp";

export interface RenderedQrPngResult {
  base64Data: string;
  width: number;
  height: number;
  matrixSize: number;
  version: number;
  mimeType: "image/png";
}

export interface RenderQrPngOptions {
  caption?: string;
  modulePx?: number;
  quietZoneModules?: number;
}

/**
 * ISO/IEC 18004 Table 9 + Table E.1 parameters for Versions 1..10 at Error Correction Level M (00).
 * Each tuple: [totalCodewords, ecCodewordsPerBlock, numBlocksGroup1, dataCwGroup1, numBlocksGroup2, dataCwGroup2, alignmentCenters[]]
 */
const QR_VERSION_ECC_M_SPECS: Record<
  number,
  {
    totalDataCw: number;
    ecCwPerBlock: number;
    g1Blocks: number;
    g1DataCw: number;
    g2Blocks: number;
    g2DataCw: number;
    alignments: number[];
  }
> = {
  1: { totalDataCw: 16, ecCwPerBlock: 10, g1Blocks: 1, g1DataCw: 16, g2Blocks: 0, g2DataCw: 0, alignments: [] },
  2: { totalDataCw: 28, ecCwPerBlock: 16, g1Blocks: 1, g1DataCw: 28, g2Blocks: 0, g2DataCw: 0, alignments: [6, 18] },
  3: { totalDataCw: 44, ecCwPerBlock: 26, g1Blocks: 1, g1DataCw: 44, g2Blocks: 0, g2DataCw: 0, alignments: [6, 22] },
  4: { totalDataCw: 64, ecCwPerBlock: 18, g1Blocks: 2, g1DataCw: 32, g2Blocks: 0, g2DataCw: 0, alignments: [6, 26] },
  5: { totalDataCw: 86, ecCwPerBlock: 24, g1Blocks: 2, g1DataCw: 43, g2Blocks: 0, g2DataCw: 0, alignments: [6, 30] },
  6: { totalDataCw: 108, ecCwPerBlock: 16, g1Blocks: 4, g1DataCw: 27, g2Blocks: 0, g2DataCw: 0, alignments: [6, 34] },
  7: { totalDataCw: 124, ecCwPerBlock: 18, g1Blocks: 4, g1DataCw: 31, g2Blocks: 0, g2DataCw: 0, alignments: [6, 22, 38] },
  8: { totalDataCw: 152, ecCwPerBlock: 22, g1Blocks: 2, g1DataCw: 38, g2Blocks: 2, g2DataCw: 38, alignments: [6, 24, 42] },
  9: { totalDataCw: 180, ecCwPerBlock: 22, g1Blocks: 3, g1DataCw: 36, g2Blocks: 2, g2DataCw: 36, alignments: [6, 26, 46] },
  10: { totalDataCw: 213, ecCwPerBlock: 26, g1Blocks: 4, g1DataCw: 43, g2Blocks: 1, g2DataCw: 44, alignments: [6, 28, 50] },
};

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const lead = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j++) {
      rem[j] ^= gfMul(gen[j + 1], lead);
    }
  }
  return rem;
}

/**
 * Pure ISO/IEC 18004 Byte-mode QR Code matrix encoder (ECC Level M, Versions 1..10).
 * Returns a boolean[][] matrix (`true` = dark module, `false` = light module).
 */
export function encodeQrMatrix(payload: string): { matrix: boolean[][]; version: number } {
  const utf8 = Buffer.from(payload, "utf8");
  if (utf8.length === 0) {
    throw new Error("QR payload must be non-empty.");
  }

  let version = 0;
  for (let v = 1; v <= 10; v++) {
    const charCountBits = v <= 9 ? 8 : 16;
    const neededCw = Math.ceil((4 + charCountBits + utf8.length * 8) / 8);
    if (neededCw <= QR_VERSION_ECC_M_SPECS[v].totalDataCw) {
      version = v;
      break;
    }
  }
  if (version === 0) {
    throw new Error(`QR payload length (${utf8.length} bytes) exceeds Version 10-M capacity.`);
  }

  const spec = QR_VERSION_ECC_M_SPECS[version];
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte mode indicator (0100) + character count
  pushBits(0b0100, 4);
  pushBits(utf8.length, version <= 9 ? 8 : 16);
  for (const byte of utf8) {
    pushBits(byte, 8);
  }

  // Terminator (up to 4 zero bits) + pad to byte boundary + alternating 0xEC / 0x11 pad bytes
  const maxDataBits = spec.totalDataCw * 8;
  const term = Math.min(4, maxDataBits - bits.length);
  pushBits(0, term);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCodewords = new Uint8Array(spec.totalDataCw);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    dataCodewords[i] = b;
  }
  let padToggle = true;
  for (let i = bits.length / 8; i < spec.totalDataCw; i++) {
    dataCodewords[i] = padToggle ? 0xec : 0x11;
    padToggle = !padToggle;
  }

  // Split into blocks & compute Reed-Solomon ECC per block, then interleave
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < spec.g1Blocks; b++) {
    const blk = dataCodewords.subarray(offset, offset + spec.g1DataCw);
    offset += spec.g1DataCw;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeRemainder(blk, spec.ecCwPerBlock));
  }
  for (let b = 0; b < spec.g2Blocks; b++) {
    const blk = dataCodewords.subarray(offset, offset + spec.g2DataCw);
    offset += spec.g2DataCw;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeRemainder(blk, spec.ecCwPerBlock));
  }

  const finalCodewords: number[] = [];
  const maxBlockLen = Math.max(spec.g1DataCw, spec.g2DataCw);
  for (let i = 0; i < maxBlockLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) finalCodewords.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ecCwPerBlock; i++) {
    for (const ec of ecBlocks) {
      finalCodewords.push(ec[i]);
    }
  }

  const size = version * 4 + 17;
  const modules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const isFunction: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = dark;
    isFunction[r][c] = true;
  };

  // Finder patterns + white separators
  const placeFinder = (topR: number, leftC: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        const dark = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 && (dist === 3 || dist <= 1);
        setFunc(topR + dr, leftC + dc, dark);
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Alignment patterns (skipping corners overlapping finders)
  const centers = spec.alignments;
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === centers.length - 1) ||
        (i === centers.length - 1 && j === 0)
      ) {
        continue;
      }
      const cr = centers[i];
      const cc = centers[j];
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFunc(cr + dr, cc + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    if (!isFunction[6][i]) setFunc(6, i, i % 2 === 0);
    if (!isFunction[i][6]) setFunc(i, 6, i % 2 === 0);
  }

  // Dark module & reserve Format Information modules
  setFunc(size - 8, 8, true);
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      if (!isFunction[8][i]) setFunc(8, i, false);
      if (!isFunction[i][8]) setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    if (!isFunction[8][size - 1 - i]) setFunc(8, size - 1 - i, false);
  }
  for (let i = 0; i < 7; i++) {
    if (!isFunction[size - 1 - i][8]) setFunc(size - 1 - i, 8, false);
  }

  // Version information (Versions >= 7)
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const verBits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = ((verBits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(b, a, bit);
      setFunc(a, b, bit);
    }
  }

  // Place interleaved data + ECC codewords in 2-column upward/downward zigzag
  let bitIdx = 0;
  const totalBits = finalCodewords.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (!isFunction[r][c]) {
          let dark = false;
          if (bitIdx < totalBits) {
            const cw = finalCodewords[bitIdx >>> 3];
            dark = ((cw >>> (7 - (bitIdx & 7))) & 1) === 1;
            bitIdx++;
          }
          modules[r][c] = dark;
        }
      }
    }
    upward = !upward;
  }

  // Evaluate all 8 masks & write BCH(15,5) Format Information (ECC M format bits = 00)
  const maskPredicate = (mask: number, r: number, c: number): boolean => {
    switch (mask) {
      case 0:
        return (r + c) % 2 === 0;
      case 1:
        return r % 2 === 0;
      case 2:
        return c % 3 === 0;
      case 3:
        return (r + c) % 3 === 0;
      case 4:
        return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5:
        return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6:
        return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      default:
        return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    }
  };

  const writeFormatBits = (grid: boolean[][], mask: number) => {
    // ECC Level M = 00 in Format Info -> data = (0b00 << 3) | mask
    const data = mask & 0b111;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits15 = ((data << 10) | rem) ^ 0x5412;
    const bit = (i: number) => ((bits15 >>> i) & 1) === 1;

    // Vertical format strip (col 8)
    for (let i = 0; i < 15; i++) {
      const mod = bit(i);
      if (i < 6) grid[i][8] = mod;
      else if (i < 8) grid[i + 1][8] = mod;
      else grid[size - 15 + i][8] = mod;
    }

    // Horizontal format strip (row 8)
    for (let i = 0; i < 15; i++) {
      const mod = bit(i);
      if (i < 8) grid[8][size - i - 1] = mod;
      else if (i < 9) grid[8][15 - i] = mod;
      else grid[8][15 - i - 1] = mod;
    }
    grid[size - 8][8] = true;
  };

  const scorePenalty = (grid: boolean[][]): number => {
    let penalty = 0;
    // N1: adjacent same-color runs >= 5
    for (let r = 0; r < size; r++) {
      let runRow = 1;
      let runCol = 1;
      for (let c = 1; c < size; c++) {
        if (grid[r][c] === grid[r][c - 1]) {
          runRow++;
          if (runRow === 5) penalty += 3;
          else if (runRow > 5) penalty += 1;
        } else runRow = 1;

        if (grid[c][r] === grid[c - 1][r]) {
          runCol++;
          if (runCol === 5) penalty += 3;
          else if (runCol > 5) penalty += 1;
        } else runCol = 1;
      }
    }
    // N2: 2x2 same-color blocks
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = grid[r][c];
        if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
          penalty += 3;
        }
      }
    }
    // N3: 1:1:3:1:1 finder-like patterns preceded or followed by 4 light modules
    for (let r = 0; r < size; r++) {
      for (let c = 0; c <= size - 11; c++) {
        const rowMatch1 =
          grid[r][c] && !grid[r][c + 1] && grid[r][c + 2] && grid[r][c + 3] && grid[r][c + 4] && !grid[r][c + 5] && grid[r][c + 6] &&
          !grid[r][c + 7] && !grid[r][c + 8] && !grid[r][c + 9] && !grid[r][c + 10];
        const rowMatch2 =
          !grid[r][c] && !grid[r][c + 1] && !grid[r][c + 2] && !grid[r][c + 3] &&
          grid[r][c + 4] && !grid[r][c + 5] && grid[r][c + 6] && grid[r][c + 7] && grid[r][c + 8] && !grid[r][c + 9] && grid[r][c + 10];
        if (rowMatch1 || rowMatch2) penalty += 40;

        const colMatch1 =
          grid[c][r] && !grid[c + 1][r] && grid[c + 2][r] && grid[c + 3][r] && grid[c + 4][r] && !grid[c + 5][r] && grid[c + 6][r] &&
          !grid[c + 7][r] && !grid[c + 8][r] && !grid[c + 9][r] && !grid[c + 10][r];
        const colMatch2 =
          !grid[c][r] && !grid[c + 1][r] && !grid[c + 2][r] && !grid[c + 3][r] &&
          grid[c + 4][r] && !grid[c + 5][r] && grid[c + 6][r] && grid[c + 7][r] && grid[c + 8][r] && !grid[c + 9][r] && grid[c + 10][r];
        if (colMatch1 || colMatch2) penalty += 40;
      }
    }
    // N4: dark ratio balance
    let darkCount = 0;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) if (grid[r][c]) darkCount++;
    }
    const total = size * size;
    const k = Math.ceil((Math.abs(darkCount * 20 - total * 10) / total)) - 1;
    if (k > 0) penalty += k * 10;
    return penalty;
  };

  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestMatrix = modules;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = modules.map((row, r) =>
      row.map((val, c) => (!isFunction[r][c] && maskPredicate(mask, r, c) ? !val : val))
    );
    writeFormatBits(candidate, mask);
    const score = scorePenalty(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestMatrix = candidate;
    }
  }
  void bestMask;

  return { matrix: bestMatrix, version };
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Renders a crisp, high-contrast scannable QR Code PNG (`image/png`) via `sharp`
 * with an ISO-compliant >= 4-module white quiet zone and optional caption.
 */
export async function renderQrCodePng(
  payloadUrl: string,
  options: RenderQrPngOptions = {}
): Promise<RenderedQrPngResult> {
  const { matrix, version } = encodeQrMatrix(payloadUrl);
  const matrixSize = matrix.length;
  const modulePx = Math.max(4, options.modulePx ?? 8);
  const quietZone = Math.max(4, options.quietZoneModules ?? 4);
  const caption = options.caption?.trim();

  const qrSpanPx = (matrixSize + quietZone * 2) * modulePx;
  const captionHeight = caption ? 40 : 0;
  const width = qrSpanPx;
  const height = qrSpanPx + captionHeight;

  const rects: string[] = [];
  for (let r = 0; r < matrixSize; r++) {
    for (let c = 0; c < matrixSize; c++) {
      if (matrix[r][c]) {
        const x = (c + quietZone) * modulePx;
        const y = (r + quietZone) * modulePx;
        rects.push(`<rect x="${x}" y="${y}" width="${modulePx}" height="${modulePx}" fill="#000000"/>`);
      }
    }
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" shape-rendering="crispEdges">
  <rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff"/>
  ${rects.join("")}
  ${
    caption
      ? `<text x="${Math.floor(width / 2)}" y="${qrSpanPx + 24}" text-anchor="middle" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="14" font-weight="800" fill="#000000">${escapeXml(caption)}</text>`
      : ""
  }
</svg>`;

  const pngBuffer = await sharp(Buffer.from(svg, "utf8")).png().toBuffer();
  return {
    base64Data: pngBuffer.toString("base64"),
    width,
    height,
    matrixSize,
    version,
    mimeType: "image/png",
  };
}
