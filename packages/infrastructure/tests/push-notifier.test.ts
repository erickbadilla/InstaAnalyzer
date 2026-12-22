import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { VAPID_PRIVATE_KEY, VAPID_PUBLIC_KEY } from "@instaanalyzer/application";
import type { LifecycleNotification } from "@instaanalyzer/application";

import { createDatabaseContext, type DatabaseContext } from "../src/database";
import {
  WebPushNotifier,
  type WebPushSendOptions,
  type WebPushSubscription,
  type WebPushTransport,
} from "../src/push/notifier";

/**
 * Host-side push sender tests (design D6; task 6.3). The transport is a fake
 * (hermetic — no real OS push service), so these assert exactly what the
 * sender would put on the wire: the VAPID details, the target subscriptions,
 * and — critically — that the payload carries ONLY the event class and
 * aggregate counts (spec `remote-access` — mobile-pwa delta: "Minimal
 * notification payloads": no usernames, no DM text).
 */

/** A fake transport that records `setVapidDetails` + `send` calls. */
class FakeTransport implements WebPushTransport {
  vapid: { subject: string; publicKey: string; privateKey: string } | null = null;
  sends: {
    subscription: WebPushSubscription;
    payload: string;
    options: WebPushSendOptions;
  }[] = [];
  /** When set, `send` rejects with this error (to exercise failure handling). */
  sendError: unknown = null;

  setVapidDetails(subject: string, publicKey: string, privateKey: string): void {
    this.vapid = { subject, publicKey, privateKey };
  }
  async send(
    subscription: WebPushSubscription,
    payload: string,
    options: WebPushSendOptions,
  ): Promise<void> {
    if (this.sendError !== null) throw this.sendError;
    this.sends.push({ subscription, payload, options });
  }
}

let context: DatabaseContext;
let transport: FakeTransport;

beforeEach(() => {
  context = createDatabaseContext(":memory:");
  transport = new FakeTransport();
});

afterEach(() => {
  context.close();
});

const NOTIFICATION: LifecycleNotification = {
  event: "operation_completed",
  counts: { completed: 5, failed: 1, pending: 2 },
};

const SUBJECT = "mailto:test@localhost";

function makeNotifier(): WebPushNotifier {
  return new WebPushNotifier(context.pushSubscriptions, context.settings, SUBJECT, transport);
}

/** Stores a VAPID key pair (the sender only reads them). */
async function seedKeys(): Promise<void> {
  await context.settings.set(VAPID_PUBLIC_KEY, "pub-key");
  await context.settings.set(VAPID_PRIVATE_KEY, "priv-key");
}

/** Issues a device and stores one subscription for it. */
async function seedSubscription(endpoint = "https://push.example.com/abc"): Promise<void> {
  const { device } = await context.pairedDevices.issue("Phone");
  await context.pushSubscriptions.upsert(device.id, {
    endpoint,
    p256dh: "p256dh-key",
    auth: "auth-key",
  });
}

describe("WebPushNotifier", () => {
  test("sends the payload { event, counts } to each active subscription", async () => {
    await seedKeys();
    await seedSubscription();

    await makeNotifier().notify(NOTIFICATION);

    expect(transport.sends).toHaveLength(1);
    const send = transport.sends[0]!;
    // The payload is exactly { event, counts } — nothing else can ride along.
    expect(JSON.parse(send.payload)).toEqual({
      event: "operation_completed",
      counts: { completed: 5, failed: 1, pending: 2 },
    });
    expect(Object.keys(JSON.parse(send.payload)).sort()).toEqual(["counts", "event"]);
    // The subscription is passed in the nested keys shape web-push expects.
    expect(send.subscription.endpoint).toBe("https://push.example.com/abc");
    expect(send.subscription.keys).toEqual({ p256dh: "p256dh-key", auth: "auth-key" });
  });

  test("sets the VAPID details (subject + persisted keys) before sending", async () => {
    await seedKeys();
    await seedSubscription();

    await makeNotifier().notify(NOTIFICATION);

    expect(transport.vapid).toEqual({
      subject: SUBJECT,
      publicKey: "pub-key",
      privateKey: "priv-key",
    });
  });

  test("no VAPID keys → no-op (no send, no VAPID details)", async () => {
    await seedSubscription();

    await makeNotifier().notify(NOTIFICATION);

    expect(transport.sends).toHaveLength(0);
    expect(transport.vapid).toBeNull();
  });

  test("no active subscriptions → no-op (no send)", async () => {
    await seedKeys();

    await makeNotifier().notify(NOTIFICATION);

    expect(transport.sends).toHaveLength(0);
  });

  test("a revoked device's subscription is not sent to", async () => {
    await seedKeys();
    const { device } = await context.pairedDevices.issue("Phone");
    await context.pushSubscriptions.upsert(device.id, {
      endpoint: "https://push.example.com/abc",
      p256dh: "p",
      auth: "a",
    });
    await context.pairedDevices.revoke(device.id);

    await makeNotifier().notify(NOTIFICATION);

    expect(transport.sends).toHaveLength(0);
  });

  test("a 404/410 response removes the dead subscription", async () => {
    await seedKeys();
    await seedSubscription("https://push.example.com/gone");
    transport.sendError = Object.assign(new Error("not found"), { statusCode: 404 });

    await makeNotifier().notify(NOTIFICATION);

    // The subscription is removed so it is not retried on the next event.
    const active = await context.pushSubscriptions.listActive();
    expect(active).toHaveLength(0);
  });

  test("a non-404/410 failure is swallowed (subscription kept, no throw)", async () => {
    await seedKeys();
    await seedSubscription();
    transport.sendError = new Error("network error");

    // Best-effort: must not throw.
    await makeNotifier().notify(NOTIFICATION);

    const active = await context.pushSubscriptions.listActive();
    expect(active).toHaveLength(1);
  });

  test("the payload never contains usernames or DM text", async () => {
    await seedKeys();
    await seedSubscription();

    await makeNotifier().notify({
      event: "challenge_detected",
      counts: { completed: 1, failed: 0, pending: 3 },
    });

    // The wire payload is exactly the event class + counts — the sender has no
    // access to identities, and the serialized shape proves it.
    expect(transport.sends[0]!.payload).toBe(
      JSON.stringify({
        event: "challenge_detected",
        counts: { completed: 1, failed: 0, pending: 3 },
      }),
    );
  });
});