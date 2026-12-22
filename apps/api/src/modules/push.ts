import { Elysia, t } from "elysia";

import { DEVICE_CREDENTIAL_HEADER } from "@instaanalyzer/infrastructure";

import {
  errorResponses,
  pushSubscribeResultSchema,
  pushUnsubscribeResultSchema,
  vapidPublicKeySchema,
} from "../schemas";
import type { AppDependencies } from "../deps";

/**
 * Web Push endpoints (spec `remote-access` — mobile-pwa delta; design D6).
 *
 * - `GET /api/push/vapid-public-key` — the VAPID PUBLIC key the PWA embeds to
 *   subscribe (the browser's PushManager needs it). The PUBLIC key is the only
 *   key material that leaves the host; the private key signs push requests
 *   server-side only and never crosses this boundary.
 * - `POST /api/push/subscribe` — a paired device stores its push subscription
 *   (the push-service endpoint + the browser-generated encryption keys). The
 *   endpoint is the subscription's identity: re-subscribing updates the row.
 * - `DELETE /api/push/subscribe` — a paired device removes its subscription.
 *
 * Subscriptions belong to PAIRED DEVICES (the mobile-pwa spec): the route
 * resolves the device from the presented `x-igpm-device` credential. A
 * session-token-only request (the host dashboard) has no device to associate —
 * it is refused (the host is not a paired device; notifications are for the
 * user's devices).
 *
 * The outbound push SENDER (design D6) is a separate infrastructure concern
 * (task 6.3); these endpoints only manage the subscription store.
 */

const pushSubscribeBody = t.Object({
  endpoint: t.String({ minLength: 1, maxLength: 2048 }),
  keys: t.Object({
    p256dh: t.String({ minLength: 1, maxLength: 512 }),
    auth: t.String({ minLength: 1, maxLength: 512 }),
  }),
});

const pushUnsubscribeBody = t.Object({
  endpoint: t.String({ minLength: 1, maxLength: 2048 }),
});

/**
 * Resolves the paired device from the `x-igpm-device` credential header.
 * Returns `null` when the header is absent or the credential is invalid /
 * revoked — the caller refuses (a subscription needs a device to belong to).
 */
async function resolveDevice(deps: AppDependencies, request: Request) {
  const credential = request.headers.get(DEVICE_CREDENTIAL_HEADER);
  if (credential === null || credential === "") return null;
  return deps.pairing.verifyDevice(credential);
}

/** The refusal body for a request without a paired-device credential. */
const DEVICE_CREDENTIAL_REQUIRED = {
  error: {
    code: "UNAUTHORIZED",
    message: "A paired-device credential is required to manage push subscriptions",
  },
} as const;

export function pushModule(deps: AppDependencies) {
  return new Elysia({ prefix: "/api/push" })
    .get(
      "/vapid-public-key",
      async () => ({ publicKey: await deps.push.getVapidPublicKey() }),
      {
        response: { 200: vapidPublicKeySchema, ...errorResponses },
      },
    )
    .post(
      "/subscribe",
      async ({ body, request, set }) => {
        const device = await resolveDevice(deps, request);
        if (device === null) {
          set.status = 401;
          return DEVICE_CREDENTIAL_REQUIRED;
        }
        const record = await deps.push.subscribe(device.id, {
          endpoint: body.endpoint,
          p256dh: body.keys.p256dh,
          auth: body.keys.auth,
        });
        return { id: record.id };
      },
      {
        body: pushSubscribeBody,
        response: { 200: pushSubscribeResultSchema, ...errorResponses },
      },
    )
    .delete(
      "/subscribe",
      async ({ body, request, set }) => {
        const device = await resolveDevice(deps, request);
        if (device === null) {
          set.status = 401;
          return DEVICE_CREDENTIAL_REQUIRED;
        }
        // The endpoint is the subscription's identity (design D6).
        const removed = await deps.push.unsubscribe(body.endpoint);
        return { removed };
      },
      {
        body: pushUnsubscribeBody,
        response: { 200: pushUnsubscribeResultSchema, ...errorResponses },
      },
    );
}
