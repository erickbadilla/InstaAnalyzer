# Tasks — verify-non-macos-runtime

- [x] 1. Extend the runtime smoke to exercise embedded-dashboard HTTP serving on the built
  binary — `scripts/smoke-exe.mjs`
- [x] 2. Add a native-runner job that runs the runtime smoke on windows-x64 and linux-x64 —
  `.github/workflows/compatibility.yml`
- [x] 3. Decide headless-vs-display for the browser co-process smoke on CI and document the
  choice — **Decided 2026-12-18: browser validation dropped** (a real-Instagram smoke needs a
  logged-in account — not viable on a public repo's CI). No workflow change; the existing smoke
  stays the CI validation. See resume notes.
- [x] 4. Record per-target pass/fail in the compatibility matrix; update ADR 0019 status —
  `docs/adr/0019-*.md`
- [x] 5. Run the gate; then `doc-sync` — gate green (690 pass / 0 fail); doc-sync done. See
  resume notes.

## Resume notes

- Seed proposal (2026-12-07): not started. This change was created to demonstrate the
  OpenSpec pending-work surface. Next session: confirm with the user whether to pursue it,
  then start at task 1.
- 2026-12-18 — tasks 1–2 already implemented; task 3 decided (browser validation dropped):
  - **Task 1 done:** the embedded-dashboard HTTP serve check is in `scripts/smoke-exe.mjs`
    (check 4 — `/` serves the dashboard + session cookie, `/api/health` reports the version);
    added by commit `57d38b2` ("Fixed Windows executable").
  - **Task 2 done:** native-runner jobs exist — `ci.yml` `windows-executable-smoke` +
    `linux-executable-smoke` (gating on push/PR), and the `compatibility.yml` `smoke` matrix
    covers windows-x64 + linux-x64 (on `v*` tags).
  - **Task 3 decided: drop browser validation.** A real-Instagram browser smoke needs a logged-in
    account — not viable on a public repo's CI. The compiled binary is hard-wired to visible +
    Instagram (`start.ts` never sets `headless`; no env/flag override reaches the binary), and the
    visible-browser requirement is a security invariant (spec §10.2 / ADR 0013). A headless
    blank-page launch self-test was considered as an alternative but not pursued. The existing
    smoke (version/help/doctor/serve) stays the CI validation; full browser sessions remain
    macOS-ARM64-manual (ADR 0019).
  - **Task 4 done:** per-target runtime status recorded; ADR 0019 status updated (the
    2026-12-18 amendments — browser-session validation is a deliberate macOS-only boundary).
  - **Task 5 done (2026-12-18):** gate green (`bun install && typecheck && lint && test &&
    build` — 690 pass / 0 fail); doc-sync done (ADR 0019 + orientation docs). During this work a
    **macOS pre-commit executable smoke gate** was added as a *local* complement to the CI smoke
    jobs: `scripts/smoke-mac.mjs` (arch-detect → build the native target → `smoke-exe.mjs`) wired
    through `scripts/install-hooks.mjs` (gated on `uname` = Darwin; ~16s/commit; `git commit
    --no-verify` skips it; no-op off macOS). Recorded in ADR 0019's 2026-12-18 amendment.
    **Change complete — ready to archive.**