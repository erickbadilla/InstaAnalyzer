import { randomBytes, timingSafeEqual } from "node:crypto";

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

const LOCAL_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function generateToken(): string {
  return randomBytes(32).toString("hex");
}

export class LocalSessionGuard {
  private readonly token: string;
  private readonly tokenBytes: Uint8Array;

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
   * True when the Host header is absent or matches our loopback binding.
   *
   * An *absent* Host header makes no hostname claim, so there is nothing to
   * rebinding-check: the request still arrived on a 127.0.0.1 socket, and
   * the token + Origin layers below still apply. Browsers and curl always
   * send Host, so this path mainly matters for in-process handling. A
   * *present* non-loopback Host (the DNS-rebinding case) is rejected.
   */
  verifyHost(request: Request): boolean {
    const host = request.headers.get("host");
    if (host === null || host === "") return true;
    // Strip port: "localhost:4321" → "localhost"
    const hostname = host.split(":")[0]?.toLowerCase() ?? "";
    return LOCAL_HOSTNAMES.has(hostname);
  }

  /**
   * Validates the Origin for state-changing methods. A strict *same-origin*
   * Origin (loopback host, our protocol, and exactly the port we bind) or an
   * absent Origin (non-browser HTTP client) is accepted; anything else is
   * rejected.
   *
   * Note the port must match exactly: another loopback service on port 80
   * (a local dev server is a common case) is *not* same-origin even though
   * both are localhost. The token gate below is the real barrier — a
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
