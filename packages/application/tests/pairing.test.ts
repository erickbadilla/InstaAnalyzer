import { describe, expect, test } from "bun:test";

import { ApplicationError } from "../src/errors";
import { PairingUseCase } from "../src/use-cases/pairing";
import { MemoryPairedDeviceRepository } from "./fakes";

/** The Crockford base32 alphabet the token is drawn from (no I, L, O, U). */
const TOKEN_PATTERN = /^[0-9A-HJKMNPQRSTVWXYZ]{10}$/;

/** Captures a rejected promise's error (so we can assert its code). */
async function captureError(promise: Promise<unknown>): Promise<unknown> {
  return promise.catch((error) => error);
}

describe("PairingUseCase (design D3/D4/D5)", () => {
  test("createSession generates a one-time token with a TTL", () => {
    const useCase = new PairingUseCase(new MemoryPairedDeviceRepository());
    const session = useCase.createSession("iPhone");
    expect(session.token).toMatch(TOKEN_PATTERN);
    expect(session.expiresAt).toBeTruthy();
    // The expiry is ~3 minutes out by default.
    const deltaMs = new Date(session.expiresAt).getTime() - Date.now();
    expect(deltaMs).toBeGreaterThan(2 * 60 * 1000);
    expect(deltaMs).toBeLessThanOrEqual(3 * 60 * 1000);
  });

  test("createSession issues distinct tokens", () => {
    const useCase = new PairingUseCase(new MemoryPairedDeviceRepository());
    const a = useCase.createSession("A");
    const b = useCase.createSession("B");
    expect(a.token).not.toBe(b.token);
  });

  test("claim exchanges a valid token for a durable credential", async () => {
    const repo = new MemoryPairedDeviceRepository();
    const useCase = new PairingUseCase(repo);
    const session = useCase.createSession("iPhone");

    const result = await useCase.claim(session.token);
    expect(result.device.label).toBe("iPhone");
    expect(result.credential).toBeTruthy();
    expect(result.device.revokedAt).toBeNull();
    // The device is now durable (listed).
    expect(await useCase.listDevices()).toHaveLength(1);
  });

  test("a token is single-use: a second claim is rejected", async () => {
    const repo = new MemoryPairedDeviceRepository();
    const useCase = new PairingUseCase(repo);
    const session = useCase.createSession("iPhone");

    await useCase.claim(session.token); // first claim succeeds
    const second = await captureError(useCase.claim(session.token));
    expect(second).toBeInstanceOf(ApplicationError);
    expect((second as ApplicationError).code).toBe("PAIRING_TOKEN_INVALID");
    // Only ONE device was minted from the one token.
    expect(await useCase.listDevices()).toHaveLength(1);
  });

  test("an expired token is rejected (TTL expiry)", async () => {
    const repo = new MemoryPairedDeviceRepository();
    let now = 1_000_000;
    const useCase = new PairingUseCase(repo, { ttlMs: 1000, now: () => now });
    const session = useCase.createSession("iPhone");

    now += 2000; // advance past the TTL
    const error = await captureError(useCase.claim(session.token));
    expect(error).toBeInstanceOf(ApplicationError);
    expect((error as ApplicationError).code).toBe("PAIRING_TOKEN_EXPIRED");
    // No device was minted from the expired token.
    expect(await useCase.listDevices()).toHaveLength(0);
  });

  test("a token is still valid right up to its TTL boundary", async () => {
    const repo = new MemoryPairedDeviceRepository();
    let now = 1_000_000;
    const useCase = new PairingUseCase(repo, { ttlMs: 1000, now: () => now });
    const session = useCase.createSession("iPhone");

    now += 999; // one ms before expiry
    const result = await useCase.claim(session.token);
    expect(result.credential).toBeTruthy();
  });

  test("an unknown token is rejected", async () => {
    const useCase = new PairingUseCase(new MemoryPairedDeviceRepository());
    const error = await captureError(useCase.claim("NOPE000000"));
    expect(error).toBeInstanceOf(ApplicationError);
    expect((error as ApplicationError).code).toBe("PAIRING_TOKEN_INVALID");
  });

  test("revoke invalidates a device; a second revoke is a no-op", async () => {
    const repo = new MemoryPairedDeviceRepository();
    const useCase = new PairingUseCase(repo);
    const session = useCase.createSession("iPhone");
    const { device } = await useCase.claim(session.token);

    expect(await useCase.revoke(device.id)).toBe(true);
    // The revoked device is still listed, with revokedAt set.
    const devices = await useCase.listDevices();
    expect(devices[0]!.revokedAt).toBeTruthy();
    // A second revoke is a no-op.
    expect(await useCase.revoke(device.id)).toBe(false);
  });

  test("listDevices returns paired devices newest first", async () => {
    const repo = new MemoryPairedDeviceRepository();
    const useCase = new PairingUseCase(repo);
    const first = await useCase.claim(useCase.createSession("First").token);
    const second = await useCase.claim(useCase.createSession("Second").token);

    const devices = await useCase.listDevices();
    expect(devices.map((d) => d.label)).toEqual(["Second", "First"]);
    expect(devices[0]!.id).toBe(second.device.id);
    expect(devices[1]!.id).toBe(first.device.id);
  });
});