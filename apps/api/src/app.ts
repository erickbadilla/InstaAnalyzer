import { Elysia } from "elysia";

import { installErrorHandling } from "./plugins/errors";
import { securityPlugin } from "./plugins/security";
import { healthModule } from "./modules/health";
import { accountsModule } from "./modules/accounts";
import { importsModule } from "./modules/imports";
import { relationshipsModule } from "./modules/relationships";
import { snapshotsModule } from "./modules/snapshots";
import { movementModule } from "./modules/movement";
import { watchtowerModule } from "./modules/watchtower";
import { blockedModule } from "./modules/blocked";
import { operationsModule } from "./modules/operations";
import { privacyModule } from "./modules/privacy";
import { browserModule } from "./modules/browser";
import { storyMediaModule } from "./modules/story-media";
import { storyViewingModule } from "./modules/story-viewing";
import { storyTrayModule } from "./modules/story-tray";
import { dmReadingModule } from "./modules/dm-reading";
import { dmMessagesModule } from "./modules/dm-messages";
import { avatarsModule } from "./modules/avatars";
import { remoteAccessModule } from "./modules/remote-access";
import { pushModule } from "./modules/push";
import { trackingModule } from "./modules/tracking";
import { llmModule } from "./modules/llm";
import { serveStatic } from "./static";
import type { AppDependencies } from "./deps";

/**
 * The Elysia application factory (spec §6).
 *
 * `createApp` is the whole runtime: the composition root (the CLI) supplies
 * every dependency, and this function assembles security + routes + static
 * serving. Tests call `createApp` with fakes and drive it through
 * `app.handle(request)` without binding a port.
 *
 * `Aot is disabled` so startup is instant and no build cache is written;
 * Eden-T needs only the *type* of the app, not its generated docs.
 */
export function createApp(deps: AppDependencies) {
  // The error handler is installed on the root instance itself (not as a
  // used plugin) so it sees every route and every lifecycle hook below.
  const app = installErrorHandling(
    new Elysia({
      aot: false,
      // Request bodies are small JSON (selections, lists, operation commands);
      // 16 MiB comfortably covers the largest — a saved group with thousands of
      // profile ids — while the host allowlist keeps everything to the machine.
      // Elysia has no dedicated body limit key, so this goes through the Bun
      // `serve` options the adapter forwards. (Every error response shares one
      // envelope instead: each route spreads `errorResponses`, which is what
      // the Eden-T client sees.)
      serve: { maxRequestBodySize: 16 * 1024 * 1024 },
    }),
  )
    .use(securityPlugin(deps.guard))
    .use(healthModule(deps))
    .use(accountsModule(deps))
    .use(importsModule(deps))
    .use(relationshipsModule(deps))
    .use(snapshotsModule(deps))
    .use(movementModule(deps))
    .use(watchtowerModule(deps))
    .use(blockedModule(deps))
    .use(operationsModule(deps))
    .use(privacyModule(deps))
    .use(browserModule(deps))
    .use(storyMediaModule(deps))
    .use(storyViewingModule(deps))
    .use(storyTrayModule(deps))
    .use(dmReadingModule(deps))
    .use(dmMessagesModule(deps))
    .use(avatarsModule(deps))
    .use(remoteAccessModule(deps))
    .use(pushModule(deps))
    .use(trackingModule(deps))
    .use(llmModule(deps));

  // Elysia 1.4 has no `notFound` hook; a handler mounted with no path is
  // the catch-all for routes nothing else claimed.
  return app.mount((request: Request) => serveStatic(deps, request));
}

/** The app type, consumed by the dashboard through `@elysiajs/eden`. */
export type App = ReturnType<typeof createApp>;
