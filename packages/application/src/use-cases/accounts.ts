import { generateId } from "@instaanalyzer/shared";
import { createAccount, ProfileUsername, updateAccount } from "@instaanalyzer/domain";
import type { Account, CreateAccountInput } from "@instaanalyzer/domain";

import { ApplicationError } from "../errors";
import type {
  AccountRepository,
  BrowserProfileStore,
  OperationRepository,
  PrivacyListRepository,
  SnapshotRepository,
} from "../ports";

/**
 * Validates an optional Instagram username through the domain value object,
 * storing the normalized form.
 */
function normalizeOptionalUsername(username: string | undefined | null): string | null {
  if (username === undefined || username === null) return null;
  const trimmed = username.trim();
  if (trimmed === "") return null;
  const parsed = ProfileUsername.parse(trimmed);
  if (!parsed.ok) {
    throw ApplicationError.invalidUsername(trimmed, parsed.error.message);
  }
  return parsed.value.value;
}

export interface CreateAccountCommand extends CreateAccountInput {
  readonly isPrivate?: boolean | null;
}

export class CreateAccountUseCase {
  constructor(private readonly accounts: AccountRepository) {}

  async execute(input: CreateAccountCommand): Promise<Account> {
    const base = createAccount(generateId(), {
      displayName: input.displayName,
      instagramUsername: normalizeOptionalUsername(input.instagramUsername),
    });
    const account: Account =
      input.isPrivate !== undefined ? { ...base, isPrivate: input.isPrivate } : base;
    return this.accounts.create(account);
  }
}

export class ListAccountsUseCase {
  constructor(private readonly accounts: AccountRepository) {}

  async execute(): Promise<Account[]> {
    return this.accounts.list();
  }
}

export class GetAccountUseCase {
  constructor(private readonly accounts: AccountRepository) {}

  async execute(id: string): Promise<Account> {
    const account = await this.accounts.getById(id);
    if (!account) throw ApplicationError.accountNotFound(id);
    return account;
  }
}

export interface UpdateAccountCommand {
  displayName?: string;
  instagramUsername?: string | null;
  isPrivate?: boolean | null;
}

export class UpdateAccountUseCase {
  constructor(private readonly accounts: AccountRepository) {}

  async execute(id: string, changes: UpdateAccountCommand): Promise<Account> {
    const existing = await this.accounts.getById(id);
    if (!existing) throw ApplicationError.accountNotFound(id);

    const instagramUsername =
      changes.instagramUsername !== undefined
        ? normalizeOptionalUsername(changes.instagramUsername)
        : undefined;

    const updated = updateAccount(existing, {
      ...(changes.displayName !== undefined ? { displayName: changes.displayName } : {}),
      ...(instagramUsername !== undefined ? { instagramUsername } : {}),
      ...(changes.isPrivate !== undefined ? { isPrivate: changes.isPrivate } : {}),
    });
    return this.accounts.update(updated);
  }
}

export class DeleteAccountUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
    private readonly operations: OperationRepository,
    private readonly privacyLists: PrivacyListRepository,
    /** Browser profile storage (spec §10.2): the profile may hold session cookies. */
    private readonly browserProfiles: BrowserProfileStore | null = null,
  ) {}

  /**
   * Deletes an account. Without `force`, refuses when related data exists,
   * reporting what stands in the way; the caller can surface the blocker
   * counts and ask for explicit confirmation.
   */
  async execute(id: string, options: { force?: boolean } = {}): Promise<void> {
    const account = await this.accounts.getById(id);
    if (!account) throw ApplicationError.accountNotFound(id);

    if (!options.force) {
      const [snapshotCount, operationCount, privacyListCount] = await Promise.all([
        this.snapshots.countByAccount(id),
        this.operations.countByAccount(id),
        this.privacyLists.countByAccount(id),
      ]);
      const blockers: Record<string, number> = {};
      if (snapshotCount > 0) blockers.snapshots = snapshotCount;
      if (operationCount > 0) blockers.operations = operationCount;
      if (privacyListCount > 0) blockers.privacyLists = privacyListCount;
      if (Object.keys(blockers).length > 0) {
        throw ApplicationError.accountInUse(id, blockers);
      }
    }

    await this.accounts.delete(id);
    // The account row is gone; now remove the sensitive browser profile.
    // Best-effort on purpose — the database deletion is the source of truth
    // and must not fail because a (possibly already closed) profile lingers.
    if (this.browserProfiles) {
      await this.browserProfiles.deleteProfile(id).catch(() => {});
    }
  }
}
