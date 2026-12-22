# Tasks

## 1. Tailscale detection adapter

- [x] 1.1 Define the `TailscaleClient` port (detect status, read `status --json`, enable/verify/reset `serve`) in `packages/application/src/ports.ts`; verify `bun run typecheck` passes
- [x] 1.2 Implement the infrastructure adapter in `packages/infrastructure/src/tailscale/client.ts` (known install paths per OS, `status --json` parsing, `serve` commands, injectable command runner); verify unit tests with a fake CLI cover not-installed / running / needs-login / serve-failure

## 2. Device pairing backend

- [x] 2.1 Add migration v12 creating the `paired_devices` table (id, label, credential_hash, created_at, last_seen_at, revoked_at) in `packages/infrastructure/src/database/migrations.ts`; verify the migration applies cleanly and is idempotent
- [x] 2.2 Implement `packages/infrastructure/src/database/paired-device-repo.ts` (issue hashed credential, verify, list with last-seen, revoke); verify repo unit tests cover issue/verify/revoke/list
- [x] 2.3 Add the pairing use-case in `packages/application/src/use-cases/` (generate one-time token with short TTL + single-use, claim → durable credential, revoke); verify use-case tests cover TTL expiry, single-use, and expired/reused-token rejection
- [x] 2.4 Add the API module `apps/api/src/modules/remote-access.ts` (`POST /api/pairing/session`, `POST /api/pairing/claim`, `GET /api/paired-devices`, `DELETE /api/paired-devices/:id`) with rate-limiting on claim; verify hermetic integration tests for each route

## 3. Security guard extension

- [x] 3.1 Extend `LocalSessionGuard` in `packages/infrastructure/src/security/local-auth.ts` with a tailnet-hostname allowlist and device-credential acceptance; verify unit tests for host/origin/token/device-credential branches
- [x] 3.2 Wire the allowlist and device credentials into `apps/api/src/plugins/security.ts`; verify hermetic API tests: tailnet origin accepted when remote access is on, device credential authorizes a mutation, revoked credential refused, loopback behavior unchanged when off
- [x] 3.3 Update the threat model in `docs/security/review.md` (attacker set grows from local processes to devices on the user's tailnet); verify the section reads consistently with the amended posture

## 4. Remote mode lifecycle

- [x] 4.1 Implement the remote-access enable/disable service (run `tailscale serve` to the loopback port, verify it is serving, reset on disable; off by default) in `packages/application/src/use-cases/` + `packages/infrastructure/src/tailscale/`; verify use-case tests with a fake CLI cover enable-verify, disable-reset, and a port-443 conflict surfacing an error
- [x] 4.2 Write a new ADR in `docs/adr/` amending the loopback-only posture (expose via `tailscale serve`; the app never binds a non-loopback interface) and add it to the `docs/adr/README.md` index; verify the ADR is indexed and cites the governing decisions
- [x] 4.3 Wire remote-access state into app deps/lifecycle (`apps/api/src/deps.ts`, `apps/api/src/server.ts`) so it is off by default and the listener stays `127.0.0.1`; verify the server starts loopback-only by default via an integration test

## 5. Dashboard Remote Access screen

- [x] 5.1 Add the QR rendering dependency and build `apps/dashboard/src/screens/RemoteAccess.tsx` (wizard state machine, pairing QR + typed-code fallback, paired-devices list with revoke); verify component/render tests cover each wizard state and the revoke action
- [x] 5.2 Add Remote Access to the sidebar navigation and English/Spanish i18n (`apps/dashboard/src/app/`, `apps/dashboard/src/i18n/`); verify the screen is reachable from the nav and both locales have the keys

## 6. PWA and Web Push

- [x] 6.1 Add the web app manifest and service worker registration to the dashboard build (`apps/dashboard/`); verify the manifest is served and the service worker registers in a test
- [x] 6.2 Add the Web Push dependency, VAPID key generation + 0600 storage, and push-subscription endpoints in `apps/api/src/modules/`; verify unit tests cover key generation and subscription storage
- [x] 6.3 Implement the host-side push sender (outbound to the OS push service) and hook it to operation terminal-state and challenge-detected events; verify unit tests assert payloads carry only event class + counts and contain no usernames or DM text

## 7. Integration and docs consistency

- [x] 7.1 Run the full gate (`bun install && bun run typecheck && bun run lint && bun test --parallel && bun run build`); verify it passes end to end
- [x] 7.2 Run the `doc-sync` pass (module-status table, `docs/README.md` index, `AGENTS.md`); verify the docs agree with each other and with the code

## 8. Mobile navigation

- [x] 8.1 Add a phone-sized-viewport navigation control (bottom tab bar: primary destinations + "More") to the dashboard layout (`apps/dashboard/src/components/layout.tsx`, `apps/dashboard/src/styles.css`); verify component tests cover the control rendering and navigating to each primary destination
- [x] 8.2 Verify wide content (tables, lists, tabs) scrolls within its container at phone widths with no page-level horizontal overflow, and the desktop layout is unchanged; verify the full gate passes

## 9. Client-side push flow

- [x] 9.1 Add the client-side Web Push library (`apps/dashboard/src/lib/push.ts`): notification-permission request, PushManager subscribe/unsubscribe, base64url VAPID-key decoding, subscription serialization, and a combined status read; add the push hooks (vapid-public-key query, subscribe/unsubscribe mutations) to `apps/dashboard/src/lib/queries.ts`; verify unit tests with fakes cover subscribe / unsubscribe / denied / unsupported
- [x] 9.2 Add the service-worker `push` + `notificationclick` listeners to `apps/dashboard/public/sw.js`, showing a lifecycle notification whose text carries the event class and aggregate counts only (no usernames, no DM text)
- [x] 9.3 Add the notifications toggle UI (a paired-device-gated card on the Remote Access screen: enable / disable, with denied + unsupported states) and English/Spanish i18n; verify component tests cover rendering and the enable/disable flow
- [x] 9.4 Run the full gate (`bun install && bun run typecheck && bun run lint && bun test --parallel && bun run build`); verify it passes end to end

## Workflow follow-up

- [x] Resolve the design's open questions before archive — **done 2026-12-21** (recorded in `design.md` → "Open Questions (resolved)"): (1) the client-side push flow was missing, so task 9 built it with a global enable/disable toggle (per-type opt-in deferred); (2) a CLI surface for remote access is deferred to a follow-up change; (3) Web Push does not conflict with the operations spec's "no external messaging service" wording (the constraint governs the progress pipeline; push is an orthogonal notification channel) — no amendment.
- Archive the change once the project's review requirements are satisfied, and verify the archived result.

## Resume notes

- **Just completed:** task 9 (client-side push flow) + the design's open questions — the change is
  now 25/25.
  - **Why task 9 exists:** resolving open question #1 surfaced that the client-side push flow was
    missing entirely — the backend sender + subscription endpoints (tasks 6.2/6.3) existed, but
    nothing on the device ever subscribed (`PushManager.requestPermission` / `/api/push/subscribe`
    were never called) and `sw.js` had no `push` listener, so the mobile-pwa spec's push scenarios
    could not function end-to-end. The user chose to build it now.
  - **9.1** — `apps/dashboard/src/lib/push.ts`: permission request, PushManager subscribe /
    unsubscribe, base64url VAPID-key decoding, subscription serialization (`toJSON()` → the
    `{endpoint, keys:{p256dh, auth}}` shape `web-push` sends with), and a combined `getPushStatus()`
    read. Push hooks in `queries.ts` (`usePushStatus` query + enable/disable mutations). Tests
    (`tests/push.test.ts`, 18) cover subscribe / unsubscribe / denied / unsupported / reuse /
    failure with configurable `serviceWorker` / `PushManager` / `Notification` fakes.
  - **9.2** — `sw.js` `push` + `notificationclick` listeners: the notification text carries the
    event class + aggregate counts only (en/es via a best-effort `navigator.language` check), never
    usernames or DM text; a tap focuses/opens the dashboard.
  - **9.3** — `NotificationsCard` (`components/notifications-card.tsx`), a paired-device-gated card
    on the Remote Access screen (renders nothing on the host — the subscribe endpoint requires the
    device credential). Enable / disable with denied + unsupported states; en/es i18n. All async
    state flows through react-query (no effect-driven setState — the `react-hooks/set-state-in-effect`
    rule is enforced). Tests (`tests/notifications-card.test.tsx`, 6) cover the render states + the
    enable flow. **Test note:** `localStorage` is shared across test files (host-realm DOM globals),
    so the card tests clear the device credential in `beforeEach` to avoid a leak from an earlier
    file.
  - **Open questions resolved** (recorded in `design.md`): global push toggle ships now / per-type
    opt-in deferred; CLI surface deferred; Web Push confirmed orthogonal to the operations spec's
    "no external messaging service" wording (no amendment).
  - Full gate passed (typecheck, lint, **1035 tests**, build).
- **Next session, do FIRST:** `bunx openspec archive remote-access` (pending the user's go-ahead),
  then re-run `doc-sync` — the module-status row flips to `implemented` + `openspec/specs/
  remote-access/`, and `docs/README.md` gains the `remote-access`/`mobile-pwa` capability entries.
- **Note:** the phone-side `#pair=` fragment claim flow (design D5) — required by design but not
  explicitly tasked — is now **implemented** (the "Session required" gate bug): `PairingClaim`
  exchanges the token for a device credential, `App` renders it before the gate, the gate accepts a
  device credential (`hasSession`), a revoked credential words the gate for a phone, and the
  security guard accepts the device credential via `?device=` for GET media (design D7). Covered by
  dashboard + guard tests.
- The security invariants in `AGENTS.md` are absolute — the app must never bind a non-loopback interface and must never handle Tailscale credentials.
