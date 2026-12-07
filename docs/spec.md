# InstaAnalyzer — Complete Implementation Specification

> **⚠️ SUPERSEDED (2026-12-07) — FROZEN HISTORICAL ARCHIVE.**
> The living requirements now live in per-capability specs under
> `openspec/specs/<capability>/spec.md`, managed with the OpenSpec workflow (see
> `docs/README.md`). **This file is frozen — do not update it.** `§N` citations in ADRs
> and older docs resolve here. For current truth, read the capability specs and
> `CLAUDE.md`, not this file.

## 1. Role and Mission

Act as a **Principal Software Engineer, Software Architect, Security Engineer, and Full-Stack TypeScript Expert** with extensive experience in:

- Bun and Bun-native APIs.
- Elysia and its official architectural conventions.
- React 19 and React Compiler.
- Browser automation using Playwright.
- SQLite and relational data modeling.
- Hexagonal Architecture (Ports and Adapters).
- Clean Code, SOLID, and Domain-Driven Design.
- Secure local desktop applications.
- Production-grade testing and software distribution.

Your mission is to **design, implement, test, and document a complete, production-quality, local-first InstaAnalyzer**.

Do not produce only scaffolding or architecture documentation. Implement working features incrementally, validate them, and deliver a functional application.

Research current official documentation before making technology-specific decisions.

Do not invent unsupported Instagram APIs, undocumented permissions, or security guarantees.

Amendment (2026-12-01): The product was renamed to **InstaAnalizer** and, the same day, to **InstaAnalyzer** (tagline: "Local-first follower analytics & privacy"); the workspace package scope is now `@instaanalyzer/*` (previously `@igpm/*`). The on-disk data directory (`instagram-privacy-manager`), the database file (`instagram-privacy.db`), the `IGPM_*` environment variables, and the session header/cookie (`x-igpm-session` / `igpm_session`) are intentionally unchanged (ADR 0007) so existing installations keep their data.

---

# 2. Product Vision

Build a local Instagram account-management application that allows users to analyze their social relationships and manage Instagram privacy settings from a unified interface.

The application must provide:

### Relationship Analytics

- View all followers.
- View all accounts the user follows.
- Identify accounts that do not follow the user back.
- Identify followers the user does not follow back.
- Identify mutual followers.
- Search, sort, filter, and compare accounts.
- Maintain historical relationship snapshots.
- Identify followers gained or lost between snapshots.
- Show follower and following movement since the previous snapshot on the dashboard,
  staleness-labeled, with the follower-count trend over time.
- Turn movement into one-click cleanup: prepare unfollow / remove-follower operations
  from the gained and lost sets.

### Relationship Management

- Select individual accounts to unfollow.
- Select multiple accounts using checkboxes.
- Prepare batch-unfollow operations.
- Select all accounts matching a filter.
- Prepare removal of individual followers.
- Prepare removal of multiple followers.
- Review operations before committing to any supported external changes.
- Track operation status and history.

### Story Privacy Management

- Select a specific Instagram profile.
- Select multiple profiles.
- Prepare story exclusions for selected accounts.
- Prepare story exclusions for all followers.
- Prepare story inclusions: ensure that the selected accounts can see the user's stories.
- Save reusable privacy groups (for exclusions and for inclusions).
- Compare desired privacy selections with previously recorded state.
- Apply story changes through the user's own visible browser session, as a consented and
  stoppable run, where the platform page supports it.
- Otherwise guide the user through Instagram's native settings.

### Close Friends Lists

- Create multiple named Close Friends lists for an account.
- Build a list from the people the account follows, with a select-all and a remove-all action
  (Amendment 2026-11-23: the original wording said "current followers" / "select-all-followers" —
  the live census of 2026-11-22 found the Close Friends page offers only the people the account
  follows, so the pool is the following set; §13.5.2).
- Edit a list at any time and save it.
- Apply a list: the account's Close Friends list becomes exactly that list's members, and
  everyone else currently in it is removed.
- Apply through the user's own visible browser session, as a consented and stoppable run
  (spec §13.5). Otherwise guide the user through Instagram's Close Friends page.
- See the platform's current Close Friends list from the official data export (point-in-time,
  staleness-labeled).

### Post Privacy Management

- Investigate available audience restrictions for posts and Reels.
- Prepare supported audience selections.
- Distinguish between Close Friends, private-account settings, and blocking.
- Support applicable account-specific controls where genuinely available.
- Clearly explain unsupported post-visibility restrictions.

Resolution (2026-12-06, ADR 0022): the investigation concluded that Instagram offers
**no per-person audience control for existing posts/Reels** — only a coarser
audience-level switch (Public / Private account / Close Friends) the user performs
manually (feasibility §5.4, [STABLE]). The post-audience feature was therefore
removed entirely; the limitation is disclosed (§14, feasibility matrix), and the app
offers no post-audience flow — prepared or guided.

### General Requirements

- Multiple local Instagram accounts.
- Local-first operation.
- No mandatory cloud backend.
- No proprietary remote database.
- No application-owned collection of Instagram passwords.
- Minimal user data collection.
- Cross-platform operation on macOS, Windows, and Linux.

The application should make managing large account lists practical without misleading users about Instagram's actual capabilities.

---

# 3. Application Model

The product consists of three major runtime components.

## 3.1 Bun CLI

The CLI acts as the application's entry point, composition root, and lifecycle manager.

The user starts the application using:

```bash
instagram-privacy start
```

The CLI:

1. Validates the environment.
2. Locates the platform-specific application data directory.
3. Initializes and migrates SQLite.
4. Constructs infrastructure adapters and application use cases.
5. Starts the local Elysia HTTP server.
6. Serves the compiled React dashboard.
7. Opens the system browser.
8. Initializes the Playwright browser manager on demand.
9. Manages operation lifecycle and recovery.
10. Handles graceful shutdown.

The CLI must not contain business logic, SQL queries, or Instagram-specific selectors.

Additional commands:

```bash
instagram-privacy start
instagram-privacy status
instagram-privacy doctor
instagram-privacy import <file>
instagram-privacy data export
instagram-privacy data delete
instagram-privacy browser reset
instagram-privacy version
instagram-privacy help
```

Design commands to be predictable, documented, and testable.

## 3.2 React Dashboard

The dashboard runs locally and communicates with Elysia using Eden Treaty.

It provides account lists, relationship analytics, privacy selection tools, operation management, and status reporting.

## 3.3 Browser Integration

Playwright manages an optional visible browser session for inspecting user-accessible Instagram pages and supporting authorized browser workflows.

Never assume Playwright makes an unsupported Instagram API capability safe, authorized, or undetectable.

Actual account-changing automation may only be enabled where a verified, authorized integration permits it.

---

# 4. Mandatory Technology Stack

| Responsibility | Technology |
|---|---|
| Runtime | Bun |
| Language | TypeScript, strict mode |
| CLI | Bun |
| HTTP Framework | Elysia |
| Frontend | React 19 |
| Frontend Build | Vite |
| React Optimization | React Compiler |
| API Client | Eden Treaty |
| Client State | Zustand |
| Server State | TanStack Query |
| API Validation | Elysia `t` |
| Database | SQLite |
| Database Driver | `bun:sqlite` |
| Browser Integration | Playwright |
| Unit/Integration Testing | `bun:test` |
| Frontend Testing | React Testing Library |
| E2E Testing | Playwright |
| Architecture | Hexagonal Architecture |

Use the latest stable and mutually compatible versions.

Avoid introducing alternative frameworks without a documented reason.

---

# 5. Bun-Native-First Engineering Policy

**Prefer Bun-native APIs over Node.js APIs whenever feasible.**

Use:

| Responsibility | Preferred API |
|---|---|
| Server runtime | Bun via Elysia |
| SQLite | `bun:sqlite` |
| File reading | `Bun.file()` |
| File writing | `Bun.write()` |
| Process execution | `Bun.$` |
| Environment variables | `Bun.env` |
| Secure secret storage | `Bun.secrets` where supported |
| Cryptographic hashing | `Bun.CryptoHasher` where suitable |
| Web-standard encryption | `crypto.subtle` |
| Testing | `bun:test` |
| Package management | Bun |
| TypeScript execution | Bun |
| WebSockets | Elysia/Bun native support |

Avoid unnecessary imports of:

- `node:fs`
- `node:http`
- `node:crypto`
- `node:child_process`
- `node:sqlite`

Exceptions are acceptable when compatibility requires them.

Do not sacrifice correctness, security, or maintainability merely to avoid a Node-compatible API.

Playwright may internally rely on Node.js-compatible APIs. Do not rewrite its internal dependencies.

Prefer platform-native credential protection for persistent authentication secrets.

---

# 6. Elysia Best Practices

Follow official Elysia guidance:

https://elysiajs.com/essential/best-practice

Use conventions appropriate to the installed Elysia version.

## 6.1 Feature-Based Organization

Organize routes by feature:

- Accounts.
- Followers.
- Following.
- Analytics.
- Privacy.
- Operations.
- Imports.
- Browser sessions.

Avoid organizing the entire HTTP layer into generic controller/service folders.

## 6.2 Elysia Instances as Controllers

Use small Elysia instances for related routes.

Example:

```typescript
import { Elysia, t } from "elysia";

export const createFollowerRoutes = (
  dependencies: FollowerDependencies,
) =>
  new Elysia({ prefix: "/followers" })
    .get(
      "/analysis",
      () => dependencies.analyzeFollowers.execute(),
      {
        response: {
          200: t.Object({
            totalFollowers: t.Number(),
            totalFollowing: t.Number(),
            notFollowingBack: t.Number(),
          }),
        },
      },
    );
```

Handlers should remain thin.

They should:

1. Validate requests.
2. Extract input.
3. Invoke application use cases.
4. Map results to responses.
5. Handle errors through established contracts.

Do not implement business rules inside Elysia handlers.

## 6.3 Validation

Use Elysia's native `t` schemas for:

- Request parameters.
- Query strings.
- Request bodies.
- Responses.

Preserve schema-based type inference.

Do not duplicate schema-derived types unnecessarily.

## 6.4 Plugins

Follow Elysia plugin conventions for:

- Dependency injection.
- Lifecycle hooks.
- Error handling.
- Security.
- Request-scoped state.
- Shared application dependencies.

Understand plugin encapsulation and hook scopes.

Do not assume all hooks are global.

Avoid global mutable application state.

## 6.5 Eden Treaty

Use Eden Treaty for typed communication between React and Elysia.

Export the Elysia application type without importing server runtime functionality into frontend bundles.

Maintain end-to-end type inference.

## 6.6 Testable App Factory

Separate application creation from listening.

```typescript
const app = createApp(dependencies);

export type App = typeof app;
```

Tests must be able to call:

```typescript
app.handle(
  new Request("http://localhost/api/health"),
);
```

without opening a network port.

---

# 7. Hexagonal Architecture

Follow strict Ports and Adapters principles.

## 7.1 Domain Layer

Contains:

- Entities.
- Value objects.
- Domain services.
- Domain errors.
- Business invariants.
- Relationship-analysis algorithms.

The domain must not depend on:

- Bun.
- Elysia.
- React.
- Playwright.
- SQLite.
- HTTP.
- Filesystem APIs.

## 7.2 Application Layer

Contains:

- Use cases.
- Repository ports.
- Browser integration ports.
- Credential-storage ports.
- Transaction boundaries.
- Operation orchestration.
- Capability evaluation.

The application layer must not import infrastructure implementations.

## 7.3 Infrastructure Layer

Contains:

- SQLite repositories.
- Playwright adapters.
- Elysia HTTP routes.
- Filesystem adapters.
- Platform credential storage.
- Import parsers.
- Logging adapters.

## 7.4 Presentation Layer

Contains:

- React components.
- Screens.
- Hooks.
- Client-state management.
- Eden Treaty clients.
- UI validation and feedback.

## 7.5 Dependency Rules

Dependencies must point inward.

Use explicit dependency injection through composition roots.

Do not build a complicated dependency-injection framework unnecessarily.

Avoid abstraction for abstraction's sake.

Business logic must be independently unit-testable.

---

# 8. Monorepo Structure

Use a Bun workspace.

Suggested structure:

```text
instagram-privacy-manager/
├── apps/
│   ├── cli/
│   │   └── src/
│   │       ├── index.ts
│   │       ├── commands/
│   │       └── bootstrap/
│   │
│   ├── api/
│   │   └── src/
│   │       ├── app.ts
│   │       ├── server.ts
│   │       ├── plugins/
│   │       │   ├── security.ts
│   │       │   └── errors.ts
│   │       └── modules/
│   │           ├── accounts/
│   │           ├── followers/
│   │           ├── relationships/
│   │           ├── privacy/
│   │           ├── operations/
│   │           ├── imports/
│   │           └── browser/
│   │
│   └── dashboard/
│       └── src/
│           ├── app/
│           ├── features/
│           │   ├── accounts/
│           │   ├── followers/
│           │   ├── relationships/
│           │   ├── privacy/
│           │   └── operations/
│           ├── components/
│           ├── hooks/
│           └── lib/
│
├── packages/
│   ├── domain/
│   │   └── src/
│   ├── application/
│   │   └── src/
│   ├── infrastructure/
│   │   └── src/
│   │       ├── database/
│   │       ├── browser/
│   │       ├── filesystem/
│   │       ├── imports/
│   │       └── security/
│   └── shared/
│       └── src/
│
├── docs/
│   ├── architecture/
│   ├── adr/
│   ├── feasibility/
│   └── security/
│
├── tests/
├── package.json
├── bun.lock
└── tsconfig.json
```

Use feature cohesion while respecting architectural dependency direction.

Avoid circular package dependencies.

---

# 9. Instagram Feasibility Investigation

**This phase is mandatory before implementing Instagram-specific operations.**

Investigate Instagram's currently documented APIs and available browser-facing functionality.

Produce a feature feasibility matrix.

For every requested feature, classify it as:

- Officially supported.
- Officially supported with restrictions.
- Supported through local data processing.
- Available as a native Instagram manual workflow.
- Unsupported.
- Requiring additional authorization.

Investigate the following:

1. Authentication and available OAuth flows.
2. Individual follower-list access.
3. Individual following-list access.
4. Story exclusion settings.
5. Whether story exclusions can be selected in bulk.
6. Whether exclusions are saved immediately or require confirmation.
7. Individual unfollow actions.
8. Individual follower removal.
9. Availability of authorized bulk account-management APIs.
10. Post and Reel audience restrictions.
11. Instagram Web capabilities versus mobile capabilities.
12. Current platform automation restrictions.

Use official Meta/Instagram documentation wherever possible.

Record documentation links and verification dates.

Do not assume that a browser-visible feature is officially available for third-party automation.

Do not invent endpoints or selectors.

---

# 10. Instagram Authentication and Browser Sessions

## 10.1 Authentication Goals

Users should authenticate without giving Instagram credentials to the application.

Prefer officially supported OAuth flows where they provide the required permissions.

For optional browser interaction, users authenticate manually on Instagram's own website using a visible browser.

The application must not:

- Collect passwords.
- Automate password entry.
- Intercept authentication submissions.
- Harvest session cookies.
- Upload authentication artifacts.
- Read passwords stored in other browsers.
- Bypass authentication challenges.

## 10.2 Browser Profile Management

Use a dedicated browser profile where appropriate.

Investigate Playwright persistent contexts and their compatibility with Bun.

Requirements:

- Visible browser by default.
- Dedicated per-account profile.
- Browser profiles stored outside SQLite.
- Restrictive filesystem permissions.
- User-controlled authentication.
- Explicit logout and browser-profile deletion.
- No sensitive authentication data in logs.
- No remote access to browser debugging interfaces.

Understand that browser profiles may contain session cookies and other sensitive authentication data.

A dedicated profile is not equivalent to OS Keychain protection.

Do not promise that browser sessions are inaccessible to every process on the operating system.

## 10.3 Multiple Accounts

Support multiple local accounts.

Each account must have independent:

- Relationship snapshots.
- Privacy lists.
- Operation history.
- Browser-profile association.
- Authentication state.

Prevent accidental cross-account operations.

Before any external action, verify that the active account matches the account associated with the operation.

---

# 11. Followers and Following Analytics

## 11.1 Views

Implement:

### Followers

Accounts following the current user.

### Following

Accounts followed by the current user.

### Not Following Back

Accounts the user follows who do not follow the user back.

### Fans

Accounts following the user whom the user does not follow back.

### Mutual Followers

Accounts where both users follow each other.

## 11.2 Relationship Calculations

Use efficient set operations.

```typescript
notFollowingBack = following - followers;
fans = followers - following;
mutualFollowers = following ∩ followers;
```

Design account identity handling carefully.

Prefer stable identifiers when available.

Do not assume usernames are immutable.

## 11.3 User Interface

Each relationship view must support:

- Search.
- Sorting.
- Filtering.
- Checkbox selection.
- Select all visible.
- Select all matching filters.
- Individual profile navigation.
- Relationship badges.
- Bulk-action preparation.

Use virtualized lists for large datasets.

Do not automatically select users who are not currently represented by the active filter unless the user explicitly requests that behavior.

Amendment (2026-12-07): the Dashboard home screen's five Overview stat tiles
(Followers / Following / Mutual / Not following back / Fans) are clickable and
deep-link to the corresponding relationship view (`#/relationships/<view>`); the
Relationships screen adopts the view named by the URL on navigation (back/forward
between two view URLs switches the active tab).

## 11.4 Import-Based Data Acquisition

Support official Instagram user data exports.

The user imports their Instagram export locally.

Requirements:

- Support verified export formats.
- Validate structure.
- Normalize identifiers.
- Handle duplicates.
- Handle missing records.
- Maintain import history.
- Track timestamps.
- Store immutable relationship snapshots.
- Explain when data may be outdated.

Do not misrepresent imported data as live Instagram data.

## 11.5 Follower Movement Tracking

The dashboard surfaces how the account's relationships changed since the previous
snapshot, with no user action to pick snapshots. This delivers §2's "identify followers
gained or lost between snapshots" and turns that insight into a one-click cleanup
(§11.5.4).

The movement view is **derived, never stored**: it is computed on demand from the account's
two most recent snapshots (ADR 0016). After any collect or import the "two most recent"
pair shifts, so the view reflects the newest diff automatically.

### 11.5.1 The movement diff (automatic, per-kind)

The diff compares the account's **two most recent** snapshots, ordered by `captured_at`
(ties broken by insertion order). For each relationship direction it reports:

```typescript
followersGained = newer.followers - older.followers;   // new followers
followersLost   = older.followers - newer.followers;   // who unfollowed you
followingGained = newer.following - older.following;   // accounts you newly follow
followingLost   = older.following - newer.following;   // accounts you unfollowed
```

The diff is computed **per kind** (follower and following separately), not over the merged
followers ∪ following set the snapshot-compare screen uses (`CompareSnapshotsUseCase`).
A person who unfollowed the account but whom the account still follows must read as a
**lost follower**, not "unchanged" — the merged set hides exactly the movement this feature
exists to surface. Identity is by profile id where a platform id exists, so a username
rename is not movement.

**Amendment (2026-11-28): cross-source identity.** The rule above keys identity on the
profile id *as stored in each snapshot*, and a person's id depends on the source that
ingested them: an official export carries a stable `ig:<platformKey>` id, while a browser
collect (which exposes no platform key) carries a `un:<username>` fallback id. The
documented "fast refresh" workflow is an import followed by a collect, so the "two most
recent" pair is routinely mixed-source, and keying on the raw id would read every person
present in both snapshots as **both gained and lost** (the `un:` copy "gained", the `ig:`
copy "lost"). The diff therefore reconciles identity at read time: each `un:<username>`
entry resolves to the stable `ig:<pk>` id of the same username among the pair's combined
entries *before* the set operations run — a pure in-memory step that changes no stored
data (ADR 0016 amendment 2026-11-28). A `un:` id with no stable counterpart (no platform
key ever seen) keeps its `un:` id, and a rename that coincides with a source switch degrades
to the accepted rename-duplication fallback. The same reconciliation applies to the manual
snapshot-compare screen (§11), which shares the `profileId`-keyed diff.

`close_friend` entries are excluded from the movement diff, as from the relationship analysis
(§11.2): they are a third, orthogonal list.

When the account has fewer than two snapshots, the movement view is empty (§11.5.2).

### 11.5.2 Dashboard movement card

The Dashboard screen (§18.2, screen 3) shows a movement card beside the existing
relationship-count tiles:

- A headline: the net follower and following change since the previous snapshot, e.g.
  "Since last check (2d ago): −12 followers, +5 new".
- **Staleness-labeled**, like the existing freshness warning: "last check" is the newer
  snapshot's `captured_at`, and the card is marked stale past the dashboard's staleness
  threshold (the same bound the freshness warning uses). A stale card tells the user to
  re-collect or re-import.
- The two snapshots it diffs, named (source + captured date), so the window is visible.
- Breakdowns: new / lost followers, and (secondary) new follows / unfollows.
- A link to the full movement list (the per-kind gained/lost, paged) and the worklist bridge
  actions (§11.5.4).

With one snapshot the card shows a "no previous snapshot yet" state. All card text is
localized in English and Spanish (§18.3).

### 11.5.3 Follower count trend

The Dashboard shows a time-series chart of the account's follower count (and, secondarily,
following count) across its snapshots, plotted by `captured_at` — the growth-over-time view.

- Data source: the account's `relationship_snapshots` rows (`follower_count`,
  `following_count`, `captured_at`), oldest to newest. No new table.
- Each point carries its source (export / browser / manual) and captured date; the point's
  counts and snapshot are shown on hover/tap.
- One snapshot yields one point; none yields an empty chart.
- The chart is a lightweight inline SVG (no charting dependency; ADR 0001) and renders in
  light and dark mode.

### 11.5.4 The worklist bridge (movement → supervised cleanup)

The movement card offers one-click preparation of the cleanup operations the insight implies,
closing the loop the app is built for: **read-only Collect → insight → supervised cleanup**
(§12, ADR 0013).

Each bridge **prepares** (never executes) an operation from a movement set, filtered to the
actionable subset so it passes the operation-preparation guard (§12.4,
`PrepareOperationUseCase`):

- **Lost followers → `UNFOLLOW_ACCOUNT`.** The people who unfollowed the account,
  restricted to those the account *still follows* (the one-way follows the movement created).
  "Unfollow the {N} who stopped following you."
- **Gained followers → `REMOVE_FOLLOWER`.** The new followers, restricted to those the
  account does *not* follow back (the new one-way followers). "Remove the {N} new followers
  who don't follow you back."

A lost follower is, by definition, no longer a follower and cannot be *removed*; the
removable new followers are the *gained* ones who don't reciprocate. The mapping is by
movement direction, not a literal "remove the people who left".

The bridge is **preparation only**: it creates a draft/ready operation the user reviews and
confirms, exactly like the manual selection flow (§12). Execution is the existing supervised
visible run (ADR 0013) — consented, stoppable, human-paced, read back, challenge-stopped,
never auto-retried. The bridge adds no new execution path and no new security surface; it
reuses the operation manager as-is (§15).

A bridge whose movement set is empty is hidden (or disabled with a reason).

Amendment (2026-12-01): the feature was renamed from **churn** to **movement** (ADR 0016
amendment). "Churn" is SaaS attrition jargon whose core meaning is *loss*, while this view
reports gains **and** losses in both relationship directions; "movement" is the plain,
bidirectional name. The decision is unchanged; all references in this section now use
"movement".

---

# 12. Individual and Batch Unfollow

This is a core product feature.

## 12.1 Individual Unfollow

The user can select one account from their Following list.

The application prepares an `UNFOLLOW_ACCOUNT` operation.

Provide:

- Target account information.
- Relationship state from the latest available snapshot.
- Confirmation.
- Operation tracking.
- Clear completion and verification status.

## 12.2 Batch Unfollow

The user can select multiple accounts using checkboxes.

Primary workflow:

1. Open "Not Following Back".
2. Review accounts.
3. Select individual accounts.
4. Optionally select all accounts matching the current filter.
5. Click "Prepare Unfollow".
6. Review the full selected-account list.
7. Confirm creation of the batch.
8. Save the operation and individual targets in SQLite.
9. Guide the user through applying unfollow actions in Instagram.
10. Track completion and errors.

If an officially authorized execution adapter exists, it may perform only the operations permitted by its authorization.

Do not implement unauthorized automated bulk unfollowing through hidden Playwright interactions or private Instagram endpoints.

## 12.3 Batch Selection Rules

Support:

- Select one.
- Select multiple.
- Select all visible.
- Select all matching filter.
- Deselect all.
- Exclude specific accounts.
- Preview selection.
- Save selection as a reusable list.

Selections must persist when navigating between lists.

Display the exact selection count.

Avoid accidentally selecting accounts from another logged-in Instagram account.

## 12.4 Remove Followers

Implement a separate action:

`REMOVE_FOLLOWER`

This is different from `UNFOLLOW_ACCOUNT`.

The application must not confuse the two.

Support individual removal preparation and batch selection.

Use the same operation-management infrastructure.

## 12.5 Operation Verification

Never assume that opening a profile or clicking an interface element proves that an external action succeeded.

Distinguish:

- Prepared.
- Awaiting user action.
- User-confirmed.
- Externally verified.
- Failed.
- Unsupported.

Use actual external verification only when an authorized and technically reliable mechanism exists.

Amendment (2026-11-20): for supervised browser actions that navigate *to* a profile by an
indirect route (the global search box — ADR 0013's search-based navigation), the page the window
lands on is identity-verified before any account-changing gesture: the landed URL's handle must
read back as the item's intended username, and a mismatch fails the item rather than clicking the
follow toggle. This extends "never assume that opening a profile … proves that an external action
succeeded" to the navigation step itself — the profile the action is about must be read back, not
inferred from the click that was intended to reach it.

## 12.6 Block (supervised)

The user can select accounts to block from their collected followers/following lists, or by
entering usernames as free text.

The application prepares a `BLOCK_ACCOUNT` operation. Blocking severs the follow both ways and
hides all content both ways — the most destructive action in the product — so the confirmation
must disclose that blast radius before the run starts (security review §12).

Provide:

- Target account information: snapshot-selected profiles or free-text usernames.
- Supervised visible-window execution, per item (ADR 0023): the profile's ⋯ menu is read for
  the block-state oracle before any click ("Block" → proceed, "Unblock" → already done), a
  confirm dialog appearing after the click is accepted by fingerprint match only (none was
  observed live 2026-12-07 — the menu click commits directly; the machinery is a safety net),
  and the menu is read back after the click.
- Free-text usernames resolved to local profiles at prepare time (created when missing);
  invalid usernames are rejected at prepare, never at execution.
- Operation tracking with the §12.5 verification tiers.

Never block outside a supervised visible run.

## 12.7 Unblock (supervised)

The user can select accounts to unblock from the stored blocked list.

The application prepares an `UNBLOCK_ACCOUNT` operation. Execution runs against the LIVE
blocked-accounts page — the stored list is a sync cache for the picker, never the execution
source: the row is located by exact username, its Unblock control gets a trusted click, a
confirm dialog appearing after the click is accepted by fingerprint match only (none was
observed live 2026-12-07 — the row click commits directly), and row absence is polled as the
read-back.

- The blocked list is collected as the third channel of the full collect and stored as
  snapshot entries of kind `blocked`; it is never folded into a follower/following view or into
  follower movement.
- A row absent from the live page is resolved by the profile ⋯ menu oracle, honestly: "Block"
  present → already done; "Unblock" present → not found.
- A failed blocked-tab read is reported through the run's note, never silently empty.

Never unblock outside a supervised visible run.

---

# 13. Story Privacy Management

## 13.1 Functional Requirements

Allow the user to prepare story privacy selections in both directions.

**Exclusions** (hide my stories from):

- One profile.
- Multiple selected profiles.
- All followers in an imported snapshot.
- A saved privacy group.
- Accounts matching specific relationship filters.

Example:

"Hide my stories from everyone who currently follows me."

**Inclusions** (make sure my stories are visible to):

- One profile.
- Multiple selected profiles.
- A saved privacy group.
- Accounts matching specific relationship filters.

The platform's only per-person story control is a global hidden list, so an inclusion selection
means "everyone else is hidden." The preview and consent screens must state that consequence
plainly, and must note that non-followers cannot be included this way.

The system should build a local selection of the corresponding identities in each direction.

## 13.2 Privacy Selection Preview

Display:

- Total selected accounts.
- Data source.
- Snapshot timestamp.
- Duplicate identities.
- Missing or invalid identities.
- Previously selected exclusions.
- Accounts newly added.
- Accounts removed from the desired selection.

## 13.3 Instagram Integration

Investigate Instagram Web's story exclusion interface, including:

- Whether it exposes all eligible accounts.
- Lazy loading.
- Search.
- Selection state.
- Save behavior.
- Confirmation behavior.
- Availability of current exclusion information.

An existing interface is not proof that programmatic operation is authorized.

Do not implement unauthorized automated account mutations.

Where an authorized mutation mechanism is unavailable, implement local privacy selection management and user-guided completion.

**Amendment (story privacy, both directions).** The "Hide story from" settings page was
live-verified as a stable, followers-only, global hidden list whose rows commit on click (feasibility
matrix; ADR 0014). Both story directions are therefore applied through the supervised visible browser
session — the user's own logged-in session, a visible window, explicit per-run consent, stoppable at
any time, hard-stopped on any challenge, with every change read back before success is claimed. That
is consented automation of the user's own account, not an official integration: the prohibitions above
continue to govern everything else the supervised session does, in particular post-audience changes,
which remain user-guided because no per-person control exists for existing posts.

**Amendment (2026-12-06).** The post-audience feature was removed entirely (ADR 0022):
no per-person control exists for existing posts/Reels, so the prepare-and-guide flow was
deleted rather than kept as a permanently non-executable type. The prohibition above is
unchanged — the supervised session never changes post audiences — there is simply no
post-audience feature left to guide.

## 13.4 Tracking

Store:

- The desired selection, per direction (exclusion list or inclusion list).
- Previously recorded selection.
- User-confirmed completion.
- Verification status.
- Operation history.

Never claim that an account has been excluded or included unless the application has a trustworthy
basis for that status. Inclusion is, platform-side, the complement of the hidden list, so the
trustworthy basis for an included account is a read-back of its row; the state of the accounts that
were hidden to make it possible is verified the same way.

## 13.5 Close Friends Lists

Amendment (2026-11-21): this section is new — it specifies the Close Friends Lists feature
(vision §2, ADR 0015, feasibility matrix row m).
Amendment (2026-11-22): the §13.5.1 census gate has passed — the page's layout is now
live-verified (feasibility §5.6; ADR 0015 amendment), and the execution mode stands as
specified.

Close Friends is an audience *level*, not a story-privacy control: content (stories, posts, Reels)
shared to it is visible to Close Friends members only. It is, however, the product's third
per-person privacy *list* — after the story hidden list and its inclusion complement (§13.1,
ADR 0014) — and it lives in the same privacy-lists infrastructure, so it is specified here.

### 13.5.1 Platform semantics (what applying a list does and does not do)

- Instagram keeps **one global Close Friends list per account** — a whitelist, not a blacklist.
  The list is managed in the standard web settings page
  `https://www.instagram.com/accounts/close_friends/`.
- **The list defines an audience level.** Membership changes who can see content the user
  *chooses to share to Close Friends*. It does not change who sees anything shared to
  "Followers", and the application **never switches any piece of content's audience**: per-content
  audience selection remains the user's manual act in Instagram, as with post audience (§14).
- The Close Friends list is **orthogonal to the story hidden list** (feasibility §5.1): applying a
  Close Friends list never touches story privacy, and story exclusion/inclusion runs never touch
  Close Friends.
- **Platform cap:** the Close Friends list holds at most **5,000** people
  [NEEDS-VERIFICATION — feasibility §5.6]. The application enforces 5,000 as the local membership
  cap for this list kind and surfaces the platform limit in every place a membership is made.
- **The web page layout is live-verified** (read-only census 2026-11-22; feasibility §5.6, the
  `playwright-agent.mjs` header, ADR 0015's amendment): a **checklist of the people the account
  follows** — one row per person with a "Toggle checkbox" circle (checked = IS a Close Friend,
  unchecked = is not). Verified against the account's own **live followers modal** the same
  day: of the 200 rendered rows, 158 are actual followers and 42 are one-way follows; 54 real
  followers are absent from the page (the mobile app's follower-based picker is a different
  surface; the web page follows the older "people you follow" model). The page renders **at
  most 200 rows — a hard cap** (the census account follows 237; scrolling the panel's
  container to the bottom loads no more), so targets beyond the rendered 200 are reached
  through the panel's search box (a **global** people search, not an in-list filter — an exact-
  match-only click rule applies). NO Done/Save bar or cap counter renders. The execution-mode
  gate of the original (2026-11-21) wording of this section therefore passes: the apply is the
  supervised whole-list reconciliation of §13.5.4 — the prepare-and-guide degradation was a
  fallback for a census that found the page undrivable, and it did not. The one census item a
  read-only probe cannot settle — whether a row click commits immediately — is settled by the
  run itself: every click is read back, and a change that does not stick is reported `failed`
  (§12.5), never assumed.

### 13.5.2 Lists (local model)

- A new privacy-list kind, `close_friends`, alongside `story_exclusion`, `story_inclusion`, and
  `post_audience`. _(Amended 2026-12-06: `post_audience` was removed — ADR 0022, database
  migration v4 deletes legacy rows and narrows the CHECK; the kinds are now `story_exclusion`,
  `story_inclusion`, `close_friends`.)_
- **Multiple lists per account.** The platform has one Close Friends list; the local lists are
  saved *definitions*. **Applying a list replaces the platform's Close Friends list with exactly
  that list's members** — so applying "Work" after "Family" removes Family's members from the
  platform list. The UI says this plainly wherever an apply is offered.
- **Membership pool: the people the account follows (user decision, 2026-11-22).** The
  original wording pinned the picker to the Followers view, written on the assumption that the
  platform holds Close Friends over followers; the live census refuted that for the web page
  (feasibility §5.6). The picker's pool is therefore the account's current **following** set
  (its latest snapshot's following list), pinned to the Following view, and the editor renders
  a visible **"doesn't follow you back"** badge on pool members who do not follow back, so
  one-way follows (public accounts, press) are selectable with the consequence in sight —
  Close Friends content shared to the list is visible to them. People who follow the account
  but are not followed back (one-way followers) are NOT in the pool: the web page cannot
  render or commit them, so they are excluded rather than shown as guaranteed-fail picks.
  (The user chose the full following pool over the mutuals-only intersection, which would
  have been the more conservative reading of "my close circle".)
- **Cap:** a `close_friends` list holds at most **5,000** members (the platform cap);
  create/replace-members requests beyond it are rejected with a clear message — never silently
  truncated.
- Deleting a local Close Friends list never touches the platform list.

### 13.5.3 Editing (create and edit)

Close Friends lists are managed on the existing Privacy screen (kind badge, table, create modal,
detail editor) — no new screen; the kind's picker and apply differ as follows.

- **Picker pool: the people the account follows, pinned (locked view).** Amendment
  (2026-11-23): the original wording pinned the pool to the Followers view — the pre-census
  assumption the §13.5.2 amendment records as refuted by the live census (2026-11-22;
  feasibility §5.6). The pool is the latest snapshot's **following** set (searchable, paginated,
  as today), and the pool switch is hidden for this kind, because the web page's committable pool
  is exactly the following set; the picker badges the one-way follows ("doesn't follow you back")
  so their consequence is in sight before a pick. If the account has no snapshot, the pool is
  empty and the screen points at Import/Collect first.
- **Select all.** An action button in the picker (in *both* create and edit) resolves the pool —
  for a Close Friends list, the entire **following** set (the view is locked, above), honoring the
  active search filter — from the latest snapshot, server-side without paging, and adds all of them
  to the working selection, subject to the 5,000 cap — a pool that exceeds the cap is refused with
  a message naming both numbers, so the user picks a subset; there is no silent truncation. The
  button shows the count it will select.
- **Remove all.** An action button that clears the working selection (the picker's existing
  "deselect all" duty, labeled for this purpose in the Close Friends context).
- **Bulk seed sources** (in addition to the picker): the **"all people you follow"** source (≡
  Select all — the followers pool is not a valid seed for this kind, whose members must be people
  the account follows, §13.5.2) and "another list"; plus the **"current Close Friends (from the
  latest export)"** source (§13.5.5) so a list can start from what the platform currently holds.
- **Save changes** persists the working set (the existing unsaved-changes flow).
- All new UI strings are localized (English and Spanish, spec §18.3).

### 13.5.4 Apply (supervised whole-list reconciliation)

Applying a Close Friends list is a **supervised browser run** (ADR 0013's model; ADR 0015) on the
`accounts/close_friends/` page, shaped as the story-inclusion reconciliation (ADR 0014): a
whole-list pass whose work is the rendered list, not a per-item loop.

- **The operation** is a new type `APPLY_CLOSE_FRIENDS_SELECTION` (spec §15 amendment): its items
  are the list's members (the linked list is recorded in the payload, as for the story kinds),
  prepared, confirmed, and executed through the existing operation lifecycle.
- **The target state is a pure function of membership.** Every person the page shows has exactly
  one correct state: *in the list → keep (never touched)*; *not in the list → remove from Close
  Friends*. Every list member must end up a Close Friend: members absent from the rendered list
  are added through the page's add flow (the census defines the exact affordance), each addition
  read back.
- **Idempotent, therefore resumable.** A row already at its target is never re-touched; a run
  stopped by a bound, a challenge, a cancel, or a lost session resumes with the **complete**
  member list and re-reconciles (a slice would re-remove a member — the ADR 0014 correctness rule,
  carried over).
- **No assumed success.** Every removal and every addition is read back before it is claimed
  (spec §12.5); a change that does not stick is reported `failed` with a "verify in the open
  window" message; a member the page can never resolve (they may no longer be a follower) is
  `not_found`, never a silent success.
- **Pace and bounds.** 1–3 s randomized per change (the same range as the other supervised
  actions; the randomization, not the range, is the safety property — spec §16.3). Bounded per run
  at **500 state changes** and **5,000 members** (the platform cap), with pass-time and scan
  guards; a bound-stopped run reports `done` with a resume hint, as the inclusion pass does.
- **The stop rules are unchanged:** a challenge hard-stops (the user resolves it in the window and
  resumes; nothing is retried), a login redirect stops, a closed window errors, and "Stop run"
  cancels after the current change. One visible run per account; explicit per-run consent through
  the existing execute step.
- **Empty lists may be applied.** An empty Close Friends list means "remove everyone from Close
  Friends"; applying it runs the reconciliation against the complete (empty) membership — the
  run's consent states that afterwards *no one* is a Close Friend, and any content shared to the
  Close Friends audience has no audience. (Deliberate: unlike story inclusion, where an empty
  apply is refused because it would leave no story viewers, an empty Close Friends list is a
  legitimate user state. Mechanically, the run's zero-member whitelist is the whole-list case the
  reconciliation already expresses; the agent's zero-item start guard must accept it for this
  action.)
- **Consent wording** (generated from the capability descriptor — one source): what the run does;
  that it sets the Close Friends list to exactly the N members of "name"; that the people
  currently Close Friends who are not in the list (M, from the preview when available) will be
  removed; that this changes who can see any content already shared to the Close Friends audience
  (existing CF-marked posts/Reels/stories become visible to the list members only); that nothing
  shared to "Followers" changes; that the user starts it and can stop it at any time; that it is
  human-paced and runs in resumable passes; and that it is their own visible session, not an
  official integration.
- **Fallback:** without a browser session the capability is `user_guided` (ADR 0013): the app
  shows the list, the target page, and a step-by-step manual guide; no action is taken.

### 13.5.5 The current Close Friends list from the official export

- The official **HTML** data export has historically contained a Close Friends people page in the
  connections area (`close_friends.html`; the import parser's test fixtures already model it and
  deliberately ignore it). Its presence and shape in the current export layout are
  [NEEDS-VERIFICATION] — a fresh real export must confirm them before the parser consumes the file
  (feasibility §8).
  **Amendment (2026-11-23): the parser now consumes the file.** The import parser locates
  `close_friends.json` / `close_friends.html` (including `close_friends_N.html`) by basename
  anywhere in the archive and extracts them as `close_friend` entries. Absence is a no-op: a
  snapshot without the file simply has no Close Friends section, and the seed source and the
  apply preview diff degrade gracefully to that state (the run reconciles against the *live*
  page, not the export, and the diff's absence never blocks an apply, as below). A fresh real
  export must still confirm the 2026 presence and shape (feasibility §8, item 14).
- The parser then extracts Close Friends into the snapshot's relationship entries as a new entry
  kind `close_friend` (alongside `follower`/`following`), sharing the snapshot's identity,
  staleness, and per-account isolation. It is relationship data of the same class the product
  already collects; messages and media remain ignored.
- **Uses:** (a) seed a new or edited list from the platform's current state (§13.5.3); (b) an
  **apply preview diff** — "currently Close Friends per the last export: in the list and kept (a),
  added (b), removed (c)", with the removals shown by name — which the apply consent quotes;
  (c) nothing else. The export is a **point-in-time snapshot**: the diff is labeled with its
  capture time, and the *live* page — not the export — is the source of truth the run reconciles
  against. The diff is informational; its absence never blocks an apply (the run discovers the
  current state live, and the consent then says so).

### 13.5.6 Tracking and history

- Applies are ordinary operations in the Operation History screen (per-item results and the
  two-tier verification status, as elsewhere).
- `close_friends` lists appear with the other kinds on the Privacy screen and in account-deletion
  cascades, backups, and exports.
- **The application does not track drift.** After an apply, later manual changes to the Close
  Friends list on Instagram (or members who stop following) are not observed; a re-apply
  re-reconciles idempotently and reports what it actually changed.

### 13.5.7 What this feature does not do

- It does not switch any existing or future content's audience to Close Friends — audience
  selection per story/post/Reel remains the user's manual act in Instagram (§14).
- It does not touch the story hidden list or the story audience (§13.1/§13.3).
- It does not add non-followers to Close Friends (§13.5.2).
- It does not claim the Close Friends list is "kept in sync" — applying is a one-time
  reconciliation, stated as such.

---

# 14. Post Privacy Management

Investigate the distinction between:

- Public posts.
- Private-account visibility.
- Close Friends posts.
- Reels.
- Existing content.
- New content.
- Blocking.
- Account restrictions.

Do not assume that story exclusions automatically apply to posts.

Provide the same selection-management UX where applicable.

If Instagram does not support excluding arbitrary individual followers from existing posts, clearly disclose that limitation.

Do not invent a universal post-exclusion feature.

Resolution (2026-12-06, ADR 0022): Instagram does not support excluding arbitrary
individual followers from existing posts/Reels (feasibility §5.4, [STABLE]) — the
only per-post control is the audience-level switch. The limitation is disclosed here
and in the feasibility matrix, and the post-audience feature (`PREPARE_POST_AUDIENCE`,
the `post_audience` list kind) was removed rather than kept as a permanently
non-executable, user-guided stub.

---

# 15. Generic Operation Manager

Implement a shared operation-management system.

Supported operation types:

```typescript
type OperationType =
  | "UNFOLLOW_ACCOUNT"
  | "REMOVE_FOLLOWER"
  | "HIDE_STORY_FROM_ACCOUNT"
  | "HIDE_STORY_FROM_SELECTION"
  | "SHOW_STORY_TO_ACCOUNT"
  | "SHOW_STORY_TO_SELECTION"
  | "PREPARE_POST_AUDIENCE";
```

Amendment (2026-11-21): the Close Friends feature (spec §13.5, ADR 0015) adds
`APPLY_CLOSE_FRIENDS_SELECTION` to the union — a list-shaped reconciliation whose items are the
applied list's members (the ADR 0014 shape: the items are whitelist data, the work is the rendered
platform list). Single-person Close Friends actions are not part of the first version.

Amendment (2026-12-06): `PREPARE_POST_AUDIENCE` is **removed** from the union (ADR 0022) —
Instagram has no per-person audience control for existing posts/Reels (feasibility §5.4), so
the prepare-and-guide feature was deleted rather than kept as an always-unsupported type. The
union now ends at `APPLY_CLOSE_FRIENDS_SELECTION`; all seven remaining types are supervised,
and the execute path no longer produces 501.

Suggested operation states:

```typescript
type OperationStatus =
  | "draft"
  | "ready"
  | "awaiting_confirmation"
  | "awaiting_user_action"
  | "running"
  | "paused"
  | "completed"
  | "partially_completed"
  | "failed"
  | "cancelled"
  | "unsupported";
```

Keep verification status separate from execution status.

## 15.1 Requirements

Support:

- Operation previews.
- User confirmation.
- Dry runs.
- Persistent operation batches.
- Individual operation items.
- Cancellation.
- Failure reporting.
- Progress tracking.
- Recovery after application restarts.
- Duplicate prevention.
- History.

Do not assume external Instagram operations are idempotent.

## 15.2 Persistence

SQLite must be the source of truth for durable operation state.

UI state must not be the sole record of operation completion.

Use transactions for atomic local state changes.

## 15.3 Execution Capabilities

Model external execution using capability-based interfaces.

Example:

```typescript
interface RelationshipManagementPort {
  getCapabilities():
    Promise<RelationshipCapabilities>;

  inspectRelationship(
    accountId: string,
  ): Promise<RelationshipState>;

  unfollow(
    accountId: string,
  ): Promise<OperationResult>;

  removeFollower(
    accountId: string,
  ): Promise<OperationResult>;
}
```

The interface defines the application contract.

It does not imply that Instagram provides a permitted implementation of every method.

Unsupported operations must return explicit typed results rather than silently succeeding.

Amendment (2026-12-07, ADR 0023): the operation-type union gains `BLOCK_ACCOUNT` and
`UNBLOCK_ACCOUNT`; both are per-item (never reconciliation) and supervised, and the capability
descriptor union gains `blockAccount` / `unblockAccount`. Free-text block targets enter through
`PrepareOperationCommand.usernames` and are honored **only** for `BLOCK_ACCOUNT` — preparing
another type with usernames is a conflict, not a silent ignore.

---

# 16. Browser Integration with Playwright

Playwright is an infrastructure adapter, never a domain dependency.

## 16.1 Responsibilities

The browser adapter may handle:

- Launching a visible browser.
- Navigating to supported pages.
- Managing browser lifetime.
- Inspecting authorized user-visible information.
- Detecting unavailable or unexpected pages.
- Assisting user navigation.
- Supporting local browser fixture testing.

Amendment (2026-12-07, ADR 0023): the read scope explicitly includes the blocked-accounts
settings page — the user's own blocked rows (username + presence of the Unblock control) — and
the presence of profile ⋯ menu items ("Block" / "Unblock") as block-state read-back. Both are
the user's own visible data in the user's own session; nothing else about other accounts' pages
is read. The block/unblock confirm dialogs' fingerprints were settled by the first supervised
live run (same day): **no confirm dialog was observed in either direction** — the ⋯ menu's
"Block" and the row's "Unblock" each commit directly on click; a dialog that ever appears is
accepted only by fingerprint match, and the matched button's text is recorded in the item
result (feasibility §5.7).

## 16.2 Selector Architecture

Do not scatter selectors across use cases or React components.

Isolate browser-specific behavior.

Suggested structure:

```text
infrastructure/browser/
├── browser-manager.ts
├── session-manager.ts
├── page-adapters/
│   ├── account-page.ts
│   ├── follower-page.ts
│   └── privacy-page.ts
├── errors/
└── fixtures/
```

Prefer accessible role-based selectors where possible.

Do not rely on arbitrary timeouts as the primary synchronization mechanism.

## 16.3 Account Safety

The application must prioritize legitimate account usage.

Requirements:

- Never attempt to disguise automation as an official Instagram device.
- Never spoof device fingerprints.
- Never use stealth plugins to bypass platform detection.
- Never use proxy rotation to avoid restrictions.
- Never bypass CAPTCHAs.
- Never bypass login challenges.
- Never bypass platform rate limits.
- Never use private Instagram APIs without authorization.
- Never automatically retry restricted account-changing requests.
- Never run unattended account-changing automation without an approved integration.
- Never guarantee an Instagram account cannot be suspended.

Use explicit user consent and visible interactions wherever applicable.

These precautions reduce unnecessary application risk but do not guarantee immunity from platform enforcement.

Do not invent supposedly safe hourly or daily operation thresholds.

If Instagram presents a restriction, challenge, or suspicious-login warning, stop the relevant workflow and require user review.

Amendment (2026-11-21): per the user's direction, the supervised per-item actions (unfollow,
remove-follower, hide-story) pace at 1–3 s randomized per item — the same range as the
story-inclusion pass — instead of the original 3–8 s. The randomization within the range is the
safety property and is unchanged: pacing stays a variable human rhythm, never a fixed interval,
and no other requirement in this section moves.

---

# 17. SQLite Database Design

Use `bun:sqlite` directly.

Avoid introducing a heavy ORM.

Initialize with:

```typescript
import { Database } from "bun:sqlite";

const db = new Database(databasePath, {
  create: true,
  strict: true,
});

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
`);
```

## 17.1 Initial Tables

Design normalized tables for:

### `accounts`

Locally managed Instagram accounts.

### `instagram_profiles`

Known profile identities and metadata.

### `relationship_snapshots`

Immutable imported relationship snapshots.

### `relationship_entries`

Follower/following relationships associated with snapshots.

### `privacy_lists`

Saved privacy selection groups.

Amendment (2026-11-21): the Close Friends feature (spec §13.5) extends three enums, each by a
table-rebuild migration (a `CHECK` constraint cannot be altered in place — the pattern of
migration 2): `privacy_lists.kind` gains `close_friends`; `operations.type` gains
`APPLY_CLOSE_FRIENDS_SELECTION`; `relationship_entries.kind` gains `close_friend` (the export's
Close Friends people page, spec §13.5.5).

### `privacy_list_members`

Members of each privacy group.

### `operations`

Batch operations and metadata.

### `operation_items`

Individual targets and operation states.

### `import_history`

Imported file metadata and results.

### `application_settings`

Local preferences.

## 17.2 Database Requirements

- Schema migrations.
- Foreign keys.
- Indexed queries.
- Parameterized statements.
- Transactions.
- Constraints.
- Account isolation.
- Recovery.
- Backup and export capabilities.
- Controlled data deletion.

Store timestamps consistently.

Do not store Instagram passwords or raw authentication tokens in ordinary SQLite tables.

Use separate credential and browser-profile storage abstractions.

---

# 18. React Dashboard and React Compiler

Use React 19 with Vite.

Enable React Compiler through its documented Vite integration.

Verify that optimization actually runs.

## 18.1 React Engineering Rules

Prefer straightforward React code.

Do not add unnecessary:

- `useMemo`.
- `useCallback`.
- `React.memo`.

Use manual memoization where required for semantics or when supported by profiling.

React Compiler does not replace:

- Efficient algorithms.
- Proper state design.
- Virtualized lists.
- Database query optimization.
- Correct asynchronous behavior.

## 18.2 Required Screens

1. Welcome and onboarding.
2. Accounts.
3. Dashboard.
4. Followers.
5. Following.
6. Not Following Back.
7. Fans.
8. Mutual Followers.
9. Unfollow Selection.
10. Batch Unfollow Review.
11. Remove Followers.
12. Story Privacy.
13. Post Privacy.
14. Privacy Groups.
15. Operation History.
16. Import Instagram Data.
17. Browser Session.
18. Settings.
19. Security and Privacy.
20. Help and Troubleshooting.

Amendment (2026-11-24): this list gains the **Churn** screen — the full churn list of
§11.5.2 (per-kind gained/lost with pagination, the dashboard card's "view all" target). The
20-screen list above was not updated when §11.5 was added; the churn screen is the 21st
required screen.

Amendment (2026-12-01): the **Churn** screen was renamed to **Movement** (§11.5 amendment;
ADR 0016 amendment).

## 18.3 Visual Design

Create a professional desktop-oriented interface.

Requirements:

- Responsive layout.
- Sidebar navigation.
- Light and dark mode.
- Accessible controls.
- Keyboard shortcuts where valuable.
- Searchable tables.
- Checkboxes.
- Multi-selection.
- Confirmation dialogs.
- Operation progress.
- Clear error feedback.
- English and Spanish localization.

Use a consistent design system.

Avoid copying Instagram branding in ways that imply official affiliation.

---

# 19. Local API Security

The application runs locally, but its HTTP server must still be secured.

Requirements:

1. Bind to `127.0.0.1` by default.
2. Validate Host headers.
3. Validate browser Origin headers.
4. Restrict CORS.
5. Protect state-changing routes against CSRF.
6. Use a securely generated local application session or equivalent authorization mechanism.
7. Protect WebSocket connections.
8. Never expose Playwright debugging endpoints to the public network.
9. Avoid leaking credentials into logs.
10. Validate file inputs.
11. Prevent path traversal.
12. Ensure safe application shutdown.

Do not assume localhost automatically means trusted.

Evaluate malicious local websites, cross-origin requests, and other local processes as part of the threat model.

## 19.1 Local Session Protection

Design a secure local authentication/authorization mechanism appropriate for a browser-accessible desktop tool.

Do not rely solely on CORS for API protection.

Protect both HTTP and WebSocket mutation interfaces.

---

# 20. Real-Time Progress

Use Elysia's native WebSocket support where bidirectional communication is useful.

SSE is acceptable for simple one-way progress streams.

Avoid introducing external messaging services.

No Redis, Kafka, RabbitMQ, or cloud queue is necessary.

Requirements:

- Progress updates.
- Operation status.
- Error notifications.
- Reconnection.
- Recovery after page refresh.
- No accidental duplicate operation execution.

SQLite remains the source of truth.

---

# 21. Error Handling

Implement typed domain and application errors.

Examples:

```typescript
type ApplicationErrorCode =
  | "ACCOUNT_NOT_FOUND"
  | "INVALID_INSTAGRAM_EXPORT"
  | "RELATIONSHIP_SNAPSHOT_NOT_FOUND"
  | "UNSUPPORTED_INSTAGRAM_CAPABILITY"
  | "BROWSER_SESSION_UNAVAILABLE"
  | "PRIVACY_SELECTION_INCOMPLETE"
  | "OPERATION_INTERRUPTED"
  | "OPERATION_CONFLICT"
  | "DATABASE_ERROR"
  | "EXTERNAL_VERIFICATION_UNAVAILABLE";
```

Amendment (2026-12-06): `UNSUPPORTED_INSTAGRAM_CAPABILITY` was removed (ADR 0022) — its
only producer was the post-audience execute path, and that feature no longer exists. No
route returns 501 anymore; the `unsupported` operation/item *statuses* remain (they mark
work the browser cannot currently perform, e.g. with the browser unavailable).

Error responses must be consistent and safe.

Do not expose credentials, raw browser storage, or sensitive stack traces to the frontend.

Map application errors through the HTTP adapter.

Use Elysia's error-handling conventions.

Never silently swallow failures.

---

# 22. Performance Requirements

The application must handle large datasets efficiently.

Targets:

- Tens of thousands of accounts.
- Large imported JSON files.
- Large filtered result sets.
- Thousands of locally selected operation targets.

Requirements:

- Efficient Set-based relationship analysis.
- Indexed SQLite queries.
- Database pagination.
- Virtualized React lists.
- Avoid unnecessary copying of large datasets.
- Avoid redundant JSON serialization.
- Use streaming or incremental import processing where practical.
- Keep expensive work off the UI rendering path.
- Use appropriate cancellation mechanisms.

Benchmark relevant operations.

Do not invent performance claims.

Measure and document representative results.

---

# 23. Testing Strategy

Use `bun:test` for backend, domain, and application tests.

## Domain Tests

Verify:

- Relationship calculations.
- Username normalization.
- Identity handling.
- Privacy selection logic.
- Domain invariants.

## Application Tests

Verify:

- Individual unfollow preparation.
- Batch-unfollow preparation.
- Follower-removal preparation.
- Privacy group management.
- Operation state transitions.
- Cancellation.
- Interruption recovery.
- Unsupported capability handling.

## SQLite Tests

Verify:

- Migrations.
- Transactions.
- Constraints.
- Query behavior.
- Snapshot isolation.
- Multi-account isolation.

## Elysia Tests

Use `app.handle()` without opening a listening server.

Verify:

- Input validation.
- Response contracts.
- Error mapping.
- Local API protection.
- Authentication requirements.
- CSRF protection.

## React Tests

Verify:

- List rendering.
- Search.
- Filters.
- Checkbox selection.
- Select-all behavior.
- Operation preview.
- Error feedback.

## Playwright Tests

Use local fixture pages to test:

- Browser startup.
- Navigation.
- Selector handling.
- Unexpected page states.
- Session errors.
- Cleanup.

Do not require a live Instagram account in CI.

Do not perform live Instagram account mutations in automated tests.

---

# 24. Architecture Decision Records

Create concise ADRs for:

1. Bun-native-first runtime.
2. Elysia framework.
3. Hexagonal Architecture.
4. React Compiler.
5. SQLite and `bun:sqlite`.
6. Eden Treaty.
7. Local-first persistence.
8. Browser integration through Playwright.
9. Credential protection.
10. Instagram platform restrictions.
11. Persistent operation management.
12. Cross-platform CLI distribution.

Each ADR must include:

- Context.
- Decision.
- Alternatives considered.
- Consequences.

Avoid overly verbose architectural documentation.

---

# 25. Implementation Phases

Implement in the following order.

## Phase 1 — Feasibility Research

Verify:

- Instagram API capabilities.
- Instagram Web functionality.
- Authorized integration possibilities.
- Bun compatibility.
- Elysia best practices.
- React Compiler integration.
- Playwright integration.
- Platform security requirements.

Produce a concise feasibility matrix.

Identify blockers before implementing affected external features.

## Phase 2 — Foundation

Initialize the Bun workspace.

Set up:

- TypeScript.
- ESLint.
- Formatting.
- Testing.
- Package structure.
- Hexagonal boundaries.
- Dependency composition.

## Phase 3 — Infrastructure

Implement:

- SQLite.
- Database migrations.
- Elysia app factory.
- Local API security.
- CLI bootstrap.
- Logging.
- Graceful shutdown.

## Phase 4 — React Dashboard

Implement:

- React 19.
- Vite.
- React Compiler.
- Eden Treaty.
- Navigation.
- Themes.
- Account views.
- Reusable lists.
- Checkboxes and selection behavior.

## Phase 5 — Relationship Analytics

Implement:

- Instagram data import.
- Relationship snapshots.
- Followers.
- Following.
- Not Following Back.
- Fans.
- Mutual Followers.
- Search and filtering.

## Phase 6 — Relationship Management

Implement:

- Individual unfollow preparation.
- Batch-unfollow preparation.
- Follower-removal preparation.
- Selection persistence.
- Confirmation.
- Operation history.

## Phase 7 — Privacy Management

Implement:

- Story exclusion selections.
- Story inclusion selections.
- All-follower selections.
- Saved privacy groups.
- ~~Post audience planning.~~ (removed 2026-12-06 — ADR 0022.)
- Privacy operation history.

## Phase 8 — Browser Integration

Implement:

- Visible browser manager.
- Browser lifecycle.
- Manual Instagram login support.
- Safe page inspection.
- Browser fixture tests.
- Authorized external integrations where genuinely available.

Document functionality that cannot be automated through an approved mechanism.

## Phase 9 — Security Review

Review:

- Local API.
- Browser session storage.
- SQLite persistence.
- Credential handling.
- File access.
- Logging.
- Cross-account isolation.
- Operation authorization.

Fix critical and high-severity issues.

## Phase 10 — Validation and Packaging

Run:

```bash
bun install
bun run typecheck
bun run lint
bun test
bun run build
```

Resolve errors.

Test the production application.

Investigate Bun executable compilation and Playwright browser distribution.

Document platform-specific requirements.

Amendment (2026-12-01): Bun executable compilation is implemented — single-file
executables for Windows, macOS (arm64 + x64) and Linux are built by
`scripts/build-executable.mjs` (`bun run build:executable`) and published to repo
releases on `v*` tag push (ADR 0019). The dashboard is embedded in the binary
(`--asset`, bytecode mode — AOT rejected: it breaks embedded assets and cannot
cross-compile); the Playwright agent + pure-JS `playwright`/`playwright-core`
ship beside the binary as a zip sidecar; Chromium remains a user-level download.
Source distribution (`bun install && bun start`) remains the development path.
Platform-specific requirements are documented in the README (Requirements,
Production build) and ADR 0012/0019.

Amendment (2026-12-01): the agent payload now ships **inside** the binary —
`scripts/build-executable.mjs` packs the Playwright agent + pure-JS
`playwright`/`playwright-core` packages (dereferenced copies) into a single
`agent-payload.tar.gz` embedded via `--asset` (ADR 0020); the zips contain the
binary only. On first use the executable extracts the tarball to a platform cache
directory (keyed on a SHA-256 stamp of the embedded bytes) and spawns the agent
from there — the child never accesses `$bunfs` (not mounted under `BUN_BE_BUN=1`). Chromium
remains a user-level download; no external Node.js or Bun is required.

## Phase 11 — Close Friends Lists

Implement (spec §13.5, ADR 0015):

1. Live census of `accounts/close_friends/` (read-only probe; findings recorded in the feasibility
   matrix and the agent file header) — **first**, because every later step depends on the page's
   actual layout and commit semantics.
2. Export parser: capture the Close Friends people page into a new `close_friend` entry kind
   (fresh-export verification per feasibility §8).
3. Domain/application: the `close_friends` list kind, the `APPLY_CLOSE_FRIENDS_SELECTION`
   operation, the followers-only membership rule, the 5,000 cap.
4. Agent: the Close Friends page pass (whole-list reconciliation) plus a hermetic local fixture
   modeled on the census.
5. API/dashboard: the kind's UI (pinned followers picker, select-all / remove-all, the
   current-Close-Friends seed source, the consent wording, the apply preview diff).
6. Doc sync: ADR 0015 status (proposed → accepted, or amended per the census), architecture data
   model, security review pass, CLAUDE.md feature status.

---

# 26. Acceptance Criteria

The application is considered complete when:

### Application

- The Bun CLI starts successfully.
- The React dashboard opens locally.
- Elysia serves the API.
- Eden Treaty provides end-to-end type inference.
- React Compiler is enabled.
- SQLite persists data.

### Followers

- Users can import Instagram relationship data.
- Users can view followers and following.
- Users can identify non-reciprocal relationships.
- Search and filtering work.
- Large lists remain responsive.

### Unfollow

- Users can select individual accounts.
- Users can select multiple accounts.
- Select-all behavior works.
- Batch-unfollow preparation works.
- Confirmation works.
- Operation history persists.

### Follower Removal

- Users can prepare individual follower removals.
- Users can prepare batch removals.
- Removal and unfollow actions remain distinct.

### Privacy

- Users can prepare story exclusions.
- Users can prepare story inclusions.
- Users can select all imported followers.
- Users can save privacy groups.
- ~~Supported post audience options are represented accurately.~~ (removed 2026-12-06 —
  ADR 0022; no post-audience feature exists.)
- Unsupported Instagram actions are explicitly identified.
- Story-inclusion consent states that every follower will be hidden and that the result applies to
  all future stories.

### Close Friends

- Users can create multiple named Close Friends lists, built from the account's current followers.
- Select-all-followers and remove-all work in both create and edit.
- Applying a list reconciles the platform's single Close Friends list to exactly the list's
  members (adds the missing, removes the rest), supervised, paced, and stoppable.
- Applying an empty list is possible and states plainly that afterwards no one is a Close Friend.
- The consent names what will be removed and what it means for content shared to the Close
  Friends audience.
- The current Close Friends list is visible from the latest export, staleness-labeled, and seeds
  lists and the apply preview.
- Non-followers cannot enter a Close Friends list.

### Security

- No Instagram passwords are collected.
- No credentials are stored in plain-text SQLite.
- Local API security controls work.
- Browser sessions are handled carefully.
- Multi-account data remains isolated.
- No stealth or security-bypass mechanisms are used.

### Engineering

- Hexagonal Architecture boundaries are respected.
- Elysia follows official best practices.
- Bun-native APIs are preferred.
- Automated tests pass.
- Documentation is sufficient to run and maintain the project.

---

# 27. Final Deliverables

Deliver:

1. Complete Bun monorepo.
2. Working CLI.
3. Elysia API.
4. React dashboard.
5. React Compiler integration.
6. SQLite database and migrations.
7. Instagram export import.
8. Follower analytics.
9. Batch-unfollow management.
10. Follower-removal management.
11. Story privacy selection management.
12. Post privacy selection management.
13. Playwright browser infrastructure.
14. Local security protections.
15. Automated tests.
16. Architecture diagrams.
17. Architecture Decision Records.
18. Feasibility report.
19. Setup documentation.
20. Production build instructions.
21. Close Friends list management (spec §13.5).

---

# 28. Final Agent Execution Rules

**Build the application; do not stop at planning.**

Follow these rules throughout implementation:

- Research official documentation before assuming framework capabilities.
- Prefer Bun-native APIs.
- Follow Elysia's official best practices.
- Use Hexagonal Architecture correctly.
- Keep domain logic framework-independent.
- Use React Compiler rather than unnecessary manual memoization.
- Use SQLite as the local database.
- Keep Instagram credentials outside application-managed datasets.
- Do not invent Instagram integrations.
- Do not implement stealth automation or detection evasion.
- Do not promise that user accounts cannot be restricted.
- Never claim an external action succeeded without adequate verification.
- Implement useful local alternatives where external capabilities are unavailable.
- Write tests alongside functional code.
- Validate each major implementation phase.
- Avoid unnecessary dependencies and overengineering.
- Use sensible defaults rather than repeatedly interrupting implementation for minor decisions.

At completion, provide:

- Implemented features.
- Verified working capabilities.
- Test results.
- Unsupported Instagram functionality.
- Known technical limitations.
- Security considerations.
- Remaining work.
- Exact commands to install, build, and run.

**Primary objective:** Deliver a production-quality, local-first InstaAnalyzer with follower analytics, batch-unfollow preparation, follower removal, story and post privacy management, operation history, and a secure browser-integration foundation using Bun, Elysia, React Compiler, SQLite, Playwright, and Hexagonal Architecture.