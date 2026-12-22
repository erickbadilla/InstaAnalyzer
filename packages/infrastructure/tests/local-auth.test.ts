import { describe, expect, test } from "bun:test";

import type { PairedDevice } from "@instaanalyzer/application";

import {
  LocalSessionGuard,
  DEVICE_CREDENTIAL_HEADER,
  type DeviceCredentialVerifier,
} from "../src/security/local-auth";

function request(method: string, url: string, headers: Record<string, string> = {}): Request {
  return new Request(url, { method, headers });
}

describe("LocalSessionGuard", () => {
  const guard = new LocalSessionGuard({ port: 4321, protocol: "http" }, "test-token-123");

  test("verifies the token from the header", () => {
    expect(
      guard.verifyToken(
        request("GET", "http://127.0.0.1:4321/api/health", {
          "x-igpm-session": "test-token-123",
        }),
      ),
    ).toBe(true);
  });

  test("verifies the token from the query string", () => {
    expect(guard.verifyToken(request("GET", "http://127.0.0.1:4321/?token=test-token-123"))).toBe(
      true,
    );
  });

  test("verifies the token from a cookie", () => {
    expect(
      guard.verifyToken(
        request("GET", "http://127.0.0.1:4321/api/health", {
          cookie: "igpm_session=test-token-123",
        }),
      ),
    ).toBe(true);
  });

  test("rejects a wrong token", () => {
    expect(
      guard.verifyToken(
        request("GET", "http://127.0.0.1:4321/api/health", {
          "x-igpm-session": "wrong-token",
        }),
      ),
    ).toBe(false);
  });

  test("rejects a missing token", () => {
    expect(guard.verifyToken(request("GET", "http://127.0.0.1:4321/api/health"))).toBe(false);
  });

  test("accepts localhost and 127.0.0.1 host headers", () => {
    expect(
      guard.verifyHost(request("GET", "http://localhost:4321/x", { host: "localhost:4321" })),
    ).toBe(true);
    expect(
      guard.verifyHost(request("GET", "http://127.0.0.1:4321/x", { host: "127.0.0.1:4321" })),
    ).toBe(true);
  });

  test("rejects DNS-rebinding style host headers", () => {
    expect(
      guard.verifyHost(
        request("GET", "http://4321.localhost.evil.com/", { host: "4321.localhost.evil.com" }),
      ),
    ).toBe(false);
    expect(guard.verifyHost(request("GET", "http://example.com/", { host: "example.com" }))).toBe(
      false,
    );
  });

  test("same-origin mutations pass origin checks", () => {
    expect(
      guard.verifyOrigin(
        request("POST", "http://127.0.0.1:4321/api/accounts", {
          origin: "http://localhost:4321",
        }),
      ),
    ).toBe(true);
  });

  test("cross-origin mutations are rejected", () => {
    expect(
      guard.verifyOrigin(
        request("POST", "http://127.0.0.1:4321/api/accounts", {
          origin: "http://evil.example",
        }),
      ),
    ).toBe(false);
    expect(
      guard.verifyOrigin(
        request("DELETE", "http://127.0.0.1:4321/api/accounts/1", {
          origin: "http://localhost:9999",
        }),
      ),
    ).toBe(false);
  });

  test("a different loopback port is not same-origin", () => {
    // Another service on localhost:80 is a *different* origin than this
    // server on :4321, even though both are loopback. (The session token
    // still gates everything; this keeps the origin rule honest.)
    expect(
      guard.verifyOrigin(
        request("POST", "http://127.0.0.1:4321/api/accounts", {
          origin: "http://localhost:80",
        }),
      ),
    ).toBe(false);
    // An origin written without an explicit port means the protocol default
    // (80 for http), which is also not our binding.
    expect(
      guard.verifyOrigin(
        request("POST", "http://127.0.0.1:4321/api/accounts", {
          origin: "http://127.0.0.1",
        }),
      ),
    ).toBe(false);
    // ...and a guard that *does* bind port 80 accepts the implicit-port form.
    const port80 = new LocalSessionGuard({ port: 80, protocol: "http" }, "test-token-123");
    expect(
      port80.verifyOrigin(
        request("POST", "http://127.0.0.1:80/api/accounts", {
          origin: "http://127.0.0.1",
        }),
      ),
    ).toBe(true);
  });

  test("non-browser clients (no Origin) are allowed past origin checks", () => {
    expect(guard.verifyOrigin(request("POST", "http://127.0.0.1:4321/api/accounts"))).toBe(true);
  });

  test("malformed origins are rejected", () => {
    expect(
      guard.verifyOrigin(
        request("POST", "http://127.0.0.1:4321/api/accounts", {
          origin: "not a url at all",
        }),
      ),
    ).toBe(false);
  });

  test("generated tokens are 64 hex chars and unique", () => {
    const a = new LocalSessionGuard({ port: 1, protocol: "http" });
    const b = new LocalSessionGuard({ port: 1, protocol: "http" });
    expect(a.sessionToken).toMatch(/^[0-9a-f]{64}$/);
    expect(a.sessionToken).not.toBe(b.sessionToken);
  });
});

// ---------------------------------------------------------------------------
// Remote access (spec `remote-access`; design D7): tailnet hostnames + device
// credentials. Loopback behavior is unchanged when remote access is off.
// ---------------------------------------------------------------------------

describe("LocalSessionGuard remote access", () => {
  const TAILNET_HOST = "my-host.tailnet-name.ts.net";

  function makeGuard(): LocalSessionGuard {
    return new LocalSessionGuard({ port: 4321, protocol: "http" }, "test-token-123");
  }

  function device(id: string): PairedDevice {
    return {
      id,
      label: "Test device",
      createdAt: "2026-01-01T00:00:00.000Z",
      lastSeenAt: null,
      revokedAt: null,
    };
  }

  /** A verifier that accepts exactly one credential. */
  function verifierFor(credential: string, deviceId = "dev-1"): DeviceCredentialVerifier {
    return async (presented) => (presented === credential ? device(deviceId) : null);
  }

  test("remote access is off by default", () => {
    const guard = makeGuard();
    expect(guard.remoteAccessEnabled).toBe(false);
    expect(guard.remoteHostnamesList).toEqual([]);
  });

  test("setRemoteHostnames lowercases and drops empties", () => {
    const guard = makeGuard();
    guard.setRemoteHostnames([TAILNET_HOST, "", "  "]);
    expect(guard.remoteHostnamesList).toEqual([TAILNET_HOST]);
    expect(guard.remoteAccessEnabled).toBe(true);
  });

  test("verifyHost accepts an allowlisted tailnet hostname when remote access is on", () => {
    const guard = makeGuard();
    guard.setRemoteHostnames([TAILNET_HOST]);
    expect(
      guard.verifyHost(request("GET", `https://${TAILNET_HOST}/`, { host: TAILNET_HOST })),
    ).toBe(true);
    // With an explicit port too.
    expect(
      guard.verifyHost(request("GET", `https://${TAILNET_HOST}:443/`, { host: `${TAILNET_HOST}:443` })),
    ).toBe(true);
  });

  test("verifyHost still rejects non-allowlisted hosts when remote access is on", () => {
    const guard = makeGuard();
    guard.setRemoteHostnames([TAILNET_HOST]);
    // DNS-rebinding style: a host that merely contains the tailnet name.
    expect(
      guard.verifyHost(
        request("GET", "http://evil.com/", { host: `${TAILNET_HOST}.evil.com` }),
      ),
    ).toBe(false);
    expect(guard.verifyHost(request("GET", "http://example.com/", { host: "example.com" }))).toBe(
      false,
    );
  });

  test("verifyHost rejects the tailnet hostname when remote access is off", () => {
    const guard = makeGuard(); // no setRemoteHostnames
    expect(
      guard.verifyHost(request("GET", `https://${TAILNET_HOST}/`, { host: TAILNET_HOST })),
    ).toBe(false);
    // Loopback still works.
    expect(
      guard.verifyHost(request("GET", "http://127.0.0.1:4321/x", { host: "127.0.0.1:4321" })),
    ).toBe(true);
  });

  test("verifyOrigin accepts a tailnet https origin on 443 when remote access is on", () => {
    const guard = makeGuard();
    guard.setRemoteHostnames([TAILNET_HOST]);
    // Implicit port (443 is the https default).
    expect(
      guard.verifyOrigin(
        request("POST", `https://${TAILNET_HOST}/api/accounts`, {
          origin: `https://${TAILNET_HOST}`,
        }),
      ),
    ).toBe(true);
    // Explicit :443.
    expect(
      guard.verifyOrigin(
        request("POST", `https://${TAILNET_HOST}:443/api/accounts`, {
          origin: `https://${TAILNET_HOST}:443`,
        }),
      ),
    ).toBe(true);
  });

  test("verifyOrigin rejects a tailnet origin over http or a wrong port", () => {
    const guard = makeGuard();
    guard.setRemoteHostnames([TAILNET_HOST]);
    // Plain http is not a secure context (design D1) — rejected.
    expect(
      guard.verifyOrigin(
        request("POST", `http://${TAILNET_HOST}/api/accounts`, {
          origin: `http://${TAILNET_HOST}`,
        }),
      ),
    ).toBe(false);
    // A non-443 port is rejected.
    expect(
      guard.verifyOrigin(
        request("POST", `https://${TAILNET_HOST}:8443/api/accounts`, {
          origin: `https://${TAILNET_HOST}:8443`,
        }),
      ),
    ).toBe(false);
  });

  test("verifyOrigin rejects a non-allowlisted origin when remote access is on", () => {
    const guard = makeGuard();
    guard.setRemoteHostnames([TAILNET_HOST]);
    expect(
      guard.verifyOrigin(
        request("POST", "https://evil.example/api/accounts", { origin: "https://evil.example" }),
      ),
    ).toBe(false);
    // Loopback same-origin still passes.
    expect(
      guard.verifyOrigin(
        request("POST", "http://127.0.0.1:4321/api/accounts", {
          origin: "http://localhost:4321",
        }),
      ),
    ).toBe(true);
  });

  test("verifyDeviceCredential accepts a valid credential when remote access is on", async () => {
    const guard = makeGuard();
    guard.setRemoteHostnames([TAILNET_HOST]);
    guard.setDeviceVerifier(verifierFor("good-credential"));
    const result = await guard.verifyDeviceCredential(
      request("POST", `https://${TAILNET_HOST}/api/accounts`, {
        [DEVICE_CREDENTIAL_HEADER]: "good-credential",
      }),
    );
    expect(result).not.toBeNull();
    expect(result!.id).toBe("dev-1");
  });

  test("verifyDeviceCredential rejects a wrong or missing credential", async () => {
    const guard = makeGuard();
    guard.setRemoteHostnames([TAILNET_HOST]);
    guard.setDeviceVerifier(verifierFor("good-credential"));
    // Wrong credential → verifier returns null.
    expect(
      await guard.verifyDeviceCredential(
        request("POST", `https://${TAILNET_HOST}/api/accounts`, {
          [DEVICE_CREDENTIAL_HEADER]: "bad-credential",
        }),
      ),
    ).toBeNull();
    // Missing header → null (no verifier call).
    expect(
      await guard.verifyDeviceCredential(request("POST", `https://${TAILNET_HOST}/api/accounts`)),
    ).toBeNull();
  });

  test("verifyDeviceCredential is refused when remote access is off", async () => {
    const guard = makeGuard();
    // A verifier is set, but remote access is off (no allowlisted hostname):
    // defense in depth — a stale verifier can never authorize a device.
    guard.setDeviceVerifier(verifierFor("good-credential"));
    expect(
      await guard.verifyDeviceCredential(
        request("POST", "http://127.0.0.1:4321/api/accounts", {
          [DEVICE_CREDENTIAL_HEADER]: "good-credential",
        }),
      ),
    ).toBeNull();
  });

  test("verifyDeviceCredential accepts a valid credential via the device query param (GET media)", async () => {
    const guard = makeGuard();
    guard.setRemoteHostnames([TAILNET_HOST]);
    guard.setDeviceVerifier(verifierFor("good-credential"));
    // `<img>`/`<video>` cannot send headers, so a paired device's credential
    // rides the query string for reads (design D7 — mirrors the session
    // token's query support for media).
    const result = await guard.verifyDeviceCredential(
      request("GET", `https://${TAILNET_HOST}/api/avatars/x.webp?device=good-credential`),
    );
    expect(result).not.toBeNull();
    expect(result!.id).toBe("dev-1");
  });

  test("verifyDeviceCredential does not accept the device query param on mutations", async () => {
    const guard = makeGuard();
    guard.setRemoteHostnames([TAILNET_HOST]);
    guard.setDeviceVerifier(verifierFor("good-credential"));
    // A persistent credential never rides a state-changing request URL —
    // mutations require the header (the dashboard's fetch wrapper sets it).
    expect(
      await guard.verifyDeviceCredential(
        request("POST", `https://${TAILNET_HOST}/api/accounts?device=good-credential`),
      ),
    ).toBeNull();
  });

  test("verifyDeviceCredential prefers the header over the query param", async () => {
    const guard = makeGuard();
    guard.setRemoteHostnames([TAILNET_HOST]);
    guard.setDeviceVerifier(verifierFor("good-credential"));
    // The header is the normal path; the query param is the media fallback.
    // A bad query credential must not override a good header credential.
    const result = await guard.verifyDeviceCredential(
      request("GET", `https://${TAILNET_HOST}/api/avatars/x.webp?device=bad-credential`, {
        [DEVICE_CREDENTIAL_HEADER]: "good-credential",
      }),
    );
    expect(result).not.toBeNull();
  });

  test("verifyDeviceCredential is refused when no verifier is set", async () => {
    const guard = makeGuard();
    guard.setRemoteHostnames([TAILNET_HOST]);
    // No setDeviceVerifier.
    expect(
      await guard.verifyDeviceCredential(
        request("POST", `https://${TAILNET_HOST}/api/accounts`, {
          [DEVICE_CREDENTIAL_HEADER]: "good-credential",
        }),
      ),
    ).toBeNull();
  });

  test("clearing the allowlist disables remote access (loopback unchanged)", async () => {
    const guard = makeGuard();
    guard.setRemoteHostnames([TAILNET_HOST]);
    guard.setDeviceVerifier(verifierFor("good-credential"));
    expect(guard.remoteAccessEnabled).toBe(true);
    // Disable: clear the allowlist (the lifecycle also clears the verifier).
    guard.setRemoteHostnames([]);
    expect(guard.remoteAccessEnabled).toBe(false);
    expect(
      guard.verifyHost(request("GET", `https://${TAILNET_HOST}/`, { host: TAILNET_HOST })),
    ).toBe(false);
    expect(
      await guard.verifyDeviceCredential(
        request("POST", `https://${TAILNET_HOST}/api/accounts`, {
          [DEVICE_CREDENTIAL_HEADER]: "good-credential",
        }),
      ),
    ).toBeNull();
    // Loopback host still accepted.
    expect(
      guard.verifyHost(request("GET", "http://localhost:4321/x", { host: "localhost:4321" })),
    ).toBe(true);
  });
});
