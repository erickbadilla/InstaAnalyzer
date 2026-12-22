# Proposal

## Why

The dashboard is loopback-only, so the user can only monitor and drive long-running
operations (unfollow batches, story scans, collection) while sitting at the host machine.
A mobile client would add **no bot-detection risk**: every Instagram-facing request still
originates from the host's visible browser and home IP — the phone is only a remote control
talking to the host's own API. But the current security model (loopback-only binding,
per-startup token, strict loopback Host/Origin validation) has no path for a remote client,
so this needs a deliberate, opt-in amendment rather than a bolt-on.

## What Changes

- **New "Remote Access" dashboard screen** with a Tailscale setup wizard: a state machine
  that detects Tailscale (not installed → installed-not-running → not-logged-in →
  connected), offers one-click next actions, and never handles Tailscale credentials
  (the user logs in through the official flow — the no-passwords invariant holds).
- **Remote mode via `tailscale serve`**: enabling remote access configures `tailscaled` to
  proxy the tailnet HTTPS endpoint to the app's existing `127.0.0.1` port. **The app never
  binds a non-loopback interface** — the loopback binding contract survives; `tailscaled`
  (a trusted system component) does the exposure with a trusted certificate.
- **Device pairing**: the wizard generates a one-time pairing token (short TTL, single-use)
  rendered as a QR code (plus a short human-typeable code as fallback for iOS Safari, which
  lacks `BarcodeDetector`). A phone exchanges the token for a **durable, revocable device
  credential**; the dashboard lists paired devices with last-seen and a revoke control.
- **Auth + origin extension**: the security plugin accepts device credentials alongside the
  per-startup token, and Host/Origin validation accepts the tailnet hostname when remote
  access is enabled. CSRF protection and the token gate otherwise unchanged.
- **Installable PWA**: web app manifest + service worker so the dashboard installs to the
  home screen; **Web Push** for lifecycle notifications (operation completed, challenge
  detected — resume needed) with minimal, D10-safe payloads (no DM text, no usernames).
  Progress stays on the existing WebSocket/SSE channel; push is a notification channel only.
  **Mobile navigation**: the dashboard is navigable on a phone-sized viewport (a bottom tab
  bar), since the sidebar is hidden at phone widths.
- **Docs**: a new ADR amending the loopback-only posture, and a `docs/security/review.md`
  threat-model update (the attacker set grows from "local processes" to "devices on the
  user's tailnet").

**Not breaking**: remote access is opt-in and off by default; loopback behavior, the
per-startup token, and all existing security enforcement are unchanged when it is off.

**Account-changing behavior is NOT added or altered.** Every operation still runs supervised
in the visible browser on the host (ADR 0013) with read-back verification; the remote client
is a control surface only and cannot bypass the browser gate. The challenge hard-stop
invariant is *reinforced* — a remote user cannot see the browser window, so the
challenge-detected push notification becomes the resume signal.

## Capabilities

### New Capabilities

- `remote-access`: Tailscale detection and setup wizard, `tailscale serve` enable/verify/
  reset, device pairing (one-time token → durable credential), paired-device management
  (list/revoke), and tailnet Host/Origin acceptance.
- `mobile-pwa`: installable PWA (manifest, service worker), Web Push subscription
  management, host-side push sender, the notification payload policy (event class +
  counts only; no sensitive content), and phone-sized-viewport navigation (bottom tab
  bar; wide content scrolls in its own container).

### Modified Capabilities

- `api-security`: the origin-validation requirement gains tailnet-hostname acceptance when
  remote access is enabled; the local-session-authorization requirement gains device
  credentials as an additional authorization mechanism alongside the per-startup token.
- `dashboard`: the required-screens list gains the Remote Access screen.

## Impact

- **`apps/api`**: security plugin (host/origin/token extension), new pairing + remote-access
  routes, `tailscale` CLI integration (detection, `serve` enable/verify), push sender.
- **`apps/dashboard`**: new Remote Access screen (wizard, QR, paired-devices list), PWA
  manifest + service worker, push-subscription UI.
- **`packages/infrastructure`**: Tailscale detection/CLI wrapper (known install paths per OS,
  `status --json` parsing), device-credential store (hashed, 0600).
- **External dependencies**: Tailscale is **detected, never bundled** (it is a system VPN
  requiring user consent); Web Push uses the OS push services (FCM/Mozilla) outbound-only.
- **Docs**: new ADR (loopback-posture amendment), `docs/security/review.md` threat-model
  update, `doc-sync` pass over the module-status table and docs index.
- **Tests**: hermetic API tests for pairing/origin/device-credential flows (no real
  Tailscale needed — the CLI wrapper is injectable); PWA/push verified by manifest +
  subscription-contract tests.
