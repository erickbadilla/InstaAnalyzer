import { rm } from "node:fs/promises";

import { nowIso } from "@instaanalyzer/shared";
import { ensureAppDataLayout, resolveAppDataDir } from "@instaanalyzer/infrastructure";

import { createDatabaseContext } from "../compose";
import { cliName } from "../cli-name";
import { fail, kv, ok, section } from "../ui";

/**
 * `data export <path>` / `data delete`.
 *
 * The application is local-first: everything collected lives in your own
 * SQLite file, and these commands let you take it with you or destroy it
 * deliberately.
 */
export async function dataCommand(
  sub: string,
  args: string[],
  flags: Record<string, string | undefined>,
): Promise<number> {
  const name = await cliName();
  if (sub === "export") {
    const outputPath = args[0];
    if (!outputPath) {
      console.error(`usage: ${name} data export <file.json>`);
      return 1;
    }
    return exportData(outputPath);
  }
  if (sub === "delete") {
    return deleteData(flags.yes === "true");
  }
  console.error(`usage: ${name} data <export <file.json> | delete --yes>`);
  return 1;
}

async function exportData(outputPath: string): Promise<number> {
  const root = resolveAppDataDir();
  const layout = await ensureAppDataLayout(root);
  const db = createDatabaseContext(layout.databasePath);
  db.migrate();

  try {
    const all = <T>(sql: string): T[] => db.db.query(sql).all() as T[];

    const payload = {
      application: "instagram-privacy-manager",
      exportedAt: nowIso(),
      schemaVersion: db.schemaVersion(),
      accounts: all("SELECT * FROM accounts ORDER BY display_name"),
      relationshipSnapshots: all("SELECT * FROM relationship_snapshots ORDER BY captured_at DESC"),
      importHistory: all("SELECT * FROM import_history ORDER BY imported_at DESC"),
      operations: all("SELECT * FROM operations ORDER BY created_at DESC"),
      operationItems: all("SELECT * FROM operation_items"),
      privacyLists: all("SELECT * FROM privacy_lists ORDER BY name"),
      privacyListMembers: all("SELECT * FROM privacy_list_members"),
      profiles: all("SELECT * FROM instagram_profiles ORDER BY username"),
    };
    await Bun.write(outputPath, JSON.stringify(payload, null, 2));
    section("Data exported");
    kv([
      ["File", outputPath],
      ["Accounts", String(payload.accounts.length)],
      ["Profiles", String(payload.profiles.length)],
      ["Snapshots", String(payload.relationshipSnapshots.length)],
      ["Operations", String(payload.operations.length)],
    ]);
    ok("Done");
    return 0;
  } finally {
    db.close();
  }
}

async function deleteData(confirmed: boolean): Promise<number> {
  const root = resolveAppDataDir();
  const layout = await ensureAppDataLayout(root);

  console.log(`This deletes ALL local data in: ${root}`);
  console.log("  (database, browser profiles, and everything else)");
  if (!confirmed) {
    fail("Aborted", "re-run with --yes to confirm deletion");
    return 1;
  }

  for (const suffix of ["", "-wal", "-shm"]) {
    await rm(layout.databasePath + suffix, { force: true });
  }
  await rm(layout.browserProfilesDir, { recursive: true, force: true });

  ok("Deleted", `${root} (the directory itself remains, now empty of app data)`);
  return 0;
}
