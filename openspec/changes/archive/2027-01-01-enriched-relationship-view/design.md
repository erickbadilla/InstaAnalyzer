# Design

## Context

See proposal.md — Why. The assistant's `list_relationship_view` flattens enriched rows to usernames
(`ai-tools.ts` maps `entries.map((entry) => entry.username)`), discarding the profile join that
`ListRelationshipViewUseCase` (`relationships.ts`) already performs. The join, the relationship
classification, and the on-demand movement derivation (ADR 0016) all exist; the gap is exposure.

Constraints that shape the approach:
- `InstagramProfile` carries `profilePicUrl` (a local `/api/avatars/<key>` cache URL), `isPrivate`,
  and `lastSeenAt` — no bio, post count, or per-profile follower count.
- Browser collection stores `isPrivate: null` and no platform pk (identity is `un:<username>`);
  avatars are cached locally and the signed CDN URL never persists.
- Movement is derived on demand from the two most recent snapshots, never stored (ADR 0016).
- The `read.relationships` scope already exists and is enabled by the conservative default.

## Goals / Non-Goals

**Goals:**
- Expose enriched rows (profile fields + relationship + movement) for a bounded page of a
  relationship view through a new read-tier AI tool.
- Reuse the existing use case and movement derivation; add no new storage.
- Return facts only so the assistant's judgment (not a hardcoded score) drives segmentation.

**Non-Goals:**
- No deterministic scoring/segmentation in the tool (the model reasons; the human reviews).
- No new profile-enrichment browser collection (bio/post-count/follower-count are out of scope —
  they would be a separate collection change).
- No dashboard surface (this is an assistant tool; the dashboard already shows these rows).
- No change to `propose_instagram_change` or the supervised-run execution path.

## Decisions

**D1 — Extend `ListRelationshipViewUseCase` with a movement join, don't build a parallel path.**
The use case already joins snapshot entries → profiles and classifies each row's relationship. Add
a prior-snapshot lookup that derives, per `profileId`, whether the person was present in the
previous snapshot and their follower-direction change (gained/lost/none), reusing the existing
movement derivation. The join is **opt-in** via an `includeMovement` command flag: the dashboard's
relationship view never displays movement, so it does not pay for the prior-snapshot join; the AI
enriched-view tool opts in. *Alternative considered:* a standalone enrichment use case — rejected,
it would duplicate the join and classification logic.

**D2 — `hasProfilePic` is a boolean derived from `profilePicUrl !== null`, never the URL.**
The stored `profilePicUrl` is a local cache path; returning it to the model wastes tokens and leaks
a local filesystem detail. The boolean is the signal the model needs ("no profile pic" → likely
dead/spam account). *Alternative:* return the URL — rejected (token cost, no model value).

**D3 — Facts only; no deterministic score in the tool.**
The tool returns raw enriched fields. The model combines them ("not-following-back + no pic + lost
follower → dead account") and writes the explanation. This keeps the AI's judgment load-bearing
(where it adds value) and the human review the safety net. *Alternative:* a computed segment score —
rejected, it would hardcode today's heuristic and remove the model's ability to weigh signals
differently per user intent.

**D4 — Register the tool under the existing `read.relationships` scope, tier `read`.**
No new permission scope; read tools are enabled by the conservative default, so the assistant can
use it on a fresh install. *Alternative:* a new scope — rejected, it would add config friction for
no security gain (the data is the same relationship data the existing scope already covers).

**D5 — Cap the page size via the existing `clampPageSize` (max 100).**
Enriched rows are wider than usernames; 100 rows/page keeps the result within the model's context
while allowing the assistant to page through a large following list. *Alternative:* larger pages —
rejected (context blowup on big accounts).

## Risks / Trade-offs

- **`lastSeenAt` is not Instagram "last seen."** It is the last time the profile was observed in any
  snapshot/import; for anyone in the current list it refreshes on every collect, so it does not
  measure Instagram activity. → The tool returns it as-is; the proposal/spec note that the model
  must not interpret it as "active on Instagram." Dead-account detection leans on `hasProfilePic` +
  not-following-back + movement, not `lastSeenAt`.
- **`isPrivate` is usually `null`** (browser collection does not capture it). → The tool returns
  `null` honestly; the model treats it as "unknown," not "public."
- **Thin profile data limits segmentation power.** No bio/post-count/follower-count means
  "dead-account detection" is pic/private/lastSeen + NFB + movement only. → Accepted for v1; a
  profile-enrichment collection step is a future change if segmentation proves too thin.
- **Movement needs two snapshots.** With one snapshot the movement flags are empty. → The tool
  reports empty/none honestly (never "no movement"), per the follower-movement spec.
- **Token budget on large accounts.** 100 enriched rows/page is wide. → Paged via `clampPageSize`;
  the assistant pages through rather than loading the whole list.

## Migration Plan

Additive only — a new tool registration and a movement join on an existing use case. No schema
change, no data migration. Rollback = remove the tool registration (the use case extension is
harmless if unused).