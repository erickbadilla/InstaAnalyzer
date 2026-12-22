import { sendNotification, setVapidDetails } from "web-push";

import { VAPID_PRIVATE_KEY, VAPID_PUBLIC_KEY } from "@instaanalyzer/application";
import type {
  LifecycleNotification,
  LifecycleNotifierPort,
  PushSubscriptionRepository,
  SettingsRepository,
} from "@instaanalyzer/application";

/**
 * Host-side Web Push sender (design D6; task 6.3). Sends a lifecycle
 * notification to each subscribed device via the OS push service (FCM /
 * Mozilla), outbound-only.
 *
 * BEST-EFFORT: failures never propagate — a push failure must not break the
 * operation flow (the notification is a convenience, not a guarantee). The
 * whole `notify` body is wrapped so nothing escapes, and each subscription's
 * send is isolated (`Promise.allSettled`) so one bad endpoint cannot sink the
 * rest.
 *
 * PAYLOAD DISCIPLINE (spec `remote-access` — mobile-pwa delta: "Minimal
 * notification payloads"): the payload carries the event class and aggregate
 * counts ONLY — never usernames, never DM text, no other sensitive content.
 * The `LifecycleNotification` type structurally cannot carry identities, and
 * the serialized payload is exactly `{ event, counts }`.
 */

/** Socket timeout for a single push send (ms) — a slow push service must not hang the sender. */
const PUSH_SEND_TIMEOUT_MS = 10_000;
/** How long the push service retains an undelivered notification (seconds). */
const PUSH_TTL_SECONDS = 86_400;

/**
 * The default VAPID subject (identifies the sender to the push service). The
 * app is local-first with no public domain, so this is a placeholder contact —
 * the push service accepts any valid `mailto:`/`https:` URL and does not
 * validate that the contact is reachable.
 */
export const DEFAULT_VAPID_SUBJECT = "mailto:noreply@localhost";

/** The subscription shape `web-push` sends to (the browser PushSubscription shape). */
export interface WebPushSubscription {
  readonly endpoint: string;
  readonly keys: { readonly p256dh: string; readonly auth: string };
}

/** Per-send options forwarded to `web-push`. */
export interface WebPushSendOptions {
  readonly timeout: number;
  readonly TTL: number;
}

/**
 * The outbound transport (injectable — tests use a fake). Bundles the two
 * `web-push` calls the sender needs so the application-facing notifier stays
 * free of the library and hermetically testable.
 */
export interface WebPushTransport {
  setVapidDetails(subject: string, publicKey: string, privateKey: string): void;
  send(
    subscription: WebPushSubscription,
    payload: string,
    options: WebPushSendOptions,
  ): Promise<void>;
}

/** The real transport: `web-push`'s `setVapidDetails` + `sendNotification`. */
export function createWebPushTransport(): WebPushTransport {
  return {
    setVapidDetails: (subject, publicKey, privateKey) => {
      setVapidDetails(subject, publicKey, privateKey);
    },
    send: async (subscription, payload, options) => {
      await sendNotification(subscription, payload, options);
    },
  };
}

export class WebPushNotifier implements LifecycleNotifierPort {
  constructor(
    private readonly subscriptions: PushSubscriptionRepository,
    private readonly settings: SettingsRepository,
    /** The VAPID subject (identifies the sender to the push service). */
    private readonly subject: string,
    private readonly transport: WebPushTransport = createWebPushTransport(),
  ) {}

  async notify(notification: LifecycleNotification): Promise<void> {
    try {
      // The VAPID keys are READ here (load-or-generate is the use case's job).
      // If no keys exist, no subscription can exist either (the PWA needs the
      // public key to subscribe), so this is a no-op.
      const publicKey = await this.settings.get(VAPID_PUBLIC_KEY);
      const privateKey = await this.settings.get(VAPID_PRIVATE_KEY);
      if (publicKey === null || privateKey === null) return;

      const active = await this.subscriptions.listActive();
      if (active.length === 0) return;

      this.transport.setVapidDetails(this.subject, publicKey, privateKey);
      // The payload: event class + aggregate counts ONLY (no identities).
      const payload = JSON.stringify({
        event: notification.event,
        counts: notification.counts,
      });

      await Promise.allSettled(
        active.map(async (sub) => {
          try {
            await this.transport.send(
              { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
              payload,
              { timeout: PUSH_SEND_TIMEOUT_MS, TTL: PUSH_TTL_SECONDS },
            );
          } catch (error) {
            // 404/410: the subscription is gone (the device unsubscribed or
            // the push service expired it) — remove it so it is not retried.
            if (isSubscriptionGone(error)) {
              await this.subscriptions.deleteByEndpoint(sub.endpoint).catch(() => undefined);
            }
            // Any other failure: swallow (best-effort).
          }
        }),
      );
    } catch {
      // Best-effort: a push failure never breaks the operation flow.
    }
  }
}

/** True when `web-push` reports the subscription is gone (404/410). */
function isSubscriptionGone(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  return statusCode === 404 || statusCode === 410;
}