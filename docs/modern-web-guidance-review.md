# Modern Web Guidance review — dashboard modernization backlog

Audit of `apps/dashboard` against the pinned Modern Web Guidance corpus
(`.claude/skills/modern-web-guidance/guides/`, skill version `2026_11_26-0b45137d`),
2026-12-05. `legacy-scan` found 1 issue (it covers only ~20% of the corpus); the
rest is a manual review of all dashboard source files against the local guides.

This file is the tracking backlog: work the items **in layer order**, tick the
checkboxes in the same session as the fix, and run the gate
(`bun install && bun run typecheck && bun run lint && bun test --parallel && bun run build`)
after each layer. When a layer changes behavior, invoke the `doc-sync` skill.

Status: **All layers done** (items (a)–(j), 2026-12-05, gate green after each
layer). Fixes were deliberately NOT applied during the audit — each layer
landed afterwards, one gate run each.

## Layer 1 — theming / color-scheme (self-contained, no API impact)

- [x] **(a) Sync `color-scheme` with the theme toggle.** The toggle sets
      `dataset.theme` + localStorage but never updates `<meta name="color-scheme">`
      or the CSS `color-scheme` property, so native UI (scrollbars, form controls,
      forced-colors) ignores the theme. Fix: add
      `<meta name="color-scheme" content="light dark">` in `index.html`, update it
      from the pre-paint script and the toggle, and map it back to the CSS property
      (`:root { color-scheme: light dark; }` + `:has()` overrides — base MUST stay
      `light dark`, never hardcode). Guides: `ui-components/dark-mode-toggle`,
      `visual-design/browser-ui-theming`. This is the `legacy-scan`-confirmed finding.
  - `apps/dashboard/index.html`
  - `apps/dashboard/src/app/App.tsx` (theme effect, ~lines 45–54)
  - `apps/dashboard/src/styles.css` (`:root` token blocks)

## Layer 2 — shared UI kit (one pass; fixes ripple to all screens)

- [x] **(b) `Modal` → native `<dialog>`.** Replace the div overlay
      (`role="dialog"` + `aria-modal` + manual Escape handler, no focus trap, no
      `aria-labelledby`) with `<dialog>` + `showModal()`: the browser provides focus
      containment, inert page, top layer, Esc/back-gesture, focus return. Remove the
      manual `role`/`aria-modal`/Esc code (guide says DON'T). Add
      `aria-labelledby` on the title, `autofocus` on the safe action, and
      `dialog:modal { overscroll-behavior: contain }` + `::backdrop` scroll
      containment. Keep light-dismiss via `closedby="any"` (with the guide's
      pointer-position fallback where `closedby` is missing). Guides:
      `ui-components/dialog`, `ui-behaviors/prevent-page-scroll-under-modal-dialog`.
  - `apps/dashboard/src/components/ui.tsx` (`Modal`, ~lines 214–252)
  - `apps/dashboard/src/styles.css` (`.modal-backdrop`/`.modal` → `dialog[open]`,
    `::backdrop`)
- [x] **(c) Tabs ARIA + keyboard.** Add `role="tabpanel"` panels with
      `aria-labelledby` back-reference, an accessible name on the tablist, and
      keyboard navigation — prefer `focusgroup="tablist"` (feature-detect
      `HTMLElement.prototype.focusGroup`, load `@microsoft/focusgroup-polyfill`
      only when missing), or arrow keys with selection-follows-focus. Do NOT add
      `aria-controls` (the guide says no screen reader uses it). Also fix
      `.tabs { flex-wrap: wrap }` → single row + horizontal scroll (guide: never
      wrap tabs). Selected-tab styling is already compliant (border indicator).
      Guides: `ui-components/tabs`.
  - `apps/dashboard/src/components/ui.tsx` (`Tabs`, ~lines 183–208)
  - `apps/dashboard/src/styles.css` (`.tabs`, ~lines 704–737)
- [x] **(d) `Field` label↔input association.** `<label>` and the control are
      unlinked siblings — no `for`/`id`, no wrapping. Use `useId()` + `htmlFor`
      (or wrap). Guide: always associate; don't rely on `placeholder` alone.
      Affects every `Field` consumer (Operations, Settings, Accounts, Privacy,
      Relationships, AccountEditor). Guide: `forms/forms` §2.
  - `apps/dashboard/src/components/ui.tsx` (`Field`, ~lines 139–155)
- [x] **(h) Trend-chart focusable wrapper has no role/name.** `tabIndex={0}` +
      key handlers live on a bare `<div>`; the accessible name is only on the inner
      `<svg role="img">`. Give the wrapper a role and accessible name (or move the
      interactive semantics onto a named element). Guide: `accessibility` §5
      (keyboard handlers, focus order).
  - `apps/dashboard/src/components/trend-chart.tsx` (~lines 220–227)
- [x] **(i) Spinner ignores `prefers-reduced-motion`.** Infinite `spin` animation
      with no guard (guide: "Always respect"). Use the spinner guide's pattern:
      `@media (prefers-reduced-motion: reduce)` → slow the rotation, drop the dash.
      Keep the short button/color transitions (non-motion). Guides:
      `ui-behaviors/motion`, `ui-components/spinner`.
  - `apps/dashboard/src/styles.css` (`.spinner`/`@keyframes spin`, ~lines 682–695)
- [x] **(j) i18n the hardcoded English aria-labels** ("Close" in `Modal`,
      "Dismiss" in `ToastHost`). Consistency fix, not a guide clause.
  - `apps/dashboard/src/components/ui.tsx`
  - `apps/dashboard/src/i18n/en.ts`, `apps/dashboard/src/i18n/es.ts`

## Layer 3 — screen-level a11y

- [x] **(e) Placeholder-only search inputs — add accessible names.** No name
      persists once the user types (WCAG 3.3.2). Add `aria-label` (from i18n) or a
      visually-hidden label.
  - `apps/dashboard/src/screens/Relationships.tsx` (view search)
  - `apps/dashboard/src/screens/Privacy.tsx` (ProfilePicker search, ~lines
    1018–1023)
- [x] **(f) Clickable `<tr>` rows need keyboard access.** `cursor: pointer` +
      `onClick` only — no focus, no Enter/Space (WCAG 2.1.1). Make rows keyboard
      operable (e.g. focusable row with Enter/Space keydown/keyup handlers, or a
      real button in the row). Guides: `accessibility` §5.
  - `apps/dashboard/src/screens/Operations.tsx` (OperationsList rows)
  - `apps/dashboard/src/screens/Accounts.tsx` (account rows)
  - `apps/dashboard/src/screens/Privacy.tsx` (list rows)

## Layer 4 — behavior change (after Layer 2's native `Modal`)

- [x] **(g) Snapshot delete without confirmation.** Destructive action goes straight
      through; guide rule 1: confirmations use a modal `<dialog>` with `autofocus`
      on the safe action. Reuse the existing confirm pattern in `Accounts.tsx`
      (pendingDelete → Modal with blockers). Guide: `ui-components/dialog`.
  - `apps/dashboard/src/screens/Snapshots.tsx`
  - Reference: `apps/dashboard/src/screens/Accounts.tsx` (delete confirm modal)

## Dropped during the audit (do not "fix")

- **localStorage session token** — documented accepted risk (ADR 0009/0010,
  `docs/security/review.md`); loopback-only app. Do not migrate.
- **Toasts** (`role="status"` + auto-dismiss) — valid pattern; the dialog guide's
  "toasts use popover" rule targets re-implementations of overlays, not this.
- **`aria-controls` on tabs** — the tabs guide explicitly says not to use it.
- **Selected-tab color** — already has a shape indicator (border-bottom), WCAG 1.4.1
  compliant.