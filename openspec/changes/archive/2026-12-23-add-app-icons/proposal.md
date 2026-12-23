# Proposal

## Why

The dashboard has no favicon — browser tabs show a default/blank icon — and its PWA
manifest declares only an SVG icon. On iOS, "Add to Home Screen" therefore falls back to
a page screenshot instead of the app's brand mark, and Android install prompts lack the
PNG icons they expect. The app already has a brand mark (`apps/dashboard/public/icon.svg`,
the sidebar logo); it simply isn't wired up as the icon for the surfaces that need one.

## What Changes

- Wire the existing brand mark up as the app icon across the surfaces that need one:
  - **Browser tab**: a favicon (`<link rel="icon">`) with a PNG fallback for Safari ≤18
    (which ignores SVG favicons).
  - **PWA manifest**: PNG icons (192/512 `any`, plus a 512 maskable variant for Android
    adaptive icons).
  - **iOS home screen**: an `apple-touch-icon` (180×180, opaque, full-bleed) so installs
    show the brand mark instead of a screenshot.
- Add a full-bleed SVG variant as the source for the touch/maskable icons — the existing
  mark has rounded corners with transparent outside, which iOS and maskable icons don't
  want.
- Commit the generated PNGs under a narrow, exact-path allowlist in the repo's
  no-image-files hygiene gate, documented in the security review. The PNGs are derived
  from in-repo text SVGs and contain only the brand mark — no personal information.

This change does **not** touch account-changing behavior — it adds static icon assets and
the manifest/HTML wiring for them. No supervised-execution or read-back invariants apply.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `mobile-pwa`: the "Installable PWA" requirement gains an explicit home-screen-icon
  expectation — the installed icon is the app's brand mark (not a page screenshot) on
  Android and iOS.
- `dashboard`: a new "App icon" requirement — the dashboard presents the app's brand mark
  as the favicon in the browser tab.

## Impact

- **Code**: `apps/dashboard/index.html` (favicon + apple-touch-icon links),
  `apps/dashboard/public/manifest.webmanifest` (PNG icons), two SVG sources, five
  committed PNGs.
- **Hygiene gate**: `scripts/check-no-secrets.mjs` gains an exact-path image allowlist
  (plus a regression test); `docs/security/review.md` §13 documents the exception.
- **Dependencies**: none — the PNGs are generated once with the repo's existing Playwright
  Chromium; no new runtime or build dependencies.
- **Executable build**: the PNGs ship automatically — `vite build` copies `public/` into
  `dist/`, which the executable embeds via `--asset`.