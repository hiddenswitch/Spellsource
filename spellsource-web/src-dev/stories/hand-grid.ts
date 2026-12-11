// Opaque edges expose cropping. The repeating pattern and yellow center expose the
// source-pixel pitch even when only the center of a large texture fits in the card.
export const maxGridSize = 1024;
export function handGrid(size: number) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d")!;
  const pixels = g.createImageData(size, size);
  const center = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const marker = (x === center || x === center-1) && (y === center || y === center-1);
      const edge = x === 0 || y === 0 || x === size-1 || y === size-1;
      const line = (x-center) % 8 === 0 || (y-center) % 8 === 0;
      const i = 4*(x+y*size);
      pixels.data[i] = marker ? 255 : edge ? 232 : line ? 92 : 36;
      pixels.data[i+1] = marker ? 243 : edge ? 95 : line ? 144 : 46;
      pixels.data[i+2] = marker ? 176 : edge ? 131 : line ? 179 : 75;
      pixels.data[i+3] = 255;
    }
  }
  g.putImageData(pixels, 0, 0);
  return canvas;
}

export function measureGridCenter(canvas: HTMLCanvasElement, sample: CanvasRenderingContext2D, left: number, right: number) {
  const x = Math.max(0, Math.round(left * canvas.width));
  const y = Math.floor(canvas.height * 0.48);
  const width = Math.max(1, Math.round(right * canvas.width) - x);
  const height = canvas.height - y;
  sample.canvas.width = width;
  sample.canvas.height = height;
  sample.drawImage(canvas, x, y, width, height, 0, 0, width, height);
  const data = sample.getImageData(0, 0, width, height).data;
  let minX = width, minY = height, maxX = -1, maxY = -1, count = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] !== 255 || data[i+1] !== 243 || data[i+2] !== 176) continue;
    const px = (i/4) % width;
    const py = Math.floor(i/4/width);
    minX = Math.min(minX, px);
    maxX = Math.max(maxX, px);
    minY = Math.min(minY, py);
    maxY = Math.max(maxY, py);
    count++;
  }
  const w = maxX - minX + 1, h = maxY - minY + 1;
  return count && count === w*h ? {w,h} : undefined;
}
