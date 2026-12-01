import { describe, expect, test } from "bun:test";
import { createRelationshipSnapshot } from "@instaanalyzer/domain";
import {
  CreateAccountUseCase,
  DeleteAccountUseCase,
  GetAccountUseCase,
  ListAccountsUseCase,
  UpdateAccountUseCase,
  ApplicationError,
} from "../src/index";
import {
  MemoryAccountRepository,
  MemoryOperationRepository,
  MemoryPrivacyListRepository,
  MemorySnapshotRepository,
} from "./fakes";

function accountsUseCase() {
  const accounts = new MemoryAccountRepository();
  const snapshots = new MemorySnapshotRepository();
  const operations = new MemoryOperationRepository();
  const privacyLists = new MemoryPrivacyListRepository();
  return {
    accounts,
    snapshots,
    create: new CreateAccountUseCase(accounts),
    list: new ListAccountsUseCase(accounts),
    get: new GetAccountUseCase(accounts),
    update: new UpdateAccountUseCase(accounts),
    del: new DeleteAccountUseCase(accounts, snapshots, operations, privacyLists),
  };
}

describe("CreateAccountUseCase", () => {
  test("creates and normalizes the username", async () => {
    const { create, accounts } = accountsUseCase();
    const account = await create.execute({
      displayName: "Main account",
      instagramUsername: "@John.Doe",
    });
    expect(account.instagramUsername).toBe("john.doe");
    expect(await accounts.list()).toHaveLength(1);
  });

  test("rejects invalid usernames with a typed error", async () => {
    const { create } = accountsUseCase();
    await expect(
      create.execute({ displayName: "Bad", instagramUsername: "no spaces!" }),
    ).rejects.toThrow(ApplicationError);
  });

  test("rejects empty display names", async () => {
    const { create } = accountsUseCase();
    await expect(create.execute({ displayName: "   " })).rejects.toThrow();
  });
});

describe("GetAccountUseCase", () => {
  test("throws ACCOUNT_NOT_FOUND for unknown ids", async () => {
    const { get } = accountsUseCase();
    await expect(get.execute("nope")).rejects.toMatchObject({
      code: "ACCOUNT_NOT_FOUND",
    });
  });
});

describe("UpdateAccountUseCase", () => {
  test("updates fields", async () => {
    const { create, update } = accountsUseCase();
    const created = await create.execute({ displayName: "Old" });
    const updated = await update.execute(created.id, {
      displayName: "New",
      isPrivate: true,
    });
    expect(updated.displayName).toBe("New");
    expect(updated.isPrivate).toBe(true);
  });
});

describe("DeleteAccountUseCase", () => {
  test("deletes an empty account", async () => {
    const { create, del, accounts } = accountsUseCase();
    const account = await create.execute({ displayName: "Empty" });
    await del.execute(account.id);
    expect(await accounts.getById(account.id)).toBeNull();
  });

  test("refuses when data exists, listing blockers", async () => {
    const { create, del, accounts, snapshots } = accountsUseCase();
    const account = await create.execute({ displayName: "Busy" });
    // Fabricate a snapshot so the blocker count is non-zero.
    await snapshots.create(
      createRelationshipSnapshot("snap1", {
        accountId: account.id,
        source: "manual",
        sourceLabel: "manual",
        capturedAt: "2026-01-01T00:00:00.000Z",
        followerCount: 1,
        followingCount: 1,
      }),
    );

    const error = await del.execute(account.id).catch((e) => e);
    expect(error).toBeInstanceOf(ApplicationError);
    if (error instanceof ApplicationError) {
      expect(error.code).toBe("ACCOUNT_IN_USE");
      expect(error.details.blockers).toMatchObject({ snapshots: 1 });
    }

    await del.execute(account.id, { force: true });
    expect(await accounts.getById(account.id)).toBeNull();
  });
});

describe("ListAccountsUseCase", () => {
  test("lists in creation order", async () => {
    const { create, list } = accountsUseCase();
    await create.execute({ displayName: "A" });
    await create.execute({ displayName: "B" });
    const accounts = await list.execute();
    expect(accounts.map((a) => a.displayName)).toEqual(["A", "B"]);
  });
});
