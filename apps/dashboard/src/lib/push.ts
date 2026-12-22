/**
 * Client-side Web Push (spec `remote-access` — mobile-pwa delta; design D6).
 *
 * The phone side of the lifecycle-notification flow: request notification
 * permission, subscribe this device's PushManager with the host's VAPID public
 * key, and hand the subscription to the host (which stores it and later sends
 * pushes via the OS push service — task 6.3). This module only manages THIS
 * device's subscription; the outbound sender is a separate concern.
 *
 * Progressive enhancement: every entry point degrades gracefully. An
 * unsupported browser, a denied permission, or a missing service worker all
 * resolve to "no subscription" (or a thrown error the caller surfaces) rather
 * than crashing the dashboard — push is a convenience, never a requirement.
 */

/** A serialized push subscription, shaped for `POST /api/push/subscribe`. */
export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** The device's push state, read in one pass for the toggle UI. */
export interface PushStatus {
  /** Whether this browser can do Web Push at all. */
  supported: boolean;
  /** The current notification permission ("default" until asked). */
  permission: NotificationPermission;
  /** Whether this device currently holds a push subscription. */
  subscribed: boolean;
}

/** True when this browser exposes the Web Push building blocks. */
export function isPushSupported(): boolean {
  return (
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

/**
 * Decodes a base64url VAPID public key into the bytes `PushManager.subscribe`
 * expects for `applicationServerKey`. The host serves the key base64url (the
 * `web-push` convention); the browser wants raw bytes.
 */
export function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return bytes;
}

/**
 * Requests notification permission (the browser prompt). Returns the resulting
 * state; "denied" when the browser lacks the Notification API.
 */
export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (!("Notification" in window)) return "denied";
  return Notification.requestPermission();
}

/**
 * Reads this device's push state in one pass: support, permission, and whether
 * a subscription already exists. Used by the toggle to render its state.
 */
export async function getPushStatus(): Promise<PushStatus> {
  if (!isPushSupported()) {
    return { supported: false, permission: "denied", subscribed: false };
  }
  const subscription = await getExistingSubscription();
  return {
    supported: true,
    permission: Notification.permission,
    subscribed: subscription !== null,
  };
}

/**
 * The device's current push subscription, or null. Resolves null (rather than
 * hanging) when the service worker is not active — e.g. a non-secure context
 * where registration never completed.
 */
export async function getExistingSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  if (navigator.serviceWorker.controller === null && !(await hasActiveRegistration())) {
    return null;
  }
  const registration = await navigator.serviceWorker.ready;
  return registration.pushManager.getSubscription();
}

/**
 * Subscribes this device: requests permission, then subscribes the PushManager
 * with the VAPID public key. Returns null when unsupported or permission is
 * denied/dismissed (not an error — the UI reflects the blocked state). A
 * subscription failure THROWS, so the caller can surface it.
 */
export async function subscribeToPush(vapidPublicKey: string): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  const permission = await requestNotificationPermission();
  if (permission !== "granted") return null;
  const registration = await navigator.serviceWorker.ready;
  // Re-subscribing is idempotent: reuse an existing subscription (the endpoint
  // is the subscription's identity, design D6).
  const existing = await registration.pushManager.getSubscription();
  if (existing !== null) return existing;
  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
  });
}

/**
 * Unsubscribes this device from the browser's PushManager. Returns whether a
 * subscription was actually removed (false when there was none).
 */
export async function removeSubscription(): Promise<boolean> {
  const existing = await getExistingSubscription();
  if (existing === null) return false;
  return existing.unsubscribe();
}

/**
 * Shapes a subscription for the subscribe endpoint. `toJSON()` already yields
 * the base64url key strings the host stores (and `web-push` sends with).
 */
export function serializeSubscription(subscription: PushSubscription): PushSubscriptionInput {
  // The DOM type is loose (`endpoint?`, `keys?: Record<string, string>`), so
  // narrow each field the host requires before shaping the request body.
  const json = subscription.toJSON();
  const { endpoint } = json;
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (endpoint === undefined || p256dh === undefined || auth === undefined) {
    throw new Error("The push subscription is missing its endpoint or encryption keys");
  }
  return { endpoint, keys: { p256dh, auth } };
}

/**
 * True when at least one service worker registration is active. `ready` alone
 * never resolves without one, so this guards the read against a hang (a
 * non-secure context, or a failed registration).
 */
async function hasActiveRegistration(): Promise<boolean> {
  const registrations = await navigator.serviceWorker.getRegistrations();
  return registrations.length > 0;
}
