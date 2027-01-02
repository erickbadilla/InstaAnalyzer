import { createApp } from "./app";
import { applyRemoteAccessToGuard } from "./modules/remote-access";
import type { AppDependencies } from "./deps";
import type { WatchtowerService, WatchtowerSweepResult } from "@instaanalyzer/application";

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
 * The watchtower digest schedule (ADR 0030): every morning at 09:00, system
 * local time zone. `Bun.cron` interprets the expression in the system local
 * zone (the same way crontab/launchd/Task Scheduler read them), so a "every
 * morning" digest is wall-clock-stable across DST transitions.
 */
export const WATCHTOWER_CRON_SCHEDULE = "0 9 * * *";

/**
 * One watchtower surfacing sweep — the body of BOTH the cron handler and the
 * on-startup catch-up (design D3: a schedule window missed while the app was
 * closed is covered on startup). STRICTLY READ-ONLY (design D5): it only
 * drives `watchtower.surfaceAll()`, which reads local data (snapshots,
 * settings) and writes the lightweight surfacing marker — it never calls an
 * Instagram-changing tool. Per-account failures are contained by `surfaceAll`
 * and logged here (the application layer stays side-effect-free); the result
 * is returned so callers (and tests) can observe it.
 */
export async function runWatchtowerSweep(
  watchtower: WatchtowerService,
): Promise<WatchtowerSweepResult> {
  const result = await watchtower.surfaceAll();
  for (const failure of result.failures) {
    console.error(
      `[igpm] watchtower: surfacing failed for account ${failure.accountId}:`,
      failure.error,
    );
  }
  return result;
}

/**
 * The read-only cron handler (design D5). Wrapped so a rejected sweep never
 * becomes an unhandled rejection in `Bun.cron` (a rejected handler would
 * otherwise exit the process with code 1). The handler takes the full
 * dependency graph so the read-only guarantee is testable end-to-end: a test
 * injects a recording browser and asserts the handler never touches it.
 */
export function createWatchtowerCronHandler(
  deps: AppDependencies,
): () => Promise<void> {
  return async () => {
    try {
      await runWatchtowerSweep(deps.watchtower);
    } catch (error) {
      // Belt-and-braces: `surfaceAll` contains per-account errors, but a
      // rejected handler must never become an unhandled rejection.
      console.error("[igpm] watchtower: sweep failed:", error);
    }
  };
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

    // Watchtower (spec `watchtower`; ADR 0030): the in-process cron surfaces
    // the change digest every morning. Registered ONLY after the server binds,
    // so a failed bind leaves no dangling job. The handler is strictly
    // read-only (design D5) — it computes/surfaces the digest from local data
    // and never changes an Instagram account.
    const watchtowerHandler = createWatchtowerCronHandler(deps);
    const watchtowerJob = Bun.cron(WATCHTOWER_CRON_SCHEDULE, watchtowerHandler);
    // The job is a background task — the server (and the CLI's run-forever
    // promise) keep the process alive, so the cron must not independently
    // hold it open.
    watchtowerJob.unref();

    // On-startup catch-up (design D3): a schedule window missed while the app
    // was closed is covered here — surface any digest that is new since the
    // last surfacing. Fire-and-forget: it is read-only and never rejects.
    void watchtowerHandler();

    resolvePromise({
      // We only ever bind `port` + `hostname`, so a bound server always has a
      // number; `?? port` covers the (unreachable here) unix-socket shape.
      port: server.port ?? port,
      host: "127.0.0.1",
      sessionToken: deps.guard.sessionToken,
      openUrl: `http://127.0.0.1:${server.port}/?token=${deps.guard.sessionToken}`,
      close: () => {
        watchtowerJob.stop();
        server.stop(true);
        return Promise.resolve();
      },
    });
  });
}
