import { randomBytes, timingSafeEqual } from "node:crypto";

import type { PairedDevice } from "@instaanalyzer/application";

/**
 * Local API session protection (spec §19).
 *
 * The server binds to 127.0.0.1, but "localhost" is not "trusted": any
 * process on the machine — and any malicious page opened in any browser —
 * can attempt cross-origin requests against it. Defense in depth:
 *
 *  1. Host-header allowlist (rejects DNS-rebinding style attacks).
 *  2. Origin/Referer validation for state-changing requests.
 *  3. A per-startup random session token (256 bits) that every API and
 *     WebSocket request must present. The CLI passes the token to the
 *     browser via the URL it opens, and the dashboard echoes it in a
 *     request header. The token lives only in memory for the lifetime of
 *     the process (plus the one URL handed to the OS browser).
 *
 * Remote access (spec `remote-access`; design D7) extends this guard without
 * weakening it: when remote access is enabled, the tailnet hostname is added
 * to the Host/Origin allowlists (the app's listener is still 127.0.0.1 —
 * `tailscale serve` does the exposure), and a paired device credential is
 * accepted as an *additional* authorization alongside the startup token.
 * When remote access is off (the default), every branch below behaves exactly
 * as before: loopback-only, token-only.
 *
 * `node:crypto` is the exception permitted by the engineering policy:
 * Bun does not expose a standalone random-bytes or timing-safe-compare
 * helper on `Bun.*`, while `crypto.getRandomValues` cannot produce
 * arbitrary-length buffers in one call on every platform.
 */

export interface LocalAuthConfig {
  /** Port the server is bound to (used in Origin validation). */
  readonly port: number;
  readonly protocol: "http" | "https";
}

/**
 * Verifies a presented device credential against the paired-device store
 * (design D3). Returns the device when the credential is valid and unrevoked,
 * `null` otherwise. The implementation (the SQLite repo) does a constant-time
 * scan over the stored hashes; the guard only delegates.
 */
export type DeviceCredentialVerifier = (credential: string) => Promise<PairedDevice | null>;

/** The header a paired device presents its credential in (design D7). */
export const DEVICE_CREDENTIAL_HEADER = "x-igpm-device";

const LOCAL_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function generateToken(): string {
  return randomBytes(32).toString("hex");
}

export class LocalSessionGuard {
  private readonly token: string;
  private readonly tokenBytes: Uint8Array;
  /**
   * Tailnet hostnames accepted in Host/Origin when remote access is on
   * (design D7). Empty = remote access off = loopback-only (the default).
   */
  private remoteHostnames = new Set<string>();
  /** The device-credential verifier, set only while remote access is on. */
  private deviceVerifier: DeviceCredentialVerifier | null = null;

  constructor(
    readonly config: LocalAuthConfig,
    token?: string,
  ) {
    this.token = token ?? generateToken();
    this.tokenBytes = new TextEncoder().encode(this.token);
  }

  /** The token the CLI must hand to the browser when it opens the app. */
  get sessionToken(): string {
    return this.token;
  }

  /**
   * Sets the tailnet-hostname allowlist (design D7). Called by the remote-
   * access lifecycle when it is enabled (from `tailscale status` `Self.DNSName`)
   * and cleared (empty array) when it is disabled. Hostnames are lowercased;
   * empty entries are ignored.
   */
  setRemoteHostnames(hostnames: readonly string[]): void {
    this.remoteHostnames = new Set(
      hostnames.map((h) => h.trim().toLowerCase()).filter((h) => h.length > 0),
    );
  }

  /** The current tailnet-hostname allowlist (empty when remote access is off). */
  get remoteHostnamesList(): readonly string[] {
    return [...this.remoteHostnames];
  }

  /** True when remote access is on (a tailnet hostname is allowlisted). */
  get remoteAccessEnabled(): boolean {
    return this.remoteHostnames.size > 0;
  }

  /**
   * Injects (or clears) the device-credential verifier (design D3/D7). The
   * remote-access lifecycle sets it when remote access is enabled and clears
   * it when disabled; device credentials are only ever accepted while it is
   * set AND remote access is on.
   */
  setDeviceVerifier(verifier: DeviceCredentialVerifier | null): void {
    this.deviceVerifier = verifier;
  }

  /**
   * Verifies a paired device credential (design D7). Accepted only when remote
   * access is on (allowlist non-empty) and a verifier is set — the two are kept
   * in sync by the lifecycle, and the allowlist gate is defense in depth so a
   * stale verifier can never authorize a device while remote access is off.
   *
   * The credential is read from the {@link DEVICE_CREDENTIAL_HEADER} header, or
   * — for **reads only** — from the `device` query param. The query fallback
   * mirrors the session token's query support for contexts that cannot send
   * headers (`<img src>`, `<video src>` media); a persistent credential never
   * rides a state-changing request URL, so mutations require the header.
   * Returns the device, or `null` when the credential is absent, invalid, or
   * revoked.
   */
  async verifyDeviceCredential(request: Request): Promise<PairedDevice | null> {
    if (!this.remoteAccessEnabled || this.deviceVerifier === null) return null;
    let credential = request.headers.get(DEVICE_CREDENTIAL_HEADER);
    if ((credential === null || credential === "") && request.method.toUpperCase() === "GET") {
      credential = new URL(request.url).searchParams.get("device");
    }
    if (credential === null || credential === "") return null;
    return this.deviceVerifier(credential);
  }

  /** Accepts the token from a header, query param, or cookie. */
  verifyToken(request: Request, options: { headerName?: string } = {}): boolean {
    const headerName = options.headerName ?? "x-igpm-session";
    const candidates = [
      request.headers.get(headerName),
      this.tokenFromQuery(request),
      this.tokenFromCookie(request),
    ].filter((v): v is string => v !== null);
    if (candidates.length === 0) return false;
    return candidates.some((candidate) => this.compare(candidate));
  }

  /**
   * True when the Host header is absent or matches our loopback binding — or,
   * when remote access is on, an allowlisted tailnet hostname (design D7).
   *
   * An *absent* Host header makes no hostname claim, so there is nothing to
   * rebinding-check: the request still arrived on a 127.0.0.1 socket, and
   * the token + Origin layers below still apply. Browsers and curl always
   * send Host, so this path mainly matters for in-process handling. A
   * *present* non-loopback, non-allowlisted Host (the DNS-rebinding case) is
   * rejected.
   */
  verifyHost(request: Request): boolean {
    const host = request.headers.get("host");
    if (host === null || host === "") return true;
    // Strip port: "localhost:4321" → "localhost"
    const hostname = host.split(":")[0]?.toLowerCase() ?? "";
    return LOCAL_HOSTNAMES.has(hostname) || this.remoteHostnames.has(hostname);
  }

  /**
   * Validates the Origin for state-changing methods. A strict *same-origin*
   * Origin (loopback host, our protocol, and exactly the port we bind), an
   * allowlisted tailnet Origin (https on 443 — `tailscale serve` terminates
   * TLS there, design D1/D7), or an absent Origin (non-browser HTTP client)
   * is accepted; anything else is rejected.
   *
   * Note the loopback port must match exactly: another loopback service on
   * port 80 (a local dev server is a common case) is *not* same-origin even
   * though both are localhost. The token gate below is the real barrier — a
   * cross-origin page cannot read it — but the origin rule should state the
   * policy it enforces, not a superset of it.
   */
  verifyOrigin(request: Request): boolean {
    const method = request.method.toUpperCase();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
      return true; // reads are additionally gated by the session token
    }
    const origin = request.headers.get("origin");
    if (origin === null) {
      // Non-browser client (curl, the CLI itself): allow, token still required.
      return true;
    }
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      return false;
    }
    // Tailnet origin (remote access on): https on 443 + allowlisted hostname.
    // `tailscale serve` terminates TLS on 443, so the port is implicit.
    if (this.remoteHostnames.has(parsed.hostname)) {
      const port = parsed.port === "" ? "443" : parsed.port;
      return parsed.protocol === "https:" && port === "443";
    }
    if (!LOCAL_HOSTNAMES.has(parsed.hostname)) return false;
    // `URL.port` is "" for the protocol's default port (80/443); resolve it
    // so an origin written without a port compares correctly.
    const port = parsed.port === "" ? (parsed.protocol === "https:" ? "443" : "80") : parsed.port;
    return parsed.protocol === `${this.config.protocol}:` && port === String(this.config.port);
  }

  private tokenFromQuery(request: Request): string | null {
    const url = new URL(request.url);
    return url.searchParams.get("token");
  }

  private tokenFromCookie(request: Request): string | null {
    const cookieHeader = request.headers.get("cookie");
    if (!cookieHeader) return null;
    for (const part of cookieHeader.split(";")) {
      const [key, ...rest] = part.trim().split("=");
      if (key === "igpm_session" && rest.length > 0) {
        return rest.join("=");
      }
    }
    return null;
  }

  private compare(candidate: string): boolean {
    const candidateBytes = new TextEncoder().encode(candidate);
    if (candidateBytes.byteLength !== this.tokenBytes.byteLength) {
      // Compare against ourselves to keep the timing profile uniform.
      timingSafeEqual(this.tokenBytes, this.tokenBytes);
      return false;
    }
    return timingSafeEqual(candidateBytes, this.tokenBytes);
  }
}

/**
 * The `Set-Cookie` value the server sends with the initial document
 * response so the dashboard survives refreshes without re-entering anything.
 */
export function sessionCookie(token: string): string {
  return `igpm_session=${token}; Path=/; HttpOnly; SameSite=Strict; Secure`;
}
