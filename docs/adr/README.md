# Architecture Decision Records

> **Note:** the `§N` citations inside these records point at the **frozen**
> `docs/spec.md` historical archive. Living requirements are in
> `openspec/specs/<capability>/spec.md` (see `docs/README.md`).

| ADR | Decision | Status |
| --- | --- | --- |
| [0001](0001-bun-native-first-runtime.md) | Bun-native-first runtime | accepted |
| [0002](0002-elysia-framework.md) | Elysia web framework | accepted |
| [0003](0003-hexagonal-architecture.md) | Hexagonal Architecture | accepted |
| [0004](0004-react-compiler.md) | React Compiler | accepted |
| [0005](0005-sqlite-bun-sqlite.md) | SQLite and `bun:sqlite` | accepted |
| [0006](0006-eden-treaty.md) | Eden Treaty for end-to-end API types | accepted |
| [0007](0007-local-first-persistence.md) | Local-first persistence | accepted |
| [0008](0008-browser-playwright-node-agent.md) | Browser integration through Playwright, in a Bun child process | accepted (Phase 8); its "never automated" boundary superseded in part by 0013/0014; its export-data-path boundary superseded in part by 0017; its "ship beside the broker" consequence superseded in part by 0020 |
| [0009](0009-credential-protection.md) | Credential protection | accepted |
| [0010](0010-instagram-platform-restrictions.md) | Instagram platform restrictions | accepted (superseded in part by 0013, 0017) |
| [0011](0011-persistent-operation-management.md) | Persistent operation management | accepted (its `PREPARE_POST_AUDIENCE` type removed by 0022) |
| [0012](0012-cross-platform-cli-distribution.md) | Cross-platform CLI distribution | accepted (superseded in part by 0019 and 0020) |
| [0013](0013-supervised-visible-execution.md) | Supervised visible execution of account actions | accepted (supersedes in part 0010 and 0008; its post-audience boundary removed by 0022) |
| [0014](0014-story-inclusion-hidden-list-reconciliation.md) | Story inclusion as reconciliation of the "Hide story from" list | accepted (supersedes in part 0013's story-privacy boundary) |
| [0015](0015-close-friends-lists.md) | Close Friends list management as supervised reconciliation of the platform's single Close Friends list | accepted (2026-11-22; the census gate passed the same day — spec §13.5; its export read channel superseded in part by 0017; its post-audience references superseded by 0022) |
| [0016](0016-follower-movement-on-demand.md) | Compute follower movement on demand from the two most recent snapshots | accepted (2026-11-23; spec §11.5; its import-then-collect workflow statement superseded in part by 0017) |
| [0017](0017-browser-collection-sole-data-path.md) | Browser collection as the sole data path; the official export import removed | accepted (2026-12-01; supersedes in part 0008, 0010, 0015, 0016) |
| [0018](0018-product-rename-instaanalyzer.md) | Product rename to InstaAnalyzer; on-disk artifacts unchanged | accepted (2026-12-01) |
| [0019](0019-executable-distribution.md) | Single-file cross-compiled executables published to repo releases (bytecode mode; embedded dashboard; agent payload tarball) | accepted (2026-12-01; supersedes in part 0012's "executables not the default yet" decision; its "Sidecar layout" decision superseded in part by 0020; portable embedded-asset resolution + startup diagnostics + native Windows smoke gate added 2026-12-06; runtime validation macOS ARM64 only — browser-session validation confirmed macOS-only (2026-12-18); macOS pre-commit executable smoke gate added 2026-12-18; Windows dashboard serve fixed 2026-12-19 (embedded root `B:\~BUN\root` + virtual base normalised, not resolved, + smoke-failure diagnostics); macOS CI smoke testing removed 2026-12-20 (local pre-commit gate covers macOS); Windows silent-exit failure under investigation) |
| [0020](0020-executable-agent-payload-tarball.md) | Executable agent payload embedded as a tarball, extracted to a cache directory at runtime | accepted (2026-12-01; supersedes in part 0019's "Sidecar layout" decision; payload located via Bun.embeddedFiles, 2026-12-06) |
| [0021](0021-polyform-noncommercial-license.md) | PolyForm Noncommercial license — free to use, no commercial use or selling | accepted (2026-12-02) |
| [0022](0022-remove-post-audience-feature.md) | Remove the post-audience feature (no per-person control exists for existing posts/Reels) | accepted (2026-12-06; supersedes in part 0011, 0013, 0015's post-audience boundaries) |
| [0023](0023-block-unblock-supervised-operations.md) | Batch block and unblock as supervised per-item operations; the blocked list as a third snapshot channel | accepted (2026-12-07; census gate passed and the supervised round-trip live-verified the same day — spec §12.6/§12.7; extends 0013's supervised boundary) |
| [0024](0024-silent-story-viewing.md) | Experimental silent story viewing via request interception (block the view-record mutation; auto-download to temp) | accepted (2026-12-15; Phase 0 probe gate passed the same day — feasibility §5.8; amends the browser-agent boundary with an experimental request-interception carve-out; addendum 2026-12-16 — capture source moved into the story-viewer page document's SSR `data-sjs` blob, probe v10) |
| [0025](0025-silent-dm-reading.md) | Experimental silent DM reading via request interception (block the "Seen" read-receipt mutations; capture messages from the GraphQL response; read-only inbox discovery) | accepted (2026-12-18; Phase 0 probe gate passed the same day — feasibility §5.9; extends 0024's request-interception carve-out to dm-reading) |
| [0026](0026-remote-access-tailscale-serve.md) | Remote access via `tailscale serve` — the loopback binding contract survives (the app never binds a non-loopback interface; `tailscaled` does the exposure) | accepted (2026-12-20; amends the loopback-only posture — spec §19 / security review §1; opt-in, off by default; extends the threat model to the user's tailnet) |
| [0027](0027-account-tracking.md) | Third-party account tracking — orthogonal tables, a dedicated `scanProfile` job, and an honest capture contract | accepted (2026-12-23; probe-verified the same day — feasibility §5.10; read-only addition over the supervised browser boundary, no worklist bridge) |
| [0028](0028-direct-api-pagination-fast-path.md) | Direct REST API pagination for tracked-target list scans — a fast path gated by `x-ig-app-id` | accepted (2026-12-27; investigation probe-verified the same day — feasibility §5.10; a fast path over ADR 0027's scan machinery, modal fallback retained; browser-collect boundary 0017 untouched; extended to own-account collect 2026-12-29 — avatar carry + self-exclusion) |
| [0029](0029-llm-integration.md) | Local-first LLM integration — user-configured endpoints (no locality judgment), a layered permission model (provider > surface > global), and a propose-only boundary for Instagram-changing actions | accepted (2026-12-29; the app's first intentional outbound network path; extends the supervised boundary 0013 — the assistant only queues operations; browser-session tool added 2026-12-30 — `action.browser_session` scope, opens the visible window, never enters credentials) |
| [0030](0030-bun-cron-in-process-scheduling.md) | In-process scheduling via `Bun.cron`; OS-level cron registration rejected | accepted (2026-12-31; pending implementation — the `watchtower-digest` and `scheduled-browser-scans` changes build on it; read-only handlers, hard-stop applies, on-startup catch-up) |

Supersession chain for the browser boundary: 0008 (never automated) → 0013
(supervised runs: unfollow, remove-follower, story exclusion) → 0014 (story
inclusion) → 0015 (Close Friends apply) → 0023 (block/unblock). Post audience
was prepared-and-guided throughout, then removed entirely (0022): every
operation type is supervised.

Data-path chain: 0008/0010 (official export canonical) → 0013 (browser fast path
added) → 0017 (browser collection sole data path).

Request-interception carve-out: 0024 amends the browser boundary with an experimental, opt-in,
per-run-consented interception (block the story view-record mutation) — the first
request-interception behavior in the agent. 0025 extends the same carve-out to dm-reading (block
the Direct "Seen" read-receipt mutations). Neither extends the supervised account-changing chain
and neither authorizes stealth / spoofing / proxies / challenge bypass.
