import { describe, expect, test } from "bun:test";

import {
  CheckLlmProviderConnectionUseCase,
  DeleteLlmProviderUseCase,
  ListLlmProvidersUseCase,
  SaveLlmProviderUseCase,
} from "../src/index";
import { ApplicationError } from "../src/errors";
import { MemoryLlmCredentialStore, MemoryLlmProviderRepository, ScriptedLlmPort } from "./fakes";

/**
 * LLM provider management tests (task 6.1; spec `ai-providers`; design D6).
 * The key never appears in a provider view; the credential store holds it;
 * the connection check reports success or a specific failure reason.
 */

function makeProviders() {
  const providers = new MemoryLlmProviderRepository();
  const credentials = new MemoryLlmCredentialStore();
  return { providers, credentials };
}

const VALID = {
  name: "Local Ollama",
  baseUrl: "http://localhost:11434/v1",
  protocol: "openai-compatible" as const,
  model: "llama3",
};

describe("SaveLlmProviderUseCase", () => {
  test("creates a provider with a key: the key goes to the credential store, the view never shows it", async () => {
    const { providers, credentials } = makeProviders();
    const useCase = new SaveLlmProviderUseCase(providers, credentials);
    const view = await useCase.execute({ ...VALID, apiKey: "test-key-1" });

    expect(view.name).toBe("Local Ollama");
    expect(view.keyConfigured).toBe(true);
    // The key is stored under the opaque ref...
    const stored = await providers.getById(view.id);
    expect(stored!.credentialRef).toBeTruthy();
    expect(await credentials.read(stored!.credentialRef!)).toBe("test-key-1");
    // ...and never appears in the view (serialized or otherwise).
    expect(JSON.stringify(view)).not.toContain("test-key-1");
  });

  test("creates a keyless provider", async () => {
    const { providers, credentials } = makeProviders();
    const useCase = new SaveLlmProviderUseCase(providers, credentials);
    const view = await useCase.execute({ ...VALID });
    expect(view.keyConfigured).toBe(false);
    const stored = await providers.getById(view.id);
    expect(stored!.credentialRef).toBeNull();
  });

  test("rejects a malformed base URL and stores nothing", async () => {
    const { providers, credentials } = makeProviders();
    const useCase = new SaveLlmProviderUseCase(providers, credentials);
    await expect(
      useCase.execute({ ...VALID, baseUrl: "not a url" }),
    ).rejects.toThrow(ApplicationError);
    expect(await providers.list()).toEqual([]);
    // No credential entry was created either.
    expect(await credentials.read("anything")).toBeNull();
  });

  test("updates a provider: config changes, key replacement, key clearing, key untouched", async () => {
    const { providers, credentials } = makeProviders();
    const save = new SaveLlmProviderUseCase(providers, credentials);
    const created = await save.execute({ ...VALID, apiKey: "key-one" });

    // Key replacement: the same ref holds the new key.
    const replaced = await save.execute({
      id: created.id,
      ...VALID,
      name: "Renamed",
      apiKey: "key-two",
    });
    expect(replaced.name).toBe("Renamed");
    expect(replaced.keyConfigured).toBe(true);
    const stored = await providers.getById(created.id);
    expect(await credentials.read(stored!.credentialRef!)).toBe("key-two");

    // Key untouched (apiKey undefined): the stored key survives.
    await save.execute({ id: created.id, ...VALID, name: "Renamed again" });
    expect(await credentials.read(stored!.credentialRef!)).toBe("key-two");

    // Key clearing (apiKey null): the credential entry is deleted.
    const cleared = await save.execute({ id: created.id, ...VALID, apiKey: null });
    expect(cleared.keyConfigured).toBe(false);
    expect(await credentials.read(stored!.credentialRef!)).toBeNull();
  });

  test("updating an unknown provider is refused", async () => {
    const { providers, credentials } = makeProviders();
    const save = new SaveLlmProviderUseCase(providers, credentials);
    await expect(save.execute({ id: "nope", ...VALID })).rejects.toThrow(
      ApplicationError,
    );
  });
});

describe("ListLlmProvidersUseCase", () => {
  test("lists providers oldest first, views never carry a key", async () => {
    const { providers, credentials } = makeProviders();
    const save = new SaveLlmProviderUseCase(providers, credentials);
    await save.execute({ ...VALID, name: "First", apiKey: "secret-key" });
    await save.execute({ ...VALID, name: "Second" });

    const list = new ListLlmProvidersUseCase(providers);
    const views = await list.execute();
    expect(views.map((v) => v.name)).toEqual(["First", "Second"]);
    expect(views[0]!.keyConfigured).toBe(true);
    expect(views[1]!.keyConfigured).toBe(false);
    expect(JSON.stringify(views)).not.toContain("secret-key");
  });
});

describe("DeleteLlmProviderUseCase", () => {
  test("deletes the provider and its credential entry", async () => {
    const { providers, credentials } = makeProviders();
    const save = new SaveLlmProviderUseCase(providers, credentials);
    const created = await save.execute({ ...VALID, apiKey: "test-key-1" });
    const stored = await providers.getById(created.id);
    const ref = stored!.credentialRef!;

    const remove = new DeleteLlmProviderUseCase(providers, credentials);
    await remove.execute(created.id);
    expect(await providers.getById(created.id)).toBeNull();
    // The key must not outlive its record.
    expect(await credentials.read(ref)).toBeNull();
  });

  test("deleting an unknown provider is refused", async () => {
    const { providers, credentials } = makeProviders();
    const remove = new DeleteLlmProviderUseCase(providers, credentials);
    await expect(remove.execute("nope")).rejects.toThrow(ApplicationError);
  });
});

describe("CheckLlmProviderConnectionUseCase", () => {
  test("reports success when the endpoint responds", async () => {
    const { providers, credentials } = makeProviders();
    const save = new SaveLlmProviderUseCase(providers, credentials);
    const created = await save.execute({ ...VALID, apiKey: "test-key-1" });

    const port = new ScriptedLlmPort([{ type: "text-delta", text: "pong" }]);
    const check = new CheckLlmProviderConnectionUseCase(providers, credentials, () => port);
    const result = await check.execute(created.id);
    expect(result).toEqual({ ok: true, reason: null });
    // The check resolved the key for the request (the only place it is read).
    expect(port.requests[0]!.apiKey).toBe("test-key-1");
  });

  test("reports the specific failure reason when the endpoint errors", async () => {
    const { providers, credentials } = makeProviders();
    const save = new SaveLlmProviderUseCase(providers, credentials);
    const created = await save.execute({ ...VALID });

    const port = new ScriptedLlmPort([
      { type: "done", usage: null, error: "LLM endpoint returned 401: invalid key" },
    ]);
    const check = new CheckLlmProviderConnectionUseCase(providers, credentials, () => port);
    const result = await check.execute(created.id);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("401");
  });

  test("reports a failure when the endpoint closes without responding", async () => {
    const { providers, credentials } = makeProviders();
    const save = new SaveLlmProviderUseCase(providers, credentials);
    const created = await save.execute({ ...VALID });

    const port = new ScriptedLlmPort([]); // no events at all
    const check = new CheckLlmProviderConnectionUseCase(providers, credentials, () => port);
    const result = await check.execute(created.id);
    expect(result.ok).toBe(false);
    expect(result.reason).toBeTruthy();
  });

  test("checking an unknown provider is refused", async () => {
    const { providers, credentials } = makeProviders();
    const check = new CheckLlmProviderConnectionUseCase(providers, credentials, () => {
      throw new Error("should not build an adapter");
    });
    await expect(check.execute("nope")).rejects.toThrow(ApplicationError);
  });
});
