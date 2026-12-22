import { ApplicationError } from "../errors";
import type { PairedDevice, PairedDeviceRepository } from "../ports";

/**
 * Device pairing (design D3/D4/D5; spec `remote-access`).
 *
 * Pairing is a brief, physical-presence-gated act: the QR code is only visible
 * on the host dashboard. A pairing token is ephemeral — held in memory with a
 * short TTL and single-use — and is NEVER persisted (design D4). A device that
 * presents a valid token exchanges it for a durable, revocable device
 * credential (high-entropy, stored hashed — design D3).
 *
 * The token doubles as the short human-typeable code (design D5): it is safe
 * because it is single-use and TTL-bound, and the credential it unlocks is
 * high-entropy. The claim endpoint is rate-limited at the API layer.
 *
 * The app never handles Tailscale account credentials — pairing only ever
 * trades the ephemeral token for a device credential (the no-passwords
 * invariant holds).
 */

/** The default token TTL: ~3 minutes (design D4). */
export const PAIRING_TOKEN_TTL_MS = 3 * 60 * 1000;

/**
 * Crockford base32 alphabet (no I, L, O, U — unambiguous for humans). The
 * pairing token is a short human-typeable code (design D5); 256 % 32 === 0, so
 * the byte→alphabet mapping is uniform (no modulo bias).
 */
const TOKEN_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const TOKEN_LENGTH = 10;

interface PairingSessionRecord {
  readonly expiresAtMs: number;
  readonly label: string;
}

export interface PairingSession {
  /** The one-time token (also the short human-typeable code). */
  readonly token: string;
  /** ISO timestamp at which the token expires. */
  readonly expiresAt: string;
}

export interface PairingClaimResult {
  readonly device: PairedDevice;
  /**
   * The plaintext device credential — shown to the device ONCE (at claim time)
   * and never persisted (design D3).
   */
  readonly credential: string;
}

export interface PairingUseCaseOptions {
  /** Token TTL in milliseconds (default: {@link PAIRING_TOKEN_TTL_MS}). */
  readonly ttlMs?: number;
  /** Clock for TTL checks (tests inject a fake). Defaults to `Date.now`. */
  readonly now?: () => number;
}

export class PairingUseCase {
  private readonly sessions = new Map<string, PairingSessionRecord>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(
    private readonly pairedDevices: PairedDeviceRepository,
    options: PairingUseCaseOptions = {},
  ) {
    this.ttlMs = options.ttlMs ?? PAIRING_TOKEN_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Generates a one-time pairing token (short TTL, single-use — design D4).
   * The token is held in memory only and never persisted; a restart mid-pairing
   * just means regenerating the QR.
   */
  createSession(label: string): PairingSession {
    this.purgeExpired();
    const token = this.generateToken();
    const expiresAtMs = this.now() + this.ttlMs;
    this.sessions.set(token, { expiresAtMs, label });
    return { token, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  /**
   * Exchanges a one-time token for a durable device credential. The token is
   * single-use: it is consumed on claim, so a second claim is rejected. An
   * expired token is rejected (and consumed).
   */
  async claim(token: string): Promise<PairingClaimResult> {
    const session = this.sessions.get(token);
    if (session === undefined) {
      throw ApplicationError.pairingTokenInvalid();
    }
    if (session.expiresAtMs <= this.now()) {
      // Expired: consume it (single-use) and refuse.
      this.sessions.delete(token);
      throw ApplicationError.pairingTokenExpired();
    }
    // Single-use: consume BEFORE issuing, so a concurrent or repeated claim
    // fails rather than minting a second credential from one token.
    this.sessions.delete(token);
    const { device, credential } = await this.pairedDevices.issue(session.label);
    return { device, credential };
  }

  /** Revokes a paired device's credential. Returns true if a device was revoked. */
  async revoke(deviceId: string): Promise<boolean> {
    return this.pairedDevices.revoke(deviceId);
  }

  /** Lists all paired devices (including revoked), newest first. */
  async listDevices(): Promise<PairedDevice[]> {
    return this.pairedDevices.list();
  }

  /**
   * Verifies a presented device credential against the paired-device store
   * (design D3/D7). Returns the device when the credential is valid and
   * unrevoked, `null` otherwise. This is the application-layer entry point the
   * security guard's device verifier delegates to (the composition root wires
   * `guard.setDeviceVerifier((cred) => pairing.verifyDevice(cred))`).
   */
  async verifyDevice(credential: string): Promise<PairedDevice | null> {
    return this.pairedDevices.verify(credential);
  }

  /** Removes expired tokens (lazy cleanup; runs on session creation). */
  private purgeExpired(): void {
    const now = this.now();
    for (const [token, session] of this.sessions) {
      if (session.expiresAtMs <= now) this.sessions.delete(token);
    }
  }

  /** Generates an unguessable short token (Web Crypto — no Node.js APIs). */
  private generateToken(): string {
    const bytes = new Uint8Array(TOKEN_LENGTH);
    globalThis.crypto.getRandomValues(bytes);
    let token = "";
    for (let i = 0; i < TOKEN_LENGTH; i++) {
      token += TOKEN_ALPHABET[bytes[i]! % TOKEN_ALPHABET.length];
    }
    return token;
  }
}