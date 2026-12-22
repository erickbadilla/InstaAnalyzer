import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import type { Database } from "bun:sqlite";

import type { PairedDevice, PairedDeviceRepository } from "@instaanalyzer/application";
import { generateId, nowIso } from "@instaanalyzer/shared";

/**
 * Paired-device credential store (design D3; spec `remote-access`).
 *
 * A device credential is durable across restarts, so it lives in SQLite (the
 * repo's source of truth for durable state, already 0600). Only the SHA-256
 * HASH of the issued credential is stored — the plaintext is shown to the
 * device once at claim time and never persisted, so a database leak does not
 * expose usable credentials.
 *
 * `node:crypto` is the exception permitted by the engineering policy (same as
 * `local-auth.ts`): Bun exposes no standalone random-bytes or
 * timing-safe-compare helper on `Bun.*`.
 */

interface PairedDeviceRow {
  id: string;
  label: string;
  credential_hash: string;
  created_at: string;
  last_seen_at: string | null;
  revoked_at: string | null;
}

function mapRow(row: PairedDeviceRow): PairedDevice {
  // The credential hash NEVER leaves the repository — it is not part of the
  // PairedDevice contract.
  return {
    id: row.id,
    label: row.label,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    revokedAt: row.revoked_at,
  };
}

/** SHA-256 of a credential, as hex (the stored form). */
function hashCredential(credential: string): string {
  return createHash("sha256").update(credential, "utf8").digest("hex");
}

/** A high-entropy device credential (256 bits) — unlike the short pairing token. */
function generateCredential(): string {
  return randomBytes(32).toString("base64url");
}

export class SqlitePairedDeviceRepository implements PairedDeviceRepository {
  constructor(private readonly db: Database) {}

  async issue(label: string): Promise<{ device: PairedDevice; credential: string }> {
    const credential = generateCredential();
    const credentialHash = hashCredential(credential);
    const id = generateId();
    const now = nowIso();
    this.db
      .query(
        `INSERT INTO paired_devices
           (id, label, credential_hash, created_at, last_seen_at, revoked_at)
         VALUES (?, ?, ?, ?, NULL, NULL)`,
      )
      .run(id, label, credentialHash, now);
    return {
      device: { id, label, createdAt: now, lastSeenAt: null, revokedAt: null },
      credential,
    };
  }

  async verify(credential: string): Promise<PairedDevice | null> {
    if (typeof credential !== "string" || credential.length === 0) return null;
    const presented = Buffer.from(hashCredential(credential), "hex");

    // Constant-time scan over every unrevoked hash (no short-circuit): the
    // timing profile is uniform, so a caller cannot probe which credentials
    // exist. n is small (a handful of paired devices), so the scan is cheap.
    const rows = this.db
      .query("SELECT * FROM paired_devices WHERE revoked_at IS NULL")
      .all() as unknown as PairedDeviceRow[];
    let matched: PairedDeviceRow | null = null;
    for (const row of rows) {
      const stored = Buffer.from(row.credential_hash, "hex");
      if (
        stored.byteLength === presented.byteLength &&
        timingSafeEqual(stored, presented)
      ) {
        matched = row; // keep scanning — a uniform timing profile
      }
    }
    if (matched === null) return null;

    const seenAt = nowIso();
    this.db
      .query("UPDATE paired_devices SET last_seen_at = ? WHERE id = ?")
      .run(seenAt, matched.id);
    return { ...mapRow(matched), lastSeenAt: seenAt };
  }

  async list(): Promise<PairedDevice[]> {
    // Newest first; rowid breaks ties within one timestamp.
    const rows = this.db
      .query("SELECT * FROM paired_devices ORDER BY created_at DESC, rowid DESC")
      .all() as unknown as PairedDeviceRow[];
    return rows.map(mapRow);
  }

  async revoke(id: string): Promise<boolean> {
    // Only an unrevoked device is revoked; a second revoke is a no-op (false).
    const result = this.db
      .query("UPDATE paired_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .run(nowIso(), id);
    return Number(result.changes) > 0;
  }
}