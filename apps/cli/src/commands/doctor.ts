import {
  pathExists,
  resolveAppDataDir,
  ensureAppDataLayout,
  PlaywrightBrowserSession,
} from "@instaanalyzer/infrastructure";

import { APP_VERSION } from "../version";
import { fail, ok, section, warn } from "../ui";

export interface DoctorReport {
  /** 0 when every *required* check passed; 1 otherwise. */
  failed: number;
  warnings: number;
}

/**
 * `doctor` (spec §3.1): verifies the local environment the application
 * needs, and reports what is missing. Non-zero exit when something required
 * is broken.
 */
export async function doctorCommand(): Promise<number> {
  const report: DoctorReport = { failed: 0, warnings: 0 };
  const check = (pass: boolean, label: string, detail?: string, required = true): void => {
    if (pass) {
      ok(label, detail);
    } else if (required) {
      fail(label, detail);
      report.failed++;
    } else {
      warn(label, detail);
      report.warnings++;
    }
  };

  section("Environment");
  check(true, "Bun runtime", `${Bun.version} (application runtime)`);
  check(true, "Platform", `${process.platform}/${process.arch}`);

  // Browser automation runs in a Node co-process (the Playwright driver is
  // unsupported under Bun), so probe the agent: one call reports both Node
  // availability and the Chromium install. Warnings only — import-based
  // workflows (the primary path) work without either.
  const root = resolveAppDataDir();
  const layout = await ensureAppDataLayout(root);
  const session = new PlaywrightBrowserSession({ profilesDir: layout.browserProfilesDir });
  const agentProbe = await session.probe().catch(() => null);
  await session.dispose().catch(() => {});
  check(
    agentProbe !== null,
    "Node.js (browser agent)",
    agentProbe !== null
      ? `v${agentProbe.nodeVersion} on PATH`
      : "not found — install Node.js 18+ for browser sessions",
    false,
  );
  check(
    agentProbe?.chromium.installed ?? false,
    "Chromium (Playwright)",
    agentProbe?.chromium.installed && agentProbe.chromium.executable
      ? agentProbe.chromium.executable
      : "not installed — run `bun x playwright install chromium`",
    false,
  );

  section("Data");
  check(true, "Data directory", `${root} (mode 0700)`);
  check(true, "Database path", layout.databasePath);

  section("Dashboard");
  const staticDir = new URL("../../../dashboard/dist", import.meta.url).pathname;
  const built = await pathExists(staticDir);
  check(built, "Dashboard build", built ? staticDir : "missing — run `bun run build`", false);

  section("Server");
  const port = Number(process.env.IGPM_PORT ?? 4321);
  let running = false;
  let version: string | null = null;
  try {
    const probe = await fetch(`http://127.0.0.1:${port}/`, {
      signal: AbortSignal.timeout(2000),
    });
    const token = (probe.headers.get("set-cookie") ?? "").match(/igpm_session=([0-9a-f]{64})/);
    if (token?.[1]) {
      const health = await fetch(`http://127.0.0.1:${port}/api/health`, {
        headers: { "x-igpm-session": token[1] },
        signal: AbortSignal.timeout(2000),
      });
      if (health.ok) {
        running = true;
        version = ((await health.json()) as { version?: string }).version ?? null;
      }
    }
  } catch {
    // Not running (or unreachable) — that is a state, not a failure.
  }
  if (running) {
    warn("Server", `already running on 127.0.0.1:${port} (version ${version ?? APP_VERSION})`);
  } else {
    ok("Server", `not running — 127.0.0.1:${port} is free (start it with: bun start)`);
  }

  section("Summary");
  if (report.failed === 0) {
    ok("All required checks passed");
  } else {
    fail(`${report.failed} required check(s) failed`);
  }
  if (report.warnings > 0) {
    warn(`${report.warnings} warning(s) — see above`);
  }
  return report.failed > 0 ? 1 : 0;
}
