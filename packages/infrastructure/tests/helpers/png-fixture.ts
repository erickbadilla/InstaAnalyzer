/**
 * A minimal, dependency-free PNG generator for hermetic test fixtures.
 *
 * The avatar-cache tests (and the collect fixture server) need REAL decodable
 * image bytes — `Bun.Image` rejects anything it cannot parse. The repo never
 * commits image files (secret scanner: "no images in the repo"), so the bytes
 * are generated at runtime instead of embedded. This produces a valid solid-
 * color truecolor (RGB) PNG: signature + IHDR + IDAT (zlib) + IEND, each chunk
 * CRC-checked.
 */

import { deflateSync } from "node:zlib";

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = -1;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new Uint8Array([...type].map((ch) => ch.charCodeAt(0)));
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, data.length);
  const crc = new Uint8Array(4);
  new DataView(crc.buffer).setUint32(0, crc32(new Uint8Array([...typeBytes, ...data])));
  const out = new Uint8Array(4 + 4 + data.length + 4);
  out.set(length, 0);
  out.set(typeBytes, 4);
  out.set(data, 8);
  out.set(crc, 8 + data.length);
  return out;
}

/** A valid solid-color RGB PNG of the given size (the test fixture image). */
export function makePng(width: number, height: number, rgb: [number, number, number]): Uint8Array {
  const pixels = new Uint8Array(width * height * 3);
  for (let i = 0; i < pixels.length; i += 3) {
    pixels[i] = rgb[0];
    pixels[i + 1] = rgb[1];
    pixels[i + 2] = rgb[2];
  }
  return makePngFromRgb(width, height, pixels);
}

/**
 * A valid RGB PNG from raw pixel data (`width * height * 3` bytes, row-major).
 * The general form {@link makePng} builds on — used to generate detailed
 * fixture images (the default-avatar detector's gray silhouette vs. a colorful
 * photo) at runtime, since the repo commits no image files.
 */
export function makePngFromRgb(
  width: number,
  height: number,
  pixels: Uint8Array,
): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor RGB
  // Raw scanlines: a filter byte (0) + RGB per pixel.
  const stride = 1 + width * 3;
  const raw = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    raw.set(pixels.subarray(y * width * 3, (y + 1) * width * 3), row + 1);
  }
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [
    signature,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** True when `bytes` start with the RIFF/WEBP magic (a WebP output check). */
export function isWebp(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const riff = String.fromCharCode(...bytes.slice(0, 4));
  const webp = String.fromCharCode(...bytes.slice(8, 12));
  return riff === "RIFF" && webp === "WEBP";
}