# Proposal

## Why

The assistant is blind to profile quality at scale. `list_relationship_view` returns usernames
only, so the assistant cannot combine "not-following-back" + "no profile pic" + "unfollowed me"
into a scored segment — it cannot see profile fields for many users at once. This blocks the
flagship job-to-be-done: **intelligent network declutter** ("clean up my following — drop dead
accounts and strangers who don't follow me back"). The execution side already exists
(`propose_instagram_change` accepts a batch of `profileIds`); the missing piece is the AI's
ability to *decide who* — which requires enriched profile data across a whole view.

## What Changes

- Add a new read-tier AI tool `list_enriched_relationship_view` returning enriched rows for a
  bounded page of one relationship view: `profileId`, `username`, `hasProfilePic` (boolean, not
  the local avatar URL), `isPrivate`, `lastSeenAt`, the relationship classification, and movement
  flags (was this person present in the previous snapshot; gained/lost in the follower direction).
- Reuse the existing `ListRelationshipViewUseCase` (it already joins snapshot entries → profiles)
  plus a prior-snapshot movement lookup derived on demand (movement is never stored — ADR 0016).
- The tool returns **facts only**; the model writes the explanation and decides the segment. No
  deterministic scoring lives in the tool — the AI's judgment is the value, and the human review
  is the safety net.
- This unlocks the declutter flow: the assistant pages the enriched view → reasons → calls
  `propose_instagram_change` with real `profileIds` → a draft operation → the user confirms → the
  supervised run performs it.

**Account-changing behavior:** the new tool is read-only. It *enables* the declutter flow whose
execution is propose-only (ADR 0013): the AI proposes a draft, the user confirms it in the
dashboard, and the supervised visible run performs the unfollow with read-back verification. The
assistant never executes an Instagram change.

## Capabilities

### New Capabilities

(none — this extends the existing assistant tool catalog)

### Modified Capabilities

- `ai-tools`: add the enriched relationship view read tool — a new requirement describing its
  return shape, its `read.relationships` scope, and that it is read-only.

## Impact

- `packages/application/src/use-cases/ai-tools.ts` — new tool registration.
- `packages/application/src/use-cases/relationships.ts` — reuse/extend `ListRelationshipViewUseCase`
  with a prior-snapshot movement join.
- `packages/application/src/ports.ts` — movement lookup port if the existing snapshot port does not
  expose the prior-snapshot diff.
- Permission scope: `read.relationships` (existing — no new scope; read tools are enabled by the
  conservative default).
- Tests: `packages/application/tests/ai-tools.test.ts`.