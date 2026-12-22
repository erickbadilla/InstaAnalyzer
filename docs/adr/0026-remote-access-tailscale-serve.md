# ADR 0026: Remote access via `tailscale serve` — the loopback binding contract survives

- **Status:** accepted
- **Date:** 2026-12-20

## Context

The application is local-first and single-user. Its HTTP API binds `127.0.0.1` as a **typed
contract** (`apps/api/src/server.ts`: `readonly host: "127.0.0.1"`), and `LocalSessionGuard` +
`securityPlugin` enforce a loopback `Host`, same-origin mutations, and a per-startup session token on
every `/api` request (security review §1; spec §19). The threat model draws the trust boundary at the
machine: the adversaries are other local processes, web pages that can reach loopback, and the user's
own mistakes — there is no remote attacker to defend against.

The user wants to reach the dashboard from **their own devices** (phone, laptop) away from the host
machine. The existing posture offers no path: the listener is loopback-only, and widening it to a
network interface would break the binding contract and the threat model that depends on it.

The constraints that shape the approach:

- The loopback binding is a security invariant, not an implementation detail — the threat model, the
  CSRF defense, and the token gate all assume the server is reachable only from the machine.
- The dashboard is served same-origin (embedded in the compiled executable), so it is a secure
  context only over HTTPS or localhost. Service workers, PWA install, and Web Push all need a secure
  context.
- The app ships as a single-file executable with no runtime package manager; Tailscale is a system
  VPN requiring user consent and cannot be embedded.
- The app never handles passwords or account credentials (the no-passwords invariant, ADR 0009).

## Decision

- **Expose via `tailscale serve`; the app never binds a non-loopback interface.** Enabling remote
  access runs `tailscale serve --bg --https=443 http://127.0.0.1:<port>`, so `tailscaled` — a trusted
  system component — proxies the tailnet HTTPS endpoint to the app's **existing** loopback port. The
  app's listener is unchanged (`127.0.0.1`); `tailscaled` does the exposure. This amends the
  loopback-only posture: the dashboard becomes reachable from the user's tailnet, but the binding
  contract (and everything that depends on it) survives intact.
- **Tailscale is detected, never shipped.** A `TailscaleClient` port (hexagonal) probes known install
  paths per OS and runs `tailscale status --json` / `tailscale serve`. The adapter is injectable so
  tests run without a real Tailscale. The app never bundles, installs, or auto-updates Tailscale, and
  **never handles Tailscale account credentials** — the setup wizard delegates login to the official
  flow (the no-passwords invariant holds).
- **Remote access is opt-in and off by default.** The enabled state is persisted in
  `application_settings`; when off, all loopback-only behavior is unchanged. Enabling is an explicit
  user action from the dashboard wizard.
- **The security guard gains a tailnet-hostname allowlist.** `LocalSessionGuard` accepts the tailnet
  hostname (from `tailscale status` `Self.DNSName`) in `Host`/`Origin` validation only while remote
  access is on; the token gate and CSRF protection are otherwise unchanged. A non-allowlisted host —
  including a lookalike — is still rejected (the DNS-rebinding defense is intact).
- **Device pairing yields durable, revocable credentials.** A one-time pairing token (short TTL,
  single-use, rate-limited, rendered as a QR + short typed code) is exchanged for a high-entropy
  device credential; only its SHA-256 hash is stored (SQLite, 0600). A paired device credential is an
  **additional** authorization alongside the startup token — checked only when the token is absent,
  accepted only while remote access is on, and the session cookie is never handed to a remote device.
- **No public-internet exposure.** No Tailscale Funnel, no router port-forwarding. The tailnet is the
  user's private network (their own devices); tailnet ACLs are the user's responsibility, and the
  wizard states the exposure explicitly.

## Alternatives considered

1. **Bind the server to the tailnet `100.x` interface IP.** Rejected: plain HTTP on the tailnet is not
   a secure context, so it silently kills PWA install and Web Push; and it forces amending the
   loopback invariant to allow a non-loopback bind, weakening the threat model. `tailscale serve`
   terminates TLS with a trusted certificate for free, which the binding contract does not have to
   give up.
2. **A reverse proxy (Caddy/nginx) on a tailnet interface.** Rejected: it adds a second process to
   manage and certificate handling for the user; `tailscale serve` already does both.
3. **Tailscale Funnel (public internet).** Rejected: the dashboard is a control surface for the
   user's Instagram accounts; exposing it to the public internet is far beyond the user's request and
   widens the attacker set from "their own devices" to "everyone."
4. **A native mobile app (Capacitor).** Deferred: a PWA is the lighter path to "installable on the
   phone"; a native shell is a later upgrade (non-goal of this change).
5. **Pair devices with a long-lived shared secret instead of one-time tokens.** Rejected: a shared
   secret is either persisted (a leak exposes it) or re-entered constantly; the one-time token +
   durable hashed credential gives physical-presence-gated pairing with revocable, leak-safe
   credentials.

## Consequences

- The loopback binding contract (and the threat model, CSRF defense, and token gate that depend on
  it) **survives unchanged** — `tailscaled`, a trusted system component, does the exposure. The app's
  listener host remains the typed `127.0.0.1`.
- The threat model's attacker set **grows** from local processes to devices on the user's tailnet
  (when remote access is on). The security review's threat model and §17 record the amended posture
  and the defenses (hostname allowlist, hashed revocable credentials, rate-limited pairing).
- The app gains a Tailscale integration boundary (detect + serve), a `paired_devices` table, a
  pairing use-case, a remote-access lifecycle use-case, and dashboard pairing/wizard + PWA surfaces.
  All additive and opt-in — rollback is disabling remote access (resetting `tailscale serve`) and
  optionally wiping paired devices; no loopback behavior or stored analytics is affected.
- **Port 443 conflicts surface honestly.** If `tailscale serve` fails (e.g. port 443 already in use),
  the wizard surfaces the error and the conflicting process rather than reporting a false success;
  enable verifies serve is actually proxying before claiming success.
- **MagicDNS disabled → no `Self.DNSName`.** The wizard detects the empty DNS name and links to the
  Tailscale admin console toggle (no trusted-cert hostname without it).
- This does NOT change how operations execute: the remote client is a control surface only —
  operations still run supervised in the visible browser (ADR 0013) with read-back verification, and
  a challenge still hard-stops the run (no auto-retry). The no-passwords, no-stealth, and
  challenge-hard-stop invariants are unchanged.