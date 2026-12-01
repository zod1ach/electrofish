/**
 * The resolution written into a PNG, so a figure saved at 300 dpi opens at its
 * intended size in Word, LaTeX or a journal's upload checker.
 *
 * A browser canvas writes PNGs without a `pHYs` chunk, which readers take as
 * 72 or 96 dpi — a 1000-pixel figure meant to be 85 mm wide would arrive at
 * 265 mm. `withDpi` inserts one straight after the header.
 */

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** The PNG chunk checksum (CRC-32, as in zlib) of `bytes[start, end)`. */
export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const readU32 = (b: Uint8Array, at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;

function writeU32(b: Uint8Array, at: number, v: number): void {
  b[at] = (v >>> 24) & 0xff;
  b[at + 1] = (v >>> 16) & 0xff;
  b[at + 2] = (v >>> 8) & 0xff;
  b[at + 3] = v & 0xff;
}

const typeAt = (b: Uint8Array, at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);

/** Pixels per metre for `dpi` dots per inch. */
export const pixelsPerMetre = (dpi: number) => Math.round(dpi / 0.0254);

/**
 * `png` with a `pHYs` chunk saying `dpi`, after the header. A file that is not
 * a PNG, or already says its resolution, comes back unchanged.
 */
export function withDpi(png: Uint8Array, dpi: number): Uint8Array {
  if (png.length < 33 || SIGNATURE.some((b, i) => png[i] !== b) || typeAt(png, 12) !== "IHDR") return png;
  // Walk the chunks up to the image data: one pHYs is allowed, before IDAT.
  for (let at = 8; at + 8 <= png.length; ) {
    const type = typeAt(png, at + 4);
    if (type === "pHYs") return png;
    if (type === "IDAT" || type === "IEND") break;
    at += 12 + readU32(png, at);
  }
  const headerEnd = 8 + 12 + readU32(png, 8);
  const chunk = new Uint8Array(21);
  writeU32(chunk, 0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
  const ppm = pixelsPerMetre(dpi);
  writeU32(chunk, 8, ppm);
  writeU32(chunk, 12, ppm);
  chunk[16] = 1; // the unit is the metre
  writeU32(chunk, 17, crc32(chunk, 4, 17));
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, headerEnd), 0);
  out.set(chunk, headerEnd);
  out.set(png.subarray(headerEnd), headerEnd + chunk.length);
  return out;
}

/** The resolution a PNG states, in dots per inch, or null. */
export function readDpi(png: Uint8Array): number | null {
  for (let at = 8; at + 8 <= png.length; ) {
    const length = readU32(png, at);
    const type = typeAt(png, at + 4);
    if (type === "pHYs" && length === 9 && png[at + 16] === 1) return readU32(png, at + 8) * 0.0254;
    if (type === "IDAT" || type === "IEND") return null;
    at += 12 + length;
  }
  return null;
}
