# Tasks — verify-non-macos-runtime

- [ ] 1. Extend the runtime smoke to exercise embedded-dashboard HTTP serving on the built
  binary — `scripts/smoke-exe.mjs`
- [ ] 2. Add a native-runner job that runs the runtime smoke on windows-x64 and linux-x64 —
  `.github/workflows/compatibility.yml`
- [ ] 3. Decide headless-vs-display for the browser co-process smoke on CI and document the
  choice — `.github/workflows/compatibility.yml`
- [ ] 4. Record per-target pass/fail in the compatibility matrix; update ADR 0019 status —
  `docs/adr/0019-*.md`
- [ ] 5. Run the gate; then `doc-sync`.

## Resume notes

- Seed proposal (2026-12-07): not started. This change was created to demonstrate the
  OpenSpec pending-work surface. Next session: confirm with the user whether to pursue it,
  then start at task 1.