# Design

## Context

See proposal.md — Why. The collect machinery already exists and is unchanged: `POST
/api/browser/collect` runs the full collect (followers + following + blocked), the dashboard
has `useCollectFromBrowser` (mutation), `useCollectStatus` (live-count poll), and
`useRequireBrowser` (the browser gate). The Browser screen already wires all three; the
Relationships screen wires none of them, and the Blocked screen wires the mutation but skips
the gate. This change is dashboard-only — no API, agent, use-case, or database edits.

## Goals / Non-Goals

**Goals:**

- One collect path, reused everywhere: every fetch control triggers the existing full collect.
- The Relationships screen can refresh its data in place, gated like every other
  browser-dependent action.
- Collect labels reflect the data in context: the Browser primary control names all three
  lists; the Relationships refresh names its screen's relationship data.

**Non-Goals:**

- No targeted/partial collect. The API exposes no `lists` parameter, and a blocked-only or
  one-direction capture is forbidden by the data-collection spec (a snapshot must always carry
  both relationship directions; snapshots are immutable). Not revisited here.
- No changes to the collect mechanism (agent, `CollectFromBrowserUseCase`, endpoints).
- No new screens or routes.

## Decisions

### 1. Reuse the full collect; add no new endpoint

All three entry points call the existing `useCollectFromBrowser` mutation (`force: true`).
The user confirmed the Relationships button should behave identically to the Browser menu
button. Adding a targeted-run endpoint would require exposing the port's `lists` option and
would produce snapshots that carry no blocked entries — explicitly disallowed. **Alternative
considered:** a blocked-only refresh — rejected (spec-forbidden, and snapshots are immutable
so it cannot update the existing one).

### 2. Relationships control placement and progress

Mirror the Blocked screen's header pattern: a `.row.spread.wrap` header with the `<h1>` and
the fetch button on the right. While running, reuse `useCollectStatus` (enabled while the
mutation is pending or the status is `running`) to show a spinner plus live counts, matching
the Browser screen's progress idiom. The mutation's existing `onSuccess` already invalidates
`relationships`/`snapshots`/`blocked`/`movement`, so the views refresh automatically on
completion — no extra wiring. The button is gated via `useRequireBrowser("collect")` before
the mutation fires, exactly as `Browser.tsx`'s `startCollect` does.

### 3. Label wording (per-screen)

The Browser screen's primary collect control keeps `brw.collect.button`, naming all the lists
the full collect fetches:

- EN: `Fetch followers, following & blocked`
- ES: `Obtener seguidores, seguidos y bloqueados`

The Relationships in-place refresh is labeled for the data its screen presents (the relationship
views), via a dedicated `rel.fetchButton` key:

- EN: `Fetch followers & following`
- ES: `Obtener seguidores y seguidos`

The Relationships refresh still runs the full collect — the blocked list it captures is managed
on the Blocked screen — but its label reflects the screen's data rather than the background
fetch. The Browser button's secondary `brw.collect.refetch` state ("Re-fetch (new snapshot)")
stays as-is, and the Blocked screen's "Sync lists (incl. blocked)" label is already accurate.

### 4. Blocked sync goes through the gate

Wrap the existing sync button's `onClick` in `useRequireBrowser("collect")` (same hook and
reason as the Browser screen). This is conformance to the dashboard spec's browser-gate
requirement; the only behavior change is the gate prompt instead of a raw "no collection is
running" error when the session is not ready.

### 5. Browser progress line shows the blocked count

The Browser screen's progress currently shows only followers/following. Add the blocked count
(`collectStatus.blocked`) for consistency with the Blocked screen and to match the now-accurate
label. One-line change; low risk.

## Risks / Trade-offs

- **Relationships screen is complex** (virtualized list, per-view selection, action bar) →
  the fetch control is a screen-level header button; it touches no selection or row logic. The
  mutation's query invalidation is the only data-side effect.
- **A collect runs for minutes; the user may navigate away** → the job lives in the server's
  browser agent (the use case is a thin supervisor) and `useCollectStatus` re-adopts an
  in-flight run on mount, so the data is never lost. The Relationships control does not need
  the Browser screen's extra "adopted run" banner logic; the status poll + query invalidation
  is sufficient.
- **Gating the Blocked sync changes its failure mode** → intended: the gate prompt replaces a
  raw error. The gate is the established pattern for every browser-dependent action.
- **Relationships label omits blocked** → the Relationships refresh runs the full collect
  (including blocked), but its label names only the relationship data its screen presents.
  Accepted: the label reflects the screen's data; the blocked list is managed on the Blocked
  screen (which has its own sync control).

## Migration Plan

None — pure UI change behind existing endpoints. Rollback is reverting the dashboard edits.

## Open Questions

None.
