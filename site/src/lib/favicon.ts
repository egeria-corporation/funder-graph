/**
 * Favicon assets in the site accent (#12594a). Served by the Worker so /favicon.ico is a
 * real icon rather than a 404, with an SVG alternate in <head>.
 */

export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" role="img" aria-label="funder-graph">
  <rect width="32" height="32" rx="6" fill="#12594a"/>
  <rect x="8" y="18" width="5" height="8" rx="1" fill="#e6f2ee"/>
  <rect x="14" y="12" width="5" height="14" rx="1" fill="#ffffff"/>
  <rect x="20" y="8" width="5" height="18" rx="1" fill="#e6f2ee"/>
</svg>
`;

const SIZE = 32;
const ACCENT: [number, number, number, number] = [0x12, 0x59, 0x4a, 255];
const SOFT: [number, number, number, number] = [0xe6, 0xf2, 0xee, 255];
const WHITE: [number, number, number, number] = [255, 255, 255, 255];

function inRoundRect(x: number, y: number, radius = 6): boolean {
  if (radius <= x && x < SIZE - radius) return true;
  if (radius <= y && y < SIZE - radius) return true;
  const corners: Array<[number, number]> = [
    [radius, radius],
    [SIZE - 1 - radius, radius],
    [radius, SIZE - 1 - radius],
    [SIZE - 1 - radius, SIZE - 1 - radius],
  ];
  return corners.some(([cx, cy]) => (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2);
}

function pixel(x: number, y: number): [number, number, number, number] {
  if (!inRoundRect(x, y)) return [0, 0, 0, 0];
  const bars: Array<{ x: number; y: number; w: number; h: number; color: typeof SOFT }> = [
    { x: 8, y: 18, w: 5, h: 8, color: SOFT },
    { x: 14, y: 12, w: 5, h: 14, color: WHITE },
    { x: 20, y: 8, w: 5, h: 18, color: SOFT },
  ];
  for (const bar of bars) {
    if (x >= bar.x && x < bar.x + bar.w && y >= bar.y && y < bar.y + bar.h) return bar.color;
  }
  return ACCENT;
}

/** 32×32 32-bit ICO, generated once so the Worker does not ship a binary asset pipeline. */
export function faviconIco(): Uint8Array {
  const xor = new Uint8Array(SIZE * SIZE * 4);
  const andMask = new Uint8Array(SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    const srcY = SIZE - 1 - y;
    for (let x = 0; x < SIZE; x++) {
      const [r, g, b, a] = pixel(x, srcY);
      const i = (y * SIZE + x) * 4;
      xor[i] = b;
      xor[i + 1] = g;
      xor[i + 2] = r;
      xor[i + 3] = a;
      if (a === 0) {
        const byte = y * 4 + (x >> 3);
        andMask[byte] = (andMask[byte] ?? 0) | (0x80 >> (x & 7));
      }
    }
  }
  const dibSize = 40 + xor.length + andMask.length;
  const out = new Uint8Array(6 + 16 + dibSize);
  const view = new DataView(out.buffer);
  view.setUint16(0, 0, true);
  view.setUint16(2, 1, true);
  view.setUint16(4, 1, true);
  out[6] = SIZE;
  out[7] = SIZE;
  view.setUint16(10, 1, true);
  view.setUint16(12, 32, true);
  view.setUint32(14, dibSize, true);
  view.setUint32(18, 22, true);
  const dib = 22;
  view.setUint32(dib, 40, true);
  view.setInt32(dib + 4, SIZE, true);
  view.setInt32(dib + 8, SIZE * 2, true);
  view.setUint16(dib + 12, 1, true);
  view.setUint16(dib + 14, 32, true);
  view.setUint32(dib + 20, xor.length + andMask.length, true);
  out.set(xor, dib + 40);
  out.set(andMask, dib + 40 + xor.length);
  return out;
}
