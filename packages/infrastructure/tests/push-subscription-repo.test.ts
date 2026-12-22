import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { createDatabaseContext, type DatabaseContext } from "../src/database";

/**
 * Web Push subscription repository tests (design D6; spec `remote-access` —
 * mobile-pwa delta). Each test gets a fresh `:memory:` database so listings
 * are isolated. Subscriptions belong to paired devices, so each test issues a
 * device first (the FK requires it).
 */
let context: DatabaseContext;

beforeEach(() => {
  context = createDatabaseContext(":memory:");
});

afterEach(() => {
  context.close();
});

/** Issues a paired device and returns its id. */
async function issueDevice(label = "Phone"): Promise<string> {
  const { device } = await context.pairedDevices.issue(label);
  return device.id;
}

describe("push subscription repository", () => {
  test("upsert inserts a new subscription for the endpoint", async () => {
    const deviceId = await issueDevice();
    const record = await context.pushSubscriptions.upsert(deviceId, {
      endpoint: "https://push.example.com/abc",
      p256dh: "p256dh-key",
      auth: "auth-key",
    });

    expect(record.id).toBeTruthy();
    expect(record.deviceId).toBe(deviceId);
    expect(record.endpoint).toBe("https://push.example.com/abc");
    expect(record.p256dh).toBe("p256dh-key");
    expect(record.auth).toBe("auth-key");
    expect(record.createdAt).toBeTruthy();
    expect(record.updatedAt).toBe(record.createdAt);
  });

  test("upsert updates the row when the endpoint already exists (key rotation)", async () => {
    const deviceId = await issueDevice();
    const first = await context.pushSubscriptions.upsert(deviceId, {
      endpoint: "https://push.example.com/abc",
      p256dh: "old-p256dh",
      auth: "old-auth",
    });

    // Re-subscribe the SAME endpoint with rotated keys: the row updates
    // (same id), it does not insert a duplicate.
    const second = await context.pushSubscriptions.upsert(deviceId, {
      endpoint: "https://push.example.com/abc",
      p256dh: "new-p256dh",
      auth: "new-auth",
    });
    expect(second.id).toBe(first.id);
    expect(second.p256dh).toBe("new-p256dh");
    expect(second.auth).toBe("new-auth");

    // Exactly one row exists for the endpoint.
    const rows = context.db
      .query("SELECT * FROM push_subscriptions WHERE endpoint = ?")
      .all("https://push.example.com/abc");
    expect(rows).toHaveLength(1);
  });

  test("deleteByEndpoint removes the subscription; a second delete is a no-op", async () => {
    const deviceId = await issueDevice();
    await context.pushSubscriptions.upsert(deviceId, {
      endpoint: "https://push.example.com/abc",
      p256dh: "p",
      auth: "a",
    });

    expect(await context.pushSubscriptions.deleteByEndpoint("https://push.example.com/abc")).toBe(
      true,
    );
    expect(await context.pushSubscriptions.deleteByEndpoint("https://push.example.com/abc")).toBe(
      false,
    );
    // An unknown endpoint is a no-op.
    expect(await context.pushSubscriptions.deleteByEndpoint("https://push.example.com/zzz")).toBe(
      false,
    );
  });

  test("listActive returns subscriptions whose device is NOT revoked", async () => {
    const active = await issueDevice("Active Phone");
    const revoked = await issueDevice("Revoked Phone");

    await context.pushSubscriptions.upsert(active, {
      endpoint: "https://push.example.com/active",
      p256dh: "p1",
      auth: "a1",
    });
    await context.pushSubscriptions.upsert(revoked, {
      endpoint: "https://push.example.com/revoked",
      p256dh: "p2",
      auth: "a2",
    });

    // Both are active before the revoke.
    expect(await context.pushSubscriptions.listActive()).toHaveLength(2);

    // Revoking the device removes its subscription from the active list
    // (the sender's target list — a revoked device never receives a push).
    await context.pairedDevices.revoke(revoked);
    const activeList = await context.pushSubscriptions.listActive();
    expect(activeList).toHaveLength(1);
    expect(activeList[0]!.endpoint).toBe("https://push.example.com/active");
  });

  test("listActive is newest first", async () => {
    const deviceId = await issueDevice();
    await context.pushSubscriptions.upsert(deviceId, {
      endpoint: "https://push.example.com/first",
      p256dh: "p1",
      auth: "a1",
    });
    await context.pushSubscriptions.upsert(deviceId, {
      endpoint: "https://push.example.com/second",
      p256dh: "p2",
      auth: "a2",
    });

    const list = await context.pushSubscriptions.listActive();
    // Newest first: "second" was created after "first" (rowid breaks ties).
    expect(list.map((s) => s.endpoint)).toEqual([
      "https://push.example.com/second",
      "https://push.example.com/first",
    ]);
  });
});
