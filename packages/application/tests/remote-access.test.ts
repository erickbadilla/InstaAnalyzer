import { describe, expect, test } from "bun:test";

import { ApplicationError } from "../src/errors";
import {
  REMOTE_ACCESS_ENABLED_KEY,
  REMOTE_ACCESS_HOSTNAME_KEY,
  RemoteAccessUseCase,
} from "../src/use-cases/remote-access";
import type { TailscaleStatus } from "../src/ports";
import { FakeTailscaleClient, MemorySettingsRepository } from "./fakes";

/** A connected tailnet status (the happy-path detection). */
const CONNECTED: TailscaleStatus = {
  state: "connected",
  hostname: "my-host.tailnet-name.ts.net",
  addresses: ["100.64.0.1"],
  message: null,
};

const NOT_INSTALLED: TailscaleStatus = {
  state: "not_installed",
  hostname: null,
  addresses: [],
  message: "Tailscale was not found on this machine.",
};

const NEEDS_LOGIN: TailscaleStatus = {
  state: "needs_login",
  hostname: null,
  addresses: [],
  message: "Tailscale is installed but you are not logged in.",
};

function captureError(promise: Promise<unknown>): Promise<unknown> {
  return promise.catch((error) => error);
}

describe("RemoteAccessUseCase (design D1/D2)", () => {
  test("remote access is off by default", async () => {
    const tailscale = new FakeTailscaleClient(CONNECTED);
    const settings = new MemorySettingsRepository();
    const useCase = new RemoteAccessUseCase(tailscale, settings, 4321);
    // No persisted state → off.
    expect(await useCase.isEnabled()).toBe(false);
    const status = await useCase.getStatus();
    expect(status.enabled).toBe(false);
    expect(status.serving).toBe(false);
  });

  test("enable: detects, serves the loopback port, verifies, persists", async () => {
    const tailscale = new FakeTailscaleClient(CONNECTED);
    const settings = new MemorySettingsRepository();
    const useCase = new RemoteAccessUseCase(tailscale, settings, 4321);

    const status = await useCase.enable();

    // The serve target is the app's loopback port (design D1).
    expect(tailscale.enabledPorts).toEqual([4321]);
    // The sequence: detect → enableServe → verifyServe (verify before success).
    expect(tailscale.calls).toEqual(["detect", "enableServe", "verifyServe", "detect", "verifyServe"]);
    // The state is persisted + the hostname recorded.
    expect(await settings.get(REMOTE_ACCESS_ENABLED_KEY)).toBe("true");
    expect(await settings.get(REMOTE_ACCESS_HOSTNAME_KEY)).toBe("my-host.tailnet-name.ts.net");
    // The returned status reflects the enabled state.
    expect(status.enabled).toBe(true);
    expect(status.hostname).toBe("my-host.tailnet-name.ts.net");
    expect(status.serving).toBe(true);
  });

  test("enable refuses when Tailscale is not connected (no serve attempted)", async () => {
    const tailscale = new FakeTailscaleClient(NOT_INSTALLED);
    const settings = new MemorySettingsRepository();
    const useCase = new RemoteAccessUseCase(tailscale, settings, 4321);

    const error = await captureError(useCase.enable());
    expect(error).toBeInstanceOf(ApplicationError);
    expect((error as ApplicationError).code).toBe("REMOTE_ACCESS_NOT_AVAILABLE");
    // No serve was attempted, and the state stays off.
    expect(tailscale.enabledPorts).toEqual([]);
    expect(await settings.get(REMOTE_ACCESS_ENABLED_KEY)).toBeNull();
  });

  test("enable refuses when Tailscale needs login", async () => {
    const tailscale = new FakeTailscaleClient(NEEDS_LOGIN);
    const settings = new MemorySettingsRepository();
    const useCase = new RemoteAccessUseCase(tailscale, settings, 4321);

    const error = await captureError(useCase.enable());
    expect(error).toBeInstanceOf(ApplicationError);
    expect((error as ApplicationError).code).toBe("REMOTE_ACCESS_NOT_AVAILABLE");
    expect(tailscale.enabledPorts).toEqual([]);
  });

  test("enable surfaces a port-443 conflict honestly (no false success)", async () => {
    const tailscale = new FakeTailscaleClient(CONNECTED);
    tailscale.enableResult = {
      ok: false,
      message: "listen tcp :443: bind: address already in use",
    };
    const settings = new MemorySettingsRepository();
    const useCase = new RemoteAccessUseCase(tailscale, settings, 4321);

    const error = await captureError(useCase.enable());
    expect(error).toBeInstanceOf(ApplicationError);
    expect((error as ApplicationError).code).toBe("REMOTE_ACCESS_SERVE_FAILED");
    // The conflict message is surfaced (not swallowed).
    expect((error as ApplicationError).message).toContain("443");
    // The state stays off (never a false success).
    expect(await settings.get(REMOTE_ACCESS_ENABLED_KEY)).toBeNull();
  });

  test("enable refuses when serve is not actually serving after enable", async () => {
    const tailscale = new FakeTailscaleClient(CONNECTED);
    // enableServe succeeds, but verifyServe reports it is not serving.
    tailscale.verifyResult = { ok: false, message: "tailscale serve is not active." };
    const settings = new MemorySettingsRepository();
    const useCase = new RemoteAccessUseCase(tailscale, settings, 4321);

    const error = await captureError(useCase.enable());
    expect(error).toBeInstanceOf(ApplicationError);
    expect((error as ApplicationError).code).toBe("REMOTE_ACCESS_SERVE_FAILED");
    // The state stays off (verify failed → no false success).
    expect(await settings.get(REMOTE_ACCESS_ENABLED_KEY)).toBeNull();
  });

  test("disable: resets serve and persists the off state", async () => {
    const tailscale = new FakeTailscaleClient(CONNECTED);
    const settings = new MemorySettingsRepository();
    const useCase = new RemoteAccessUseCase(tailscale, settings, 4321);

    await useCase.enable();
    expect(await useCase.isEnabled()).toBe(true);

    const status = await useCase.disable();
    // The reset was called.
    expect(tailscale.calls).toContain("resetServe");
    // The state is persisted off.
    expect(await settings.get(REMOTE_ACCESS_ENABLED_KEY)).toBe("false");
    expect(status.enabled).toBe(false);
    expect(status.serving).toBe(false);
  });

  test("disable surfaces a failed reset while Tailscale is connected", async () => {
    const tailscale = new FakeTailscaleClient(CONNECTED);
    tailscale.resetResult = { ok: false, message: "serve reset failed" };
    const settings = new MemorySettingsRepository();
    const useCase = new RemoteAccessUseCase(tailscale, settings, 4321);
    await useCase.enable();

    // A failed reset while connected → honest error (exposure might remain).
    const error = await captureError(useCase.disable());
    expect(error).toBeInstanceOf(ApplicationError);
    expect((error as ApplicationError).code).toBe("REMOTE_ACCESS_SERVE_FAILED");
    // The state stays enabled (it is not actually disabled).
    expect(await settings.get(REMOTE_ACCESS_ENABLED_KEY)).toBe("true");
  });

  test("disable tolerates a failed reset when Tailscale is not running", async () => {
    const tailscale = new FakeTailscaleClient(CONNECTED);
    const settings = new MemorySettingsRepository();
    const useCase = new RemoteAccessUseCase(tailscale, settings, 4321);
    await useCase.enable();

    // Tailscale goes away (not running) and the reset fails — but there is no
    // active proxy to reset, so disabling succeeds.
    tailscale.status = {
      state: "not_running",
      hostname: null,
      addresses: [],
      message: "The Tailscale backend is not running.",
    };
    tailscale.resetResult = { ok: false, message: "cannot reach tailscaled" };

    const status = await useCase.disable();
    expect(await settings.get(REMOTE_ACCESS_ENABLED_KEY)).toBe("false");
    expect(status.enabled).toBe(false);
  });

  test("getStatus falls back to the persisted hostname when Tailscale is down", async () => {
    const tailscale = new FakeTailscaleClient(CONNECTED);
    const settings = new MemorySettingsRepository();
    const useCase = new RemoteAccessUseCase(tailscale, settings, 4321);
    await useCase.enable();

    // Tailscale briefly down: the persisted hostname is still reported.
    tailscale.status = {
      state: "not_running",
      hostname: null,
      addresses: [],
      message: "The Tailscale backend is not running.",
    };
    const status = await useCase.getStatus();
    expect(status.enabled).toBe(true);
    expect(status.hostname).toBe("my-host.tailnet-name.ts.net");
    // Not connected → serving is false (no verify attempted).
    expect(status.serving).toBe(false);
  });

  test("getStatus detects serve drift (a manual reset shows as not serving)", async () => {
    const tailscale = new FakeTailscaleClient(CONNECTED);
    const settings = new MemorySettingsRepository();
    const useCase = new RemoteAccessUseCase(tailscale, settings, 4321);
    await useCase.enable();

    // The user manually resets serve outside the app: the status is honest.
    tailscale.verifyResult = { ok: false, message: "tailscale serve is not active." };
    const status = await useCase.getStatus();
    expect(status.enabled).toBe(true);
    expect(status.serving).toBe(false);
  });
});