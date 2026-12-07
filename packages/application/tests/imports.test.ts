import { describe, expect, test } from "bun:test";
import { ImportInstagramExportUseCase, ListImportHistoryUseCase } from "../src/index";
import type { ParsedPersonRecord } from "../src/ports";
import {
  MemoryAccountRepository,
  MemoryImportRecordRepository,
  MemoryProfileRepository,
  MemorySnapshotRepository,
  MemoryUnitOfWork,
} from "./fakes";

const alice: ParsedPersonRecord = {
  pk: "1",
  username: "Alice",
  fullName: "Alice A",
  profilePicUrl: null,
  isPrivate: null,
};
const bob: ParsedPersonRecord = {
  pk: null,
  username: "bob",
  fullName: null,
  profilePicUrl: null,
  isPrivate: null,
};

function importSetup() {
  const accounts = new MemoryAccountRepository();
  const profiles = new MemoryProfileRepository();
  const snapshots = new MemorySnapshotRepository();
  const imports = new MemoryImportRecordRepository();
  const uow = new MemoryUnitOfWork();
  const account = {
    id: "acc1",
    displayName: "Me",
    instagramUsername: "me",
    isPrivate: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  accounts.create(account);
  const useCase = new ImportInstagramExportUseCase(accounts, profiles, snapshots, imports, uow);
  return { accounts, profiles, snapshots, imports, useCase, account };
}

describe("ImportInstagramExportUseCase", () => {
  test("imports a full export into snapshot + profiles + history", async () => {
    const ctx = importSetup();
    const result = await ctx.useCase.execute({
      accountId: "acc1",
      sourceFileName: "instagram_data.zip",
      export: {
        followers: [alice, bob],
        following: [
          alice,
          { pk: "3", username: "carol", fullName: "Carol", profilePicUrl: null, isPrivate: null },
        ],
        closeFriends: [],
        blocked: [],
        self: { pk: "0", username: "me", fullName: "Me", profilePicUrl: null, isPrivate: true },
        exportedAt: "2026-11-01T12:00:00.000Z",
      },
    });

    expect(result.snapshot.followerCount).toBe(2);
    expect(result.snapshot.followingCount).toBe(2);
    expect(result.snapshot.sourceLabel).toBe("instagram_data.zip");
    expect(result.snapshot.capturedAt).toBe("2026-11-01T12:00:00.000Z");
    expect(result.import.recordCount).toBe(4);
    expect(result.import.validCount).toBe(4);
    expect(result.import.invalidCount).toBe(0);

    // alice appears in both kinds, with a single stable profile
    const entries = await ctx.snapshots.listEntries(result.snapshot.id);
    expect(entries).toHaveLength(4);
    const profiles = await ctx.profiles.search({ limit: 100, offset: 0 });
    // alice (1), bob (un:), carol (3) — plus "me" from self? self is not a profile.
    expect(profiles.profiles.map((p) => p.username).sort()).toEqual(
      ["alice", "bob", "carol"].sort(),
    );

    // history recorded
    const history = await new ListImportHistoryUseCase(ctx.accounts, ctx.imports).execute("acc1");
    expect(history).toHaveLength(1);
    expect(history[0]!.snapshotId).toBe(result.snapshot.id);
  });

  test("imports the Close Friends people page as a third list (ADR 0015)", async () => {
    const ctx = importSetup();
    const dave: ParsedPersonRecord = {
      pk: "9",
      username: "dave",
      fullName: "Dave",
      profilePicUrl: null,
      isPrivate: null,
    };
    const result = await ctx.useCase.execute({
      accountId: "acc1",
      sourceFileName: "instagram_data.zip",
      export: {
        followers: [alice],
        following: [alice],
        // dave is in the CF list but in neither relationship direction — the
        // Close Friends list is a third, orthogonal list (ADR 0015).
        closeFriends: [alice, dave],
        blocked: [],
        self: null,
        exportedAt: null,
      },
    });
    // CF membership never touches the follower/following counts.
    expect(result.snapshot.followerCount).toBe(1);
    expect(result.snapshot.followingCount).toBe(1);
    expect(result.import.recordCount).toBe(4); // 1 follower + 1 following + 2 CF
    const entries = await ctx.snapshots.listEntries(result.snapshot.id);
    const byKind = (kind: string) =>
      entries.filter((e) => e.kind === kind).map((e) => e.username);
    expect(byKind("follower")).toEqual(["alice"]);
    expect(byKind("following")).toEqual(["alice"]);
    expect(byKind("close_friend").sort()).toEqual(["alice", "dave"]);
    // CF-only people get a profile row so lists and runs can address them.
    const daveProfile = await ctx.profiles.getById("ig:9");
    expect(daveProfile).not.toBeNull();
  });

  test("imports the blocked-accounts capture as a third list (ADR 0023)", async () => {
    const ctx = importSetup();
    const dave: ParsedPersonRecord = {
      pk: "9",
      username: "dave",
      fullName: "Dave",
      profilePicUrl: null,
      isPrivate: null,
    };
    const result = await ctx.useCase.execute({
      accountId: "acc1",
      sourceFileName: "x.zip",
      export: {
        followers: [alice],
        following: [],
        blocked: [dave],
        closeFriends: [],
        self: null,
        exportedAt: null,
      },
    });
    // Blocking is platform state, never a relationship direction.
    expect(result.snapshot.followerCount).toBe(1);
    expect(result.snapshot.followingCount).toBe(0);
    expect(result.import.recordCount).toBe(2); // 1 follower + 1 blocked
    const entries = await ctx.snapshots.listEntries(result.snapshot.id);
    const byKind = (kind: string) =>
      entries.filter((e) => e.kind === kind).map((e) => e.username);
    expect(byKind("follower")).toEqual(["alice"]);
    expect(byKind("blocked")).toEqual(["dave"]);
    // Blocked-only people get a profile row so the unblock picker can address them.
    const daveProfile = await ctx.profiles.getById("ig:9");
    expect(daveProfile).not.toBeNull();
  });

  test("rejects an export that has only a Close Friends section (no relationship data)", async () => {
    const ctx = importSetup();
    await expect(
      ctx.useCase.execute({
        accountId: "acc1",
        sourceFileName: "cf-only.zip",
        export: {
          followers: [],
          following: [],
          closeFriends: [alice],
          blocked: [],
          self: null,
          exportedAt: null,
        },
      }),
    ).rejects.toMatchObject({ code: "INVALID_IMPORT_DATA" });
  });

  test("normalizes usernames and uses pk-stable ids", async () => {
    const ctx = importSetup();
    await ctx.useCase.execute({
      accountId: "acc1",
      sourceFileName: "x.zip",
      export: {
        followers: [alice],
        following: [],
        closeFriends: [],
        blocked: [],
        self: null,
        exportedAt: null,
      },
    });
    const aliceProfile = await ctx.profiles.getById("ig:1");
    expect(aliceProfile).not.toBeNull();
    expect(aliceProfile!.username).toBe("alice"); // normalized
  });

  test("counts unparseable usernames as invalid and drops them", async () => {
    const ctx = importSetup();
    const result = await ctx.useCase.execute({
      accountId: "acc1",
      sourceFileName: "x.zip",
      export: {
        followers: [
          alice,
          { pk: null, username: "bad name!", fullName: null, profilePicUrl: null, isPrivate: null },
        ],
        following: [],
        closeFriends: [],
        blocked: [],
        self: null,
        exportedAt: null,
      },
    });
    expect(result.import.recordCount).toBe(2);
    expect(result.import.validCount).toBe(1);
    expect(result.import.invalidCount).toBe(1);
    const entries = await ctx.snapshots.listEntries(result.snapshot.id);
    expect(entries).toHaveLength(1);
  });

  test("de-duplicates repeated records within a list", async () => {
    const ctx = importSetup();
    const result = await ctx.useCase.execute({
      accountId: "acc1",
      sourceFileName: "x.zip",
      export: {
        followers: [alice, { ...alice, username: "ALICE" }],
        following: [alice],
        closeFriends: [],
        blocked: [],
        self: null,
        exportedAt: null,
      },
    });
    // two follower records resolve to the same profile → 1 duplicate
    expect(result.import.duplicateCount).toBe(1);
    const entries = await ctx.snapshots.listEntries(result.snapshot.id);
    expect(entries).toHaveLength(2); // 1 follower + 1 following
  });

  test("rejects an empty export", async () => {
    const ctx = importSetup();
    await expect(
      ctx.useCase.execute({
        accountId: "acc1",
        sourceFileName: "empty.zip",
        export: {
          followers: [],
          following: [],
          closeFriends: [],
          blocked: [],
          self: null,
          exportedAt: null,
        },
      }),
    ).rejects.toMatchObject({ code: "INVALID_IMPORT_DATA" });
  });

  test("rejects a missing account", async () => {
    const ctx = importSetup();
    await expect(
      ctx.useCase.execute({
        accountId: "ghost",
        sourceFileName: "x.zip",
        export: {
          followers: [alice],
          following: [],
          closeFriends: [],
          blocked: [],
          self: null,
          exportedAt: null,
        },
      }),
    ).rejects.toMatchObject({ code: "ACCOUNT_NOT_FOUND" });
  });

  test("refreshes the account username from the self record", async () => {
    const ctx = importSetup();
    await ctx.useCase.execute({
      accountId: "acc1",
      sourceFileName: "x.zip",
      export: {
        followers: [alice],
        following: [],
        closeFriends: [],
        blocked: [],
        self: {
          pk: "0",
          username: "Me_Renamed",
          fullName: null,
          profilePicUrl: null,
          isPrivate: true,
        },
        exportedAt: null,
      },
    });
    const account = await ctx.accounts.getById("acc1");
    expect(account!.instagramUsername).toBe("me_renamed");
  });
});
