import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PlaywrightBrowserSession } from "../../src/index";

/**
 * Chromium availability probe for the browser-fixture test suite.
 *
 * Runs once at module load (top-level await): it asks the Bun agent whether
 * Playwright's Chromium is installed — Playwright is intentionally never
 * imported under bun itself. The browser-fixture test files gate their
 * describes on {@link chromiumInstalled}: when it is false they register a
 * single self-explanatory skip test instead of failing the gate (spec §23:
 * hermetic, no live Instagram).
 */
async function probeChromiumInstalled(): Promise<boolean> {
  const guardRoot = await mkdtemp(join(tmpdir(), "igpm-browser-guard-"));
  const guard = new PlaywrightBrowserSession({ profilesDir: guardRoot });
  try {
    const probe = await guard.probe().catch(() => null);
    return probe?.chromium.installed ?? false;
  } finally {
    await guard.dispose().catch(() => {});
    await rm(guardRoot, { recursive: true, force: true });
  }
}

export const chromiumInstalled = await probeChromiumInstalled();
