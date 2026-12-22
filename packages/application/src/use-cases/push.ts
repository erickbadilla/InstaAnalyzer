import { ApplicationError } from "../errors";
import type {
  PushSubscriptionInput,
  PushSubscriptionRecord,
  PushSubscriptionRepository,
  SettingsRepository,
  VapidKeyPair,
} from "../ports";

/**
 * Web Push subscription management (design D6; spec `remote-access` —
 * mobile-pwa delta).
 *
 * The host generates a VAPID key pair ONCE (load-or-generate) and reuses it:
 * the PUBLIC key is what the PWA embeds to subscribe (the browser's
 * PushManager needs it), the PRIVATE key signs the push requests the host
 * sends to the OS push service. The pair is persisted in `application_settings`
 * (SQLite — the repo's source of truth for durable state, already 0600), so it
 * is stable across restarts (a regenerated pair would orphan every existing
 * subscription).
 *
 * Subscriptions belong to paired devices: the API route resolves the device
 * from the presented credential before calling {@link subscribe}. The endpoint
 * is the subscription's identity — re-subscribing updates the row (a browser
 * may rotate its encryption keys).
 *
 * This use case is ports-only (SettingsRepository + PushSubscriptionRepository
 * + an injectable key generator); the outbound push SENDER (design D6) is a
 * separate infrastructure concern (task 6.3).
 */

/** The persisted VAPID public key (the PWA embeds it to subscribe). */
export const VAPID_PUBLIC_KEY = "push_vapid_public_key";
/** The persisted VAPID private key (signs the host's push requests). */
export const VAPID_PRIVATE_KEY = "push_vapid_private_key";

export class PushSubscriptionUseCase {
  constructor(
    private readonly settings: SettingsRepository,
    private readonly subscriptions: PushSubscriptionRepository,
    /** Generates a fresh VAPID key pair (injectable — tests use a fake). */
    private readonly generateKeys: () => VapidKeyPair,
  ) {}

  /**
   * The VAPID key pair, load-or-generate: the persisted pair when both keys
   * are present, otherwise a freshly generated pair (persisted before it is
   * returned, so a crash mid-generation cannot orphan a half-written pair).
   */
  async getVapidKeys(): Promise<VapidKeyPair> {
    const publicKey = await this.settings.get(VAPID_PUBLIC_KEY);
    const privateKey = await this.settings.get(VAPID_PRIVATE_KEY);
    if (publicKey !== null && privateKey !== null) {
      return { publicKey, privateKey };
    }
    const keys = this.generateKeys();
    await this.settings.set(VAPID_PUBLIC_KEY, keys.publicKey);
    await this.settings.set(VAPID_PRIVATE_KEY, keys.privateKey);
    return keys;
  }

  /**
   * The VAPID PUBLIC key (load-or-generate). This is the only key material
   * that leaves the host — the PWA embeds it to subscribe. The private key
   * NEVER crosses this boundary (it signs push requests server-side only).
   */
  async getVapidPublicKey(): Promise<string> {
    return (await this.getVapidKeys()).publicKey;
  }

  /**
   * Stores a paired device's push subscription (upsert by endpoint — a
   * re-subscribe updates the row). The endpoint must be an https URL (the OS
   * push services are https) and the encryption keys non-empty.
   */
  async subscribe(
    deviceId: string,
    subscription: PushSubscriptionInput,
  ): Promise<PushSubscriptionRecord> {
    this.validateSubscription(subscription);
    return this.subscriptions.upsert(deviceId, subscription);
  }

  /** Removes the subscription with the given endpoint; true if one was removed. */
  async unsubscribe(endpoint: string): Promise<boolean> {
    return this.subscriptions.deleteByEndpoint(endpoint);
  }

  /**
   * Subscriptions eligible for delivery (devices that are NOT revoked) — the
   * sender's target list (design D6).
   */
  async listActiveSubscriptions(): Promise<PushSubscriptionRecord[]> {
    return this.subscriptions.listActive();
  }

  /** Validates a subscription's shape (the endpoint is an https URL). */
  private validateSubscription(subscription: PushSubscriptionInput): void {
    let url: URL;
    try {
      url = new URL(subscription.endpoint);
    } catch {
      throw ApplicationError.pushSubscriptionInvalid("the endpoint is not a valid URL");
    }
    if (url.protocol !== "https:") {
      throw ApplicationError.pushSubscriptionInvalid("the endpoint must be an https URL");
    }
    if (subscription.p256dh.length === 0 || subscription.auth.length === 0) {
      throw ApplicationError.pushSubscriptionInvalid("the subscription keys must be non-empty");
    }
  }
}
