import { describe, expect, test } from "bun:test";
import {
  CancelOperationUseCase,
  ConfirmOperationUseCase,
  GetOperationUseCase,
  ListOperationsUseCase,
  PrepareOperationUseCase,
  ReportItemResultsUseCase,
} from "../src/index";
import {
  MemoryAccountRepository,
  MemoryOperationRepository,
  MemoryProfileRepository,
  MemorySnapshotRepository,
  MemoryUnitOfWork,
  UserGuidedManagement,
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

function profile(id: string, username: string): InstagramProfile {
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
  source: "manual",
  sourceLabel: "manual",
  capturedAt: "2026-01-01T00:00:00.000Z",
  followerCount: 2,
  followingCount: 2,
  createdAt: "2026-01-01T00:00:00.000Z",
};

function opsContext() {
  const accounts = new MemoryAccountRepository();
  const profiles = new MemoryProfileRepository();
  const snapshots = new MemorySnapshotRepository();
  const operations = new MemoryOperationRepository();
  const uow = new MemoryUnitOfWork();
  accounts.create(account);
  profiles.upsertMany([
    profile("un:alice", "alice"),
    profile("un:bob", "bob"),
    profile("un:carol", "carol"),
  ]);
  snapshots.create(snapshot);
  // alice + bob follow me; I follow alice + carol
  snapshots.insertEntries("snap1", [
    { snapshotId: "snap1", profileId: "un:alice", username: "alice", kind: "follower" },
    { snapshotId: "snap1", profileId: "un:bob", username: "bob", kind: "follower" },
    { snapshotId: "snap1", profileId: "un:alice", username: "alice", kind: "following" },
    { snapshotId: "snap1", profileId: "un:carol", username: "carol", kind: "following" },
  ]);
  return { accounts, profiles, snapshots, operations, uow };
}

describe("PrepareOperationUseCase", () => {
  test("prepares a batch unfollow with all targets as pending items", async () => {
    const ctx = opsContext();
    const useCase = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null, // no executor — pure local preparation
    );
    const op = await useCase.execute({
      accountId: "acc1",
      type: "UNFOLLOW_ACCOUNT",
      profileIds: ["un:carol", "un:alice"],
    });
    expect(op.status).toBe("ready");
    expect(op.type).toBe("UNFOLLOW_ACCOUNT");
    const items = await ctx.operations.getItems(op.id);
    expect(items).toHaveLength(2);
    expect(items.every((i) => i.status === "pending")).toBe(true);
  });

  test("refuses an empty selection", async () => {
    const ctx = opsContext();
    const useCase = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null,
    );
    await expect(
      useCase.execute({ accountId: "acc1", type: "UNFOLLOW_ACCOUNT", profileIds: [] }),
    ).rejects.toMatchObject({ code: "PRIVACY_SELECTION_INCOMPLETE" });
  });

  test("refuses unknown profiles", async () => {
    const ctx = opsContext();
    const useCase = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null,
    );
    await expect(
      useCase.execute({
        accountId: "acc1",
        type: "UNFOLLOW_ACCOUNT",
        profileIds: ["un:mallory"],
      }),
    ).rejects.toMatchObject({ code: "PROFILE_NOT_FOUND" });
  });

  test("refuses unfollow targets not in the following set (cross-relationship guard)", async () => {
    const ctx = opsContext();
    const useCase = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null,
    );
    // bob is a follower but I do not follow bob → cannot unfollow
    await expect(
      useCase.execute({
        accountId: "acc1",
        type: "UNFOLLOW_ACCOUNT",
        profileIds: ["un:bob"],
      }),
    ).rejects.toMatchObject({ code: "PRIVACY_SELECTION_INCOMPLETE" });
  });

  test("allows removing a profile that is actually a follower", async () => {
    const ctx = opsContext();
    const useCase = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null,
    );
    const op = await useCase.execute({
      accountId: "acc1",
      type: "REMOVE_FOLLOWER",
      profileIds: ["un:bob"],
    });
    expect(op.status).toBe("ready");
  });

  test("de-duplicates repeated ids", async () => {
    const ctx = opsContext();
    const useCase = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null,
    );
    const op = await useCase.execute({
      accountId: "acc1",
      type: "UNFOLLOW_ACCOUNT",
      profileIds: ["un:carol", "un:carol", "un:carol"],
    });
    const items = await ctx.operations.getItems(op.id);
    expect(items).toHaveLength(1);
  });

  // ---------------------------------------------------------------------
  // APPLY_CLOSE_FRIENDS_SELECTION (ADR 0015)
  // ---------------------------------------------------------------------

  /** The export's point-in-time Close Friends list, as the snapshot records it. */
  function cfEntries(...usernames: string[]) {
    return usernames.map((username) => ({
      snapshotId: "snap1",
      profileId: `un:${username}`,
      username,
      kind: "close_friend" as const,
    }));
  }

  function cfPreview(op: Awaited<ReturnType<PrepareOperationUseCase["execute"]>>) {
    return (op.payload.closeFriends as { preview: Record<string, unknown> }).preview;
  }

  test("prepares a close friends apply with a consent preview diff", async () => {
    const ctx = opsContext();
    // Snapshot-time CF list: alice + carol. The selection keeps alice only,
    // so the consent must name carol as being removed.
    ctx.snapshots.insertEntries("snap1", cfEntries("alice", "carol"));
    const useCase = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null,
    );
    const op = await useCase.execute({
      accountId: "acc1",
      type: "APPLY_CLOSE_FRIENDS_SELECTION",
      profileIds: ["un:alice"],
      privacyListId: "pl-1",
    });
    expect(op.status).toBe("ready");
    expect(op.payload.privacyListId).toBe("pl-1");
    const preview = cfPreview(op);
    expect(preview.kept).toEqual(["alice"]);
    expect(preview.added).toEqual([]);
    expect(preview.removed).toEqual(["carol"]);
    expect(preview.currentKnown).toBe(true);
    const items = await ctx.operations.getItems(op.id);
    expect(items).toHaveLength(1);
  });

  test("an empty close friends apply is legal (it clears the platform list)", async () => {
    const ctx = opsContext();
    ctx.snapshots.insertEntries("snap1", cfEntries("alice", "carol"));
    const useCase = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null,
    );
    const op = await useCase.execute({
      accountId: "acc1",
      type: "APPLY_CLOSE_FRIENDS_SELECTION",
      profileIds: [],
    });
    expect(op.status).toBe("ready");
    expect(op.title).toBe("Apply Close Friends list (clear the list)");
    expect(await ctx.operations.getItems(op.id)).toHaveLength(0);
    const preview = cfPreview(op);
    expect(preview.removed).toEqual(["alice", "carol"]);
    expect(preview.currentKnown).toBe(true);
  });

  test("reports an unknown current list when the export had no close friends section", async () => {
    const ctx = opsContext(); // no close_friend entries inserted
    const useCase = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null,
    );
    const op = await useCase.execute({
      accountId: "acc1",
      type: "APPLY_CLOSE_FRIENDS_SELECTION",
      profileIds: ["un:carol"],
    });
    const preview = cfPreview(op);
    expect(preview.currentKnown).toBe(false);
    expect(preview.kept).toEqual([]);
    expect(preview.added).toEqual(["carol"]);
    expect(preview.removed).toEqual([]);
  });

  test("refuses a close friends pick outside the following set (the page cannot render it)", async () => {
    const ctx = opsContext();
    const useCase = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null,
    );
    // bob is a follower, but I do not follow bob — the CF page is a checklist
    // of the people the account follows, so the pick could never be committed.
    await expect(
      useCase.execute({
        accountId: "acc1",
        type: "APPLY_CLOSE_FRIENDS_SELECTION",
        profileIds: ["un:bob"],
      }),
    ).rejects.toMatchObject({ code: "PRIVACY_SELECTION_INCOMPLETE" });
  });

  test("refuses a close friends selection over the platform cap", async () => {
    const ctx = opsContext();
    const ids = Array.from({ length: 5_001 }, (_, i) => `p:${i}`);
    ctx.profiles.upsertMany(ids.map((id) => profile(id, `user_${id}`)));
    ctx.snapshots.insertEntries(
      "snap1",
      ids.map((id) => ({
        snapshotId: "snap1",
        profileId: id,
        username: `user_${id}`,
        kind: "following" as const,
      })),
    );
    const useCase = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null,
    );
    await expect(
      useCase.execute({
        accountId: "acc1",
        type: "APPLY_CLOSE_FRIENDS_SELECTION",
        profileIds: ids,
      }),
    ).rejects.toMatchObject({ code: "PRIVACY_LIST_LIMIT_EXCEEDED" });
  });

  // ---------------------------------------------------------------------
  // BLOCK_ACCOUNT / UNBLOCK_ACCOUNT (ADR 0023)
  // ---------------------------------------------------------------------

  function prepare(ctx: ReturnType<typeof opsContext>) {
    return new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null,
    );
  }

  test("blocks a target outside any snapshot relationship set (the guard is skipped)", async () => {
    const ctx = opsContext();
    // bob is a follower I do not follow — the relationship guard would
    // normally refuse this, but blocking is platform state, not a
    // relationship check (ADR 0023).
    const op = await prepare(ctx).execute({
      accountId: "acc1",
      type: "BLOCK_ACCOUNT",
      profileIds: ["un:bob"],
    });
    expect(op.status).toBe("ready");
    const items = await ctx.operations.getItems(op.id);
    expect(items.map((i) => i.profileId)).toEqual(["un:bob"]);
    expect(items.every((i) => i.status === "pending")).toBe(true);
  });

  test("unblocks a stored blocked entry even when the snapshot has no such row", async () => {
    const ctx = opsContext();
    // The stored blocked list is a sync cache of the live page — the
    // snapshot relationship guard never applies to UNBLOCK_ACCOUNT.
    const op = await prepare(ctx).execute({
      accountId: "acc1",
      type: "UNBLOCK_ACCOUNT",
      profileIds: ["un:carol"],
    });
    expect(op.status).toBe("ready");
    const items = await ctx.operations.getItems(op.id);
    expect(items.map((i) => i.profileId)).toEqual(["un:carol"]);
  });

  test("resolves block usernames to existing profiles and derives new ones", async () => {
    const ctx = opsContext();
    const op = await prepare(ctx).execute({
      accountId: "acc1",
      type: "BLOCK_ACCOUNT",
      profileIds: [],
      usernames: ["alice", "Mallory"],
    });
    expect(op.status).toBe("ready");
    const items = await ctx.operations.getItems(op.id);
    // "alice" resolves to the existing row; "Mallory" derives the
    // `un:`-style id (the import parser's derivation) and is upserted.
    expect(items.map((i) => i.profileId).sort()).toEqual(["un:alice", "un:mallory"]);
    const created = await ctx.profiles.getById("un:mallory");
    expect(created).not.toBeNull();
    expect(created!.username).toBe("mallory");
  });

  test("usernames-only is a valid block batch; an empty block is refused", async () => {
    const ctx = opsContext();
    const op = await prepare(ctx).execute({
      accountId: "acc1",
      type: "BLOCK_ACCOUNT",
      profileIds: [],
      usernames: ["zack"],
    });
    expect(await ctx.operations.getItems(op.id)).toHaveLength(1);

    await expect(
      prepare(ctx).execute({ accountId: "acc1", type: "BLOCK_ACCOUNT", profileIds: [] }),
    ).rejects.toMatchObject({ code: "PRIVACY_SELECTION_INCOMPLETE" });
  });

  test("de-duplicates usernames (case-insensitively) and merges them with profile ids", async () => {
    const ctx = opsContext();
    const op = await prepare(ctx).execute({
      accountId: "acc1",
      type: "BLOCK_ACCOUNT",
      profileIds: ["un:alice"],
      usernames: ["ALICE", "alice", "ZACK"],
    });
    const items = await ctx.operations.getItems(op.id);
    expect(items.map((i) => i.profileId).sort()).toEqual(["un:alice", "un:zack"]);
  });

  test("refuses a block with an invalid username", async () => {
    const ctx = opsContext();
    await expect(
      prepare(ctx).execute({
        accountId: "acc1",
        type: "BLOCK_ACCOUNT",
        profileIds: [],
        usernames: ["bad name!"],
      }),
    ).rejects.toMatchObject({ code: "INVALID_USERNAME" });
  });

  test("refuses usernames on any operation type other than BLOCK_ACCOUNT", async () => {
    const ctx = opsContext();
    for (const type of ["UNFOLLOW_ACCOUNT", "REMOVE_FOLLOWER", "UNBLOCK_ACCOUNT"] as const) {
      await expect(
        prepare(ctx).execute({
          accountId: "acc1",
          type,
          profileIds: ["un:alice"],
          usernames: ["zack"],
        }),
      ).rejects.toMatchObject({ code: "OPERATION_CONFLICT" });
    }
  });

  test("names block operations with the default title or the caller's title", async () => {
    const ctx = opsContext();
    const auto = await prepare(ctx).execute({
      accountId: "acc1",
      type: "BLOCK_ACCOUNT",
      profileIds: ["un:bob"],
    });
    expect(auto.title).toBe("Block 1 account");

    const named = await prepare(ctx).execute({
      accountId: "acc1",
      type: "UNBLOCK_ACCOUNT",
      profileIds: ["un:carol"],
      title: "Let carol back in",
    });
    expect(named.title).toBe("Let carol back in");
  });
});

describe("ConfirmOperationUseCase", () => {
  test("confirmed without an executor → awaiting_user_action", async () => {
    const ctx = opsContext();
    const prepare = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null,
    );
    const confirm = new ConfirmOperationUseCase(ctx.operations, ctx.uow, null);
    const op = await prepare.execute({
      accountId: "acc1",
      type: "UNFOLLOW_ACCOUNT",
      profileIds: ["un:carol"],
    });
    const confirmed = await confirm.execute(op.id, "confirmed", "acc1");
    expect(confirmed.status).toBe("awaiting_user_action");
  });

  test("with an authorized executor → running", async () => {
    const ctx = opsContext();
    const prepare = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      new UserGuidedManagement(),
    );
    const confirm = new ConfirmOperationUseCase(
      ctx.operations,
      ctx.uow,
      new UserGuidedManagement(),
    );
    const op = await prepare.execute({
      accountId: "acc1",
      type: "UNFOLLOW_ACCOUNT",
      profileIds: ["un:carol"],
    });
    const confirmed = await confirm.execute(op.id, "confirmed", "acc1");
    expect(confirmed.status).toBe("running");
  });

  test("cancel transitions to cancelled and cancels pending items", async () => {
    const ctx = opsContext();
    const prepare = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null,
    );
    const confirm = new ConfirmOperationUseCase(ctx.operations, ctx.uow, null);
    const op = await prepare.execute({
      accountId: "acc1",
      type: "UNFOLLOW_ACCOUNT",
      profileIds: ["un:carol", "un:alice"],
    });
    const cancelled = await confirm.execute(op.id, "cancelled", "acc1");
    expect(cancelled.status).toBe("cancelled");
    const items = await ctx.operations.getItems(op.id);
    expect(items.every((i) => i.status === "cancelled")).toBe(true);
  });

  test("refuses when the active account does not match", async () => {
    const ctx = opsContext();
    const prepare = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null,
    );
    const confirm = new ConfirmOperationUseCase(ctx.operations, ctx.uow, null);
    const op = await prepare.execute({
      accountId: "acc1",
      type: "UNFOLLOW_ACCOUNT",
      profileIds: ["un:carol"],
    });
    await expect(confirm.execute(op.id, "confirmed", "acc-evil")).rejects.toMatchObject({
      code: "OPERATION_CONFLICT",
    });
  });
});

describe("ReportItemResultsUseCase", () => {
  async function runningOp() {
    const ctx = opsContext();
    const prepare = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      new UserGuidedManagement(),
    );
    const confirm = new ConfirmOperationUseCase(
      ctx.operations,
      ctx.uow,
      new UserGuidedManagement(),
    );
    const op = await prepare.execute({
      accountId: "acc1",
      type: "UNFOLLOW_ACCOUNT",
      profileIds: ["un:carol", "un:alice"],
    });
    const running = await confirm.execute(op.id, "confirmed", "acc1");
    return { ctx, op: running };
  }

  test("all succeeded → completed", async () => {
    const { ctx, op } = await runningOp();
    const report = new ReportItemResultsUseCase(ctx.operations, ctx.uow);
    const result = await report.execute(op.id, [
      { profileId: "un:carol", outcome: "succeeded", verified: false },
      { profileId: "un:alice", outcome: "succeeded", verified: false },
    ]);
    expect(result.status).toBe("completed");
    const items = await ctx.operations.getItems(op.id);
    expect(items.every((i) => i.status === "completed")).toBe(true);
  });

  test("mixed outcomes → partially_completed with error recorded", async () => {
    const { ctx, op } = await runningOp();
    const report = new ReportItemResultsUseCase(ctx.operations, ctx.uow);
    const result = await report.execute(op.id, [
      { profileId: "un:carol", outcome: "succeeded" },
      { profileId: "un:alice", outcome: "failed", message: "Instagram showed a challenge" },
    ]);
    expect(result.status).toBe("partially_completed");
    const items = await ctx.operations.getItems(op.id);
    const failed = items.find((i) => i.profileId === "un:alice");
    expect(failed!.status).toBe("failed");
    expect(failed!.attempts).toBe(1);
    expect(failed!.lastError).toContain("challenge");
  });

  test("externally verified results raise the verification status", async () => {
    const { ctx, op } = await runningOp();
    const report = new ReportItemResultsUseCase(ctx.operations, ctx.uow);
    const result = await report.execute(op.id, [
      { profileId: "un:carol", outcome: "succeeded", verified: true },
      { profileId: "un:alice", outcome: "succeeded", verified: true },
    ]);
    expect(result.status).toBe("completed");
    expect(result.verificationStatus).toBe("externally_verified");
  });

  test("unverified success reports land at user_confirmed (never silently unverified)", async () => {
    const { ctx, op } = await runningOp();
    const report = new ReportItemResultsUseCase(ctx.operations, ctx.uow);
    const result = await report.execute(op.id, [
      { profileId: "un:carol", outcome: "succeeded" },
      { profileId: "un:alice", outcome: "succeeded" },
    ]);
    expect(result.status).toBe("completed");
    // The user reported doing it, but nothing verified it externally.
    expect(result.verificationStatus).toBe("user_confirmed");
    const items = await ctx.operations.getItems(op.id);
    expect(items.every((i) => i.verificationStatus === "user_confirmed")).toBe(true);
  });

  test("awaiting_user keeps the item pending until it resolves", async () => {
    const { ctx, op } = await runningOp();
    const report = new ReportItemResultsUseCase(ctx.operations, ctx.uow);
    const result = await report.execute(op.id, [
      { profileId: "un:carol", outcome: "succeeded" },
      { profileId: "un:alice", outcome: "awaiting_user" },
    ]);
    const items = await ctx.operations.getItems(op.id);
    expect(items.find((i) => i.profileId === "un:alice")!.status).toBe("pending");
    // one done, one still pending → aggregate stays running
    expect(result.status).toBe("running");
  });

  test("refuses reports for a draft operation", async () => {
    const ctx = opsContext();
    const prepare = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null,
    );
    const op = await prepare.execute({
      accountId: "acc1",
      type: "UNFOLLOW_ACCOUNT",
      profileIds: ["un:carol"],
    });
    // force back to draft state via direct repo update (test seam)
    await ctx.operations.updateOperation({ ...op, status: "draft" });
    const report = new ReportItemResultsUseCase(ctx.operations, ctx.uow);
    await expect(
      report.execute(op.id, [{ profileId: "un:carol", outcome: "succeeded" }]),
    ).rejects.toMatchObject({ code: "OPERATION_CONFLICT" });
  });
});

describe("CancelOperationUseCase", () => {
  test("cancels a running operation and its in-flight items", async () => {
    const ctx = opsContext();
    const prepare = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      new UserGuidedManagement(),
    );
    const confirm = new ConfirmOperationUseCase(
      ctx.operations,
      ctx.uow,
      new UserGuidedManagement(),
    );
    const cancel = new CancelOperationUseCase(ctx.operations, ctx.uow);
    const op = await prepare.execute({
      accountId: "acc1",
      type: "UNFOLLOW_ACCOUNT",
      profileIds: ["un:carol"],
    });
    const running = await confirm.execute(op.id, "confirmed", "acc1");
    const cancelled = await cancel.execute(running.id, "acc1");
    expect(cancelled.status).toBe("cancelled");
    const items = await ctx.operations.getItems(cancelled.id);
    expect(items[0]!.status).toBe("cancelled");
  });
});

describe("GetOperationUseCase / ListOperationsUseCase", () => {
  test("get enriches items with profile data", async () => {
    const ctx = opsContext();
    // Give carol a profile picture so the enrichment's profilePicUrl is observable.
    await ctx.profiles.upsertMany([
      { ...profile("un:carol", "carol"), profilePicUrl: "/api/avatars/carol.webp" },
    ]);
    const prepare = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null,
    );
    const get = new GetOperationUseCase(ctx.operations, ctx.profiles);
    const op = await prepare.execute({
      accountId: "acc1",
      type: "UNFOLLOW_ACCOUNT",
      profileIds: ["un:carol"],
    });
    const result = await get.execute(op.id, "acc1");
    expect(result.items[0]!.username).toBe("carol");
    expect(result.items[0]!.profilePicUrl).toBe("/api/avatars/carol.webp");
  });

  test("list filters by status", async () => {
    const ctx = opsContext();
    const prepare = new PrepareOperationUseCase(
      ctx.accounts,
      ctx.snapshots,
      ctx.profiles,
      ctx.operations,
      ctx.uow,
      null,
    );
    const list = new ListOperationsUseCase(ctx.accounts, ctx.operations);
    await prepare.execute({
      accountId: "acc1",
      type: "UNFOLLOW_ACCOUNT",
      profileIds: ["un:carol"],
    });
    await prepare.execute({ accountId: "acc1", type: "REMOVE_FOLLOWER", profileIds: ["un:bob"] });
    const ready = await list.execute("acc1", { status: "ready", page: 1, pageSize: 10 });
    expect(ready.total).toBe(2);
  });
});
