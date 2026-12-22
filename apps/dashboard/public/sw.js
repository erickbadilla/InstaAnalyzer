/**
 * InstaAnalyzer service worker (spec `remote-access` — mobile-pwa delta).
 *
 * Minimal by design: the dashboard is local-first — every piece of data lives
 * on the host behind the loopback listener (or the tailnet endpoint via
 * `tailscale serve`), so a cached copy would only ever be stale. The worker
 * exists for PWA installability (a fetch handler is a Chrome install
 * criterion) and as the home of the Web Push `push` listener (task 9.2);
 * it deliberately does NOT cache API responses or the app shell.
 */

// Take over as soon as a new worker activates (no stale SW holding the page).
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// A fetch handler is required for installability. It passes every request
// through to the network untouched — no caching (see the header note).
self.addEventListener("fetch", () => {
  // Intentionally empty: network passthrough is the browser default.
});

// ---------------------------------------------------------------------------
// Web Push (spec `remote-access` — mobile-pwa delta; design D6)
// ---------------------------------------------------------------------------

/**
 * The device's language for the notification text. Best-effort: a service
 * worker's `navigator.language` is not guaranteed, so anything unexpected
 * falls back to English (the counts are numbers either way).
 */
function notificationLanguage() {
  try {
    const lang = (self.navigator && self.navigator.language) || "";
    return String(lang).toLowerCase().startsWith("es") ? "es" : "en";
  } catch {
    return "en";
  }
}

/**
 * Builds the notification title/body from the lifecycle payload. The payload
 * carries the event class and aggregate counts ONLY (spec mobile-pwa: "Minimal
 * notification payloads") — never usernames, never DM text — so the alert can
 * never leak who was acted on or what anyone said. A malformed/absent payload
 * degrades to a generic completion alert rather than throwing in the worker.
 */
function buildNotification(payload) {
  const es = notificationLanguage() === "es";
  const challenged =
    payload !== null && payload !== undefined && payload.event === "challenge_detected";
  const counts = (payload && payload.counts) || {};
  const completed = Number(counts.completed) || 0;
  const failed = Number(counts.failed) || 0;
  const pending = Number(counts.pending) || 0;
  if (challenged) {
    return es
      ? { title: "InstaAnalyzer", body: "Instagram detectó una restricción — se necesita reanudar." }
      : { title: "InstaAnalyzer", body: "Instagram challenge detected — resume needed." };
  }
  return es
    ? {
        title: "InstaAnalyzer",
        body: `Operación finalizada: ${completed} hechas, ${failed} fallidas, ${pending} pendientes.`,
      }
    : {
        title: "InstaAnalyzer",
        body: `Operation finished: ${completed} done, ${failed} failed, ${pending} pending.`,
      };
}

// A lifecycle push arrived: show the notification. The host sends
// `{ event, counts }` (design D6); the text names the event and counts only.
self.addEventListener("push", (event) => {
  let payload = null;
  try {
    if (event.data) payload = event.data.json();
  } catch {
    payload = null;
  }
  const { title, body } = buildNotification(payload);
  event.waitUntil(self.registration.showNotification(title, { body }));
});

// Tapping the notification focuses an open dashboard tab, or opens one.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if ("focus" in client) return client.focus();
        }
        return self.clients.openWindow("/");
      }),
  );
});
