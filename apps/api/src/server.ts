import { createApp } from "./app";
import { applyRemoteAccessToGuard } from "./modules/remote-access";
import type { AppDependencies } from "./deps";

/**
 * Boots the local API server.
 *
 * Binding to `127.0.0.1` is a security contract (spec §19): the server must
 * never be reachable from the network, so the host is fixed and not an
 * option.
 */
export interface LocalServerHandle {
  /** The port actually bound (useful when 0 was requested). */
  readonly port: number;
  readonly host: "127.0.0.1";
  /** The per-startup session token the CLI must hand to the browser. */
  readonly sessionToken: string;
  /** The URL to open in the browser (token included, query-param form). */
  readonly openUrl: string;
  close(): Promise<void>;
}

/**
 * Structural type for a bound server. Elysia exposes it as `app.server`
 * (Bun's `Server`); this module only needs `port` and `stop`, so the
 * structural type avoids depending on the server flavor type.
 */
interface BoundServer {
  /** `number | undefined` because Bun allows unix-socket servers (no port). */
  readonly port: number | undefined;
  stop(closeActiveConnections?: boolean): void | Promise<void>;
}

export async function startServer(
  deps: AppDependencies,
  options: { port?: number } = {},
): Promise<LocalServerHandle> {
  const port = options.port ?? 4321;
  const app = createApp(deps);

  // Startup guard sync (design D7): when remote access was persisted as on,
  // re-arm the guard's tailnet-hostname allowlist + device verifier BEFORE the
  // server accepts requests, so a paired device is authorized from the first
  // request. Skipped entirely when off (the default) — no Tailscale CLI call.
  if (await deps.remoteAccess.isEnabled()) {
    const status = await deps.remoteAccess.getStatus();
    applyRemoteAccessToGuard(deps, status);
  }

  return new Promise((resolvePromise, rejectPromise) => {
    let server: BoundServer | null = null;
    try {
      // Synchronous under the Bun adapter: `Bun.serve` either binds (and
      // leaves the live server on `app.server`) or throws — most often
      // EADDRINUSE when another instance already owns the port.
      app.listen({ port, hostname: "127.0.0.1" });
      server = app.server;
    } catch (error) {
      rejectPromise(
        error instanceof Error
          ? new Error(
              `Failed to bind 127.0.0.1:${port} — is another instance running? (${error.message})`,
            )
          : error,
      );
      return;
    }
    if (!server) {
      rejectPromise(new Error("The server did not bind; no socket is available"));
      return;
    }

    resolvePromise({
      // We only ever bind `port` + `hostname`, so a bound server always has a
      // number; `?? port` covers the (unreachable here) unix-socket shape.
      port: server.port ?? port,
      host: "127.0.0.1",
      sessionToken: deps.guard.sessionToken,
      openUrl: `http://127.0.0.1:${server.port}/?token=${deps.guard.sessionToken}`,
      close: () => {
        server.stop(true);
        return Promise.resolve();
      },
    });
  });
}
