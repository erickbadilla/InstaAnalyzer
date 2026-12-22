import { ApplicationError } from "../errors";
import type { SettingsRepository, TailscaleClient, TailscaleStatus } from "../ports";

/**
 * Remote-access lifecycle (spec `remote-access`; design D1/D2).
 *
 * Enabling remote access configures `tailscaled` to proxy the tailnet HTTPS
 * endpoint to the app's existing loopback port — the app's own listener stays
 * on `127.0.0.1` (design D1; the loopback binding contract survives). The app
 * never handles Tailscale account credentials: Tailscale is detected, and the
 * user logs in through the official flow (the no-passwords invariant holds).
 *
 * The feature is OFF by default: the enabled state is persisted in
 * `application_settings` and only flips on an explicit `enable()`. Disabling
 * resets `tailscale serve` and persists the off state.
 *
 * This use case is ports-only (TailscaleClient + SettingsRepository); wiring
 * the tailnet hostname into the security guard is the lifecycle's job
 * (apps/api deps), not this layer's.
 */

/** The persisted enabled flag (off unless explicitly set to "true"). */
export const REMOTE_ACCESS_ENABLED_KEY = "remote_access_enabled";
/** The persisted tailnet hostname (the guard allowlist source, design D7). */
export const REMOTE_ACCESS_HOSTNAME_KEY = "remote_access_hostname";

/** The full remote-access status the setup wizard renders. */
export interface RemoteAccessStatus {
  /** Whether remote access is enabled (the persisted state). */
  readonly enabled: boolean;
  /** Live Tailscale detection (installed / running / connected + hostname). */
  readonly tailscale: TailscaleStatus;
  /**
   * The tailnet hostname to allowlist: the live detection when connected,
   * otherwise the last persisted value (so the guard can be configured even
   * while Tailscale is briefly down).
   */
  readonly hostname: string | null;
  /**
   * Whether `tailscale serve` is actually proxying right now. Only checked
   * when enabled + connected; honest drift detection (a manual `serve reset`
   * shows up here rather than the dashboard claiming a false success).
   */
  readonly serving: boolean;
}

export class RemoteAccessUseCase {
  constructor(
    private readonly tailscale: TailscaleClient,
    private readonly settings: SettingsRepository,
    /** The app's loopback port — the `tailscale serve` proxy target. */
    private readonly port: number,
  ) {}

  /** The persisted enabled flag (off by default). */
  async isEnabled(): Promise<boolean> {
    return (await this.settings.get(REMOTE_ACCESS_ENABLED_KEY)) === "true";
  }

  /**
   * The full status for the wizard: the persisted state + live Tailscale
   * detection + whether serve is actually proxying.
   */
  async getStatus(): Promise<RemoteAccessStatus> {
    const enabled = await this.isEnabled();
    const persistedHostname = await this.settings.get(REMOTE_ACCESS_HOSTNAME_KEY);
    const tailscale = await this.tailscale.detect();
    let serving = false;
    if (enabled && tailscale.state === "connected") {
      serving = (await this.tailscale.verifyServe()).ok;
    }
    return {
      enabled,
      tailscale,
      hostname: tailscale.hostname ?? persistedHostname ?? null,
      serving,
    };
  }

  /**
   * Enables remote access: detects Tailscale (refuses unless connected),
   * configures `tailscale serve` to the loopback port, VERIFIES it is serving
   * (never a false success), and persists the enabled state + hostname. The
   * app's listener is unchanged — `tailscaled` does the exposure (design D1).
   */
  async enable(): Promise<RemoteAccessStatus> {
    const status = await this.tailscale.detect();
    if (status.state !== "connected") {
      throw ApplicationError.remoteAccessNotAvailable(status.message);
    }
    const serve = await this.tailscale.enableServe(this.port);
    if (!serve.ok) {
      // Surfaces the conflict (e.g. port 443 already in use) honestly.
      throw ApplicationError.remoteAccessServeFailed(serve.message);
    }
    // Verify it is actually serving before claiming success (design D1).
    const verify = await this.tailscale.verifyServe();
    if (!verify.ok) {
      throw ApplicationError.remoteAccessServeFailed(verify.message);
    }
    await this.settings.set(REMOTE_ACCESS_ENABLED_KEY, "true");
    if (status.hostname !== null) {
      await this.settings.set(REMOTE_ACCESS_HOSTNAME_KEY, status.hostname);
    }
    return this.getStatus();
  }

  /**
   * Disables remote access: resets `tailscale serve` and persists the off
   * state. A failed reset is only tolerated when Tailscale is not running (no
   * active proxy exists to reset); otherwise it surfaces honestly rather than
   * claiming the exposure is gone when it might not be.
   */
  async disable(): Promise<RemoteAccessStatus> {
    const reset = await this.tailscale.resetServe();
    if (!reset.ok) {
      const status = await this.tailscale.detect();
      if (status.state === "connected") {
        // The exposure might still be active — never claim it is gone.
        throw ApplicationError.remoteAccessServeFailed(reset.message);
      }
      // Tailscale is not running: there is no active proxy; treat as disabled.
    }
    await this.settings.set(REMOTE_ACCESS_ENABLED_KEY, "false");
    return this.getStatus();
  }
}