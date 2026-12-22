import { Elysia, t } from "elysia";

import type { RemoteAccessStatus } from "@instaanalyzer/application";

import {
  errorResponses,
  errorSchema,
  pairedDeviceListSchema,
  pairingClaimResultSchema,
  pairingSessionSchema,
  remoteAccessStatusSchema,
  revokeResultSchema,
} from "../schemas";
import type { AppDependencies } from "../deps";

/**
 * Remote-access endpoints (spec `remote-access`; design D1–D5).
 *
 * Pairing:
 * - `POST /api/pairing/session` — the host dashboard generates a one-time
 *   pairing token (short TTL, single-use — design D4) and renders it as a QR
 *   code + short typed code (design D5). The token is held in memory only.
 * - `POST /api/pairing/claim` — a device exchanges the token for a durable,
 *   revocable device credential (design D3). Rate-limited per client: the
 *   token is the only secret a remote device can present before pairing, so
 *   brute-force attempts are throttled (design D4).
 * - `GET /api/paired-devices` — the paired-device list with last-seen times.
 * - `DELETE /api/paired-devices/:id` — revoke a device's credential.
 *
 * Lifecycle (design D1/D2):
 * - `GET /api/remote-access/status` — the persisted state + live Tailscale
 *   detection + whether serve is actually proxying.
 * - `POST /api/remote-access/enable` — configure `tailscale serve` to the
 *   loopback port, verify it is serving, persist the state, and sync the
 *   security guard (tailnet hostname allowlist + device verifier).
 * - `POST /api/remote-access/disable` — reset serve, persist the off state,
 *   and clear the guard's remote branches.
 *
 * The app never handles Tailscale account credentials — pairing only trades
 * the ephemeral token for a device credential (the no-passwords invariant).
 */

/**
 * Syncs the security guard with the remote-access state (design D7). Called
 * at startup (when the persisted state is on) and after every enable/disable.
 *
 * When enabled with a hostname: the tailnet hostname is allowlisted in
 * Host/Origin, and the device-credential verifier is injected (the guard
 * delegates to the pairing use case). When disabled (or enabled without a
 * hostname — e.g. MagicDNS off): both branches are cleared, so the guard
 * behaves exactly as the loopback-only default.
 */
export function applyRemoteAccessToGuard(
  deps: AppDependencies,
  status: RemoteAccessStatus,
): void {
  if (status.enabled && status.hostname !== null) {
    deps.guard.setRemoteHostnames([status.hostname]);
    deps.guard.setDeviceVerifier((credential) => deps.pairing.verifyDevice(credential));
  } else {
    deps.guard.setRemoteHostnames([]);
    deps.guard.setDeviceVerifier(null);
  }
}

/**
 * Fixed-window rate limiter for the claim endpoint (design D4). In-memory and
 * per-client-key: a restart clears it, which is fine — the window is short and
 * the tokens it guards are themselves short-lived.
 */
export class ClaimRateLimiter {
  private readonly hits = new Map<string, { count: number; windowStart: number }>();

  constructor(
    private readonly maxAttempts: number,
    private readonly windowMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Records an attempt; returns false once the window's budget is spent. */
  tryConsume(key: string): boolean {
    const now = this.now();
    const entry = this.hits.get(key);
    if (entry === undefined || now - entry.windowStart >= this.windowMs) {
      this.hits.set(key, { count: 1, windowStart: now });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.maxAttempts;
  }
}

/** Claim budget: 10 attempts per minute per client (design D4). */
const CLAIM_MAX_ATTEMPTS = 10;
const CLAIM_WINDOW_MS = 60_000;

const createPairingSessionBody = t.Object({
  label: t.String({ minLength: 1, maxLength: 64 }),
});

const claimPairingBody = t.Object({
  token: t.String({ minLength: 1, maxLength: 64 }),
});

const pairedDeviceIdParam = t.Object({
  id: t.String({ minLength: 1, maxLength: 128 }),
});

/** The client key for rate limiting: Bun's socket IP, or a shared bucket. */
function clientKey(request: Request): string {
  // Bun.serve attaches `ip` to the request; direct `app.handle()` calls in
  // tests carry none, so they share one bucket (which is what the tests want).
  const ip = (request as Request & { ip?: string }).ip;
  return typeof ip === "string" && ip.length > 0 ? ip : "unknown";
}

export function remoteAccessModule(deps: AppDependencies) {
  const limiter = new ClaimRateLimiter(CLAIM_MAX_ATTEMPTS, CLAIM_WINDOW_MS);

  return new Elysia({ prefix: "/api" })
    .post(
      "/pairing/session",
      ({ body }) => deps.pairing.createSession(body.label),
      {
        body: createPairingSessionBody,
        response: { 200: pairingSessionSchema, ...errorResponses },
      },
    )
    .post(
      "/pairing/claim",
      async ({ body, request, set }) => {
        if (!limiter.tryConsume(clientKey(request))) {
          set.status = 429;
          return {
            error: {
              code: "RATE_LIMITED",
              message: "Too many pairing attempts; wait a minute and try again",
            },
          };
        }
        return deps.pairing.claim(body.token);
      },
      {
        body: claimPairingBody,
        response: {
          200: pairingClaimResultSchema,
          429: errorSchema,
          ...errorResponses,
        },
      },
    )
    .get(
      "/paired-devices",
      async () => ({ devices: await deps.pairing.listDevices() }),
      {
        response: { 200: pairedDeviceListSchema, ...errorResponses },
      },
    )
    .delete(
      "/paired-devices/:id",
      async ({ params }) => ({ revoked: await deps.pairing.revoke(params.id) }),
      {
        params: pairedDeviceIdParam,
        response: { 200: revokeResultSchema, ...errorResponses },
      },
    )
    // --- Lifecycle (design D1/D2) -----------------------------------------
    .get(
      "/remote-access/status",
      async () => deps.remoteAccess.getStatus(),
      {
        response: { 200: remoteAccessStatusSchema, ...errorResponses },
      },
    )
    .post(
      "/remote-access/enable",
      async () => {
        const status = await deps.remoteAccess.enable();
        // Sync the guard so the tailnet hostname + device verifier take
        // effect immediately (design D7).
        applyRemoteAccessToGuard(deps, status);
        return status;
      },
      {
        response: { 200: remoteAccessStatusSchema, ...errorResponses },
      },
    )
    .post(
      "/remote-access/disable",
      async () => {
        const status = await deps.remoteAccess.disable();
        // Clear the guard's remote branches — back to loopback-only.
        applyRemoteAccessToGuard(deps, status);
        return status;
      },
      {
        response: { 200: remoteAccessStatusSchema, ...errorResponses },
      },
    );
}