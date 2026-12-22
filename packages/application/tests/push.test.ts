import { describe, expect, test } from "bun:test";

import { ApplicationError } from "../src/errors";
import {
  VAPID_PRIVATE_KEY,
  VAPID_PUBLIC_KEY,
  PushSubscriptionUseCase,
} from "../src/use-cases/push";
import type {
  PushSubscriptionInput,
  PushSubscriptionRecord,
  PushSubscriptionRepository,
  VapidKeyPair,
} from "../src/ports";
import { MemorySettingsRepository } from "./fakes";

/**
 * Push subscription use-case tests (design D6; spec `remote-access` —
 * mobile-pwa delta). Coverage (task 6.2): VAPID key generation (load-or-
 * generate, stable across restarts) and subscription storage (validation +
 * upsert/unsubscribe/list).
 */

/** In-memory push subscription store (the endpoint is the identity). */
class MemoryPushSubscriptionRepository implements PushSubscriptionRepository {
  private readonly rows = new Map<string, PushSubscriptionRecord>();
  private counter = 0;

  async upsert(
    deviceId: string,
    subscription: PushSubscriptionInput,
  ): Promise<PushSubscriptionRecord> {
    const now = new Date().toISOString();
    const existing = this.rows.get(subscription.endpoint);
    if (existing !== undefined) {
      const updated: PushSubscriptionRecord = {
        ...existing,
        deviceId,
        p256dh: subscription.p256dh,
        auth: subscription.auth,
        updatedAt: now,
      };
      this.rows.set(subscription.endpoint, updated);
      return updated;
    }
    const record: PushSubscriptionRecord = {
      id: `sub-${++this.counter}`,
      deviceId,
      endpoint: subscription.endpoint,
      p256dh: subscription.p256dh,
      auth: subscription.auth,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(subscription.endpoint, record);
    return record;
  }

  async deleteByEndpoint(endpoint: string): Promise<boolean> {
    return this.rows.delete(endpoint);
  }

  async listActive(): Promise<PushSubscriptionRecord[]> {
    return [...this.rows.values()];
  }
}

/** A deterministic key generator that counts its calls. */
function fakeKeyGenerator(keys: VapidKeyPair = { publicKey: "pub-1", privateKey: "priv-1" }) {
  let calls = 0;
  const generate = (): VapidKeyPair => {
    calls++;
    return keys;
  };
  return { generate, callCount: () => calls };
}

function captureError(promise: Promise<unknown>): Promise<unknown> {
  return promise.catch((error) => error);
}

describe("PushSubscriptionUseCase — VAPID key generation (design D6)", () => {
  test("getVapidKeys generates and persists a pair when none is stored", async () => {
    const settings = new MemorySettingsRepository();
    const subscriptions = new MemoryPushSubscriptionRepository();
    const generator = fakeKeyGenerator({ publicKey: "pub-A", privateKey: "priv-A" });
    const useCase = new PushSubscriptionUseCase(settings, subscriptions, generator.generate);

    const keys = await useCase.getVapidKeys();
    expect(keys).toEqual({ publicKey: "pub-A", privateKey: "priv-A" });
    // The pair is persisted (both keys).
    expect(await settings.get(VAPID_PUBLIC_KEY)).toBe("pub-A");
    expect(await settings.get(VAPID_PRIVATE_KEY)).toBe("priv-A");
    expect(generator.callCount()).toBe(1);
  });

  test("getVapidKeys returns the persisted pair without regenerating", async () => {
    const settings = new MemorySettingsRepository();
    const subscriptions = new MemoryPushSubscriptionRepository();
    const generator = fakeKeyGenerator({ publicKey: "pub-B", privateKey: "priv-B" });
    const useCase = new PushSubscriptionUseCase(settings, subscriptions, generator.generate);

    await useCase.getVapidKeys();
    // A second call on the same instance: no regeneration.
    const again = await useCase.getVapidKeys();
    expect(again).toEqual({ publicKey: "pub-B", privateKey: "priv-B" });
    expect(generator.callCount()).toBe(1);
  });

  test("the pair is stable across restarts (a new use case reads the persisted pair)", async () => {
    const settings = new MemorySettingsRepository();
    const subscriptions = new MemoryPushSubscriptionRepository();
    const firstGenerator = fakeKeyGenerator({ publicKey: "pub-C", privateKey: "priv-C" });
    const first = new PushSubscriptionUseCase(settings, subscriptions, firstGenerator.generate);
    await first.getVapidKeys();

    // Simulate a restart: a fresh use case + a generator that would produce
    // DIFFERENT keys. The persisted pair wins (the generator is never called) —
    // a regenerated pair would orphan every existing subscription.
    const secondGenerator = fakeKeyGenerator({ publicKey: "pub-DIFFERENT", privateKey: "priv-X" });
    const second = new PushSubscriptionUseCase(settings, subscriptions, secondGenerator.generate);
    const keys = await second.getVapidKeys();
    expect(keys).toEqual({ publicKey: "pub-C", privateKey: "priv-C" });
    expect(secondGenerator.callCount()).toBe(0);
  });

  test("getVapidPublicKey returns only the public key", async () => {
    const settings = new MemorySettingsRepository();
    const subscriptions = new MemoryPushSubscriptionRepository();
    const useCase = new PushSubscriptionUseCase(
      settings,
      subscriptions,
      () => ({ publicKey: "pub-E", privateKey: "priv-E" }),
    );

    // The public key is the only key material that leaves the host.
    expect(await useCase.getVapidPublicKey()).toBe("pub-E");
  });
});

describe("PushSubscriptionUseCase — subscription storage (design D6)", () => {
  const validSubscription: PushSubscriptionInput = {
    endpoint: "https://push.example.com/abc",
    p256dh: "p256dh-key",
    auth: "auth-key",
  };

  test("subscribe stores the subscription for the device", async () => {
    const useCase = new PushSubscriptionUseCase(
      new MemorySettingsRepository(),
      new MemoryPushSubscriptionRepository(),
      () => ({ publicKey: "p", privateKey: "s" }),
    );

    const record = await useCase.subscribe("device-1", validSubscription);
    expect(record.deviceId).toBe("device-1");
    expect(record.endpoint).toBe(validSubscription.endpoint);
    expect(record.p256dh).toBe("p256dh-key");
    expect(record.auth).toBe("auth-key");
  });

  test("subscribe rejects a non-https endpoint", async () => {
    const useCase = new PushSubscriptionUseCase(
      new MemorySettingsRepository(),
      new MemoryPushSubscriptionRepository(),
      () => ({ publicKey: "p", privateKey: "s" }),
    );

    const error = (await captureError(
      useCase.subscribe("device-1", { ...validSubscription, endpoint: "http://push.example.com" }),
    )) as ApplicationError;
    expect(error).toBeInstanceOf(ApplicationError);
    expect(error.code).toBe("PUSH_SUBSCRIPTION_INVALID");
  });

  test("subscribe rejects a malformed endpoint", async () => {
    const useCase = new PushSubscriptionUseCase(
      new MemorySettingsRepository(),
      new MemoryPushSubscriptionRepository(),
      () => ({ publicKey: "p", privateKey: "s" }),
    );

    const error = (await captureError(
      useCase.subscribe("device-1", { ...validSubscription, endpoint: "not a url" }),
    )) as ApplicationError;
    expect(error.code).toBe("PUSH_SUBSCRIPTION_INVALID");
  });

  test("subscribe rejects empty encryption keys", async () => {
    const useCase = new PushSubscriptionUseCase(
      new MemorySettingsRepository(),
      new MemoryPushSubscriptionRepository(),
      () => ({ publicKey: "p", privateKey: "s" }),
    );

    const error = (await captureError(
      useCase.subscribe("device-1", { ...validSubscription, auth: "" }),
    )) as ApplicationError;
    expect(error.code).toBe("PUSH_SUBSCRIPTION_INVALID");
  });

  test("unsubscribe removes the subscription by endpoint", async () => {
    const subscriptions = new MemoryPushSubscriptionRepository();
    const useCase = new PushSubscriptionUseCase(
      new MemorySettingsRepository(),
      subscriptions,
      () => ({ publicKey: "p", privateKey: "s" }),
    );

    await useCase.subscribe("device-1", validSubscription);
    expect(await useCase.unsubscribe(validSubscription.endpoint)).toBe(true);
    // A second unsubscribe is a no-op.
    expect(await useCase.unsubscribe(validSubscription.endpoint)).toBe(false);
  });

  test("listActiveSubscriptions returns the stored subscriptions", async () => {
    const useCase = new PushSubscriptionUseCase(
      new MemorySettingsRepository(),
      new MemoryPushSubscriptionRepository(),
      () => ({ publicKey: "p", privateKey: "s" }),
    );

    await useCase.subscribe("device-1", validSubscription);
    const list = await useCase.listActiveSubscriptions();
    expect(list).toHaveLength(1);
    expect(list[0]!.endpoint).toBe(validSubscription.endpoint);
  });
});
