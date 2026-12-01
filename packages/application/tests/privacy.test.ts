import { describe, expect, test } from "bun:test";
import {
  CreatePrivacyListUseCase,
  DeletePrivacyListUseCase,
  GetPrivacyListUseCase,
  ReplacePrivacyListMembersUseCase,
  ResolvePrivacySelectionUseCase,
} from "../src/index";
import {
  MemoryAccountRepository,
  MemoryPrivacyListRepository,
  MemoryProfileRepository,
  MemorySnapshotRepository,
  MemoryUnitOfWork,
} from "./fakes";
import type { Account, InstagramProfile, RelationshipSnapshot } from "@instaanalyzer/domain";

const account: Account = {
  id: "acc1",
  displayName: "Me",
  instagramUsername: "me",
  isPrivate: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function makeProfile(id: string, username: string): InstagramProfile {
  return {
    id,
    username,
    displayName: null,
    profilePicUrl: null,
    isPrivate: null,
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

const snapshot: RelationshipSnapshot = {
  id: "snap1",
  accountId: "acc1",
  source: "instagram_export",
  sourceLabel: "data.zip",
  capturedAt: "2026-01-01T00:00:00.000Z",
  followerCount: 2,
  followingCount: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
};

function privacyContext() {
  const accounts = new MemoryAccountRepository();
  const profiles = new MemoryProfileRepository();
  const snapshots = new MemorySnapshotRepository();
  const lists = new MemoryPrivacyListRepository();
  const uow = new MemoryUnitOfWork();
  accounts.create(account);
  profiles.upsertMany([
    makeProfile("ig:1", "alice"),
    makeProfile("ig:2", "bob"),
    makeProfile("ig:3", "carol"),
  ]);
  snapshots.create(snapshot);
  snapshots.insertEntries("snap1", [
    { snapshotId: "snap1", profileId: "ig:1", username: "alice", kind: "follower" },
    { snapshotId: "snap1", profileId: "ig:2", username: "bob", kind: "follower" },
    { snapshotId: "snap1", profileId: "ig:3", username: "carol", kind: "following" },
  ]);
  return { accounts, profiles, snapshots, lists, uow };
}

describe("ResolvePrivacySelectionUseCase", () => {
  const ctx = privacyContext();
  const useCase = new ResolvePrivacySelectionUseCase(
    ctx.accounts,
    ctx.snapshots,
    ctx.profiles,
    ctx.lists,
  );

  test("all followers from the latest snapshot", async () => {
    const preview = await useCase.execute({
      accountId: "acc1",
      source: { kind: "all_followers" },
    });
    expect(preview.total).toBe(2);
    expect(preview.profileIds.sort()).toEqual(["ig:1", "ig:2"]);
    expect(preview.capturedAt).toBe("2026-01-01T00:00:00.000Z");
  });

  test("all following from the latest snapshot", async () => {
    const preview = await useCase.execute({
      accountId: "acc1",
      source: { kind: "all_following" },
    });
    expect(preview.total).toBe(1);
    expect(preview.profileIds).toEqual(["ig:3"]);
    expect(preview.sourceLabel).toContain("all following");
    expect(preview.capturedAt).toBe("2026-01-01T00:00:00.000Z");
  });

  test("current Close Friends from the latest export (seed source)", async () => {
    const fresh = privacyContext();
    fresh.snapshots.insertEntries("snap1", [
      { snapshotId: "snap1", profileId: "ig:1", username: "alice", kind: "close_friend" },
      { snapshotId: "snap1", profileId: "ig:3", username: "carol", kind: "close_friend" },
    ]);
    const resolve = new ResolvePrivacySelectionUseCase(
      fresh.accounts,
      fresh.snapshots,
      fresh.profiles,
      fresh.lists,
    );
    const preview = await resolve.execute({
      accountId: "acc1",
      source: { kind: "close_friends" },
    });
    expect(preview.total).toBe(2);
    expect(preview.profileIds.sort()).toEqual(["ig:1", "ig:3"]);
    expect(preview.sourceLabel).toContain("current Close Friends");
    expect(preview.capturedAt).toBe("2026-01-01T00:00:00.000Z");
  });

  test("a snapshot without a Close Friends section resolves to an empty selection", async () => {
    const preview = await useCase.execute({
      accountId: "acc1",
      source: { kind: "close_friends" },
    });
    expect(preview.total).toBe(0);
    expect(preview.profileIds).toEqual([]);
    expect(preview.sourceLabel).toContain("current Close Friends");
  });

  test("explicit profiles, de-duplicated and validated", async () => {
    const preview = await useCase.execute({
      accountId: "acc1",
      source: { kind: "profiles", profileIds: ["ig:1", "ig:1", "ig:3"] },
    });
    expect(preview.total).toBe(2);
  });

  test("rejects unknown profiles", async () => {
    await expect(
      useCase.execute({
        accountId: "acc1",
        source: { kind: "profiles", profileIds: ["ig:999"] },
      }),
    ).rejects.toMatchObject({ code: "PROFILE_NOT_FOUND" });
  });

  test("saved privacy list", async () => {
    const created = await new CreatePrivacyListUseCase(
      ctx.accounts,
      ctx.profiles,
      ctx.lists,
      ctx.uow,
    ).execute({
      accountId: "acc1",
      name: "Excluded",
      kind: "story_exclusion",
      profileIds: ["ig:1"],
    });
    const preview = await useCase.execute({
      accountId: "acc1",
      source: { kind: "privacy_list", privacyListId: created.id },
    });
    expect(preview.total).toBe(1);
    expect(preview.sourceLabel).toContain("Excluded");
  });
});

describe("CreatePrivacyListUseCase", () => {
  test("creates a list with members", async () => {
    const ctx = privacyContext();
    const created = await new CreatePrivacyListUseCase(
      ctx.accounts,
      ctx.profiles,
      ctx.lists,
      ctx.uow,
    ).execute({
      accountId: "acc1",
      name: "No stories",
      kind: "story_exclusion",
      description: "People I hide from",
      profileIds: ["ig:1", "ig:2"],
    });
    const { list, members } = await new GetPrivacyListUseCase(
      ctx.accounts,
      ctx.profiles,
      ctx.lists,
    ).execute(created.id, "acc1");
    expect(list.name).toBe("No stories");
    expect(members.map((m) => m.username).sort()).toEqual(["alice", "bob"]);
  });

  test("creates a close_friends list", async () => {
    const ctx = privacyContext();
    const created = await new CreatePrivacyListUseCase(
      ctx.accounts,
      ctx.profiles,
      ctx.lists,
      ctx.uow,
    ).execute({
      accountId: "acc1",
      name: "Inner circle",
      kind: "close_friends",
      profileIds: ["ig:3"],
    });
    expect(created.kind).toBe("close_friends");
    const { list, members } = await new GetPrivacyListUseCase(
      ctx.accounts,
      ctx.profiles,
      ctx.lists,
    ).execute(created.id, "acc1");
    expect(list.kind).toBe("close_friends");
    expect(members.map((m) => m.username)).toEqual(["carol"]);
  });

  test("refuses a close_friends list over the platform cap", async () => {
    const ctx = privacyContext();
    await expect(
      new CreatePrivacyListUseCase(ctx.accounts, ctx.profiles, ctx.lists, ctx.uow).execute({
        accountId: "acc1",
        name: "Too big",
        kind: "close_friends",
        profileIds: Array.from({ length: 5_001 }, (_, i) => `p:${i}`),
      }),
    ).rejects.toMatchObject({ code: "PRIVACY_LIST_LIMIT_EXCEEDED" });
  });

  test("other kinds are not capped (a non-CF list may exceed the CF bound)", async () => {
    const ctx = privacyContext();
    const ids = Array.from({ length: 5_001 }, (_, i) => `p:${i}`);
    ctx.profiles.upsertMany(ids.map((id) => makeProfile(id, `user_${id}`)));
    const created = await new CreatePrivacyListUseCase(
      ctx.accounts,
      ctx.profiles,
      ctx.lists,
      ctx.uow,
    ).execute({
      accountId: "acc1",
      name: "Big exclusion",
      kind: "story_exclusion",
      profileIds: ids,
    });
    expect(created.kind).toBe("story_exclusion");
  });
});

describe("ReplacePrivacyListMembersUseCase", () => {
  test("replaces the member set", async () => {
    const ctx = privacyContext();
    const create = new CreatePrivacyListUseCase(ctx.accounts, ctx.profiles, ctx.lists, ctx.uow);
    const replace = new ReplacePrivacyListMembersUseCase(
      ctx.accounts,
      ctx.profiles,
      ctx.lists,
      ctx.uow,
    );
    const list = await create.execute({
      accountId: "acc1",
      name: "L",
      kind: "story_exclusion",
      profileIds: ["ig:1"],
    });
    await replace.execute(list.id, ["ig:2", "ig:3"], "acc1");
    const { members } = await new GetPrivacyListUseCase(
      ctx.accounts,
      ctx.profiles,
      ctx.lists,
    ).execute(list.id, "acc1");
    expect(members.map((m) => m.username).sort()).toEqual(["bob", "carol"]);
  });

  test("enforces account ownership", async () => {
    const ctx = privacyContext();
    const create = new CreatePrivacyListUseCase(ctx.accounts, ctx.profiles, ctx.lists, ctx.uow);
    const replace = new ReplacePrivacyListMembersUseCase(
      ctx.accounts,
      ctx.profiles,
      ctx.lists,
      ctx.uow,
    );
    const list = await create.execute({
      accountId: "acc1",
      name: "L",
      kind: "story_exclusion",
    });
    await expect(replace.execute(list.id, ["ig:1"], "acc2")).rejects.toMatchObject({
      code: "PRIVACY_LIST_NOT_FOUND",
    });
  });

  test("refuses a close_friends replacement over the platform cap", async () => {
    const ctx = privacyContext();
    const create = new CreatePrivacyListUseCase(ctx.accounts, ctx.profiles, ctx.lists, ctx.uow);
    const replace = new ReplacePrivacyListMembersUseCase(
      ctx.accounts,
      ctx.profiles,
      ctx.lists,
      ctx.uow,
    );
    const list = await create.execute({
      accountId: "acc1",
      name: "CF",
      kind: "close_friends",
    });
    await expect(
      replace.execute(
        list.id,
        Array.from({ length: 5_001 }, (_, i) => `p:${i}`),
        "acc1",
      ),
    ).rejects.toMatchObject({ code: "PRIVACY_LIST_LIMIT_EXCEEDED" });
  });
});

describe("DeletePrivacyListUseCase", () => {
  test("deletes a list", async () => {
    const ctx = privacyContext();
    const create = new CreatePrivacyListUseCase(ctx.accounts, ctx.profiles, ctx.lists, ctx.uow);
    const del = new DeletePrivacyListUseCase(ctx.accounts, ctx.lists);
    const list = await create.execute({
      accountId: "acc1",
      name: "L",
      kind: "story_exclusion",
    });
    await del.execute(list.id, "acc1");
    expect(await ctx.lists.getById(list.id)).toBeNull();
  });
});
