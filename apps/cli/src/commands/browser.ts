import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

import { ensureAppDataLayout, pathExists, resolveAgentRuntime, resolveAppDataDir } from "@instaanalyzer/infrastructure";

import { createDatabaseContext } from "../compose";
import { cliName } from "../cli-name";
import { fail, ok, section, warn } from "../ui";

/**
 * `browser install`: downloads the Chromium browser Playwright needs.
 *
 * The agent payload is resolved parent-side (the compiled executable extracts
 * the embedded tarball to its cache directory first), then the Playwright CLI
 * is executed by the same runtime — the compiled executable re-invoked with
 * BUN_BE_BUN=1 in production, the ordinary Bun runtime in a source checkout —
 * so no external Node.js or Bun installation is required.
 *
 * Exported so `start` can reuse the exact same flow when it offers the
 * inline install (change `chromium-install-prompt`, design D2).
 */
export async function installChromium(): Promise<number> {
  section("Browser install");
  let runtime;
  try {
    runtime = await resolveAgentRuntime();
  } catch (error) {
    fail("Could not resolve the browser agent runtime", error instanceof Error ? error.message : String(error));
    return 1;
  }

  // cli.js is not in playwright's exports map — resolve the package root and
  // join cli.js beside it (require.resolve("playwright/cli.js") would throw
  // ERR_PACKAGE_PATH_NOT_EXPORTED). createRequire walks up from the agent
  // path, so this resolves both beside the extracted payload and in a source
  // checkout.
  const require = createRequire(runtime.agentPath);
  let cliJs: string;
  try {
    const packageJson = require.resolve("playwright/package.json");
    cliJs = join(dirname(packageJson), "cli.js");
  } catch (error) {
    fail("Could not resolve the Playwright CLI", error instanceof Error ? error.message : String(error));
    return 1;
  }

  // Compiled mode: the same executable runs the CLI with BUN_BE_BUN=1 — set
  // only on this child, never inherited by application-mode subprocesses.
  // Dev mode: the ordinary Bun runtime runs it; BUN_BE_BUN is dropped so a
  // stray value in the parent's environment cannot turn the CLI into the Bun
  // CLI.
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== "BUN_BE_BUN") env[key] = value;
  }
  if (runtime.compiled) {
    env.BUN_BE_BUN = "1";
  }

  let proc;
  try {
    proc = Bun.spawn([process.execPath, cliJs, "install", "chromium"], {
      stdio: ["inherit", "inherit", "inherit"],
      env,
    });
  } catch (error) {
    fail("Could not start the Playwright CLI", error instanceof Error ? error.message : String(error));
    return 1;
  }
  const code = await proc.exited;
  if (code !== 0) {
    fail("Chromium install failed", `playwright cli exited with code ${code}`);
    return code ?? 1;
  }
  ok("Chromium installed");
  return 0;
}

/**
 * `browser reset <account>`: deletes the dedicated browser profile for an
 * account (cookies, storage, cache — everything that browser kept).
 *
 * Use this when a browser session gets stuck, gets flagged by Instagram,
 * or you want a clean slate. The app's data (SQLite) is untouched.
 */
export async function browserCommand(
  sub: string,
  args: string[],
  flags: Record<string, string | undefined>,
): Promise<number> {
  if (sub === "install") {
    return installChromium();
  }
  const name = cliName();
  if (sub !== "reset") {
    console.error(`usage: ${name} browser install | reset <account> [--yes]`);
    return 1;
  }
  const accountSelector = args[0];
  if (!accountSelector) {
    console.error(`usage: ${name} browser reset <account> [--yes]`);
    return 1;
  }

  const root = resolveAppDataDir();
  const layout = await ensureAppDataLayout(root);
  const db = createDatabaseContext(layout.databasePath);
  db.migrate();

  try {
    const selector = accountSelector.trim().toLowerCase();
    const accounts = await db.accounts.list();
    const account = accounts.find(
      (a) =>
        a.id === accountSelector ||
        a.displayName.toLowerCase() === selector ||
        (a.instagramUsername ?? "").toLowerCase() === selector,
    );
    if (!account) {
      fail("Account not found", accountSelector);
      return 1;
    }

    const profileDir = join(layout.browserProfilesDir, account.id);
    if (!(await pathExists(profileDir))) {
      warn("No browser profile exists", `${account.displayName} has never launched a browser here`);
      return 0;
    }

    if (flags.yes !== "true") {
      fail("Aborted", `would delete ${profileDir} — re-run with --yes to confirm`);
      return 1;
    }

    await rm(profileDir, { recursive: true, force: true });
    section(`Browser profile reset for ${account.displayName}`);
    ok("Deleted", profileDir);
    warn("The next browser launch starts a fresh, unauthenticated session");
    return 0;
  } finally {
    db.close();
  }
}
