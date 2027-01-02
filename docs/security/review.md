# Security Review (Phases 9–10 + ADR 0014 + ADR 0015)

A pass over the security-critical code, per the spec's Phase 9 list: Local API, Browser session
storage, SQLite persistence, Credential handling, File access, Logging, Cross-account isolation,
Operation authorization, (Phase 10) Supervised browser execution, the Story inclusion pass
(ADR 0014), and the Close Friends apply pass (ADR 0015).

> **2026-12-01 note (ADR 0017):** the official-export import was removed — the upload endpoint,
> the ZIP parser, and the 512 MiB request-body allowance are gone. Sections 4 and 5 below are
> annotated as historical where they describe that path; the browser collection is the sole data
> path and reads only the two lists.

## Threat model

The application is **local-first and single-user**. The trust boundary is the machine:

- The server binds `127.0.0.1` only — never the network. The adversaries are (a) other processes on
  the machine, (b) web pages opened in any browser (they can reach loopback), and (c) the user's own
  mistakes.
- **Remote access (opt-in, off by default — spec `remote-access`) widens the attacker set.** When the
  user enables it, `tailscale serve` proxies the tailnet HTTPS endpoint to the app's existing
  loopback port, so **devices on the user's own tailnet** become a fourth adversary (d). The app's
  listener is still `127.0.0.1` — `tailscaled`, a trusted system component, does the exposure
  (design D1), and the app never binds a non-loopback interface in either mode. The tailnet is the
  user's private network (their own devices), not the public internet: no Funnel, no router
  port-forwarding. Defenses for (d): the tailnet-hostname allowlist on Host/Origin, durable
  revocable device credentials (stored hashed, §17), and the unchanged token gate.
- Anything that runs on the machine can read the data directory by its contents; the defense is
  restrictive permissions (0700 directories, 0600 files), not obscurity.
- The per-startup session token is the gate for the HTTP API. It defends against _other_ processes
  and _other_ web pages, which is exactly the boundary the spec draws ("localhost is not trusted").
  When remote access is on, a paired device credential is an _additional_ authorization (§17) — the
  token gate itself is unchanged, and the session cookie is never handed to a remote device.

There is no multi-user story: "accounts" are the one user's own Instagram accounts, all equally
trusted.

## 1. Local API (loopback hardening)

`LocalSessionGuard` (`packages/infrastructure/src/security/local-auth.ts`) + `securityPlugin`
(`apps/api/src/plugins/security.ts`), applied to every request in `onRequest`:

| Layer  | Control                                                                                                                                                            |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Host   | Must be absent or a loopback name (`127.0.0.1`, `localhost`, `::1`) — or, when remote access is on, an allowlisted tailnet hostname (§17). Defeats DNS-rebinding style Host forgery. |
| Origin | State-changing methods must be same-origin (strict: loopback host + our protocol + exactly our port), an allowlisted tailnet https origin (remote access on, §17), or absent (non-browser client). |
| Token  | Every `/api/*` request must present the 256-bit per-startup token (header, query, or `HttpOnly; SameSite=Strict; Secure` cookie), compared with `timingSafeEqual` — or, when remote access is on, a valid paired-device credential (§17). The pairing-claim route is exempt from the token gate (the device has no token yet; it is rate-limited instead). |

- The token is generated with `crypto.getRandomValues`-equivalent strength (`randomBytes(32)`) on
  each start, held in memory only, and handed to the browser once, in the URL the CLI opens. It is
  never written to disk and never logged after the one intentional terminal print at startup.
- CSRF is layered: a malicious page cannot read the token (the header value lives in `localStorage`
  of another origin; the cookie is `HttpOnly` and `SameSite=Strict`), so it cannot pass the token
  gate even if it could pass Origin. The origin rule and the token gate each fail closed
  independently.
- **The session cookie is never leaked to a remote device.** The `Set-Cookie` refresh is sent only on
  token-authorized responses; a device-authorized request (§17) and the pairing-claim route get no
  cookie, so a paired phone never receives the host's startup token.
- **Finding (fixed):** the origin rule accepted protocol-default ports 80/443, so another localhost
  service (a common dev-server case) would count as same-origin for mutations. Not exploitable today
  — the token gate still blocks it — but the rule no longer states a superset of the policy:
  `verifyOrigin` now requires the exact bound port. Covered by new unit and integration tests.

## 2. Browser session storage

- Visible by default (`headless: false`); only the automated fixture tests pass `headless: true`.
- Dedicated per-account profile: `<data>/browser-profiles/<sanitized-id>`, mode 0700, **outside the
  database**. The account id is sanitized to a single safe path segment (`.`/`..`/separators
  rejected) before it touches the filesystem.
- The app never reads or writes cookies, storage, or passwords; the profile belongs to the browser
  and is opaque to the application.
- Explicit deletion: deleting an account closes its session and removes the profile directory;
  `bun browser reset <account>` does the same standalone. Nothing is deleted implicitly.
- On shutdown the app closes all windows and stops the agent, so no browser process is orphaned.
- **Finding (fixed):** `POST /api/browser/start` accepted _any_ account id and would create a
  profile directory plus a visible Chromium for an id that is not an account — orphan state the
  account-deletion cleanup can never remove. The route now validates the account exists first (404
  otherwise); `close`/`inspect` remain safe no-ops for unknown ids.

## 3. SQLite persistence

- All repositories use parameterized statements (`?` placeholders); the only interpolated SQL
  fragments are static `?`-placeholder lists, enum-mapped column names, and a literal sort
  direction. `LIKE` user input is escaped. No injection path.
- WAL + `foreign_keys = ON` + `busy_timeout`; foreign keys and the `PRIVACY`-sensitive cascades are
  enforced in the schema, not in code.
- The database file is the app's most sensitive file (usernames, relationship structure, privacy
  lists). It is created mode **0600** (new) inside the 0700 data directory — the directory is the
  primary access boundary on POSIX; the file mode is defense in depth. Best-effort: on Windows there
  are no POSIX permissions and the folder ACLs are the boundary.
- The data directory is created 0700 on every start; the browser-profiles subdirectory likewise.

## 4. Credential handling

- The application **never** collects, enters, or touches Instagram credentials. There is no password
  field anywhere; authentication is the user's manual act in the visible browser.
- The export import parser consumed only `followers`/`following`, the Close Friends people file
  when the export included it (`close_friend` entries, spec §13.5.5), and the optional `me`
  record, from the official data export; messages, posts, and everything else were deliberately
  ignored (minimal collection). **Historical — removed 2026-12-01 (ADR 0017):** the parser and
  the upload endpoint are gone; the same minimal-collection principle now governs the browser
  collection, which reads only the two lists.
- Browser-adapter error messages are built non-sensitive and additionally redact anything resembling
  `password`/`token`/`cookie`/`sessionid` before reaching the API or logs.
- The session _cookie_ in the profile directory is inside the 0700 profile, owned by the browser,
  and destroyed with the account.

## 5. File access

- Uploads: **historical — removed with the endpoint (2026-12-01, ADR 0017).** File names were
  sanitized to a whitelisted single path segment; export bytes were parsed **in memory** and never
  written to disk (only the import _record_ with the sanitized name was stored). The 512 MiB
  request-body allowance that sized this path is gone; the cap is 16 MiB (ADR 0002, amended by
  ADR 0017).
- **Finding (fixed, then removed with the parser):** `unzipSync` decompresses into memory with no
  bound on expansion, while the server's upload cap (512 MiB) limits the _compressed_ size — a
  crafted archive could expand far beyond it and exhaust memory. The fix — extraction limits
  (≤ 100,000 entries, ≤ 512 MiB total expanded, ≤ 64 MiB per file, a structured 400 otherwise) —
  landed and was then removed with the parser and the upload endpoint on 2026-12-01 (ADR 0017):
  the attack surface no longer exists.
- Static serving: the SPA catch-all decodes, resolves, and rejects any path that escapes the build
  directory; traversal vectors return 403. (Verified: `Bun.file` on a directory reports
  `exists() === false`, so `/` falls through to `index.html` and directories can never be read as
  files.)
- CLI file commands (`data export`; the `import` command was removed with the export import,
  ADR 0017) operate on user-supplied paths only, and `data delete` requires an explicit `--yes`.

## 6. Logging

- There is no request logging, no body logging, no header logging. The only server-side log line is
  the 5xx error handler (`code + original error` to the terminal) — local diagnosis on the
  operator's own machine.
- Error _responses_ are generic for 5xx (no stack traces, no paths); application errors carry stable
  codes and controlled messages.
- The browser agent inherits the terminal's stderr; its messages are bounded (≤ 200 chars) and
  contain at most a hostname. Nothing resembling a credential is ever logged (see §4 redaction).
- The session token appears exactly once in output: the startup line that hands the URL to the user.

## 7. Cross-account isolation

- Every repository query is scoped by `account_id`; derived views (fans, mutual, not-following-back)
  are computed per snapshot; lists, operations, imports, and snapshots all cascade from the account
  on delete.
- Profiles are a _global_ identity store (the same Instagram user may appear under several of the
  user's accounts) and are referenced by foreign key `RESTRICT`, so they are never half-deleted.
- Deleting an account cascades snapshots/operations/lists/imports in one transaction and removes the
  browser profile (best-effort after the DB commit, which is the source of truth).
- `assertActiveAccount` binds externally-facing operations to the account the client declares
  active, and rejects a mismatch. It is deliberately _advisory_ (skipped when the client omits the
  claim): with no executor wired, an operation without an active account can only move to
  `awaiting_user_action` — no external action exists for it to mis-apply. The dashboard always sends
  the claim. Since ADR 0013 a supervised executor exists, so an omitted claim is no longer harmless
  in the absolute — but the run is bound to the operation's own account and is visible and stoppable
  in that account's window, so a lying local client can at best trigger a visible, stoppable run in
  the user's own window. Accepted for a single-user local app (see the accepted risks); revisit if
  an authorized executor is introduced.

## 8. Operation authorization

- The operation state machine (`@instaanalyzer/domain`) is the only transition authority:
  `transitionOperation` throws on illegal moves, and the HTTP layer maps that to 409
  `OPERATION_CONFLICT`.
- Preparation, confirmation, and result reporting are separate explicit endpoints; aggregate status
  is _derived_ from items, never assumed, and `user_confirmed` vs `externally_verified` are never
  conflated.
- Preparation and confirmation **never** perform an external action: confirmation leads to
  `awaiting_user_action`, and the only path to an action is the explicit execute step (ADR 0013, §9
  below) or the user's own manual work plus a reported result. `getCapabilities` gates what the UI
  offers: `supervised` (visible browser — the five account-changing actions, ADR 0013/0014/0015),
  `user_guided` (the browser-unavailable fallback — every action prepared and guided with a clear
  reason), and the reserved `authorized_api` and `unsupported` branches. (`unsupported` was the
  post-audience mode; that feature was removed 2026-12-06 — ADR 0022, no per-person control exists
  for existing posts.)
- A **fifth** supervised action — the Close Friends apply (spec §13.5) — joins the four above
  (ADR 0015, implemented; its census gate passed 2026-11-22, so the supervised mode stands, not
  the prepare-and-guide fallback). Its security properties are §9's plus the whole-list
  reconciliation properties of §10, with Close Friends specifics in §11.

## 9. Supervised browser execution (ADR 0013, Phase 10)

The execute path (`ExecuteOperationUseCase` + the agent's action methods) is the only code in the
application that performs account-changing clicks. Its security properties:

- **Consent is explicit and per-run.** A run starts only from `POST /:id/execute` — an action the
  user takes from the operation screen after confirmation. Nothing is triggered by preparation,
  confirmation, polling, or any other route. `assertActiveAccount` binds it to the declared account
  (a mismatch is a 409).
- **One visible run per account.** The agent keeps a single job per account; a second execute from a
  sibling operation detects the foreign run, refuses (409), and rolls itself back to `paused` rather
  than double-acting on the same account.
- **The user can interrupt at any instant.** Closing the window stops the run (the agent watches the
  context); "Stop run" cancels after the current item. The run is never unattended: it exists only
  inside a window the user opened.
- **Hard stop on challenge.** The ADR 0008 URL/text heuristic halts the run mid-list; verified work
  is kept, the operation pauses, and the user must resolve the challenge in the window and resume
  explicitly. There is no stealth, no CAPTCHA solving, no challenge retry, no retry of any failed
  account-changing request, and no rate-limit evasion anywhere in the agent.
- **Pacing and caps are safety bounds, not platform thresholds.** 1–3 s randomized per item
  (2026-11-21, user-directed; 3–8 s before then — the randomization, not the range width, is the
  anti-script property); 500-item hard cap per run (the use case truncates the batch and leaves
  the rest for a resume; the inclusion pass is bounded on *changes* instead — §10). No copy in
  the app claims these make the action "safe" for the account.
- **No assumption of success (spec §12.5).** Every action is read back; a click whose read-back
  still shows the old state is recorded `failed` with a "verify in the open window" message, and the
  user may self-confirm it (`user_confirmed`). Verified read-backs are `externally_verified` — of
  the UI state, not of an Instagram API acknowledgment.
- **Profile navigation is identity-verified (ADR 0013 amendment, 2026-11-20).** Unfollow items
  reach their profile through the standard global search box (type username, click the exact
  result) when the box exists, and through the direct profile URL otherwise. Before the follow
  toggle is ever touched, the landed page's URL handle is read back and must equal the item's
  username — a search click that lands anywhere else (lookalike profile, sidebar link, redirect)
  fails the item instead of acting on the wrong account. The search step itself is read-only
  (focus, keystrokes, one result click) and its result rows are matched by exact username, never
  by position or by the dropdown being non-empty (a no-match query renders suggestions, which are
  never clicked).
- **Bounded, redacted messages.** Agent error messages pass through the same redaction as the
  collect flow (`password`/`token`/`cookie`/`sessionid` patterns, length-capped) before reaching the
  API; per-item results carry the user's own usernames, which the local app already stores.
- **No new trust surface.** The agent stays a stdio-only child process in the dedicated 0700 profile
  (ADR 0008); the action methods add no ports, no credentials, no network endpoints.

## 10. Story inclusion: the whole-list reconciliation (ADR 0014)

The inclusion pass is the first supervised run whose side effects are **broader than its items**, so
it gets its own pass here. The properties that make it safe are the same ones §9 enumerates
(consent, visibility, stoppability, challenge-stop, read-back), with three inclusion-specific
additions:

- **The consent discloses the full blast radius before the run.** The target state is a pure
  function of membership: whitelist member → visible, *every other follower → hidden*. The consent
  text (generated from the capability descriptor — one source, ADR 0013) states that every follower
  will be hidden, that the result applies to all future stories, and that non-followers cannot be
  included. Nothing about the run is hidden from the user who started it.
- **The run is bounded on both the work and the data.** At most 500 state changes per pass, 5000
  whitelist members, and a 6-hour pass clock; a bound-stopped pass reports `done` with a resume hint
  — it is never silently truncated into a false "completed". The per-item actions' 500-item cap does
  not apply because the work is the rendered follower list, not the selection; the bound that
  touches the platform is on *changes*, and that is what is capped.
- **No click is ever blind.** A row whose state cannot be read is never clicked; a row that fails to
  stick twice is excluded from further attempts (the list is re-read, never retried at a distance);
  the page re-sorts on every commit, so each click re-locates its row at fresh pixels and the new
  state is read back before the change is claimed. Per-member results are honest tiers
  (`already_done` / `succeeded` / `failed` / `not_found`) — a member the page never shows resolves
  `not_found` ("verify manually"), never a silent success.
- **The pace is fast, and still variable.** Per the user's direction, the checkbox page is
  checked at 150–500 ms randomized per change (2026-12-19; 1–3 s before then). The per-item
  profile actions keep 1–3 s, so the pass now runs faster than them — but it never shares a
  fixed cadence with anything: the randomization is the pacing's safety property, a constant
  interval is what a script looks like (spec §16.3), so the range stays variable, never a fixed
  tick. The aggressive width raises rate-limit risk; a challenge still hard-stops the run (no
  auto-retry) and the user accepted the tradeoff (2026-12-19).

The one correctness hazard of the complement shape — resuming with a _slice_ of the whitelist would
silently re-hide the omitted members — is closed in the application layer: a resumed run always
carries the complete list, and there is no code path that performs the complement on a partial
whitelist.

## 11. Close Friends apply: the whole-list reconciliation (ADR 0015)

The Close Friends pass (`runCloseFriendsPass` in the agent, driven by
`APPLY_CLOSE_FRIENDS_SELECTION`) reconciles the `accounts/close_friends/` page — a checklist of the
people the account **follows**, with a hard 200-row render cap — to exactly the list's members.
It carries all of §9's properties (consent, visibility, stoppability, per-iteration
challenge/login hard-stop, redacted messages, no new trust surface) and §10's reconciliation
properties, with these specifics:

- **The consent discloses the full blast radius before the run.** The target state is a pure
  function of membership: a rendered row in the list → keep, a rendered row not in the list →
  remove, a member not rendered → add. The consent states that the list becomes exactly its N
  members, that the people currently Close Friends who are not in the list will be removed —
  named from the apply preview diff when the latest snapshot carries Close Friends data (legacy
  export-era snapshots — browser collections have none, ADR 0015 point 4), with a
  "current membership is unknown; the run reads the live page" note otherwise — and, the part
  story inclusion lacked, that **existing content already shared to the Close Friends audience
  changes audience** as a consequence. An empty list is applied only with a consent that says
  *no one* will be a Close Friend afterwards.
- **The run is bounded on the work and the data.** At most 500 state changes per pass, 5,000
  whitelist members (the platform cap — refused at the three application entry points: create,
  replace-members, and prepare — and re-checked in the agent's own start guard, so no caller can
  bypass it), 5,000 removals, a 6-hour pass clock, and a 5,000-iteration scan guard; a
  bound-stopped pass reports `done` with a resume hint and the unresolved counts — never a false
  "completed". The 150–500 ms randomized pace (2026-12-19; 1–3 s before then) is the pass's own
  (the same deliberate split as the inclusion pass), so it never shares a fixed cadence with the
  per-item actions.
- **No click is ever blind, and the global search is identity-verified.** A row whose state cannot
  be read is never clicked, and a row without a readable username is never a flip target. The
  panel's search box is a *global* people search (it replaces the list with matches, unlike the
  story page's in-list filter), and a result is clicked only on an **exact** normalized-username
  match — never "first row", since the results can be arbitrary accounts; a silent no-match
  (the page cannot render this person) and a box that is unavailable are distinct, and neither is
  ever guessed at. After every change the row's state is read back (the commit re-sorts; a row
  that left the DOM is re-found by one search), and a change that does not stick twice
  stops being retried — a wedged member fails honestly with a "verify in the open window"
  message, a wedged removal is reported unconfirmed, never assumed.
- **Honest final accounting.** The pass ends by resolving every member (`succeeded` /
  `already_done` / `failed` / `not_found`, the spec §12.5 tiers) and reports the removals in
  three honest numbers: confirmed, unconfirmed ("verify in the open window"), and the count of
  removals *beyond* the snapshot's point-in-time preview (legacy export-era snapshots; empty for
  browser-only ones — ADR 0017) — the live list knew more than the preview did, and that is
  exactly the blast radius the consent named.
- **Empty and zero-item applies are legal and honest.** An account that follows nobody renders an
  empty checklist (the ready gate requires the *heading*, not rows); applying an empty list
  removes everyone and says so in the final message. Members the pass never reached because it
  bound-stopped emit *nothing* — they stay pending until a resumed run, which carries the
  complete whitelist, re-reconciles them (the §10 slice hazard, carried over).

The page facts above are the live census of 2026-11-22 (the agent file header; feasibility
§5.6); if the layout drifts, the pass degrades to honest `failed`/`not_found` results rather
than acting on a misread page.

## 12. Block / unblock: the most destructive supervised action (ADR 0023)

Block severs the follow both ways and hides all content both ways — wider and harder to undo
than any other supervised action (unfollow removes one direction; story/CF changes are list-
scoped). Its security properties are §9's (per-run consent, visibility, stoppability,
challenge-stop, read-back), with block-specific additions:

- **Consent wording discloses the blast radius.** The `blockAccount` capability descriptor (and
  the dashboard's confirmation) states, before the run: blocking removes the follow both ways,
  hides all of your content and all of theirs from each other, and is reversible only per person
  via unblock. The user's execute click is consent to THAT wording, not to "remove a follower".
- **Batch block-rate carries the same challenge risk as every supervised run** — same mitigations
  (human 1–3 s pace, 500-item cap, challenge hard-stop, no retries of failed account-changing
  requests). No copy claims these make blocking "safe" for the account (spec §16.3).
- **The stored blocked list is a cache, never the truth.** Unblock always executes against the
  live blocked-accounts page; a failed blocked-tab read is reported through the run's note and
  never silently empty (a silently empty list would make the unblock picker look "all clear").
- **Read-back is honest in both directions.** Block: the ⋯ menu is read BEFORE the click
  (already blocked → `already_done`, never re-clicked) and after it (bounded poll for "Unblock").
  Unblock: row-absence polling; a missing row is resolved by the ⋯ menu oracle — "Block" present
  → `already_done`, "Unblock" present → `not_found` — never a success claimed for a row that was
  not seen to change.
- **The confirm dialogs are fingerprint-gated, not guessed.** Their fingerprints are not
  probeable read-only (opening one is the account-changing click); an unrecognized dialog FAILS
  the item — the agent never clicks through a dialog it cannot fingerprint. Settled by the first
  supervised live run (2026-12-07): **no confirm dialog exists in either direction** — the ⋯
  menu's "Block" and the blocked-page row's "Unblock" each commit directly on click (feasibility
  §5.7). The fingerprint gate stays as a safety net for layout variants, and a matched
  affirmative button's text is recorded in the item result, so any dialog that reappears is
  surfaced in the durable history instead of being silently clicked.

## 13. Repository hygiene gate: secret/PII scan (2026-12-07)

Sections 1–12 protect data **at runtime**. This gate protects the **repository**: the
project's workflow touches real account material (live-DOM probes, browser sessions,
snapshots of real follower lists), so nothing credential-shaped or personally-image-shaped
may ever be committed.

`scripts/check-no-secrets.mjs` scans tracked files (CI) or staged files (pre-commit hook)
and refuses:

| Rule                                       | What it catches                                                                                                                                                                                                                                  |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `private-key`                              | PEM private key blocks                                                                                                                                                                                                                         |
| `credential-assignment` / `credential-bare` | credential-like keys (`sessionid`, `password`, `api_key`, `secret`, …) assigned a quoted value ≥16 chars or a bare value ≥20 chars — pasted session cookies, passwords, API keys                                                                  |
| vendor token formats                       | GitHub (`ghp_…`, `github_pat_…`), Slack (`xox?…`), AWS (`AKIA…`), Google (`AIza…`), Anthropic/OpenAI (`sk-…`)                                                                                                                                   |
| `instagram-cdn-url`                        | Instagram CDN URLs (`cdninstagram.com`, `fbcdn.net`) **with a query string** — signed profile-photo URLs can carry session material                                                                                                             |
| `embedded-image`                           | base64 images embedded in text (≥200 chars) — may be screenshots containing personal information                                                                                                                                                |
| `image-file`                               | ANY image file (png/jpg/jpeg/gif/webp/bmp/tif/f/ico/avif/heic) — policy: images are never committed, because an image can contain personal information no text rule can see (exact-path allowlist exception below)                            |

Exception (2026-12-22, change `add-app-icons`): the `image-file` rule carries an
**exact-path allowlist** (`IMAGE_ALLOWLIST` in `scripts/check-no-secrets.mjs`) for the
dashboard's five generated brand icons — `apps/dashboard/public/icon-96.png`,
`apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, and `icon-maskable-512.png`.
They are rasterized from the in-repo text SVGs (`icon.svg`, `icon-full.svg`) by
`scripts/gen-icons.mjs` and contain only the brand mark — no personal information.
The allowlist is exact paths, not a directory: the narrowest possible exception, with
a regression test pinning it (`scripts/check-no-secrets.test.ts`).

Enforcement points:

- **CI** — the `unit-tests` job runs the scan over the whole tree as a step before the unit
  tests, so the existing required check covers it (no branch-protection change needed).
- **Local** — the `pre-commit` hook runs the scan over staged files. Installed by
  `scripts/install-hooks.mjs`, wired through `postinstall` (`bun install`); a hook file the
  user wrote themselves is never clobbered (marker-comment check).

Escape hatch: a line containing `secret-scan: allow` is exempt — for a reviewed,
provably-fake value. The scanner skips its own source and test (they contain the patterns
and the fake samples).

Deliberate limits: detection is **pattern-based, not entropy-based** — it catches this
project's known leak shapes and the common vendor token formats, not arbitrary secrets. It
scans the **current tree, not git history** — a secret committed months ago is not caught;
run a history scanner (e.g. gitleaks) once if history is ever suspected. Files over
10 MiB and non-image binaries are not text-scanned. Coverage:
`scripts/check-no-secrets.test.ts` (detection per rule, false positives against real repo
material — the agent's redaction regex, short fake tokens, the elided sample CDN URL, the
`base64,...` placeholder — the allow marker, and the image-extension policy).

## 14. Story viewing: experimental request interception (ADR 0024)

The story-viewing feature (spec `story-viewing`) is the first capability that **aborts an
Instagram request** — the view-record mutation — to suppress a view receipt. It is experimental,
opt-in, and consented per run; its security properties:

- **The interception is a deliberate, disclosed carve-out.** The agent's `page.route()` handler
  aborts POSTs to `/api/graphql` whose body carries the view-record mutation's `viewSeenAt`
  variable (structural matching — the bucket query's doc_id is unstable across runs, feasibility
  §5.8). This is platform evasion Instagram may detect; it is **never** presented as safe, and the
  user accepts the account risk via the opt-in + per-run consent (the consent text restates the
  experimental nature, the best-effort block, and the suspension/restriction risk — ADR 0013
  disclosure style). No stealth, no device spoofing, no proxy rotation, no remote-debug: the run is
  a visible browser in the user's own session (the `browser-agent` invariants hold).
- **The block is reported as applied by the agent, never externally verified.** The author-side
  view list is not read, so suppression is the agent's best-effort block — the result message says
  "blocked by the agent (best effort — NOT externally verified)", never that Instagram confirmed
  the view was not recorded (spec story-viewing: honest suppression reporting).
- **The challenge hard-stops the run.** A challenge/restriction screen halts the loop; the app
  never auto-retries a restricted request (the same invariant as every supervised run, ADR 0010).
- **The signed media URLs never leave the machine.** The agent downloads each story item
  server-side into the per-run temp folder at capture time (before the signed fbcdn URLs expire);
  the `story_media` rows carry **local paths only** — the signed URL never reaches the API, the
  dashboard, the database, or the logs (the secret scanner's `instagram-cdn-url` rule is the
  repository-side backstop, §13). The primary capture source is the story-viewer page document's
  SSR `data-sjs` blob (probe v10, 2026-12-16), which also embeds signed URLs — the extraction
  keeps them internal (returned to the downloader only) and the run's diagnostics log COUNTS
  only (`page-html len=N extracted=M`), never a URL.
- **The serve/save/delete endpoints are loopback + token-gated and traversal-safe.** `GET
  /api/story-media/:id/file`, `POST /api/story-media/:id/save`, and `DELETE /api/story-media` sit
  behind the same `securityPlugin` as every `/api` route (§1). The serve endpoint resolves the
  row's `tempPath` against the story temp root and rejects any path that escapes it (403
  `STORY_MEDIA_PATH_FORBIDDEN`); the save endpoint requires an existing absolute destination
  directory with no `..` segment (400 `STORY_MEDIA_INVALID_DESTINATION`). Save is a **copy**, never
  a move, so saved items survive temp cleanup. The delete endpoint removes captured rows and their
  temp files; the temp-store delete skips any path that escapes the temp root (the same traversal
  rule as serve), and it only ever touches temp media — saved copies (the user's own files, outside
  the temp root) are never deleted.
- **The folder picker is a local, server-side dialog with a fixed prompt.** `POST
  /api/story-media/pick-folder` (same `securityPlugin` gate) spawns the platform's native "choose
  folder" tool (`osascript` / PowerShell / `zenity` / `kdialog`) on the user's own machine. The
  dialog's prompt is a **server-side constant** — no user input reaches the spawned command, so
  there is no injection surface; the tool is a fixed platform binary, not a user-supplied path. The
  chosen path is only ever used as the save destination (which the save endpoint re-validates:
  existing absolute directory, no `..`). A missing/failing dialog tool is a 503 and the UI falls
  back to a typed path — the picker never widens what the save endpoint accepts.
- **The temp storage is restrictive and bounded.** Per-run folders live under
  `<dataDir>/story-temp/<runId>/`, mode 0700; they persist for the app session and **all run
  folders are removed at startup, and the `story_media` rows are purged alongside them** (nothing
  is open at startup, so cleanup never races an open viewer — design D8; rows never outlive their
  files, so no row points at media that is gone). The data directory is 0700 (§3).
- **The feature is gated twice.** A global opt-in setting (off by default) gates preparation and
  execution; each run additionally requires explicit per-run consent. Preparation and confirmation
  never open the browser or block any request — only `execute` drives the agent.

## 15. Profile pictures: the avatar cache (collect-time capture)

The collect run captures each collected person's profile picture (spec `data-collection`). Its
security properties mirror the story-media pattern (§14) — a signed URL never leaves the machine:

- **Signed avatar URLs are never persisted.** The agent reads each row's avatar `<img>` src
  (CDN-host allowlist: `*.fbcdn.net` / `*.cdninstagram.com` / `*.lookaside.instagram.com`,
  `https:` only) and downloads the picture **server-side** into the avatar cache at capture time
  (before the signed fbcdn URL expires). The database stores a **local serve reference**
  (`/api/avatars/<username>.webp`) — the signed URL never reaches the API, the dashboard, the
  database, or the logs (the secret scanner's `instagram-cdn-url` rule is the repository-side
  backstop, §13). Per-item download failures are reported, not thrown — a missing picture falls
  back to the initials avatar, never a crash.
- **The serve endpoint is loopback + token-gated and traversal-safe.** `GET /api/avatars/:key`
  sits behind the same `securityPlugin` as every `/api` route (§1). The key is validated against
  the avatar-cache file-name charset (`^[a-zA-Z0-9._]{1,30}\.webp$` — anything else is 403
  `AVATAR_PATH_FORBIDDEN`) and resolved under the avatar cache root, rejecting any path that
  escapes it (the same `resolveUnderRoot` rule as the story-media serve endpoint); a picture that
  is not cached is an honest 404 (`AVATAR_NOT_FOUND`), never a guess.
- **The avatar cache is restrictive and bounded.** `<dataDir>/avatars/` is mode 0700 and each
  picture file is 0600 (the data directory is 0700, §3). Files are small WebP (resized to fit
  inside 144×144, quality 80), deduped by username (a re-collect is near-free), with a concurrency
  cap (~8) and a per-image size cap (~2 MB). Unlike the story temp media (§14), the cache
  **persists across sessions** — it is a username-keyed cache, not per-run media. Only **real**
  profile pictures are stored: Instagram's default gray placeholder (the no-picture signal) is
  detected by image content — a low unique-color count with near-zero mean saturation — and skipped
  before the file is written, so `hasProfilePic` reports such accounts as absent. A one-time
  `data cleanup-avatars` command removes placeholders cached before this check and clears their
  stored picture references (a local-data action; the files are re-downloadable on re-collect).
- **The dashboard appends the session token only to local API URLs.** An `<img>` cannot send the
  `x-igpm-session` header, so the avatar `src` gets `?token=…` (the StoryViewer file-endpoint
  pattern). The helper appends the token **only** to `/api/`-prefixed URLs — an external URL (e.g.
  an export-imported profile-picture URL) never receives it, so the session credential stays on
  the loopback origin.

## 16. Silent DM reading: experimental request interception (ADR 0025)

The DM-reading feature (spec `dm-reading`) extends the story-viewing interception carve-out (§14,
ADR 0024) to Direct threads: the agent aborts the "Seen" read-receipt mutations to suppress the
receipt, and captures recent messages from the GraphQL response. Experimental, opt-in, and
consented per run; its security properties:

- **The interception is a deliberate, disclosed carve-out.** The agent's `page.route()` handler
  aborts POSTs to `/api/graphql` whose body carries the receipt mutations' structural `{data,
  metadata}` variable pair (relay flags stripped — never doc_id, which is unstable; feasibility
  §5.9). The messages query is **never** flagged. This is platform evasion Instagram may detect; it
  is **never** presented as safe, and the user accepts the account risk via the opt-in + per-run
  consent (the consent text restates the experimental nature, the best-effort block, and the
  suspension/restriction risk — ADR 0013 disclosure style). No stealth, no device spoofing, no
  proxy rotation, no remote-debug: the run is a visible browser in the user's own session (the
  `browser-agent` invariants hold).
- **The block is reported as applied by the agent, never externally verified.** The sender-side
  "Seen" state is not read at runtime, so suppression is the agent's best-effort block — the result
  message says "blocked by the agent (best effort — NOT externally verified)", never that Instagram
  confirmed the receipt was not recorded (spec dm-reading: honest suppression reporting).
- **The challenge hard-stops the run.** A challenge/restriction screen halts the loop; the app
  never auto-retries a restricted request (the same invariant as every supervised run, ADR 0010).
- **Message text is sensitive and never reaches logs (design D10).** DM message bodies travel only
  to the local database and the read-only dashboard viewer — the agent's diagnostics log COUNTS
  only, never message text (stricter redaction than story-viewing, whose diagnostics safely logged
  usernames). The inbox-scan preview text is equally sensitive. The viewer is read-only: no reply /
  send / compose control in v1 (reply is account-changing and deferred).
- **Media previews are downloaded server-side; the signed URL never leaves the agent.** Reel/GIF/
  link messages carry an `xma` rich-link preview whose thumbnail URL is a SIGNED fbcdn URL; GIF-picker
  GIFs/stickers carry an `animated_media` WebP (`attachment_webp_url`) — also a SIGNED fbcdn URL. The
  agent downloads either SERVER-SIDE (Bun fetch, no browser) into the per-run temp folder — the signed
  URL never crosses the agent boundary, reaches the database, logs, or API (the row carries a LOCAL
  temp path only; secret scanner). Media is SESSION-ONLY: the temp files are purged at startup (like
  story media) — and the message rows themselves are too (design D8, amended 2026-12-19), so a
  capture never outlives its session. A failed download is silent (no temp path, no URL in any error).
- **The tap-through link is host-guarded before it persists.** The `xma` node's `target_url` is a
  PUBLIC `https://www.instagram.com/reel/…` permalink — unlike the signed thumbnail, it MAY cross
  the agent boundary and persist with the row (`media_target_url`, migration v9). A host guard
  stores it ONLY when it is an https instagram.com URL (exact-suffix; `cdninstagram.com` and
  lookalikes excluded); a signed fbcdn URL or any other host is rejected (never stored). The viewer
  renders the card as a link that opens the tap-through in a new tab.
- **Emoji reactions ride the message row; they are not sensitive like text.** A reacted-to
  message carries `reactions[{reaction, sender_fbid, …}]`; the capture records `{emoji, senderFbid}`
  per item (a reaction without a non-empty emoji is skipped — never fabricated). Reactions are
  message metadata, so they ride the row (`reactions`, migration v10, a JSON column — no separate
  store). They are NOT sensitive like message text (D10): a reaction is an emoji + a
  user id, the same kind of identifier the message sender already carries. They are never logged
  (the run message carries counts only).
- **Inbox discovery is receipt-free.** The inbox scan enumerates threads from the mailbox GraphQL
  response WITHOUT opening a thread, marking anything read, or blocking any request — discovery
  cannot fire a receipt (spec dm-reading: read-only inbox discovery).
- **The endpoints are loopback + token-gated and traversal-safe.** `GET/POST /api/dm-reading/*`,
  `GET/DELETE /api/dm-messages`, and `GET /api/dm-messages/:id/file` sit behind the same
  `securityPlugin` as every `/api` route (§1). The delete endpoint rejects a `threadId` carrying a
  `..` segment (400 `INVALID_DM_THREAD_ID` — defensive; DM text has no temp files, so the id is
  never a filesystem path). The file endpoint resolves the row's temp path under the story temp
  root — a path escaping the root is rejected (403 `DM_MESSAGE_PATH_FORBIDDEN`), and a missing or
  startup-purged file is an honest 404 (`DM_MESSAGE_NOT_FOUND`).
- **The feature is gated twice.** A global opt-in setting (off by default) gates the inbox scan,
  preparation, and execution; each run additionally requires explicit per-run consent. Preparation
  and confirmation never open the browser or block any request — only `execute` drives the agent.
  Delete is NOT gated by the opt-in (a local-data management action that never opens the browser).
- **Captured messages are SESSION-ONLY (bounded by the startup purge).** DM captures are purged at
  startup alongside the story-media purge and the temp-folder wipe (design D8, amended 2026-12-19 —
  a re-read never duplicates a previous session's captures): the data files stay
  0700/0600 (§3), the API loopback-only, and the per-thread + delete-all controls bound
  accumulation within a session.

## 17. Remote access: the tailnet dashboard (spec `remote-access`)

Remote access makes the dashboard reachable from the user's own devices over a private Tailscale
tailnet. It is **opt-in and off by default**; when off, every loopback behavior above is unchanged.
Its security properties:

- **The app never binds a non-loopback interface.** Enabling remote access runs `tailscale serve`, so
  `tailscaled` — a trusted system component — proxies the tailnet HTTPS endpoint to the app's
  existing `127.0.0.1` port (design D1). The listener host is a typed contract (`127.0.0.1`); the
  exposure is done by the OS, not the app. There is no Funnel and no router port-forwarding: the
  tailnet is the user's private network, not the public internet.
- **The app never handles Tailscale account credentials.** Tailscale is detected (known install paths
  per OS + `tailscale status --json`), never bundled, installed, or auto-updated. The setup wizard
  delegates login to the official flow and never collects, requests, or stores credentials — the
  no-passwords invariant (§4) holds. Pairing only ever trades an ephemeral token for a device
  credential.
- **The tailnet hostname is allowlisted, not wildcarded.** `LocalSessionGuard` accepts the tailnet
  hostname (from `tailscale status` `Self.DNSName`) in Host/Origin validation only while remote
  access is on (design D7). A non-allowlisted host — including a lookalike that merely contains the
  tailnet name — is still rejected (the DNS-rebinding defense is intact). The tailnet origin must be
  https on 443 (the secure context `tailscale serve` terminates TLS in).
- **Device credentials are durable, revocable, and stored hashed.** A paired device exchanges a
  one-time token for a high-entropy (256-bit) credential; only its SHA-256 hash is stored (SQLite,
  0600 — design D3), so a database leak exposes no usable credential. Verification is a constant-time
  scan over the unrevoked hashes (no short-circuit). Revoking a device invalidates its credential;
  subsequent requests from it are refused. The credential is shown to the device once (at claim) and
  never persisted server-side.
- **Pairing tokens are ephemeral, single-use, and short-TTL.** A token is generated on demand, held
  in memory with a ~3-minute TTL, and consumed on claim — never persisted (design D4). It doubles as
  the short human-typeable code (Crockford base32, no I/L/O/U) and is rendered as a QR whose token
  rides the URL _fragment_ (never sent to the server, so it never appears in access logs — design
  D5). The claim endpoint is **rate-limited** (10 attempts/minute/client) because the token is the
  only secret a remote device can present before pairing.
- **The claim route is exempt from the token gate — and only that route.** The pairing device has no
  startup token yet (that is the point of pairing), so `POST /api/pairing/claim` skips the token gate
  but still passes the Host/Origin checks and the rate limiter. Every other `/api` route keeps the
  token gate (or, when remote access is on, the device-credential path).
- **A device credential is an _additional_ authorization, never a replacement for the whole gate.**
  It is checked only when the startup token is absent or invalid, so token-carrying requests never
  touch the device store. It is accepted only while remote access is on (allowlist non-empty) _and_ a
  verifier is wired — defense in depth, so a stale verifier can never authorize a device while remote
  access is off. The session cookie is never sent to a device-authorized or claim response (§1), so a
  paired phone never receives the host's startup token.
- **A device credential is presented via the `x-igpm-device` header, or the `device` query param for
  reads only.** The header is the normal path (the dashboard's fetch wrapper attaches it to every
  request). Because `<img>`/`<video>` sources cannot send headers, a paired device's credential also
  rides the `device` query param — but **only on `GET`**, mirroring the session token's existing query
  support for media (§15). A persistent credential never rides a state-changing request URL, so
  mutations require the header. The dashboard appends the credential only to `/api/`-prefixed
  (same-origin) URLs, so it never reaches an external host.
- **Remote access does not change how operations execute.** The remote client is a control surface
  only: operations still run supervised in the visible browser (ADR 0013) with read-back
  verification, and a challenge still hard-stops the run (no auto-retry). A remote user resolves the
  challenge in the host's window and resumes explicitly — remote access never bypasses the hard stop.

## 18. LLM assistant: the outbound egress path, API keys, and the permission model (ADR 0029)

The LLM assistant (specs `ai-providers` / `ai-permissions` / `ai-tools` / `ai-chat`) is the app's
**first intentional outbound network path**: every previous egress was to Instagram through the
user's own visible browser session. Its security properties:

- **Endpoints are user-configured; the app makes no locality judgment.** A provider record is
  base URL + wire protocol + model (+ a credential reference). A local runtime (Ollama, LM Studio)
  and a hosted API are the same kind of record — the app does not classify endpoints, does not
  warn differently, and does not block either (a recorded decision, ADR 0029 §1: any locality
  classification the app invents would be wrong for someone — a "local" URL can be a tunnel, a
  "remote" endpoint can be a trusted proxy). What data reaches which LLM is **entirely the user's
  permission choice**; the grant is the only gate, and the UI states plainly what a grant allows.
- **API keys live in a credential store, never in ordinary tables.** `llm_providers` carries
  non-secret config plus an opaque `credentialRef`; the key itself lives in a separate
  credential-storage abstraction (0600 files under `<appData>/credentials/`, 0700 directory — the
  same discipline as the database file and the avatar cache, §3/§5). No API read ever returns a
  key: the provider read reports only "key set / not set". Deleting a provider deletes its
  credential entry.
- **Keys are redacted from logs and diagnostics.** Adapter errors pass through a redaction list
  before they reach logs or responses: the shared `password|token|cookie|sessionid` shapes (§4/§6),
  plus the LLM-specific ones — Gemini-style `?key=` URL query params, `Bearer` tokens, labeled
  `api_key` / `x-api-key` / `x-goog-api-key` / `authorization` assignments, and vendor key shapes
  echoed by endpoints (OpenAI-style `sk-…`, Google `AIza…` — the same list the repository hygiene
  gate uses, §13). The Gemini adapter authenticates via the `x-goog-api-key` **header**, so its
  key never rides a URL at all.
- **Permissions are layered and enforced server-side.** Effective grants resolve
  provider > surface > global (design D3), with conservative fresh-install defaults (read data +
  scans on; DMs, story media, browser session, local deletes, Instagram-change proposals off).
  Enforcement happens at the point of data access and tool execution — not in the interface:
  denied tools are omitted from the model's tool list, and a direct call to a denied tool returns
  an explicit refusal naming the denied capability. A permission revoked after listing is still
  enforced at execution.
- **Instagram-changing actions are propose-only (ADR 0013 unchanged).** The assistant's Tier C
  tools (unfollow, remove follower, block/unblock, story privacy, close friends) call the existing
  prepare-operation use case, producing a draft operation in `awaiting_confirmation`. The
  assistant has **no execution path of its own**: confirmation and the supervised visible-browser
  run with read-back verification are the existing path. No assumed success, challenge hard-stop,
  and never-auto-retry all hold — the assistant can only queue work; a human always confirms it.
- **Scans and local deletes are bounded.** Scan tools run through the existing visible-browser
  session (read-only against Instagram) and require an active session; local-delete tools require
  an **exact identifier** (never a fuzzy match) and remove nothing else. List tools return bounded
  pages with a total count and a has-more flag, so a tool result never exceeds the model's context.
- **The enriched relationship view tool keeps local details off the egress path.** The
  `list_enriched_relationship_view` tool (scope `read.relationships`, read tier) returns profile
  fields for relationship-view rows, but `hasProfilePic` is a **boolean** — the local avatar cache
  URL (`/api/avatars/<key>`, §15) is never returned to the model, extending §15's "signed URLs are
  never persisted" discipline to the LLM path. `lastSeenAt` is the last time the profile was
  observed in a snapshot/import, **not** Instagram "last seen" — the tool description states this
  so the model never reads it as Instagram activity.
- **The browser-session tool opens the existing window, never enters credentials.** The
  `open_browser_session` tool (scope `action.browser_session`, opt-in — off by default, only the
  `full` preset grants it) calls the existing `BrowserSessionPort.launch` to open the account's
  visible window; the user logs in manually. It performs no Instagram action, carries an
  account-existence guard (no orphan session for an unknown account, mirroring `/api/browser/start`),
  and reports only the non-sensitive session state (phase + loggedIn).
- **The chat surface is gated like the rest of the API.** The chat endpoint sits behind the
  loopback token gate (§1) and an `ai.chat.enabled` settings flag: when off, the dashboard widget
  is not rendered **and** the endpoint refuses. Conversation history is per-user, local, and
  clearable; DM message text captured by the assistant (when the sensitive scope is granted)
  follows the same sensitivity rules as the DM viewer (§16) — it travels only to the local DB and
  the read-only dashboard.

## Accepted risks (documented, not fixed)

| Risk                                            | Why it is acceptable                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session token in the dashboard's `localStorage` | Required for the request header; per-startup token, single-user local app; the `HttpOnly` cookie is the refresh fallback. An XSS in our own served build would be the exposure path — the build is our own code, and the token dies with the server process.                                                                                                                                   |
| 16 MiB request-body cap                              | Bounded self-DoS on the operator's own machine; the former 512 MiB export-upload allowance was removed with the import (ADR 0017) and no remaining endpoint needs more.                                                                                                                                                                                                                                                                                    |
| Session cookie without `Max-Age`                | A long-lived local dashboard should not 401 on its own running server; a stale cookie after a restart simply fails verification and the gate re-captures from the URL.                                                                                                                                                                                                                         |
| `deleteProfile` vs concurrent `launch` race     | A same-millisecond delete+start for one account from a local client can at worst surface a confusing error state; the DB row is the source of truth and the window is the user's.                                                                                                                                                                                                              |
| Agent stderr visibility                         | Inherited by design (operator sees browser errors); messages are bounded and non-sensitive by construction.                                                                                                                                                                                                                                                                                    |
| `assertActiveAccount` optional                  | See §7 — with the supervised executor the worst case is a visible, stoppable run in the user's own window on the user's own account; the dashboard always sends the claim.                                                                                                                                                                                                                     |
| Account restriction during a supervised run     | The residual platform risk the user accepted in asking for action automation (ADR 0013). Mitigated, not eliminated: explicit per-run consent; every click visible in the user's own window; human pace; the first challenge halts the run and requires the user's review; stoppable at any time; the purely user-guided flow always remains available. No "safe rate" is claimed (spec §16.3). |
| Story inclusion's global blast radius           | One inclusion run hides **every** follower of the account — a wider side effect than the per-item actions. Accepted because: the consent screen states exactly that before the run starts; the run is visible, stoppable, human-paced, and challenge-stopped like every supervised run; every row change (member unhides and non-member hides alike) is read back before being claimed; and the outcome is reversible — the same page, or a re-run with a different list, reconciles idempotently (ADR 0014). |
| Close Friends apply's list-wide blast radius    | One apply sets the account's **entire global** Close Friends list to exactly the list's members — and any content already shared to the Close Friends audience is re-scoped to the new membership immediately. Accepted because: the consent states exactly that before the run starts (the named removals from the export preview when available, a count otherwise); the run is visible, stoppable, human-paced, and challenge-stopped like every supervised run; every row change is read back, and anything that does not stick is reported unconfirmed with a "verify in the open window" message, never assumed; and the outcome is re-reconcilable — a list seeded from the previous Close Friends snapshot state (§13.5.5) re-applied restores it (ADR 0015). |
| Block's both-ways blast radius                   | Block hides **all** content both ways and severs the follow both ways — the most destructive action in the product, and unlike the inclusion/CF reconciliations its side effect is not re-reconcilable in bulk (unblock is per person). Accepted because: the consent descriptor discloses exactly that before the run starts (§12); the run is visible, stoppable, human-paced, and challenge-stopped like every supervised run; every item is read back (menu state before AND after the click; row-absence polling for unblock) and anything that does not stick is reported unconfirmed with a "verify in the open window" message, never assumed; and the action is reversible per person through the supervised unblock flow (ADR 0023). The batch block-rate challenge risk is the same accepted residual risk as any supervised run ("Account restriction during a supervised run", above). |
| Story viewing's platform-evasion risk            | The view-record interception (ADR 0024) is deliberate platform evasion Instagram may detect — the residual risk is account restriction/suspension, wider than a supervised run's because the mutation is suppressed rather than performed. Accepted because: the feature is off by default behind a global opt-in **and** a per-run consent dialog that restates the experimental nature, the best-effort (never externally verified) block, and the suspension/restriction risk (§14); the run is a visible browser in the user's own session with no stealth/spoofing/proxying; the challenge hard-stops the loop; and the user can simply not enable it — every other capability works without it. |
| DM reading's platform-evasion risk               | The "Seen"-receipt interception (ADR 0025) is deliberate platform evasion Instagram may detect — the residual risk is account restriction/suspension, and the suppressed receipt is a read-marking mutation (wider than a supervised run's because the mutation is suppressed rather than performed). Accepted because: the feature is off by default behind a global opt-in **and** a per-run consent dialog that restates the experimental nature, the best-effort (never externally verified) block, and the suspension/restriction risk (§16); the run is a visible browser in the user's own session with no stealth/spoofing/proxying; the challenge hard-stops the loop; inbox discovery is receipt-free (it never opens a thread); and the user can simply not enable it — every other capability works without it. |
| Remote access exposes the dashboard to the tailnet | `tailscale serve` exposes the dashboard to **every device on the user's tailnet**, not just the paired phone — a compromised or rogue tailnet device could reach the login surface. Accepted because: the feature is off by default and explicitly opt-in (§17); the tailnet is the user's own private network (no Funnel, no port-forwarding); the app's listener stays `127.0.0.1`; the tailnet hostname is allowlisted (not wildcarded); the API is still gated by the startup token or a revocable device credential (hashed, constant-time verified); pairing tokens are short-TTL, single-use, and rate-limited; and tailnet ACLs are the user's responsibility (the wizard states the exposure). The user can simply not enable it — every other capability works without it. |
| DM text may reach a remote LLM by user grant | Granting the `read.dms` (or `read.story_media`) scope to a conversation running against a **hosted** endpoint sends DM text (or story media references) to that third party — the app makes no locality judgment, so it cannot floor this itself (a "local" URL can be a tunnel; a "remote" endpoint can be a trusted proxy). Accepted because: it is a **recorded user decision** (ADR 0029 §1) — the permission grant is the only gate, and the UI states plainly what a grant allows; sensitive-read scopes are **off by default** on a fresh install (§18); the grant is per-surface and per-provider, so the user can confine DM access to a local endpoint; and DM text follows the existing sensitivity rules (§16) — local DB + read-only dashboard only, never logs. The user can simply not grant the scope — every other capability works without it. |

## Verification

The Phase 9 fixes have automated coverage:

- `local-auth.test.ts` — strict same-origin (including implicit-port and port-80 cases)
- `app.test.ts` — integration: 403 for a foreign loopback-port origin; 404 for a browser start with
  an unknown account
- `database.test.ts` — file mode 0600 (POSIX-conditional)

The remote-access pass (spec `remote-access`) has automated coverage:

- `packages/infrastructure/tests/local-auth.test.ts` — the tailnet-hostname allowlist and
  device-credential branches: Host/Origin accept the allowlisted tailnet hostname only when remote
  access is on (a lookalike host is still rejected), a tailnet https origin on 443 is accepted, a
  device credential is accepted only while remote access is on and a verifier is wired, the
  `device` query param authorizes a **read** but never a mutation (and the header wins when both are
  present), and clearing the allowlist disables remote access (loopback unchanged)
- `packages/infrastructure/tests/paired-device-repo.test.ts` — the credential is stored hashed (never
  plaintext), verify is constant-time over unrevoked hashes, revoke invalidates, list never leaks the
  credential or its hash
- `packages/application/tests/pairing.test.ts` — the one-time token is short-TTL and single-use
  (expiry, reuse, and expired-token rejection), claim mints a durable credential, revoke/list
- `apps/api/tests/app.test.ts` — the pairing routes (session/claim/list/revoke) and the claim
  rate-limit; the security plugin's tailnet-origin acceptance, device-credential authorization,
  revoked-credential refusal, claim token-gate exemption, and the session cookie never leaking to a
  device-authorized or claim response

The Phase 10 supervised execution has automated coverage:

- `packages/application/tests/execute-operation.test.ts` — consent, account binding, sibling-run
  guard, 500-item cap, one-time absorption, challenge-pause, lost-job un-stick, cancel; inclusion
  runs pass the complete (never sliced) whitelist, and resume carries it whole; Close Friends
  runs map the whole list plus the known-removals set, a resumed run carries every member
  (completed ones included), and an empty apply still starts a run (it clears the platform list)
- `packages/application/tests/operations.test.ts` + `privacy.test.ts` — the 5,000 Close Friends
  cap is refused (never truncated) at prepare and at create/replace-members, with both numbers
  in the message
- `packages/infrastructure/tests/supervised-management.test.ts` — capability descriptors and the
  outcome mapping (verified success / already_done / challenge → awaiting_user / no session → failed
  without polling)
- `packages/infrastructure/tests/browser-actions-*.test.ts` (one suite per action: unfollow,
  remove-follower, hide-story, story-inclusion, close-friends, block) — real-Chromium action runs
  against
  hermetic local fixtures: read-back verification, unverified → failed, 404 → failed, challenge →
  restricted stop, login → not_logged_in, lazy-scroll search, cancel, window-closed → error,
  500-item cap; whole-list inclusion reconciliation: complement targets, re-anchoring after the
  page's re-sort, late hydration, bound-stop → resumable idempotent pass, whitelist cap,
  challenge / login / cancel stops, honest never-appeared failures; whole-list Close Friends
  reconciliation: the following-checklist ready gate, re-anchoring after the page's re-sort,
  the global exact-match search for un-rendered targets (a silent no-match and a misread box are
  never clicked), bound-stop → resumable idempotent pass, the 5,000 whitelist cap refused at
  start, challenge / login / cancel stops, honest never-appeared and never-stuck failures, and
  the removal accounting in the final message
- `packages/infrastructure/tests/browser-collection.test.ts` — collect runs: own-profile
  navigation, header-count read, count-click opening the list modal, lazy-scroll extraction,
  self-row exclusion, header totals in the result, not-logged-in and challenge stops (the
  browser-fixture suite self-skips when Chromium is absent)
- `apps/api/tests/app.test.ts` — the execute routes end to end (200/409/404/501, error-state relay,
  capability reporting in all three modes, supervised inclusion descriptors, and a supervised
  inclusion run settled from read-backs), plus the supervised Close Friends descriptors, the
  5,000 cap as a structured 422, the `close_friend` entry kind (a legacy export fixture through
  the ingest pipeline — ADR 0017), the current-Close-Friends seed source, and the apply preview diff

The story-viewing feature (ADR 0024) has automated coverage:

- `packages/infrastructure/tests/story-viewing.test.ts` — the agent flow against hermetic
  Chromium fixtures: the view-record block (the server receives 0 record hits; the agent's own
  aborted count proves the block), the GraphQL-bucket capture + download, the disclosure
  interstitial click-through, the honest no-media report, the challenge hard-stop, and the
  page-document capture source (the "pagebucket" target serves the live SSR `data-sjs` shape and
  never fires the bucket query — a download proves page-HTML extraction standalone)
- `apps/api/tests/app.test.ts` — the story-viewing routes end to end: the opt-in gate (prepare and
  execute refused while off), the prepare descriptor (targets + consent wording, no folder created),
  consent required for execute, execute → record → serve (the temp file is served back byte-for-byte
  through the token-gated endpoint), the challenge hard-stop (`stoppedEarly`), path traversal on the
  serve endpoint (403 `STORY_MEDIA_PATH_FORBIDDEN`), missing file (404), Save as a copy (the temp
  file survives; the saved copy lands in the chosen folder), invalid destinations (400), the folder
  picker (chosen path / cancelled → `null` / unavailable → 503), and delete (all of an account's
  captures + their temp files, one author's only, unknown account 404)
- `apps/dashboard/tests/story-viewer.test.tsx` — the opt-in gate card, the per-run consent dialog
  (the server's `consentMessage` is the single source of truth; cancel never executes), swipe
  navigation, Save / Save all via the native folder picker (chosen, cancelled, unavailable → typed
  fallback), and delete (per-author, delete-all, cancel)

The DM-reading feature (ADR 0025) has automated coverage:

- `packages/infrastructure/tests/dm-reading.test.ts` — the agent flow against hermetic Chromium
  fixtures: the read-only inbox scan (threads extracted from the mailbox response; zero receipt
  hits — discovery opens no thread), the receipt block (both mutations aborted; the server receives
  0 receipt hits; the agent's own aborted count proves the block), the GraphQL-response capture
  (messages extracted, filtered to the thread being read), the honest message (counts only — never
  message text), and the challenge hard-stop
- `packages/infrastructure/tests/dm-interception.test.ts` + `dm-capture.test.ts` — the structural
  receipt match (the relay-flag gotcha: the messages query is NEVER flagged), the depth-capped
  message/thread extraction, the `xma` preview media extraction (thumbnail URL + title; minimal
  nodes yield no URL), and the server-side thumbnail downloader (local server: the file lands in
  temp; failures are silent; a text-only thread creates no folder; maxBytes)
- `packages/application/tests/dm-reading.test.ts` — the use case: the opt-in gate, per-run consent,
  thread selection, inbox discovery, orchestration + challenge hard-stop, and delete (not gated by
  the opt-in)
- `apps/api/tests/app.test.ts` — the DM routes end to end: the opt-in gate (scan/prepare/execute
  refused while off), consent required for execute, execute → captured messages listed, the
  challenge hard-stop (`stoppedEarly`), delete (per-thread + all), path traversal on delete (400
  `INVALID_DM_THREAD_ID`), the media file endpoint (serves real bytes; a temp path escaping the root
  is 403 `DM_MESSAGE_PATH_FORBIDDEN`; a missing/purged file or a text message is 404
  `DM_MESSAGE_NOT_FOUND`), and token-gating
- `apps/dashboard/tests/dm-viewer.test.tsx` — the opt-in gate card, the inbox-scan selection, the
  per-run consent dialog (the server's `consentMessage` is the single source of truth; cancel never
  executes), per-thread tabs + message rendering, the absence of reply/send/compose controls, and
  delete (per-thread, delete-all, cancel)

Gate: `typecheck` 0, `lint` 0, `bun test` 807 pass / 0 fail, `build` OK.
