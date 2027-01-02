/**
 * Instagram default-placeholder avatar detector (spec `data-collection` /
 * `account-tracking`: the default placeholder is not a profile picture;
 * design D1–D3). The default is served as an ordinary CDN image with no DOM
 * or URL signature, so detection is by IMAGE CONTENT: decode the WebP to RGBA
 * and measure colorfulness + detail.
 *
 * The placeholder is a nearly colorless, low-detail gray silhouette; real
 * photos are colorful and detailed. Two statistics separate the classes:
 *  - unique 12-bit quantized colors (`r>>4, g>>4, b>>4`) — detail/color.
 *  - mean saturation (`(max−min)/max` per pixel) — colorfulness.
 * A real grayscale photo has low saturation but HIGH color count; a colored
 * logo has low color count but HIGH saturation. The rule is the AND of both
 * being low, so neither is misclassified.
 *
 * The threshold is conservative (design D3): a wide margin below the real-
 * photo range, so a real avatar is never discarded (a false negative —
 * keeping a default — is the lesser harm). A decode failure is treated as
 * "not a default" (design D2): never discard a real picture on a codec
 * hiccup. This helper is shared by the avatar cache (skip-before-write) and
 * the one-time cleanup, so both run the exact same check.
 */

// Import the `decode` subpath, not the package root: the root entry also pulls
// in the unused ~1.8 MB WebP encoder, which the executable's agent payload
// would otherwise have to ship (see scripts/build-executable.mjs). The subpath
// loads only the decoder.
import decode, { init } from "@jsquash/webp/decode";
// The decoder WASM is embedded as bytes (a copy of @jsquash/webp's
// codec/dec/webp_dec.wasm, pinned with the dependency) and handed to the codec
// via `init({ module })` — the package author's recommended approach for
// bundled/compiled contexts. The codec's default lazy load reads the WASM from
// `new URL(..., import.meta.url)`, which in a `--bytecode`-compiled binary
// resolves to the BUILD machine's source path (ADR 0019) and fails on every
// other machine — so the one-time `data cleanup-avatars` command (which runs in
// the main executable) would silently decode nothing there. Embedding the bytes
// makes the detector work in the compiled executable, in dev, and in the agent
// payload alike.
import wasmBytes from "./webp_dec.wasm" with { type: "bytes" };

/**
 * Compile the embedded WASM and hand it to the codec once (the promise is
 * cached; a failure is cached too — a corrupt module will not recover, and the
 * caller treats any decode failure as "not a default", conservatively).
 */
let decoderInit: Promise<void> | undefined;
function ensureDecoder(): Promise<void> {
  decoderInit ??= WebAssembly.compile(wasmBytes)
    .then((module) => init({ module }))
    .then(() => undefined);
  return decoderInit;
}

/** Max unique 12-bit quantized colors for a default (design D3). */
export const DEFAULT_AVATAR_MAX_UNIQUE_COLORS = 100;
/** Max mean saturation for a default (design D3). */
export const DEFAULT_AVATAR_MAX_MEAN_SATURATION = 0.1;

export interface AvatarImageStats {
  /** Unique 12-bit quantized colors (`r>>4, g>>4, b>>4`). */
  readonly uniqueColors: number;
  /** Mean per-pixel saturation (`(max−min)/max` over RGB). */
  readonly meanSaturation: number;
}

/**
 * Compute the colorfulness + detail stats of an RGBA pixel buffer (the shape
 * `@jsquash/webp`'s decode returns). Alpha is ignored — avatars are opaque.
 */
export function computeAvatarStats(data: Uint8ClampedArray): AvatarImageStats {
  const colors = new Set<number>();
  let saturationSum = 0;
  let pixels = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    colors.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
    const max = r > g ? (r > b ? r : b) : g > b ? g : b;
    const min = r < g ? (r < b ? r : b) : g < b ? g : b;
    saturationSum += max === 0 ? 0 : (max - min) / max;
    pixels += 1;
  }
  return {
    uniqueColors: colors.size,
    meanSaturation: pixels === 0 ? 0 : saturationSum / pixels,
  };
}

/** True when the stats match Instagram's default placeholder (design D1/D3). */
export function isDefaultAvatarStats(stats: AvatarImageStats): boolean {
  return (
    stats.uniqueColors < DEFAULT_AVATAR_MAX_UNIQUE_COLORS &&
    stats.meanSaturation < DEFAULT_AVATAR_MAX_MEAN_SATURATION
  );
}

/**
 * Decode a WebP and decide whether it is Instagram's default placeholder.
 * Returns true only when the decoded image is BOTH low-color AND low-
 * saturation. A decode failure returns false (design D2 — conservative: the
 * caller caches the file rather than discarding a possibly-real picture).
 */
export async function isDefaultAvatarWebp(webp: Uint8Array): Promise<boolean> {
  try {
    await ensureDecoder();
    const decoded = await decode(toArrayBuffer(webp));
    return isDefaultAvatarStats(computeAvatarStats(decoded.data));
  } catch {
    return false;
  }
}

/** Copy a Uint8Array into a standalone ArrayBuffer (decode takes one). */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}