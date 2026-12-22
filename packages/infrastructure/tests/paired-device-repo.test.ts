import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";

import { createDatabaseContext, type DatabaseContext } from "../src/database";

/**
 * Paired-device repository tests (design D3; spec `remote-access`). Each test
 * gets a fresh `:memory:` database so listings are isolated.
 */
let context: DatabaseContext;

beforeEach(() => {
  context = createDatabaseContext(":memory:");
});

afterEach(() => {
  context.close();
});

describe("paired device repository", () => {
  test("issue creates a device and returns the plaintext credential once", async () => {
    const { device, credential } = await context.pairedDevices.issue("iPhone");
    expect(device.label).toBe("iPhone");
    expect(device.lastSeenAt).toBeNull();
    expect(device.revokedAt).toBeNull();
    expect(device.createdAt).toBeTruthy();
    // A high-entropy credential (base64url, 43 chars = 256 bits).
    expect(credential).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  test("the plaintext credential is never stored — only its SHA-256 hash", async () => {
    const { device, credential } = await context.pairedDevices.issue("Laptop");
    const row = context.db
      .query("SELECT credential_hash FROM paired_devices WHERE id = ?")
      .get(device.id) as { credential_hash: string };
    // The stored value is a 64-char hex SHA-256, not the plaintext.
    expect(row.credential_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.credential_hash).not.toBe(credential);
    expect(row.credential_hash).toBe(createHash("sha256").update(credential).digest("hex"));
  });

  test("verify accepts a valid credential and updates last_seen_at", async () => {
    const { device, credential } = await context.pairedDevices.issue("Tablet");
    const verified = await context.pairedDevices.verify(credential);
    expect(verified).not.toBeNull();
    expect(verified!.id).toBe(device.id);
    // last_seen_at moved from null to a timestamp.
    expect(verified!.lastSeenAt).toBeTruthy();
  });

  test("verify rejects an unknown or empty credential", async () => {
    await context.pairedDevices.issue("Phone");
    expect(await context.pairedDevices.verify("not-a-real-credential")).toBeNull();
    expect(await context.pairedDevices.verify("")).toBeNull();
  });

  test("revoke invalidates the credential; verify then refuses", async () => {
    const { device, credential } = await context.pairedDevices.issue("Watch");
    expect(await context.pairedDevices.verify(credential)).not.toBeNull();

    expect(await context.pairedDevices.revoke(device.id)).toBe(true);
    // A revoked credential is refused.
    expect(await context.pairedDevices.verify(credential)).toBeNull();
    // A second revoke is a no-op.
    expect(await context.pairedDevices.revoke(device.id)).toBe(false);
    // Revoking an unknown id is a no-op.
    expect(await context.pairedDevices.revoke("no-such-device")).toBe(false);
  });

  test("list returns all devices (including revoked), newest first", async () => {
    const a = await context.pairedDevices.issue("Device A");
    await context.pairedDevices.issue("Device B");
    await context.pairedDevices.revoke(a.device.id);

    const all = await context.pairedDevices.list();
    // Newest first: B was issued after A (rowid breaks same-millisecond ties).
    expect(all.map((d) => d.label)).toEqual(["Device B", "Device A"]);
    // The revoked device is still listed, with revokedAt set.
    const aRow = all.find((d) => d.id === a.device.id);
    expect(aRow!.revokedAt).toBeTruthy();
    // No plaintext credential or hash leaks through the list contract.
    expect(all[0]).not.toHaveProperty("credential");
    expect(all[0]).not.toHaveProperty("credentialHash");
  });

  test("two devices with the same label are distinct rows", async () => {
    const first = await context.pairedDevices.issue("Phone");
    const second = await context.pairedDevices.issue("Phone");
    expect(first.device.id).not.toBe(second.device.id);
    expect(first.credential).not.toBe(second.credential);
    // Each credential verifies only against its own device.
    expect((await context.pairedDevices.verify(first.credential))!.id).toBe(first.device.id);
    expect((await context.pairedDevices.verify(second.credential))!.id).toBe(second.device.id);
  });
});