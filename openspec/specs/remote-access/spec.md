# remote-access Specification

## Purpose

Makes the dashboard reachable from the user's own devices over a private Tailscale
tailnet, with a guided setup wizard and QR-based device pairing — without the app ever
binding a non-loopback interface or handling Tailscale account credentials.

## Requirements

### Requirement: Tailscale detection

The app SHALL detect whether Tailscale is installed, running, and logged in by probing
known install locations per host OS and reading `tailscale status`. It SHALL NOT bundle,
install, or auto-update Tailscale itself.

#### Scenario: Tailscale not installed

- **WHEN** no Tailscale install is found at any known location for the host OS
- **THEN** the app reports "not installed" and offers the official download for that OS

#### Scenario: Tailscale connected

- **WHEN** `tailscale status` reports the backend running
- **THEN** the app reads the tailnet hostname and address and reports "connected"

### Requirement: Setup wizard never handles credentials

The setup wizard SHALL guide the user through installing and logging into Tailscale using
only official flows, and SHALL NOT collect, request, or store Tailscale account
credentials.

#### Scenario: Login is delegated

- **WHEN** Tailscale is installed but not logged in
- **THEN** the wizard opens the official login flow and waits, never asking for credentials

### Requirement: Remote mode via tailscale serve

Enabling remote access SHALL configure `tailscaled` to proxy the tailnet HTTPS endpoint to
the app's existing loopback port. The app SHALL remain bound to `127.0.0.1` and SHALL NOT
bind any non-loopback interface.

#### Scenario: Enable remote access

- **WHEN** the user enables remote access while Tailscale is connected
- **THEN** the app configures `tailscale serve` to the loopback port and verifies it is serving

#### Scenario: Serve is not enabled on the tailnet

- **WHEN** the user enables remote access but Serve is not enabled on the tailnet
- **THEN** the enable request fails with the `tailscale serve` error (which carries the tailnet
  enable URL) instead of hanging — the CLI blocks in this state, so the command is bounded by a
  timeout

#### Scenario: App never binds non-loopback

- **WHEN** remote access is enabled
- **THEN** the app's own listener remains on `127.0.0.1`

### Requirement: Remote access is opt-in and off by default

Remote access SHALL be disabled by default and SHALL only be enabled by an explicit user
action. When disabled, all loopback-only behavior is unchanged.

#### Scenario: Default state

- **WHEN** the app starts without remote access enabled
- **THEN** the server binds loopback only and no tailnet endpoint exists

### Requirement: Device pairing

The app SHALL generate a one-time pairing token (short TTL, single-use) rendered as a QR
code and a short human-typeable code. A device SHALL exchange the token for a durable,
revocable device credential.

#### Scenario: Pair via QR

- **WHEN** a device presents a valid, unexpired, unused one-time token
- **THEN** the app issues a device credential and records the device

#### Scenario: Expired or reused token rejected

- **WHEN** a device presents an expired or already-used token
- **THEN** the app refuses the pairing

#### Scenario: Typed-code fallback

- **WHEN** a device cannot scan the QR code
- **THEN** the user can enter the short code to pair

### Requirement: Paired-device management

The app SHALL list paired devices with their last-seen time and SHALL allow the user to
revoke any device credential.

#### Scenario: Revoke a device

- **WHEN** the user revokes a paired device
- **THEN** its credential is invalidated and subsequent requests from it are refused
