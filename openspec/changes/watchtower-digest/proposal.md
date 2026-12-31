# Proposal

## Why

The assistant is passive — it only answers what the user asks. The longitudinal snapshot data
already answers "what changed?" but the user has to think to ask. The watchtower flips the
assistant from passive → active: it computes a change digest (who unfollowed, who gained/lost
followers, tracked-target movement), surfaces it proactively, and suggests a concrete action the
user triggers with one click. This is the biggest behavior change in the roadmap — and it is safe
by construction because the suggested action rides the existing propose-only flow.

## What Changes

- Add a new capability `watchtower`: a proactive change digest computed from the account's
  snapshots, surfaced as a suggested action.
- Schedule digest computation with **Bun.cron** (in-process, read-only handler) plus on-startup
  catch-up and an on-demand query. The scheduling decision is recorded in a new shared ADR
  (`docs/adr/`), reused by the scheduled-scans change.
- Surface the digest as a **suggested-action button in the AI chat**. Triggering it runs the
  existing propose-only flow: a draft operation (`awaiting_confirmation`) → the user confirms →
  the supervised visible run performs the change with read-back verification. The assistant never
  executes.
- Add a new read-tier AI tool `get_change_digest` (scope `read.snapshots`) so the assistant can
  answer "what changed?" on demand.

**Account-changing behavior:** the suggested action is propose-only (ADR 0013). The watchtower
notices and suggests; the user triggers; the supervised visible run performs the change with
read-back verification and a hard-stop on any challenge. The assistant has no execution path.

## Capabilities

### New Capabilities

- `watchtower`: proactive change digest — what it computes, when (cron + on-startup catch-up +
  on-demand), how it surfaces (chat suggested-action button), and the action suggestion
  (propose-only). A durable behavior: proactive monitoring of the account's relationship changes.

### Modified Capabilities

- `ai-tools`: add the `get_change_digest` read tool — an on-demand digest query gated by the
  `read.snapshots` scope.

## Impact

- New capability spec `openspec/specs/watchtower/spec.md` (created on archive).
- `packages/application/src/use-cases/` — new digest use case (derived on demand, never stored).
- `apps/api/src/server.ts` — Bun.cron registration (in-process, read-only handler).
- `apps/dashboard/` — chat suggested-action button (calls the existing confirm use case).
- `packages/application/src/use-cases/ai-tools.ts` — new tool registration.
- New shared ADR `docs/adr/00XX-bun-cron-scheduling.md` (Bun.cron in-process; OS-level rejected).
- Permission scope: `read.snapshots` (existing — no new scope).