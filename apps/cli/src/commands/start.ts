import {
  createBrowserSession,
  ensureAppDataLayout,
  FilesystemStoryTempStore,
  PlaywrightBrowserSession,
  resolveAppDataDir,
  UnavailableBrowserSession,
} from "@instaanalyzer/infrastructure";

import { createDatabaseContext } from "../compose";
import { cliName } from "../cli-name";
import { createServerApp } from "../server-factory";
import { resolveStaticDir } from "../static-dir";
import { startupTrace } from "../startup-trace";
import { confirm, dim, info, ok, section, warn } from "../ui";
import { installChromium } from "./browser";

export interface StartOptions {
  /** Port to bind (127.0.0.1 only, always). Default: 4321 or IGPM_PORT. */
  port?: number;
  /** Do not open the browser automatically (headless machines, tests). */
  noBrowser?: boolean;
}

/**
 * `start` (spec §3.1): environment check → data directory → database +
 * migrations → composition → local server → open the dashboard in the
 * user's own browser.
 *
 * The server binds 127.0.0.1 only; the per-run session token is carried in
 * the URL the CLI hands to the browser (never written to disk).
 */
export async function startCommand(options: StartOptions = {}): Promise<number> {
  const requested = options.port ?? process.env.IGPM_PORT;
  const port = Number(requested ?? 4321);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`start: invalid port "${String(requested)}" (expected 1-65535)`);
    return 1;
  }

  section("Starting InstaAnalyzer");
  ok("Runtime", `Bun ${Bun.version} on ${process.platform}/${process.arch}`);

  // 1. Data directory (0700, platform-conventional location).
  startupTrace("start: data-dir");
  const root = resolveAppDataDir();
  const layout = await ensureAppDataLayout(root);
  ok("Data directory", root);

  // 2. Database + migrations.
  startupTrace("start: database");
  const db = createDatabaseContext(layout.databasePath);
  const { applied } = db.migrate();
  ok(
    "Database",
    `schema v${db.schemaVersion()}${applied > 0 ? ` (${applied} migration(s) applied)` : ""}`,
  );

  // Session cleanup (design D8): captured story media AND DM captures are
  // SESSION-only. The temp files are wiped at startup — nothing is open, so no
  // viewer can race the cleanup — and the rows are the session's record of that
  // capture, so they are purged alongside the files. Otherwise the viewer would
  // show phantom authors/items whose media is gone (stories), or a re-read would
  // show the previous session's messages duplicated alongside the new capture
  // (DMs). Saved copies are the user's own files (outside the temp root) and are
  // never touched. Rows are deleted BEFORE the folders, so a crash mid-cleanup
  // can only orphan files (cleaned at the next startup), never leave phantom
  // rows behind.
  startupTrace("start: session-cleanup");
  await db.storyMedia.deleteAll();
  await db.dmMessages.deleteAll();
  await new FilesystemStoryTempStore(layout.storyTempDir).clearAllRuns();

  // 3. Browser automation (Phase 8): a visible Chromium per account, driven
  // through a local Bun agent. The probe decides between the real adapter
  // and an unavailable stub with an actionable message. The avatar cache root
  // (design D3) is threaded so the collect run downloads profile pictures.
  // When the stub says Chromium is simply missing and stdin is interactive,
  // offer the install inline (change `chromium-install-prompt`, design D4):
  // accept → install + fresh probe; decline, install failure, or non-TTY
  // stdin → the warn-and-continue path below, unchanged. `--no-browser` does
  // not suppress the prompt — it only skips opening the dashboard URL.
  startupTrace("start: browser");
  let browser = await createBrowserSession(layout.browserProfilesDir, {
    avatarsDir: layout.avatarsDir,
  });
  if (
    browser instanceof UnavailableBrowserSession &&
    browser.kind === "chromium-missing" &&
    process.stdin.isTTY === true
  ) {
    startupTrace("start: chromium-install-prompt");
    const accepted = await confirm("  Chromium is not installed — install it now?", true);
    if (accepted) {
      startupTrace("start: chromium-install");
      const code = await installChromium();
      if (code === 0) {
        // Fresh probe — never assume the install fixed it (no assumed success).
        browser = await createBrowserSession(layout.browserProfilesDir, {
          avatarsDir: layout.avatarsDir,
        });
      }
    }
  }
  if (browser instanceof PlaywrightBrowserSession) {
    ok("Browser automation", "ready — start sessions from the dashboard (visible Chromium)");
  } else {
    warn("Browser automation", browser.message);
  }

  // 4. Composition + server.
  startupTrace("start: static-dir");
  const staticDir = await resolveStaticDir();
  // The resolved value is the key diagnostic for the embedded-asset path
  // (a compiled binary on a machine without the source tree must land on the
  // virtual `/$bunfs/...` directory — `undefined` here means the dashboard
  // will 404 and the server, though bound, never serves `/`).
  startupTrace(`start: static-dir resolved=${staticDir ?? "undefined"}`);
  if (!staticDir) {
    const name = cliName();
    warn(
      "Dashboard not built yet",
      name === "bun"
        ? "run `bun run build` — the API works without it"
        : "the embedded dashboard could not be found — reinstall the app",
    );
  }
  startupTrace(`start: server-listen port=${String(port)}`);
  const { handle } = await createServerApp(db, {
    port,
    staticDir,
    browser,
    storyTempDir: layout.storyTempDir,
    avatarsDir: layout.avatarsDir,
    credentialsDir: layout.credentialsDir,
  });
  startupTrace("start: server-listening");

  ok("Server", `http://127.0.0.1:${handle.port} ${dim("(loopback only — never on your network)")}`);
  ok("Open", handle.openUrl);

  if (!options.noBrowser) {
    openBrowser(handle.openUrl);
    info("Log in to Instagram in the browser window that opens — the app never sees your password");
  }

  // 5. Graceful shutdown (spec §20): close the browser session, then the DB.
  let closing = false;
  const shutdown = (signal: string): void => {
    if (closing) return;
    closing = true;
    console.log(`\n${dim(`${signal} received — shutting down…`)}`);
    void (async () => {
      await handle.close();
      // Closes any open browser windows and stops the Bun agent, so nothing
      // is orphaned (the agent is a child process, not daemonized).
      await browser.dispose().catch(() => {});
      db.close();
      console.log(`  ${ok("bye")}`.trimStart());
      process.exit(0);
    })();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  // Run until signalled.
  await new Promise<void>(() => {});
  return 0;
}

function openBrowser(url: string): void {
  let shell: ReturnType<typeof Bun.$>;
  if (process.platform === "darwin") {
    shell = Bun.$`open ${url}`;
  } else if (process.platform === "win32") {
    shell = Bun.$`cmd /c start "" ${url}`;
  } else {
    shell = Bun.$`xdg-open ${url}`;
  }
  // `quiet()` swallows output; awaiting a failing shell rejects, which the
  // catch turns into a warning — opening the browser is best-effort.
  void shell
    .quiet()
    .catch((error: unknown) => warn("Could not open the browser automatically", String(error)));
}
