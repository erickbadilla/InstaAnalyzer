# Design

## Context

Shipped executables are smoke-tested on Windows and Linux CI runners for
`version`/`help`/`doctor` and the compiled co-process chain, but full runtime
validation has only ever run on macOS ARM64 (ADR 0019). The other targets —
windows-x64, linux-x64, linux-arm64 — are build-verified via cross-compilation but
unverified at runtime. See proposal.md — Why for motivation.

Constraints that shape the approach:

- The compiled binary is hard-wired to a **visible** browser + Instagram
  (`start.ts` never sets `headless`; no env/flag override reaches it). The
  visible-browser requirement is a security invariant (spec §10.2 / ADR 0013).
- A real-Instagram browser smoke needs a **logged-in account** — not viable on a
  public repo's CI.
- macOS CI runners bill at ~10× the Linux rate.

## Goals / Non-Goals

**Goals:**

- Exercise the compiled binary beyond `version`/`help`/`doctor` on native
  Windows/Linux runners — specifically embedded-dashboard HTTP serving.
- Turn "unverified until a full run passes there" into a tracked per-target status.
- Give macOS commits a local build-and-smoke check before they land.

**Non-Goals:**

- No account-changing behavior is touched (build/CI verification only).
- No browser-session validation on CI for any platform (see Decision 2).

## Decisions

### 1. Smoke-test contract: display-free checks only

`scripts/smoke-exe.mjs` asserts non-empty output + exit codes for `version`,
`help`, `doctor`, the compiled co-process chain, and embedded-dashboard HTTP
serving (`/` serves the dashboard + session cookie; `/api/health` reports the
version). **Why:** these run without a display or an account, so they can gate on
every runner. **Alternative considered:** a headless browser launch self-test —
rejected (Decision 2).

### 2. Browser-session validation is dropped, not deferred

A real-Instagram browser smoke needs a logged-in account — not viable on a public
repo's CI — and the binary is hard-wired to visible + Instagram. A headless
blank-page launch self-test was considered as a compromise but **not pursued**: it
would validate a code path the shipped binary never takes (it never sets
`headless`). **Consequence:** browser-session validation is a manual, macOS-ARM64
activity, not a CI goal for any platform. Recorded in ADR 0019's 2026-12-18
amendment.

### 3. CI job placement: gating vs tag-time

`ci.yml` runs native Windows + Linux executable smoke jobs on push/PR (gating);
`compatibility.yml` runs the all-four-platform matrix at `v*` tag time. **Why:**
macOS runners bill ~10× Linux, so macOS stays tag-time-only in CI; the gating jobs
cover the two platforms most likely to regress.

### 4. macOS pre-commit executable smoke gate (added during this work)

On macOS the pre-commit hook builds the host's native target and smoke-tests it
before the commit is allowed: `scripts/smoke-mac.mjs` (arch-detect →
`build-executable.mjs` → `smoke-exe.mjs`), gated on `uname` = Darwin so
Windows/Linux commits skip it. **Why:** macOS is the only platform smoke-testable
natively on the developer's machine, and this catches a broken executable before
it is committed rather than at tag time. ~16s/commit; `git commit --no-verify` is
the escape hatch. Recorded in ADR 0019's 2026-12-18 amendment.

## Risks / Trade-offs

- [Windows x64 silent-exit at startup] → under investigation; the bytecode
  isolation job (`compatibility.yml`) compares `--bytecode` vs `--no-bytecode` to
  localize it. Bytecode is not disabled until that run demonstrates it causes the
  failure.
- [Non-macOS targets remain runtime-unverified for browser sessions] → accepted;
  they are covered by the CI smoke jobs, and browser sessions are a deliberate
  macOS-only boundary (Decision 2).
- [Pre-commit gate adds ~16s to macOS commits] → accepted; it only runs on macOS
  and `git commit --no-verify` skips it.

## Migration Plan

None — build/CI verification only. The smoke checks and CI jobs are additive;
removing them reverts to the prior (weaker) validation. No data, schema, or
deployment impact.