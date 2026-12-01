import { rm } from "node:fs/promises";
import { join } from "node:path";

import { ensureAppDataLayout, pathExists, resolveAppDataDir } from "@instaanalyzer/infrastructure";

import { createDatabaseContext } from "../compose";
import { fail, ok, section, warn } from "../ui";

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
  if (sub !== "reset") {
    console.error("usage: bun browser reset <account> [--yes]");
    return 1;
  }
  const accountSelector = args[0];
  if (!accountSelector) {
    console.error("usage: bun browser reset <account> [--yes]");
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
