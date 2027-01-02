# Design

## Context

See proposal.md — Why. The assistant is user-initiated only (ai-chat spec: the user sends, the
assistant responds — there is no mechanism for the assistant to send a first message). Movement is
derived on demand from the two most recent snapshots and never stored (ADR 0016). The propose-only
execution path exists (ADR 0013): `propose_instagram_change` → draft (`awaiting_confirmation`) →
`ConfirmOperationUseCase` (`POST /:id/confirm`) → supervised visible run with read-back. Bun 1.5+
(the repo's minimum) ships `Bun.cron` built in.

Constraints that shape the approach:
- The assistant cannot initiate — the suggestion must be surfaced where the user already is (the
  chat widget), and the user triggers it.
- The scheduled handler must be read-only — it can compute/surface, never change Instagram.
- A challenge/restriction hard-stops any run; the scheduler must not auto-retry.

## Goals / Non-Goals

**Goals:**
- A proactive change digest computed on a schedule (Bun.cron, in-process) + on-startup catch-up +
  on-demand query.
- Surface the digest as a chat suggested-action button that triggers the existing propose-only flow.
- An on-demand `get_change_digest` read tool.

**Non-Goals:**
- No new assistant execution path — propose-only is preserved (the AI never drives the browser).
- No scheduler for browser work (that is the scheduled-scans change; this change's cron is
  DB-only/read-only).
- No deep growth analytics (rate/churn/forecast — that is the growth-analytics change).
- No OS-level cron registration.

## Decisions

**D1 — Bun.cron in-process scheduling; OS-level registration rejected.**
`Bun.cron(expression, handler)` runs the callback inside the serve process (`apps/api/src/server.ts`)
— no system daemon, cross-platform, pure runtime. The OS-level form (`Bun.cron(script, expr, name)`)
registers a system cron job that re-invokes the executable outside the app: a system modification
that fights the single-executable, loopback-only posture. *Alternative:* OS-level cron — rejected
(system modification, security posture). Recorded in a shared ADR (reused by the scheduled-scans
change).

**D2 — The digest is derived on demand, never stored (ADR 0016); a lightweight surfacing marker is
the only stored state.**
The digest reuses the existing movement derivation (two most recent snapshots). To avoid
re-surfacing the same digest on every cron tick, a lightweight marker (the latest snapshot id at the
last surfacing) is stored — surfacing state, not movement data. *Alternative:* store the digest —
rejected (duplicates movement, violates "never stored").

**D3 — On-startup catch-up covers missed windows.**
Cron only fires while the app is running. On startup, the watchtower computes/surfaces the digest if
a window was missed (new snapshot since the last surfacing). This makes the on-demand path the
fallback, not wasted work. *Alternative:* rely on cron alone — rejected (missed windows while the
app is closed).

**D4 — The chat button triggers the propose-only flow on click (draft created for the shown segment
+ confirmed → supervised run).**
The button shows the specific proposal ("Unfollow these 3"); the click is the user's explicit
authorization. On click, a draft operation for the shown segment is created
(`propose_instagram_change`) and confirmed (`ConfirmOperationUseCase`), and the supervised run
performs it with read-back. The draft is created on click, not pre-created — no stale drafts linger
if the user never clicks. *Alternative:* pre-create the draft and have the button confirm it —
rejected (stale `awaiting_confirmation` drafts accumulate). The assistant still has no execution
path: it creates the draft, the human's click confirms, the supervised run executes.

**D5 — The scheduled handler is strictly read-only.**
The cron handler computes/surfaces the digest (DB reads only). It never calls an Instagram-changing
tool. A challenge hard-stops any run the user later triggers; the scheduler never auto-retries.

**D6 — On-demand tool `get_change_digest`, scope `read.snapshots`, tier `read`.**
No new scope; read tools are enabled by the conservative default. *Alternative:* a new scope —
rejected (config friction, no security gain).

## Risks / Trade-offs

- **Cron only fires while the app is up.** → On-startup catch-up (D3) covers missed windows.
- **Re-surfacing the same digest is noise.** → Lightweight surfacing marker (D2).
- **One-click confirm is less deliberate than the dashboard.** → The button names the specific
  proposal; the supervised run still does read-back + hard-stop. The user sees exactly what they
  authorize.
- **`Bun.cron` in the `--bytecode` compiled executable is unverified.** → Add a smoke assertion
  (`scripts/smoke-exe.mjs`) rather than discovering it on a user's machine.
- **Timezone/DST.** → System local zone (Bun.cron default); a "every morning" digest is
  wall-clock-stable. Stated in the ADR.

## Migration Plan

Additive only — a new capability, a cron registration, a chat button, and a tool. The only stored
state is the lightweight surfacing marker. No data migration. Rollback = remove the cron
registration, the button, and the tool registration.