/**
 * WebP fixture generators for hermetic tests (the repo commits no image files
 * — the secret scanner rejects images). These produce the two avatar classes
 * the default-avatar detector separates, at runtime:
 *  - {@link makeDefaultAvatarWebp}: a low-detail gray silhouette (Instagram's
 *    default placeholder) — few quantized colors, near-zero saturation.
 *  - {@link makeRealAvatarWebp}: a colorful, high-detail image — many
 *    quantized colors, high saturation.
 * Encoding runs through `Bun.Image` (the repo's WebP encoder, the same one the
 * avatar cache uses), so the fixtures are genuine lossy WebP bytes.
 */

import { makePngFromRgb } from "./png-fixture";

/** Encode raw RGB pixels (`width * height * 3` bytes) to WebP via `Bun.Image`. */
async function makeWebp(width: number, height: number, pixels: Uint8Array): Promise<Uint8Array> {
  const png = makePngFromRgb(width, height, pixels);
  return new Bun.Image(png, { maxPixels: 40_000_000 }).webp({ quality: 80 }).bytes();
}

/**
 * Instagram's default placeholder: a gray background with a darker gray person
 * silhouette (head + shoulders). Nearly colorless and low-detail — the
 * detector's "default" class.
 */
export async function makeDefaultAvatarWebp(size = 144): Promise<Uint8Array> {
  const pixels = new Uint8Array(size * size * 3);
  const background = 178; // light gray
  const figure = 140; // darker gray silhouette
  const headRadius = size * 0.16;
  const headCx = size / 2;
  const headCy = size * 0.34;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = (y * size + x) * 3;
      let color = background;
      // Head: a circle.
      const dx = x - headCx;
      const dy = y - headCy;
      if (dx * dx + dy * dy <= headRadius * headRadius) color = figure;
      // Shoulders: a wide ellipse across the bottom.
      const sx = (x - size / 2) / (size * 0.36);
      const sy = (y - size * 0.95) / (size * 0.34);
      if (sx * sx + sy * sy <= 1) color = figure;
      pixels[i] = color;
      pixels[i + 1] = color;
      pixels[i + 2] = color;
    }
  }
  return makeWebp(size, size, pixels);
}

/**
 * A real profile picture: a fully saturated, high-detail color field (a
 * chaotic hue pattern — many quantized colors AND high saturation) — the
 * detector's "real" class. Deterministic, so the fixture is reproducible.
 */
export async function makeRealAvatarWebp(size = 144): Promise<Uint8Array> {
  const pixels = new Uint8Array(size * size * 3);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = (y * size + x) * 3;
      // A chaotic-but-structured hue field: every pixel a distinct saturated
      // color, so both stats (color count + saturation) sit far above the
      // default threshold.
      const hue = (x * 17 + y * 29) % 360;
      const [r, g, b] = hsvToRgb(hue, 1, 1);
      pixels[i] = r;
      pixels[i + 1] = g;
      pixels[i + 2] = b;
    }
  }
  return makeWebp(size, size, pixels);
}

/** HSV (h in degrees, s/v in [0,1]) → RGB (each in [0,255]). */
function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const c = v * s;
  const hp = ((((h % 360) + 360) % 360) / 60) % 6;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  // The six hue sectors give the base channels; `m` is added to each after.
  const base: [number, number, number] =
    hp < 1 ? [c, x, 0]
    : hp < 2 ? [x, c, 0]
    : hp < 3 ? [0, c, x]
    : hp < 4 ? [0, x, c]
    : hp < 5 ? [x, 0, c]
    : [c, 0, x];
  const m = v - c;
  const [r, g, b] = base;
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255),
  ];
}