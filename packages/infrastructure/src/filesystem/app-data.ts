import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";

/**
 * Platform application-data directory resolution (spec §3.1 step 2).
 *
 *   macOS:   ~/Library/Application Support/instagram-privacy-manager
 *   Windows: %APPDATA%/instagram-privacy-manager
 *   Linux:   $XDG_DATA_HOME/instagram-privacy-manager (or ~/.local/share/…)
 *
 * Environment overrides (for tests and power users):
 *   IGPM_DATA_DIR  — full directory to use
 */
export interface AppDataLayout {
  /** Root application data directory. */
  readonly root: string;
  /** SQLite database file. */
  readonly databasePath: string;
  /** Browser profiles (Playwright persistent contexts), one subdir per account. */
  readonly browserProfilesDir: string;
  /**
   * Per-run story-media temp root (design D8): `<root>/story-temp/<runId>/`.
   * Run folders persist for the app session and are cleared at startup.
   */
  readonly storyTempDir: string;
  /**
   * Avatar cache root (design D3): `<root>/avatars/<username>.webp`. The
   * collect run downloads each collected person's profile picture here at
   * capture time; the API serves the files loopback-only. 0700 dir, 0600
   * files.
   */
  readonly avatarsDir: string;
  /**
   * LLM credential store root (ADR 0029 design D6): `<root>/credentials/`,
   * one 0600 file per provider credential ref. API keys live OUTSIDE ordinary
   * tables — this directory is the only place they exist on disk.
   */
  readonly credentialsDir: string;
}

function homeDirectory(env: Record<string, string | undefined>): string {
  const home = env.HOME ?? env.USERPROFILE;
  if (home) return home;
  const homedrive = env.HOMEDRIVE ?? "";
  const homepath = env.HOMEPATH ?? "";
  if (homedrive !== "" && homepath !== "") return homedrive + homepath;
  return "/";
}

export function resolveAppDataDir(
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
): string {
  if (env.IGPM_DATA_DIR) {
    return env.IGPM_DATA_DIR;
  }
  const home = homeDirectory(env);
  if (env.APPDATA) {
    // Windows
    return join(env.APPDATA, "instagram-privacy-manager");
  }
  if (env.XDG_DATA_HOME) {
    return join(env.XDG_DATA_HOME, "instagram-privacy-manager");
  }
  if (process.platform === "darwin") {
    return join(home, "Library", "Application Support", "instagram-privacy-manager");
  }
  if (process.platform === "win32") {
    return join(home, "AppData", "Roaming", "instagram-privacy-manager");
  }
  return join(home, ".local", "share", "instagram-privacy-manager");
}

export async function ensureAppDataLayout(root: string): Promise<AppDataLayout> {
  const browserProfilesDir = join(root, "browser-profiles");
  const storyTempDir = join(root, "story-temp");
  const avatarsDir = join(root, "avatars");
  const credentialsDir = join(root, "credentials");
  // Restrictive permissions where the platform allows (spec §10.2).
  await mkdir(root, { recursive: true, mode: 0o700 });
  await mkdir(browserProfilesDir, { recursive: true, mode: 0o700 });
  await mkdir(storyTempDir, { recursive: true, mode: 0o700 });
  await mkdir(avatarsDir, { recursive: true, mode: 0o700 });
  await mkdir(credentialsDir, { recursive: true, mode: 0o700 });

  const layout: AppDataLayout = {
    root,
    databasePath: join(root, "instagram-privacy.db"),
    browserProfilesDir,
    storyTempDir,
    avatarsDir,
    credentialsDir,
  };
  return layout;
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
