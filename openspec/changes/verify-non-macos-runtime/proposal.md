# verify-non-macos-runtime

## Why

Shipped executables are smoke-tested on Windows and Linux CI runners for `version`/`help`/
`doctor` and the compiled co-process chain, but **runtime validation** (a full supervised
browser round-trip) has only ever run on macOS ARM64 (ADR 0019). The other targets —
windows-x64, linux-x64, linux-arm64 — are build-verified via cross-compilation but remain
unverified at runtime until a full compatibility run passes there.

## What Changes

- Add a runtime-validation pass on native Windows and Linux runners
  (`.github/workflows/compatibility.yml`) that exercises the compiled binary beyond
  `version`/`help`/`doctor`: embedded-dashboard HTTP serving and (where a display is
  available) the browser co-process chain.
- Record pass/fail per platform/target in the compatibility matrix, turning "unverified
  until a full run passes there" into a tracked status.
- No account-changing behavior is touched — this is build/CI verification only.

## Capabilities

- **New Capabilities**: none.
- **Modified Capabilities**: none proposed yet — this is an infrastructure/verification
  change. A spec delta (e.g. a `testing` requirement that each shipped target is
  runtime-verified before being marked verified) will be added if the run reveals a
  behavioral gap.

## Impact

- Affected: `.github/workflows/compatibility.yml`, `scripts/smoke-exe.mjs`, ADR 0019
  status.
- Risk: Windows/Linux runners need a display (or headless mode) for the browser co-process
  smoke; the dashboard-serving smoke does not.
- No requirement changes to existing capabilities; no security surface added.