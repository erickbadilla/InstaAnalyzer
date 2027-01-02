import { describe, expect, test } from "bun:test";

import {
  DEFAULT_AVATAR_MAX_MEAN_SATURATION,
  DEFAULT_AVATAR_MAX_UNIQUE_COLORS,
  computeAvatarStats,
  isDefaultAvatarStats,
  isDefaultAvatarWebp,
} from "../src/filesystem/default-avatar";
import {
  makeDefaultAvatarWebp,
  makeRealAvatarWebp,
} from "./helpers/webp-fixture";

/**
 * Unit tests for the default-placeholder detector (spec `data-collection` /
 * `account-tracking`; design D1–D3). The WebP fixtures are generated at
 * runtime (the repo commits no image files) and encoded with `Bun.Image`, so
 * they are genuine lossy WebP bytes — the same path the avatar cache uses.
 */

/** Build an RGBA buffer from a list of [r,g,b] pixels (alpha forced to 255). */
function rgba(pixels: Array<[number, number, number]>): Uint8ClampedArray {
  const data = new Uint8ClampedArray(pixels.length * 4);
  pixels.forEach(([r, g, b], i) => {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = 255;
  });
  return data;
}

describe("computeAvatarStats", () => {
  test("a solid gray image is one color with zero saturation", () => {
    const stats = computeAvatarStats(rgba(Array(100).fill([128, 128, 128] as [number, number, number])));
    expect(stats.uniqueColors).toBe(1);
    expect(stats.meanSaturation).toBe(0);
  });

  test("a colorful image has many colors and high saturation", () => {
    // A spread of saturated primaries/secondaries.
    const palette: Array<[number, number, number]> = [
      [255, 0, 0], [0, 255, 0], [0, 0, 255],
      [255, 255, 0], [0, 255, 255], [255, 0, 255],
      [255, 128, 0], [128, 0, 255], [0, 128, 255],
    ];
    const pixels: Array<[number, number, number]> = [];
    for (let i = 0; i < 200; i += 1) pixels.push(palette[i % palette.length]!);
    const stats = computeAvatarStats(rgba(pixels));
    expect(stats.uniqueColors).toBe(palette.length);
    expect(stats.meanSaturation).toBeGreaterThan(0.5);
  });

  test("an empty buffer reports zero stats (no division by zero)", () => {
    const stats = computeAvatarStats(new Uint8ClampedArray(0));
    expect(stats.uniqueColors).toBe(0);
    expect(stats.meanSaturation).toBe(0);
  });
});

describe("isDefaultAvatarStats", () => {
  test("the AND rule: both stats low is a default", () => {
    expect(isDefaultAvatarStats({ uniqueColors: 26, meanSaturation: 0.05 })).toBe(true);
  });

  test("a grayscale photo (low saturation, HIGH color count) is NOT a default", () => {
    expect(isDefaultAvatarStats({ uniqueColors: 400, meanSaturation: 0.02 })).toBe(false);
  });

  test("a colored logo (LOW color count, HIGH saturation) is NOT a default", () => {
    expect(isDefaultAvatarStats({ uniqueColors: 30, meanSaturation: 0.6 })).toBe(false);
  });

  test("the threshold constants are the conservative design values", () => {
    expect(DEFAULT_AVATAR_MAX_UNIQUE_COLORS).toBe(100);
    expect(DEFAULT_AVATAR_MAX_MEAN_SATURATION).toBe(0.1);
  });
});

describe("isDefaultAvatarWebp", () => {
  test("flags a low-detail gray WebP as the default", async () => {
    const webp = await makeDefaultAvatarWebp();
    expect(await isDefaultAvatarWebp(webp)).toBe(true);
  });

  test("a colorful/high-detail WebP is real", async () => {
    const webp = await makeRealAvatarWebp();
    expect(await isDefaultAvatarWebp(webp)).toBe(false);
  });

  test("a decode failure is treated as NOT a default (conservative, design D2)", async () => {
    // Garbage bytes are not a decodable WebP — the detector must not discard
    // the file on a codec hiccup.
    expect(await isDefaultAvatarWebp(new Uint8Array([1, 2, 3, 4, 5]))).toBe(false);
  });
});