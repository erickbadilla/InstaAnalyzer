# Design

## Context

See proposal.md — Why. The constraints that shape the approach:

- The API server binds `127.0.0.1` as a **typed contract** (`apps/api/src/server.ts`:
  `readonly host: "127.0.0.1"`), and `apps/api/src/plugins/security.ts` enforces loopback
  `Host`, same-origin mutations, and a per-startup session token on every `/api` request.
- The dashboard is served same-origin (embedded in the compiled executable via
  `resolveStaticDir`), so it is a secure context only when served over HTTPS or localhost.
- SQLite (`bun:sqlite`) is the source of truth for durable state; data files are 0700/0600.
- The app ships as a single-file executable (ADR 0019/0020) with the dashboard and the
  Playwright agent embedded; there is no runtime package manager.
- Every account-changing operation runs supervised in the visible browser (ADR 0013) with
  read-back verification; a challenge hard-stops the run.

## Goals / Non-Goals

**Goals:**

- Reach the dashboard from the user's own devices over a private Tailscale tailnet, with the
  app's own listener staying on `127.0.0.1`.
- Pair devices with a QR (plus typed-code fallback) that yields a durable, revocable
  credential.
- Ship an installable PWA with lifecycle push notifications (operation completed, challenge
  detected) carrying minimal, D10-safe payloads.
- Keep remote access opt-in and off by default; loopback behavior unchanged when off.

**Non-Goals:**

- No native app (Capacitor) in this change — PWA only; a native shell is a later upgrade.
- No public-internet exposure (no Tailscale Funnel, no router port-forwarding).
- No bundling, auto-install, or auto-update of Tailscale; it is detected, not shipped.
- No push for progress updates — progress stays on the existing WebSocket/SSE channel.
- No change to how operations execute (still supervised, ADR 0013) or to Instagram-facing
  behavior; the remote client is a control surface only.
- No multi-user or multi-tailnet support.

## Decisions

### D1 — Expose via `tailscale serve`, never bind a non-loopback interface

Enabling remote access runs `tailscale serve` so `tailscaled` proxies the tailnet HTTPS
endpoint to the app's existing `127.0.0.1` port. The app's listener is unchanged.

**Why:** (a) the loopback binding contract survives intact — `tailscaled`, a trusted system
component, does the exposure; (b) `tailscale serve` terminates TLS with a trusted certificate
for `https://<host>.<tailnet>.ts.net` for free, which is **required** because service workers,
PWA install, and Web Push all need a secure context; (c) no certificate management for the
user.

**Alternative considered:** bind the server to the tailnet `100.x` interface IP. Rejected —
plain HTTP on the tailnet is not a secure context, so it silently kills PWA install and Web
Push, and it forces amending the loopback invariant to allow a non-loopback bind.

### D2 — Integrate Tailscale by shelling out to the `tailscale` CLI

A `TailscaleClient` port (hexagonal: domain interface, infrastructure adapter) probes known
install paths per OS and runs `tailscale status --json` / `tailscale serve`. The adapter is
injectable so tests run without a real Tailscale.

**Why:** the app is Bun/TypeScript; there is no official TS SDK for `tsnet` (Go). Shelling out
matches the existing Playwright co-process pattern and keeps Tailscale a detected external
dependency (it is a system VPN requiring user consent — it cannot be embedded).

**Detection paths:** macOS `/Applications/Tailscale.app/Contents/MacOS/Tailscale`; Windows
`C:\Program Files\Tailscale\tailscale.exe` (+ user-level path); Linux `tailscale` on PATH /
`/usr/bin/tailscale`. GUI-launched apps do not inherit the shell PATH, so known paths are
probed explicitly.

**Command timeout:** every CLI invocation is bounded by a timeout. `tailscale serve` blocks
indefinitely when Serve is not enabled on the tailnet — it prints a "Serve is not enabled… visit
<URL>" hint to **stdout** and then waits for the user to flip the tailnet toggle. Without a bound
the enable request would hang forever (the browser sees `ERR_EMPTY_RESPONSE`); the timeout kills
the blocking command and surfaces the CLI's own hint (with the enable URL) as an error instead.
Because the hint rides stdout, `enableServe` reads stdout (falling back to stderr) for its message.

### D3 — Device credentials are hashed and stored in SQLite

A `paired_devices` table stores `id`, `label`, `credential_hash` (SHA-256 of the issued
credential), `created_at`, `last_seen_at`, `revoked_at`. The plaintext credential is shown to
the device once at claim time and never persisted.

**Why:** credentials are durable across restarts, so they need persistence; SQLite is the
repo's source of truth for durable state and is already 0600. Storing only a hash means a DB
leak does not expose usable credentials. The issued credential is high-entropy (unlike the
short pairing token).

**Alternative considered:** a separate 0600 secrets file. Rejected for consistency with the
SQLite-as-source-of-truth pattern; the hash makes co-location safe.

### D4 — Pairing tokens are ephemeral, single-use, short-TTL

A pairing token is generated on demand (wizard "Pair device"), held in memory with a ~3-minute
TTL, and consumed on claim. It is never persisted.

**Why:** pairing is a brief, physical-presence-gated act (the QR is only visible on the host
dashboard). In-memory + single-use + TTL + rate-limiting on the claim endpoint is sufficient;
a restart mid-pairing just means regenerating the QR. The short typed-code fallback is safe
because the token is single-use and TTL-bound, and the credential it unlocks is high-entropy.

### D5 — The QR encodes the dashboard URL with the token in the fragment

The pairing QR encodes `https://<tailnet-host>/#pair=<token>`. Scanning it opens the dashboard
on the phone; the dashboard reads the fragment and POSTs the token to `/api/pairing/claim`.
QR rendering is client-side (a small dashboard dependency), so the server generates no images.

**Why:** the fragment is never sent to the server, so the token does not appear in server
access logs; the claim carries it in the POST body. One QR both opens and pairs the phone.
The dashboard also displays the token as a short typed code for iOS Safari (no
`BarcodeDetector`).

### D6 — Web Push is a notification channel, not a progress channel

The host generates a VAPID key pair (private key stored 0600, public key embedded in the PWA
config). On operation terminal-state and challenge-detected events, the host sends a push to
each subscribed device via the OS push service (FCM/Mozilla), outbound-only. Payloads carry
event class + aggregate counts only.

**Why:** push reaches a closed/backgrounded app (the only reliable channel on iOS), and it does
not depend on the tunnel being up at notification time. It complements — never replaces — the
WebSocket/SSE progress channel.

**Relationship to the operations spec:** the operations requirement "no external messaging
service (no Redis/Kafka/RabbitMQ/cloud queue)" governs the **progress pipeline**. Web Push is
an OS-level notification service used only for lifecycle alerts, not progress; the two channels
are orthogonal, so the operations constraint is not violated. (Confirmed by review — see Open
Questions, resolved 2026-12-21.)

### D7 — The security guard gains a tailnet-hostname allowlist

`LocalSessionGuard` accepts an optional set of allowed remote hostnames, populated when remote
access is enabled (from `tailscale status` `Self.DNSName`). `verifyHost`/`verifyOrigin` accept
loopback **or** an allowlisted tailnet hostname; the token gate and CSRF protection are
otherwise unchanged. Device credentials are accepted as an additional authorization when remote
access is enabled.

**How a device presents its credential:** the `x-igpm-device` header (the normal path — the
dashboard's fetch wrapper attaches it to every request). Because `<img>`/`<video>` sources cannot
send headers, a paired device's credential also rides the `device` query param — but **for reads
only** (`GET`), mirroring the session token's existing query support for media (security review
§15). A persistent credential never rides a state-changing request URL, so mutations require the
header. The dashboard appends the credential only to `/api/`-prefixed URLs (same origin), so it
never reaches an external host.

### D8 — Mobile navigation: a bottom tab bar at phone widths

At phone widths the existing `@media (max-width: 800px)` rule hides the sidebar — the only
navigation — leaving the dashboard tiles as one-way links into modules. The phone layout gains a
fixed **bottom tab bar** with the primary destinations (Dashboard, Relationships, Operations,
Privacy, More); the remaining destinations live under "More". The desktop sidebar is unchanged.

**Why:** a bottom tab bar is the native-feeling pattern for a PWA driven from a phone — always
visible, thumb-reachable, one tap per navigation. A hamburger drawer reuses the sidebar but costs
an extra tap and hides the nav behind a gesture. The tab bar is additive: the desktop layout and
the sidebar are untouched.

## Risks / Trade-offs

- [`tailscale serve` exposes the dashboard to **every device on the tailnet**, not just the
  paired phone] → the wizard states this explicitly; tailnet ACLs are the user's
  responsibility. Device credentials still gate the API.
- [Port 443 already in use → `tailscale serve` fails] → the wizard surfaces the error and the
  conflicting process rather than reporting a false success.
- [MagicDNS disabled → no `Self.DNSName`, no trusted-cert hostname] → the wizard detects the
  empty DNS name and links to the Tailscale admin console toggle.
- [Push requires outbound internet from the host to the push service] → acceptable (the host
  already has internet); documented as a dependency.
- [A challenge hard-stops a run while the user is remote and cannot see the browser window] →
  the challenge-detected push notification is the resume signal; the run still hard-stops and
  never auto-retries (invariant preserved).
- [Device credential or pairing token leakage] → credentials stored hashed; both are covered by
  the existing log-redaction rules; the claim endpoint is rate-limited.
- [PWA degrades if the user disables `tailscale serve` but keeps a stale install] → the PWA
  simply cannot reach the host; no data loss, and re-enabling serve restores it.

## Migration Plan

Additive and opt-in — no existing data or behavior migrates. Remote access is off by default;
enabling it configures `tailscale serve` and creates the `paired_devices` table. Rollback is
disabling remote access (resetting `tailscale serve`) and optionally wiping paired devices; no
loopback behavior or stored analytics is affected.

## Open Questions (resolved 2026-12-21)

- **Per-event-type push opt-in** — *Resolved: a global toggle ships now; per-type opt-in is a
  follow-up.* Reviewing the change surfaced that the client-side push flow was missing entirely
  (the backend sender + subscription endpoints existed, but nothing on the device ever subscribed
  and `sw.js` had no `push` listener), so the mobile-pwa spec's push scenarios could not function
  end-to-end. Task 9 built the device side — permission request, PushManager subscribe/unsubscribe,
  the service-worker `push` listener, and a single **global** enable/disable toggle on the Remote
  Access screen (paired-device-gated). Per-type opt-in (e.g. suppressing challenge alerts) stays
  deferred: the global toggle is the v1, and a per-event preference can follow.
- **CLI surface for remote access** — *Resolved: deferred.* This change is dashboard-centric; the
  Remote Access screen is the primary surface (QR pairing is inherently visual). A CLI wrapper
  (`instaanalyzer remote enable/disable/status`) is recorded as a follow-up change.
- **Web Push vs. the operations spec's "no external messaging service" wording** — *Resolved: no
  conflict, no amendment.* The operations requirement governs the **progress pipeline** ("Progress
  SHALL use WebSocket or SSE … with no external messaging service"); Web Push is an orthogonal
  OS-level **notification** channel used only for lifecycle alerts, and the mobile-pwa spec keeps
  progress on the local channel ("progress updates flow over WebSocket/SSE, not push"). The two are
  independent, so the operations spec wording is unchanged.
