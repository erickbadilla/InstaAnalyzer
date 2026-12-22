/**
 * PWA registration (spec `remote-access` — mobile-pwa delta).
 *
 * The web app manifest + service worker make the dashboard installable to the
 * home screen over the tailnet HTTPS endpoint (design D1: `tailscale serve`
 * terminates TLS, which is what makes the PWA a secure context). Registration
 * is a progressive enhancement: it is skipped outside a secure context and
 * any failure is swallowed — the dashboard works fully without it.
 */

/** Hostnames that count as a secure context for service workers. */
const SECURE_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** True when the current origin can host a service worker. */
export function isSecureContextForSw(): boolean {
  if (location.protocol === "https:") return true;
  return SECURE_HOSTNAMES.has(location.hostname);
}

/**
 * Register the service worker (no-op outside a secure context or when the
 * browser lacks service-worker support). Failures are non-fatal: install and
 * push are progressive enhancements, never requirements.
 */
export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  if (!isSecureContextForSw()) return;
  navigator.serviceWorker.register("/sw.js").catch(() => {
    // Non-fatal by design (see above).
  });
}
