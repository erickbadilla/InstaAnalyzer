# ADR 0030: In-process scheduling via `Bun.cron`; OS-level cron registration rejected

- **Status:** accepted (2026-12-31) — the `watchtower-digest` change implements the watchtower
  handler (2027-01-02); `scheduled-browser-scans` builds on this decision (pending).
- **Date:** 2026-12-31

## Context

Two roadmap features need scheduled work inside the app:

1. **Watchtower digest** (`watchtower-digest`) — proactively compute/surface a change digest so the
   assistant can suggest an action without the user asking.
2. **Scheduled browser scans** (`scheduled-browser-scans`) — keep tracked targets and the own
   account current by scanning/re-fetching on a schedule.

The app has no scheduler today. Bun 1.5+ (the repo's minimum, `package.json` `"bun": ">=1.5.0"`)
ships `Bun.cron` built in, in two forms:

- **In-process:** `Bun.cron(expression, handler)` — a callback fires inside the running process.
- **OS-level:** `Bun.cron(script, expression, name)` — registers a system cron job that re-invokes a
  script outside the app.

The app is a local-first, single-file executable with a loopback-only API and a strict security
posture (no system modification, no stealth, hard-stop on challenges, no auto-retry). The question
this ADR settles is **which scheduling mechanism the app uses, and the constraints its handlers
must respect**.

## Decision

Scheduled work uses the **in-process `Bun.cron` form**, registered in the serve process
(`apps/api/src/server.ts`):

1. **In-process only.** `Bun.cron(expression, handler)` runs the callback inside the serve process —
   no system daemon, cross-platform (macOS/Windows/Linux), pure runtime. The OS-level form is
   **rejected** (see Alternatives).
2. **Handlers are read-only.** A scheduled handler computes/surfaces (DB reads) or triggers a
   read-only scan; it never calls an Instagram-changing tool. The watchtower digest handler is
   DB-only; the scheduled-scan handler triggers the existing read-only scan machinery.
3. **Hard-stop applies; no auto-retry.** A scheduled run that hits a challenge/restriction
   hard-stops (the existing invariant). The scheduler never auto-retries a restricted or failed
   request — the user resolves it and resumes.
4. **On-startup catch-up.** `Bun.cron` only fires while the app is running. Each scheduled feature
   computes/surfaces on startup for windows missed while the app was closed, so the on-demand path
   is the fallback, not wasted work.
5. **Timezone: system local zone.** `Bun.cron` interprets schedules in the system local time zone
   (the same way crontab/launchd/Task Scheduler read them). A "every morning" digest is
   wall-clock-stable; DST transitions follow Bun.cron's documented behavior.

## Alternatives considered

1. **OS-level cron registration (`Bun.cron(script, expr, name)`).** Rejected: it registers a
   system-level job that re-invokes the executable outside the app — a system modification that
   fights the single-executable, loopback-only, no-stealth posture. It would also require the
   executable to be invocable as a standalone script and would leave a scheduled artifact on the
   user's system that outlives the app.
2. **An external scheduler (launchd / cron / Windows Task Scheduler).** Rejected for the same
   reason (system modification, external setup the user did not ask for) plus it adds a dependency
   on OS tooling that varies across platforms.
3. **A plain in-process timer (`setInterval`).** Rejected: `Bun.cron` is purpose-built (cron
   expressions, predefined nicknames, DST handling, `parse()` for next-match). A hand-rolled timer
   would reimplement it worse.

## Consequences

- **No new dependency.** `Bun.cron` is built into the runtime the app already requires.
- **Scheduling only runs while the app is up.** → On-startup catch-up (decision 4) covers missed
  windows; this is acceptable for a local-first tool.
- **Handlers are read-only → no new security surface.** The scheduler cannot change an Instagram
  account; the only account-changing path remains the supervised visible run (ADR 0013), gated by
  human confirmation.
- **`Bun.cron` in the `--bytecode` compiled executable is unverified.** → Add a smoke assertion
  (`scripts/smoke-exe.mjs`) rather than discovering it on a user's machine (the repo's bytecode
  gotcha history — ADR 0019).
- **Supersession:** none. This ADR adds a scheduling mechanism; it supersedes no existing decision.
  The browser boundary (0008 → 0013 → 0014 → 0015 → 0023) and the propose-only boundary (0029) are
  untouched — scheduled work is read-only, and account-changing actions remain propose-only.