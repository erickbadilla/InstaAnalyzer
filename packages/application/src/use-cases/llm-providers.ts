import { generateId } from "@instaanalyzer/shared";
import {
  createLlmProvider,
  updateLlmProvider,
  type LlmProtocol,
  type LlmProvider,
} from "@instaanalyzer/domain";

import { ApplicationError } from "../errors";
import type {
  LlmAdapterFactory,
  LlmCredentialStore,
  LlmProviderRepository,
} from "../ports";

/**
 * LLM provider management (task 6.1; spec `ai-providers`; design D6).
 *
 * Provider records carry NON-SECRET config only — the API key lives in the
 * credential store, referenced by an opaque `credentialRef`. No read ever
 * returns a key: the provider view reports only `keyConfigured`. The
 * connection check runs a minimal completion through the provider's protocol
 * adapter and reports success or a specific failure reason.
 */

/** The non-secret provider view the API/dashboard consume (never a key). */
export interface LlmProviderView {
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly protocol: LlmProtocol;
  readonly model: string;
  /** Whether an API key is stored — the key itself is never returned. */
  readonly keyConfigured: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export function toLlmProviderView(provider: LlmProvider): LlmProviderView {
  return {
    id: provider.id,
    name: provider.name,
    baseUrl: provider.baseUrl,
    protocol: provider.protocol,
    model: provider.model,
    keyConfigured: provider.credentialRef !== null,
    createdAt: provider.createdAt,
    updatedAt: provider.updatedAt,
  };
}

export interface SaveLlmProviderCommand {
  /** The provider id to update; `undefined` = create a new provider. */
  readonly id?: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly protocol: LlmProtocol;
  readonly model: string;
  /**
   * The API key to store. `null` = no key (a keyless endpoint; clears any
   * stored key on update); `undefined` = leave the stored key unchanged.
   */
  readonly apiKey?: string | null;
}

export class ListLlmProvidersUseCase {
  constructor(private readonly providers: LlmProviderRepository) {}

  async execute(): Promise<LlmProviderView[]> {
    const providers = await this.providers.list();
    return providers.map(toLlmProviderView);
  }
}

export class SaveLlmProviderUseCase {
  constructor(
    private readonly providers: LlmProviderRepository,
    private readonly credentials: LlmCredentialStore,
  ) {}

  async execute(command: SaveLlmProviderCommand): Promise<LlmProviderView> {
    if (command.id === undefined) {
      return this.create(command);
    }
    return this.update(command);
  }

  private async create(command: SaveLlmProviderCommand): Promise<LlmProviderView> {
    // The domain factory validates name / base URL / protocol / model.
    let provider: LlmProvider;
    try {
      provider = createLlmProvider(generateId(), {
        name: command.name,
        baseUrl: command.baseUrl,
        protocol: command.protocol,
        model: command.model,
      });
    } catch (error) {
      throw ApplicationError.llmProviderInvalid(describe(error));
    }

    // A provided key is stored in the credential store; the record carries
    // only the opaque ref (design D6).
    if (command.apiKey !== undefined && command.apiKey !== null && command.apiKey !== "") {
      const ref = `llm-key-${generateId()}`;
      await this.credentials.store(ref, command.apiKey);
      provider = { ...provider, credentialRef: ref };
    }

    const created = await this.providers.create(provider);
    return toLlmProviderView(created);
  }

  private async update(command: SaveLlmProviderCommand): Promise<LlmProviderView> {
    const id = command.id!;
    const existing = await this.providers.getById(id);
    if (existing === null) throw ApplicationError.llmProviderNotFound(id);

    let updated: LlmProvider;
    try {
      updated = updateLlmProvider(existing, {
        name: command.name,
        baseUrl: command.baseUrl,
        protocol: command.protocol,
        model: command.model,
      });
    } catch (error) {
      throw ApplicationError.llmProviderInvalid(describe(error));
    }

    // Key handling on update:
    // - a non-empty key replaces the stored key (same ref, or a new one);
    // - an explicit null clears the key (credential entry deleted);
    // - undefined leaves the stored key untouched.
    if (command.apiKey !== undefined) {
      if (command.apiKey !== null && command.apiKey !== "") {
        const ref = existing.credentialRef ?? `llm-key-${generateId()}`;
        await this.credentials.store(ref, command.apiKey);
        updated = { ...updated, credentialRef: ref };
      } else {
        if (existing.credentialRef !== null) {
          await this.credentials.delete(existing.credentialRef);
        }
        updated = { ...updated, credentialRef: null };
      }
    }

    const saved = await this.providers.update(updated);
    return toLlmProviderView(saved);
  }
}

export class DeleteLlmProviderUseCase {
  constructor(
    private readonly providers: LlmProviderRepository,
    private readonly credentials: LlmCredentialStore,
  ) {}

  async execute(id: string): Promise<void> {
    const existing = await this.providers.getById(id);
    if (existing === null) throw ApplicationError.llmProviderNotFound(id);
    // The credential entry goes with the provider (the key must not outlive
    // its record); the repository cascades permission rows and clears
    // conversation references.
    if (existing.credentialRef !== null) {
      await this.credentials.delete(existing.credentialRef);
    }
    await this.providers.delete(id);
  }
}

export interface LlmConnectionCheckResult {
  readonly ok: boolean;
  /** The specific failure reason when `ok` is false. */
  readonly reason: string | null;
}

export class CheckLlmProviderConnectionUseCase {
  constructor(
    private readonly providers: LlmProviderRepository,
    private readonly credentials: LlmCredentialStore,
    private readonly adapterFactory: LlmAdapterFactory,
  ) {}

  async execute(id: string): Promise<LlmConnectionCheckResult> {
    const provider = await this.providers.getById(id);
    if (provider === null) throw ApplicationError.llmProviderNotFound(id);

    // Resolve the key for the check (the only place the key is read — it is
    // never returned to the caller).
    const apiKey =
      provider.credentialRef !== null
        ? await this.credentials.read(provider.credentialRef)
        : null;

    const adapter = this.adapterFactory(provider);
    try {
      // A minimal completion through the provider's protocol: the first
      // event proves the endpoint accepted the request (URL + protocol +
      // key + model together). A `done` with an error is the failure reason.
      for await (const event of adapter.stream({
        model: provider.model,
        messages: [{ role: "user", content: "ping" }],
        tools: [],
        apiKey,
      })) {
        if (event.type === "done") {
          if (event.error !== null) {
            return { ok: false, reason: event.error };
          }
          return { ok: true, reason: null };
        }
        // Any text-delta / tool-call event: the endpoint is responding.
        return { ok: true, reason: null };
      }
      // The stream ended without any event — treat as a failure (the
      // endpoint accepted nothing).
      return { ok: false, reason: "The endpoint closed the connection without responding." };
    } catch (error) {
      return { ok: false, reason: describe(error) };
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
