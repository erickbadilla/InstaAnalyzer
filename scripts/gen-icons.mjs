#!/usr/bin/env bun
/**
 * gen-icons — regenerate the dashboard's PNG icons from the SVG sources.
 *
 * The five PNGs in apps/dashboard/public/ are committed under the exact-path
 * allowlist in scripts/check-no-secrets.mjs (docs/security/review.md §13).
 * This script reproduces them from the in-repo text SVGs whenever the brand
 * mark changes — run it locally (CI has no Chromium; the PNGs are committed):
 *
 *   bun scripts/gen-icons.mjs
 *
 * Rasterization uses the repo's Playwright Chromium (headless) — the same
 * browser the app drives — so no new dependencies. Each SVG is inlined into a
 * page at the target pixel size and screenshotted; `omitBackground` keeps the
 * rounded variant's outside transparent (the full-bleed source is opaque).
 */

import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const publicDir = join(repoRoot, "apps", "dashboard", "public");

// `playwright` is a dependency of @instaanalyzer/infrastructure (bun's
// isolated install does not hoist it to the root) — resolve it from that
// package's location so the script works regardless of install layout.
const requireFromInfra = createRequire(
  join(repoRoot, "packages", "infrastructure", "package.json"),
);
const { chromium } = requireFromInfra("playwright");

/** The committed PNGs: [file, pixel size, source SVG]. */
const ICONS = [
  ["icon-96.png", 96, "icon.svg"],
  ["apple-touch-icon.png", 180, "icon-full.svg"],
  ["icon-192.png", 192, "icon.svg"],
  ["icon-512.png", 512, "icon.svg"],
  ["icon-maskable-512.png", 512, "icon-full.svg"],
];

/** Inline the SVG at the target pixel size in a bare page. */
function pageHtml(svgText, size) {
  const sized = svgText.replace(
    "<svg ",
    `<svg width="${size}" height="${size}" `,
  );
  return `<!doctype html><html><head><style>html,body{margin:0;padding:0}</style></head><body>${sized}</body></html>`;
}

/** PNG width/height from the IHDR header (bytes 16–23, big-endian). */
function pngSize(path) {
  const buf = readFileSync(path);
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!sig.every((b, i) => buf[i] === b)) throw new Error(`${path}: not a PNG`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  for (const [file, size, source] of ICONS) {
    const svgText = readFileSync(join(publicDir, source), "utf8");
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(pageHtml(svgText, size));
    const out = join(publicDir, file);
    await page.screenshot({ path: out, omitBackground: true });
    const { width, height } = pngSize(out);
    if (width !== size || height !== size) {
      throw new Error(`${file}: expected ${size}×${size}, got ${width}×${height}`);
    }
    console.log(`gen-icons: ${file} — ${size}×${size} from ${source}`);
  }
} finally {
  await browser.close();
}
console.log("gen-icons: done — all five PNGs verified.");
