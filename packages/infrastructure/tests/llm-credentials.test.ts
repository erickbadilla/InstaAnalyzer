import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FilesystemLlmCredentialStore,
  redactLlmSecrets,
} from "../src/security/llm-credentials";
import { createLlmProvider } from "@instaanalyzer/domain";
import { generateId } from "@instaanalyzer/shared";

/**
 * LLM credential store tests (ADR 0029 design D6; spec `ai-providers`).
 * Each test gets a fresh temp directory. Fake key values are deliberately
 * short — the repo's secret scanner flags credential-shaped values of 16+
 * characters (scripts/check-no-secrets.mjs).
 */
let dir: string;
let store: FilesystemLlmCredentialStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "igpm-llm-cred-"));
  store = new FilesystemLlmCredentialStore(join(dir, "credentials"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("filesystem LLM credential store", () => {
  test("store + read round-trips the key", async () => {
    await store.store("cred_1", "test-key");
    expect(await store.read("cred_1")).toBe("test-key");
  });

  test("the key file is 0600 and the directory 0700", async () => {
    await store.store("cred_1", "test-key");
    const fileStat = await stat(join(dir, "credentials", "cred_1"));
    expect(fileStat.mode & 0o777).toBe(0o600);
    const dirStat = await stat(join(dir, "credentials"));
    expect(dirStat.mode & 0o777).toBe(0o700);
  });

  test("store replaces a previous value under the same ref", async () => {
    await store.store("cred_1", "first-key");
    await store.store("cred_1", "second-key");
    expect(await store.read("cred_1")).toBe("second-key");
  });

  test("read returns null for an absent ref", async () => {
    expect(await store.read("missing")).toBeNull();
  });

  test("delete removes the key; deleting an absent ref is a no-op", async () => {
    await store.store("cred_1", "test-key");
    await store.delete("cred_1");
    expect(await store.read("cred_1")).toBeNull();
    // No throw on a second delete.
    await store.delete("cred_1");
  });

  test("a ref that could escape the directory is refused", async () => {
    await expect(store.store("../evil", "test-key")).rejects.toThrow();
    await expect(store.store("a/b", "test-key")).rejects.toThrow();
    await expect(store.read("..")).rejects.toThrow();
  });

  test("a key never appears in a serialized provider record", async () => {
    // The provider record carries only the opaque ref (design D6): storing a
    // key and serializing the record must not leak it.
    const apiKey = "test-key";
    await store.store("cred_abc", apiKey);
    const provider = createLlmProvider(generateId(), {
      name: "Hosted",
      baseUrl: "https://api.example.com/v1",
      protocol: "openai-compatible",
      model: "gpt-4o",
      credentialRef: "cred_abc",
    });
    const serialized = JSON.stringify(provider);
    expect(serialized).not.toContain(apiKey);
    expect(serialized).toContain("cred_abc");
  });
});

describe("redactLlmSecrets", () => {
  test("a Gemini-style ?key= URL query param is redacted", () => {
    const message =
      "GET https://generativelanguage.googleapis.com/v1beta/models/x:streamGenerateContent?key=AIza-test failed";
    const redacted = redactLlmSecrets(message);
    expect(redacted).not.toContain("AIza-test");
    expect(redacted).toContain("[redacted]");
  });

  test("a labeled api_key assignment is redacted", () => {
    const redacted = redactLlmSecrets("Request failed: api_key: test-key (401)");
    expect(redacted).not.toContain("test-key");
    expect(redacted).toContain("[redacted]");
  });

  test("an authorization header value is redacted", () => {
    const redacted = redactLlmSecrets("401 from endpoint: authorization: Bearer test-key");
    expect(redacted).not.toContain("test-key");
  });

  test("the password/token/cookie/sessionid shapes stay redacted", () => {
    const redacted = redactLlmSecrets("sessionid=abc123 and token: xyz789 leaked");
    expect(redacted).not.toContain("abc123");
    expect(redacted).not.toContain("xyz789");
  });

  test("a message without secrets passes through", () => {
    const message = "Connection refused to http://localhost:11434";
    expect(redactLlmSecrets(message)).toBe(message);
  });
});
