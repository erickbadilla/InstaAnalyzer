# api-security

## Purpose

InstaAnalyzer runs locally, but its HTTP/WebSocket server must still be secured against
malicious local websites, cross-origin requests, and other local processes. Localhost is
never assumed trusted.

## Requirements

### Requirement: Loopback binding and origin validation

The server SHALL bind to `127.0.0.1` by default, validate `Host` and browser `Origin`
headers, restrict CORS, and protect state-changing routes against CSRF.

#### Scenario: Cross-origin request rejected

- **WHEN** a request arrives with a non-loopback or unvalidated `Origin`/`Host`
- **THEN** the server rejects it and does not process the mutation

### Requirement: Local session authorization

The server SHALL use a securely generated per-startup local session token (or equivalent
authorization) to protect both HTTP and WebSocket mutation interfaces. CORS alone SHALL NOT
be relied on for API protection.

#### Scenario: Unauthenticated mutation

- **WHEN** a state-changing request arrives without the valid startup token
- **THEN** it is refused, and the requirement holds for WebSocket mutations too

### Requirement: No credential or debug leakage

The server SHALL NOT expose Playwright debugging endpoints to the public network and SHALL
NOT leak credentials into logs.

#### Scenario: Debug endpoint

- **WHEN** the browser session runs
- **THEN** no remote-debugging endpoint is reachable off the loopback interface

### Requirement: Input and filesystem safety

The server SHALL validate file inputs, prevent path traversal, and ensure safe application
shutdown.

#### Scenario: Path traversal attempt

- **WHEN** a file input attempts to escape the data directory
- **THEN** it is rejected and logged as a security event