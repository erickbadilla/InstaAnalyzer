import {
  resolveAppDataDir,
  ensureAppDataLayout,
  PlaywrightBrowserSession,
} from "@instaanalyzer/infrastructure";

import { cliName } from "../cli-name";
import { APP_VERSION } from "../version";
import { resolveStaticDir } from "../static-dir";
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

  // Browser automation runs in a Bun-run agent co-process (the compiled
  // executable re-invokes itself with BUN_BE_BUN=1), so probe the agent: one
  // call reports both the runtime and the Chromium install. Warnings only —
  // import-based workflows (the primary path) work without either.
  const root = resolveAppDataDir();
  const layout = await ensureAppDataLayout(root);
  // Mode-aware command prefix: the compiled binary is invoked as
  // `InstaAnalyzer`, a source checkout as `bun`.
  const name = await cliName();
  const installCommand = `${name} browser install`;
  const session = new PlaywrightBrowserSession({ profilesDir: layout.browserProfilesDir });
  const agentProbe = await session.probe().catch(() => null);
  await session.dispose().catch(() => {});
  check(
    agentProbe !== null,
    "Browser agent runtime",
    agentProbe !== null
      ? `${agentProbe.runtime} ${agentProbe.runtimeVersion ?? ""} (co-process)`.trim()
      : "not found — restart the app; if this persists, reinstall it",
    false,
  );
  check(
    agentProbe?.chromium.installed ?? false,
    "Chromium (Playwright)",
    agentProbe?.chromium.installed && agentProbe.chromium.executable
      ? agentProbe.chromium.executable
      : `not installed — run \`${installCommand}\``,
    false,
  );

  section("Data");
  check(true, "Data directory", `${root} (mode 0700)`);
  check(true, "Database path", layout.databasePath);

  section("Dashboard");
  const staticDir = await resolveStaticDir();
  check(
    staticDir !== undefined,
    "Dashboard build",
    staticDir ??
      (name === "bun" ? "missing — run `bun run build`" : "missing — the embedded dashboard could not be found"),
    false,
  );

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
    ok("Server", `not running — 127.0.0.1:${port} is free (start it with: ${name} start)`);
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
