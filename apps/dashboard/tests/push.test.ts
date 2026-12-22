import "./setup";
import { test, expect, afterEach } from "bun:test";

import {
  getExistingSubscription,
  getPushStatus,
  isPushSupported,
  removeSubscription,
  serializeSubscription,
  subscribeToPush,
  urlBase64ToUint8Array,
} from "../src/lib/push";

/**
 * Tests for the client-side Web Push library (task 9.1, spec `remote-access`
 * — mobile-pwa delta; design D6). happy-dom has no `serviceWorker`,
 * `PushManager`, or `Notification`, so the tests install configurable fakes on
 * `window` / `globalThis` / `navigator` and restore them afterwards.
 */

type Restore = () => void;
let restores: Restore[] = [];

afterEach(() => {
  for (const restore of restores) restore();
  restores = [];
});

/** Defines `name` on each target (and records the restore). */
function defineOn(targets: Array<Record<string, unknown>>, name: string, value: unknown): void {
  for (const target of targets) {
    const had = name in target;
    const original = target[name];
    Object.defineProperty(target, name, { configurable: true, value, writable: true });
    restores.push(() => {
      if (had) {
        Object.defineProperty(target, name, { configurable: true, value: original, writable: true });
      } else {
        delete target[name];
      }
    });
  }
}

/** A minimal fake `PushSubscription` (the shape the lib reads). */
interface FakeSubscription {
  endpoint: string;
  unsubscribe: () => Promise<boolean>;
  toJSON: () => { endpoint?: string; keys?: Record<string, string> };
}

function makeSubscription(endpoint = "https://push.example/sub-1"): FakeSubscription {
  return {
    endpoint,
    unsubscribe: async () => true,
    toJSON: () => ({ endpoint, keys: { p256dh: "p256dh-value", auth: "auth-value" } }),
  };
}

/** A valid base64url VAPID public key (65 bytes, the real key size). */
function sampleVapidKey(): string {
  return btoa(String.fromCharCode(...new Uint8Array(65).fill(7)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

interface PushFakeConfig {
  /** The current `Notification.permission` value. */
  permission?: NotificationPermission;
  /** What `Notification.requestPermission()` resolves to. */
  requestPermission?: NotificationPermission;
  /** The subscription `pushManager.getSubscription()` returns. */
  existingSubscription?: FakeSubscription | null;
  /** What `pushManager.subscribe()` resolves to. */
  subscribeResult?: FakeSubscription | null;
  /** When set, `pushManager.subscribe()` rejects with it. */
  subscribeError?: Error;
  /** Number of active registrations (0 → `getRegistrations()` is empty). */
  registrationCount?: number;
}

/** Installs the serviceWorker / PushManager / Notification fakes. */
function installPushFakes(config: PushFakeConfig = {}): {
  subscribeCalls: Array<Record<string, unknown>>;
} {
  const subscribeCalls: Array<Record<string, unknown>> = [];
  const existing = config.existingSubscription ?? null;
  const registrationCount = config.registrationCount ?? 1;

  const registration = {
    pushManager: {
      getSubscription: async () => existing,
      subscribe: async (options: Record<string, unknown>) => {
        subscribeCalls.push(options);
        if (config.subscribeError !== undefined) throw config.subscribeError;
        return config.subscribeResult ?? makeSubscription();
      },
    },
  };

  const serviceWorker = {
    controller: null,
    getRegistrations: async () => (registrationCount > 0 ? [registration] : []),
    ready: Promise.resolve(registration),
  };

  const notification = {
    permission: config.permission ?? "default",
    requestPermission: async () => config.requestPermission ?? "granted",
  };

  defineOn([navigator as unknown as Record<string, unknown>], "serviceWorker", serviceWorker);
  defineOn([window as unknown as Record<string, unknown>], "PushManager", function PushManager() {});
  // `Notification` is read both as `"Notification" in window` and as the bare
  // global, so it is defined on both objects.
  defineOn(
    [window as unknown as Record<string, unknown>, globalThis as unknown as Record<string, unknown>],
    "Notification",
    notification,
  );

  return { subscribeCalls };
}

// ---------------------------------------------------------------------------
// urlBase64ToUint8Array
// ---------------------------------------------------------------------------

test("urlBase64ToUint8Array round-trips base64url (padding, - and _)", () => {
  const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  const urlSafe = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  expect(Array.from(urlBase64ToUint8Array(urlSafe))).toEqual(Array.from(bytes));
});

test("urlBase64ToUint8Array decodes an unpadded key", () => {
  // "aGVsbG8" is base64url for "hello" (padding stripped).
  expect(Array.from(urlBase64ToUint8Array("aGVsbG8"))).toEqual([104, 101, 108, 108, 111]);
});

// ---------------------------------------------------------------------------
// isPushSupported
// ---------------------------------------------------------------------------

test("isPushSupported is false without the browser APIs", () => {
  expect(isPushSupported()).toBe(false);
});

test("isPushSupported is true with the fakes installed", () => {
  installPushFakes();
  expect(isPushSupported()).toBe(true);
});

// ---------------------------------------------------------------------------
// serializeSubscription
// ---------------------------------------------------------------------------

test("serializeSubscription shapes the endpoint and keys", () => {
  const sub = makeSubscription("https://push.example/sub-9") as unknown as PushSubscription;
  expect(serializeSubscription(sub)).toEqual({
    endpoint: "https://push.example/sub-9",
    keys: { p256dh: "p256dh-value", auth: "auth-value" },
  });
});

test("serializeSubscription throws when the encryption keys are missing", () => {
  const sub = {
    endpoint: "https://push.example/x",
    toJSON: () => ({ endpoint: "https://push.example/x" }),
  } as unknown as PushSubscription;
  expect(() => serializeSubscription(sub)).toThrow();
});

// ---------------------------------------------------------------------------
// subscribeToPush
// ---------------------------------------------------------------------------

test("subscribeToPush subscribes with userVisibleOnly when permission is granted", async () => {
  const { subscribeCalls } = installPushFakes({ requestPermission: "granted" });
  const sub = await subscribeToPush(sampleVapidKey());
  expect(sub).not.toBeNull();
  expect(subscribeCalls).toHaveLength(1);
  expect(subscribeCalls[0]?.userVisibleOnly).toBe(true);
  expect(subscribeCalls[0]?.applicationServerKey).toBeInstanceOf(Uint8Array);
});

test("subscribeToPush returns null when permission is denied", async () => {
  const { subscribeCalls } = installPushFakes({ requestPermission: "denied" });
  const sub = await subscribeToPush(sampleVapidKey());
  expect(sub).toBeNull();
  expect(subscribeCalls).toHaveLength(0);
});

test("subscribeToPush returns null when the browser is unsupported", async () => {
  // No fakes installed → isPushSupported() is false.
  const sub = await subscribeToPush(sampleVapidKey());
  expect(sub).toBeNull();
});

test("subscribeToPush reuses an existing subscription (no re-subscribe)", async () => {
  const existing = makeSubscription("https://push.example/existing");
  const { subscribeCalls } = installPushFakes({
    requestPermission: "granted",
    existingSubscription: existing,
  });
  const sub = await subscribeToPush(sampleVapidKey());
  expect(sub).toBe(existing as unknown as PushSubscription);
  expect(subscribeCalls).toHaveLength(0);
});

test("subscribeToPush propagates a subscription failure", async () => {
  installPushFakes({ requestPermission: "granted", subscribeError: new Error("boom") });
  await expect(subscribeToPush(sampleVapidKey())).rejects.toThrow("boom");
});

// ---------------------------------------------------------------------------
// getExistingSubscription / removeSubscription
// ---------------------------------------------------------------------------

test("getExistingSubscription returns the current subscription", async () => {
  const existing = makeSubscription();
  installPushFakes({ existingSubscription: existing });
  expect(await getExistingSubscription()).toBe(existing as unknown as PushSubscription);
});

test("getExistingSubscription returns null when there is no registration", async () => {
  installPushFakes({ registrationCount: 0 });
  expect(await getExistingSubscription()).toBeNull();
});

test("removeSubscription unsubscribes and reports removal", async () => {
  const existing = makeSubscription();
  let unsubscribed = false;
  existing.unsubscribe = async () => {
    unsubscribed = true;
    return true;
  };
  installPushFakes({ existingSubscription: existing });
  expect(await removeSubscription()).toBe(true);
  expect(unsubscribed).toBe(true);
});

test("removeSubscription returns false when there is no subscription", async () => {
  installPushFakes({ existingSubscription: null });
  expect(await removeSubscription()).toBe(false);
});

// ---------------------------------------------------------------------------
// getPushStatus
// ---------------------------------------------------------------------------

test("getPushStatus reports unsupported without the APIs", async () => {
  expect(await getPushStatus()).toEqual({
    supported: false,
    permission: "denied",
    subscribed: false,
  });
});

test("getPushStatus reports permission + subscription", async () => {
  installPushFakes({ permission: "granted", existingSubscription: makeSubscription() });
  expect(await getPushStatus()).toEqual({
    supported: true,
    permission: "granted",
    subscribed: true,
  });
});

test("getPushStatus reports not-subscribed with default permission", async () => {
  installPushFakes({ permission: "default", existingSubscription: null });
  expect(await getPushStatus()).toEqual({
    supported: true,
    permission: "default",
    subscribed: false,
  });
});
