import { describe, expect, test } from "bun:test";

import { LocalSessionGuard } from "../src/security/local-auth";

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
