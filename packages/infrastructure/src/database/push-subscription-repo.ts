import type { Database } from "bun:sqlite";

import type {
  PushSubscriptionInput,
  PushSubscriptionRecord,
  PushSubscriptionRepository,
} from "@instaanalyzer/application";
import { generateId, nowIso } from "@instaanalyzer/shared";

/**
 * Web Push subscription store (design D6; spec `remote-access` — mobile-pwa
 * delta).
 *
 * A subscription is the push-service endpoint + the browser-generated
 * encryption keys (`p256dh` / `auth`). The endpoint is the identity:
 * re-subscribing the same endpoint UPDATES the row (a browser may rotate its
 * keys) instead of inserting a duplicate. Subscriptions belong to a paired
 * device; `listActive` filters out revoked devices (the sender's target list —
 * a revoked device never receives a push).
 */

interface PushSubscriptionRow {
  id: string;
  device_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  created_at: string;
  updated_at: string;
}

function mapRow(row: PushSubscriptionRow): PushSubscriptionRecord {
  return {
    id: row.id,
    deviceId: row.device_id,
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SqlitePushSubscriptionRepository implements PushSubscriptionRepository {
  constructor(private readonly db: Database) {}

  async upsert(
    deviceId: string,
    subscription: PushSubscriptionInput,
  ): Promise<PushSubscriptionRecord> {
    const now = nowIso();
    // The endpoint is the identity: an existing row for the endpoint is
    // updated (keys may have rotated); a new endpoint inserts. (bun:sqlite's
    // `.get()` returns null for no rows.)
    const existing = this.db
      .query("SELECT id FROM push_subscriptions WHERE endpoint = ?")
      .get(subscription.endpoint) as { id: string } | null;

    if (existing !== null) {
      this.db
        .query(
          `UPDATE push_subscriptions
             SET device_id = ?, p256dh = ?, auth = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(deviceId, subscription.p256dh, subscription.auth, now, existing.id);
      const row = this.db
        .query("SELECT * FROM push_subscriptions WHERE id = ?")
        .get(existing.id) as PushSubscriptionRow;
      return mapRow(row);
    }

    const id = generateId();
    this.db
      .query(
        `INSERT INTO push_subscriptions
           (id, device_id, endpoint, p256dh, auth, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, deviceId, subscription.endpoint, subscription.p256dh, subscription.auth, now, now);
    return {
      id,
      deviceId,
      endpoint: subscription.endpoint,
      p256dh: subscription.p256dh,
      auth: subscription.auth,
      createdAt: now,
      updatedAt: now,
    };
  }

  async deleteByEndpoint(endpoint: string): Promise<boolean> {
    const result = this.db
      .query("DELETE FROM push_subscriptions WHERE endpoint = ?")
      .run(endpoint);
    return Number(result.changes) > 0;
  }

  async listActive(): Promise<PushSubscriptionRecord[]> {
    // Only subscriptions whose device is NOT revoked (the sender's target
    // list). Newest first; rowid breaks ties within one timestamp.
    const rows = this.db
      .query(
        `SELECT s.* FROM push_subscriptions s
           JOIN paired_devices d ON d.id = s.device_id
          WHERE d.revoked_at IS NULL
          ORDER BY s.created_at DESC, s.rowid DESC`,
      )
      .all() as unknown as PushSubscriptionRow[];
    return rows.map(mapRow);
  }
}
