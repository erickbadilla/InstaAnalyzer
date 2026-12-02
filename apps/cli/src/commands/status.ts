import { resolveAppDataDir } from "@instaanalyzer/infrastructure";

import { cliName } from "../cli-name";
import { APP_VERSION } from "../version";
import { dim, kv, ok, red, section, warn } from "../ui";

/**
 * `status`: probes the local server on the expected port and reports what is
 * running. The session token is recovered from the `Set-Cookie` the server
 * sends with the dashboard document — the token is never persisted.
 */
export async function statusCommand(): Promise<number> {
  const port = Number(process.env.IGPM_PORT ?? 4321);
  const baseUrl = `http://127.0.0.1:${port}`;

  let probe: Response;
  try {
    probe = await fetch(`${baseUrl}/`, { signal: AbortSignal.timeout(3000) });
  } catch {
    section("Status");
    console.log(`  ${red("✗")} Server: not running (${baseUrl} refused the connection)`);
    console.log(`  ${dim(`start it with: ${await cliName()} start`)}`);
    return 1;
  }

  const token = (probe.headers.get("set-cookie") ?? "").match(/igpm_session=([0-9a-f]{64})/)?.[1];

  interface HealthInfo {
    status?: string;
    version?: string;
    schemaVersion?: number;
    time?: string;
  }
  let health: HealthInfo | null = null;
  if (token) {
    try {
      const res = await fetch(`${baseUrl}/api/health`, {
        headers: { "x-igpm-session": token },
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) health = (await res.json()) as HealthInfo;
    } catch {
      // fall through
    }
  }

  section("Status");
  if (health) {
    ok("Server", "running");
    kv([
      ["Address", `${baseUrl} (loopback only)`],
      ["Version", health.version ?? APP_VERSION],
      ["Schema", `v${health.schemaVersion ?? "?"}`],
      ["Data", resolveAppDataDir()],
    ]);
  } else if (probe.status === 404) {
    const name = await cliName();
    warn(
      "Server",
      name === "bun"
        ? "running, but the dashboard build is missing (`bun run build`)"
        : "running, but the embedded dashboard could not be found — reinstall the app",
    );
    kv([["Address", `${baseUrl} (loopback only)`]]);
  } else {
    warn("Server", `responding with HTTP ${probe.status} — state unknown`);
  }
  return 0;
}
