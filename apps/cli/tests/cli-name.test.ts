import { describe, expect, test } from "bun:test";

import { cliName } from "../src/cli-name";

/**
 * The command prefix must be synchronous — usage text is built before any
 * command runs, and resolving or extracting the agent payload is not allowed
 * on that path — and under `bun test` (an ordinary Bun runtime, not a compiled
 * executable) it reports the dev-mode prefix.
 */
describe("cliName", () => {
  test("is synchronous and returns the dev prefix outside a compiled executable", () => {
    const name = cliName();
    expect(typeof name).toBe("string");
    expect(name).toBe("bun");
  });
});