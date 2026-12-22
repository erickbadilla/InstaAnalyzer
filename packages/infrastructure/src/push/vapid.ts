import { generateVAPIDKeys } from "web-push";

import type { VapidKeyPair } from "@instaanalyzer/application";

/**
 * VAPID key generation (design D6; spec `remote-access` — mobile-pwa delta).
 *
 * The host generates a VAPID (Voluntary Application Server Identification)
 * key pair once and reuses it: the PUBLIC key is embedded in the PWA config
 * (the browser's PushManager needs it to subscribe), the PRIVATE key signs the
 * push requests the host sends to the OS push service. The pair is generated
 * by `web-push` (the Web Push library) and persisted by the caller (the
 * `PushSubscriptionUseCase` stores it in `application_settings` — SQLite,
 * already 0600, the repo's source of truth for durable state).
 *
 * This factory is injectable so the application-layer use case stays free of
 * the `web-push` dependency (hexagonal: the port is a plain function).
 */

/** Generates a fresh VAPID key pair (ECDSA P-256, base64url-encoded). */
export function generateVapidKeys(): VapidKeyPair {
  const keys = generateVAPIDKeys();
  return { publicKey: keys.publicKey, privateKey: keys.privateKey };
}
