# Design

## Context

See proposal.md — Why. Current state: `apps/dashboard/public/icon.svg` is the brand mark
(the sidebar logo — a dark rounded square with a teal ring + centre dot), referenced only
by the PWA manifest. `index.html` has no favicon link. The repo's hygiene gate
(`scripts/check-no-secrets.mjs`, run by the pre-commit hook and CI) blocks any image file
by extension — which is why the mark is a text SVG today. The service worker (`sw.js`)
deliberately caches nothing (network passthrough), so icons are served by the normal static
path (Elysia `serveStatic`, or the embedded dashboard in the compiled executable).

Constraints that shape the approach:

- The no-image-files policy is a security invariant (docs/security/review.md §13): images
  are never committed because an image can contain personal information no text rule can see.
- iOS home-screen icons require an **opaque PNG** (`apple-touch-icon`); SVG is never accepted
  there, and iOS fills transparent areas with black.
- Safari ≤18 ignores SVG favicons and needs a PNG fallback.
- Android adaptive icons want a **full-bleed, maskable** PNG.

## Goals / Non-Goals

**Goals:**

- The brand mark is the app icon on every surface: browser tab (all supported browsers),
  Android home screen, iOS home screen.
- The no-image invariant is preserved as far as possible — the exception is narrow,
  exact-path, and documented.
- The PNGs are reproducible from the in-repo text SVGs.

**Non-Goals:**

- No service-worker caching (`sw.js` stays a network passthrough).
- No new runtime or build dependencies.
- No theme-adaptive or animated icons; no `favicon.ico` (legacy — PNG + SVG cover every
  supported browser).

## Decisions

### D1 — Commit the PNGs under an exact-path allowlist

The PNGs (apple-touch-icon, manifest 192/512, maskable, Safari fallback) are committed to
`apps/dashboard/public/`, and `check-no-secrets.mjs` gains an allowlist of those **exact
paths** (not a directory — the narrowest possible exception). The exception is principled:
the PNGs are derived from in-repo text SVGs and contain only the brand mark — no personal
information. It is documented in docs/security/review.md §13.

Alternatives considered:

- **Build-time generation** (repo stays 100% text): rejected — adds a build step plus a
  rasterizer (a native dep like `@resvg/resvg-js`, or a hand-rolled pure-JS rasterizer).
  More moving parts for five small, stable files, and the generated PNGs would be invisible
  to review.
- **SVG-only** (no PNGs): rejected — iOS home screen falls back to a page screenshot and
  Safari ≤18 tabs show no icon. Unacceptable for a mobile-first PWA.

### D2 — Two SVG sources: rounded (existing) + full-bleed (new)

- `icon.svg` (existing — rounded corners, transparent outside) is the source for the
  favicon and the manifest `any` icons (192/512); the rounded mark reads as an app icon.
- `icon-full.svg` (new — full-bleed square, same colours/geometry) is the source for the
  `apple-touch-icon` (180) and the maskable icon (512): iOS applies its own squircle mask
  and maskable icons need an opaque full-bleed background, so the rounded/transparent
  variant is wrong for those.

### D3 — PNGs are rasterized once, reproducibly

The PNGs are rasterized from the SVG sources with the repo's existing Playwright Chromium
(headless) at the target dimensions. The generation procedure is captured in a small
committed script so the icons can be reproduced if the brand mark ever changes. The script
runs locally — Chromium is not present on CI, and the PNGs are already committed there.

### D4 — HTML link order + manifest icons

`index.html` declares the SVG favicon first (modern browsers prefer it), then a 96×96 PNG
fallback (Safari ≤18), then the `apple-touch-icon` with **no `type` attribute** (older iOS
rejects the tag when an unsupported MIME type is declared). The manifest keeps the SVG
entry and adds the PNG icons (192/512 `any`, 512 `maskable`).

## Risks / Trade-offs

- [PNGs drift from the SVGs if the brand mark changes] → the committed generation script
  (D3) reproduces them; the SVGs remain the source of truth.
- [The allowlist weakens the no-image gate] → exact paths only, documented in the security
  review; the files are brand-mark-only, derived from auditable text SVGs.
- [iOS fills transparent areas with black] → the apple-touch-icon is full-bleed opaque
  (D2), so no transparency is exposed.
- [Safari ≤18 shows no icon without a PNG fallback] → the 96×96 PNG is declared (D4).

## Migration Plan

No migration — this adds static assets and HTML/manifest wiring. The PNGs ship in the
executable automatically (`vite build` copies `public/` → `dist/`, embedded via `--asset`).
Rollback is a plain revert (no data, no state).