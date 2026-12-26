import { describe, expect, test } from "bun:test";

import {
  AddTrackedTargetUseCase,
  GetTrackedMovementUseCase,
  GetTrackedSnapshotMembersUseCase,
  GetTrackedTrendUseCase,
  ListTrackedSnapshotsUseCase,
  ListTrackedTargetsUseCase,
  RemoveTrackedTargetUseCase,
  ScanTargetUseCase,
} from "../src/index";
import type {
  TrackedListStatus,
  TrackedSnapshot,
  TrackedSnapshotEntry,
} from "@instaanalyzer/domain";
import type {
  BrowserActionItem,
  BrowserActionRunOptions,
  BrowserActionStatus,
  BrowserCollectOptions,
  BrowserCollectResult,
  BrowserCollectStatus,
  BrowserScanOptions,
  BrowserScanResult,
  BrowserScanState,
  BrowserScanStatus,
  BrowserSessionPort,
  BrowserSessionState,
  DMInboxScanResult,
  DMReadResult,
  StoryTrayScanResult,
  StoryViewOptions,
  StoryViewRunResult,
} from "../src/ports";
import {
  MemoryAccountRepository,
  MemoryProfileRepository,
  MemoryTrackingRepository,
  MemoryUnitOfWork,
} from "./fakes";

/**
 * Use-case tests for the account-tracking module (spec `account-tracking`).
 * Target management (3.1) and the scan supervisor's design D4 persistence
 * rules (3.2) are verified against in-memory fakes — no database, no browser.
 */

// ---------------------------------------------------------------------------
// Scripted fake browser: replays the scan states a real agent would report.
// ---------------------------------------------------------------------------

class ScriptedScanBrowser implements BrowserSessionPort {
  calls: string[] = [];
  /** The options each `scanProfile` call received (asserted by tests). */
  scanOptions: BrowserScanOptions[] = [];
  pollCount = 0;
  started = false;
  terminalState: BrowserScanState = "done";

  constructor(
    private readonly terminalStatus: Partial<BrowserScanStatus> = {},
    private readonly result: BrowserScanResult | null = null,
  ) {}

  async launch(): Promise<BrowserSessionState> {
    return { phase: "active", message: null, loggedIn: true };
  }
  async close(): Promise<BrowserSessionState> {
    return { phase: "closed", message: null, loggedIn: null };
  }
  async inspect(): Promise<BrowserSessionState> {
    return { phase: "active", message: null, loggedIn: true };
  }
  async deleteProfile(): Promise<void> {}
  async dispose(): Promise<void> {}

  // Collection is covered by browser-collect.test.ts; these stubs keep the
  // fake conformant with the port (scan tests never collect).
  async collectRelationships(
    _accountId: string,
    _options: BrowserCollectOptions = {},
  ): Promise<BrowserCollectStatus> {
    void _accountId;
    void _options;
    throw new Error("not used");
  }
  async collectStatus(_accountId: string): Promise<BrowserCollectStatus> {
    void _accountId;
    throw new Error("not used");
  }
  async collectResult(_accountId: string): Promise<BrowserCollectResult | null> {
    void _accountId;
    throw new Error("not used");
  }

  async scanProfile(
    _accountId: string,
    _username: string,
    options: BrowserScanOptions = {},
  ): Promise<BrowserScanStatus> {
    void _accountId;
    void _username;
    this.scanOptions.push(options);
    this.calls.push("scan");
    this.started = true;
    return {
      state: "running",
      message: null,
      fresh: true,
      startedAt: "2026-12-23T00:00:00.000Z",
      jobId: 1,
      username: _username,
      isPrivate: null,
      followersTotal: null,
      followingTotal: null,
      followers: null,
      following: null,
      reason: null,
      restrictedKind: null,
    };
  }

  async scanProfileStatus(_accountId: string): Promise<BrowserScanStatus> {
    void _accountId;
    this.calls.push("status");
    if (!this.started) {
      return {
        state: "idle",
        message: null,
        fresh: false,
        startedAt: null,
        jobId: null,
        username: null,
        isPrivate: null,
        followersTotal: null,
        followingTotal: null,
        followers: null,
        following: null,
        reason: null,
        restrictedKind: null,
      };
    }
    this.pollCount += 1;
    // One "running" poll, then the terminal state.
    if (this.pollCount === 1) {
      return {
        state: "running",
        message: null,
        fresh: true,
        startedAt: "2026-12-23T00:00:00.000Z",
        jobId: 1,
        username: "target",
        isPrivate: null,
        followersTotal: null,
        followingTotal: null,
        followers: null,
        following: null,
        reason: null,
        restrictedKind: null,
      };
    }
    return {
      state: this.terminalState,
      message: "scripted",
      fresh: true,
      startedAt: "2026-12-23T00:00:00.000Z",
      jobId: 1,
      username: "target",
      isPrivate: null,
      followersTotal: null,
      followingTotal: null,
      followers: null,
      following: null,
      reason: null,
      restrictedKind: null,
      ...this.terminalStatus,
    };
  }

  async scanProfileResult(_accountId: string): Promise<BrowserScanResult | null> {
    void _accountId;
    this.calls.push("result");
    return this.result;
  }

  // Action runs / story / DM are covered elsewhere; these stubs keep the fake
  // conformant with the port (scan tests never start one).
  async startActionRun(
    _accountId: string,
    _items: readonly BrowserActionItem[],
    _options: BrowserActionRunOptions = {},
  ): Promise<BrowserActionStatus> {
    void _accountId;
    void _items;
    void _options;
    throw new Error("not used");
  }
  async actionStatus(_accountId: string): Promise<BrowserActionStatus> {
    void _accountId;
    throw new Error("not used");
  }
  async cancelActionRun(_accountId: string): Promise<BrowserActionStatus> {
    void _accountId;
    throw new Error("not used");
  }
  async viewStories(_accountId: string, _options: StoryViewOptions): Promise<StoryViewRunResult> {
    void _accountId;
    void _options;
    throw new Error("not used");
  }
  async scanStoryTray(): Promise<StoryTrayScanResult> {
    throw new Error("not used");
  }
  async scanDMInbox(): Promise<DMInboxScanResult> {
    throw new Error("not used");
  }
  async readDMs(): Promise<DMReadResult> {
    throw new Error("not used");
  }
}

function setup(browser: BrowserSessionPort) {
  const accounts = new MemoryAccountRepository();
  const profiles = new MemoryProfileRepository();
  const tracking = new MemoryTrackingRepository();
  const uow = new MemoryUnitOfWork();
  accounts.create({
    id: "acc1",
    displayName: "Me",
    instagramUsername: "me",
    isPrivate: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  accounts.create({
    id: "acc2",
    displayName: "Other",
    instagramUsername: "other",
    isPrivate: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const add = new AddTrackedTargetUseCase(accounts, tracking);
  const remove = new RemoveTrackedTargetUseCase(accounts, tracking);
  const list = new ListTrackedTargetsUseCase(accounts, tracking);
  const scan = new ScanTargetUseCase(accounts, tracking, profiles, browser, uow);
  return { accounts, profiles, tracking, uow, add, remove, list, scan };
}

/** A target owned by acc1, ready to scan. */
async function seedTarget(ctx: ReturnType<typeof setup>, username = "target") {
  const { target } = await ctx.add.execute({
    accountId: "acc1",
    username,
    addedFrom: "manual",
  });
  return target;
}

// ---------------------------------------------------------------------------
// 3.1 — Target management
// ---------------------------------------------------------------------------

describe("AddTrackedTargetUseCase", () => {
  test("adds a manual target with the manual provenance", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const result = await ctx.add.execute({
      accountId: "acc1",
      username: "competitor",
      addedFrom: "manual",
    });
    expect(result.created).toBe(true);
    expect(result.target.username).toBe("competitor");
    expect(result.target.accountId).toBe("acc1");
    expect(result.target.addedFrom).toBe("manual");
    expect(result.target.isPrivate).toBeNull(); // never scanned yet
  });

  test("records the own_follower / own_following provenance", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const follower = await ctx.add.execute({
      accountId: "acc1",
      username: "fan.one",
      addedFrom: "own_follower",
    });
    const following = await ctx.add.execute({
      accountId: "acc1",
      username: "followed.two",
      addedFrom: "own_following",
    });
    expect(follower.target.addedFrom).toBe("own_follower");
    expect(following.target.addedFrom).toBe("own_following");
  });

  test("normalizes the username (@ prefix, case)", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const result = await ctx.add.execute({
      accountId: "acc1",
      username: "  @John.Doe  ",
      addedFrom: "manual",
    });
    expect(result.target.username).toBe("john.doe");
  });

  test("a duplicate add reports the existing target, never a second one", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const first = await ctx.add.execute({
      accountId: "acc1",
      username: "competitor",
      addedFrom: "manual",
    });
    // Same username, different case + @ prefix → the same normalized target.
    const second = await ctx.add.execute({
      accountId: "acc1",
      username: "@Competitor",
      addedFrom: "own_follower",
    });
    expect(second.created).toBe(false);
    expect(second.target.id).toBe(first.target.id);
    // The provenance of the FIRST add stands (the duplicate is not re-tagged).
    expect(second.target.addedFrom).toBe("manual");
    const targets = await ctx.list.execute("acc1");
    expect(targets).toHaveLength(1);
  });

  test("the same username under a different account is a separate target", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    await ctx.add.execute({ accountId: "acc1", username: "competitor", addedFrom: "manual" });
    const other = await ctx.add.execute({
      accountId: "acc2",
      username: "competitor",
      addedFrom: "manual",
    });
    expect(other.created).toBe(true);
    expect(other.target.accountId).toBe("acc2");
  });

  test("an invalid username is rejected", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    await expect(
      ctx.add.execute({ accountId: "acc1", username: "not a username!", addedFrom: "manual" }),
    ).rejects.toMatchObject({ code: "INVALID_USERNAME" });
  });

  test("an unknown account is rejected", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    await expect(
      ctx.add.execute({ accountId: "missing", username: "x", addedFrom: "manual" }),
    ).rejects.toMatchObject({ code: "ACCOUNT_NOT_FOUND" });
  });
});

describe("RemoveTrackedTargetUseCase", () => {
  test("removes a target owned by the account", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    await ctx.remove.execute("acc1", target.id);
    expect(await ctx.tracking.getById(target.id)).toBeNull();
  });

  test("a target owned by another account is reported as not found (isolation)", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx); // owned by acc1
    await expect(ctx.remove.execute("acc2", target.id)).rejects.toMatchObject({
      code: "TRACKED_TARGET_NOT_FOUND",
    });
    // The target still stands (acc2 could not remove acc1's target).
    expect(await ctx.tracking.getById(target.id)).not.toBeNull();
  });

  test("an unknown target is reported as not found", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    await expect(ctx.remove.execute("acc1", "nope")).rejects.toMatchObject({
      code: "TRACKED_TARGET_NOT_FOUND",
    });
  });
});

describe("ListTrackedTargetsUseCase", () => {
  test("lists only the account's targets, oldest first", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    await ctx.add.execute({ accountId: "acc1", username: "alpha", addedFrom: "manual" });
    await ctx.add.execute({ accountId: "acc1", username: "beta", addedFrom: "manual" });
    await ctx.add.execute({ accountId: "acc2", username: "gamma", addedFrom: "manual" });
    const targets = await ctx.list.execute("acc1");
    expect(targets.map((s) => s.target.username)).toEqual(["alpha", "beta"]);
    // Never scanned → no snapshot, no attempt.
    expect(targets[0]!.latestSnapshot).toBeNull();
    expect(targets[0]!.latestAttempt).toBeNull();
  });

  test("enriches each target with its latest snapshot + latest attempt", async () => {
    const browser = new ScriptedScanBrowser(
      { state: "done", reason: null, isPrivate: false },
      fullResult,
    );
    const ctx = setup(browser);
    const target = await seedTarget(ctx);

    await ctx.scan.execute(
      { accountId: "acc1", targetId: target.id },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );

    const summaries = await ctx.list.execute("acc1");
    expect(summaries).toHaveLength(1);
    expect(summaries[0]!.latestSnapshot).not.toBeNull();
    expect(summaries[0]!.latestSnapshot!.followerCount).toBe(2);
    expect(summaries[0]!.latestAttempt).not.toBeNull();
    expect(summaries[0]!.latestAttempt!.outcome).toBe("success");
  });

  test("an unknown account is rejected", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    await expect(ctx.list.execute("missing")).rejects.toMatchObject({
      code: "ACCOUNT_NOT_FOUND",
    });
  });
});

// ---------------------------------------------------------------------------
// 3.2 — ScanTargetUseCase (design D4 persistence rules)
// ---------------------------------------------------------------------------

/** A full-success scan result: both lists captured to their header totals. */
const fullResult: BrowserScanResult = {
  jobId: 1,
  username: "target",
  isPrivate: false,
  followersTotal: 2,
  followingTotal: 2,
  followers: {
    count: 2,
    people: [
      { username: "fan.one", displayName: "Fan One", following: true, avatarKey: "fan.one.webp" },
      { username: "fan_two", displayName: null, following: false, avatarKey: null },
    ],
  },
  following: {
    count: 2,
    people: [
      { username: "followed.a", displayName: null, following: true, avatarKey: "followed.a.webp" },
      { username: "followed.b", displayName: null, following: true, avatarKey: null },
    ],
  },
  followersCaptured: true,
  followingCaptured: true,
  reason: null,
  restrictedKind: null,
  capturedAt: "2026-12-23T00:00:00.000Z",
};

describe("ScanTargetUseCase — full scan", () => {
  test("stores a full snapshot with both member lists and a success attempt", async () => {
    const browser = new ScriptedScanBrowser(
      { state: "done", reason: null, isPrivate: false },
      fullResult,
    );
    const ctx = setup(browser);
    const target = await seedTarget(ctx);

    const result = await ctx.scan.execute(
      { accountId: "acc1", targetId: target.id },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );

    expect(result.fresh).toBe(true);
    expect(result.snapshot).not.toBeNull();
    expect(result.snapshot!.targetId).toBe(target.id);
    expect(result.snapshot!.followerCount).toBe(2);
    expect(result.snapshot!.followingCount).toBe(2);
    expect(result.snapshot!.followersStatus).toBe("scanned");
    expect(result.snapshot!.followingStatus).toBe("scanned");
    expect(result.snapshot!.capturedAt).toBe("2026-12-23T00:00:00.000Z");

    // The attempt log records the success (reason null).
    expect(result.attempt).not.toBeNull();
    expect(result.attempt!.outcome).toBe("success");
    expect(result.attempt!.reason).toBeNull();
    expect(result.attempt!.targetId).toBe(target.id);

    // The entries were stored (2 followers + 2 following).
    const entries = await ctx.tracking.listSnapshotEntries(result.snapshot!.id);
    expect(entries).toHaveLength(4);
    expect(entries.filter((e) => e.kind === "follower")).toHaveLength(2);
    expect(entries.filter((e) => e.kind === "following")).toHaveLength(2);

    // The result was fetched exactly once (ingest-once).
    expect(browser.calls.filter((c) => c === "result")).toHaveLength(1);
  });

  test("upserts members into instagram_profiles with the LOCAL avatar reference", async () => {
    const browser = new ScriptedScanBrowser(
      { state: "done", reason: null, isPrivate: false },
      fullResult,
    );
    const ctx = setup(browser);
    const target = await seedTarget(ctx);
    await ctx.scan.execute(
      { accountId: "acc1", targetId: target.id },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );

    // A member WITH an avatarKey → the local serve URL (design D9), never a
    // signed fbcdn URL.
    const fanOne = await ctx.profiles.getByUsername("fan.one");
    expect(fanOne).not.toBeNull();
    expect(fanOne!.profilePicUrl).toBe("/api/avatars/fan.one.webp");
    expect(fanOne!.profilePicUrl).not.toMatch(/fbcdn|https?:/);

    // A member WITHOUT an avatarKey → null (the initials fallback).
    const fanTwo = await ctx.profiles.getByUsername("fan_two");
    expect(fanTwo).not.toBeNull();
    expect(fanTwo!.profilePicUrl).toBeNull();

    // The profile ids are the username-keyed fallback (no platform pk from a
    // browser row).
    expect(fanOne!.id).toBe("un:fan.one");
  });

  test("forwards the target username and force flag to the agent", async () => {
    const browser = new ScriptedScanBrowser(
      { state: "done", reason: null, isPrivate: false },
      fullResult,
    );
    const ctx = setup(browser);
    const target = await seedTarget(ctx, "competitor");
    await ctx.scan.execute(
      { accountId: "acc1", targetId: target.id, force: true },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );
    expect(browser.scanOptions[0]).toMatchObject({ force: true });
  });
});

describe("ScanTargetUseCase — counts-only outcomes", () => {
  test("a private target stores a counts-only snapshot (partial, private_account)", async () => {
    const browser = new ScriptedScanBrowser(
      { state: "done", reason: "private_account", isPrivate: true },
      {
        ...fullResult,
        isPrivate: true,
        followers: null,
        following: null,
        followersCaptured: false,
        followingCaptured: false,
        reason: "private_account",
      },
    );
    const ctx = setup(browser);
    const target = await seedTarget(ctx);
    const result = await ctx.scan.execute(
      { accountId: "acc1", targetId: target.id },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );

    expect(result.snapshot).not.toBeNull();
    expect(result.snapshot!.followerCount).toBe(2);
    expect(result.snapshot!.followingCount).toBe(2);
    expect(result.snapshot!.followersStatus).toBe("not_scannable");
    expect(result.snapshot!.followingStatus).toBe("not_scannable");

    // No member entries (the lists were walled).
    const entries = await ctx.tracking.listSnapshotEntries(result.snapshot!.id);
    expect(entries).toHaveLength(0);

    expect(result.attempt!.outcome).toBe("partial");
    expect(result.attempt!.reason).toBe("private_account");
  });

  test("a rate-limit hard-stop after the counts were read stores counts-only", async () => {
    const browser = new ScriptedScanBrowser(
      { state: "restricted", reason: "rate_limited", restrictedKind: "rate_limited" },
      {
        ...fullResult,
        followers: null,
        following: null,
        followersCaptured: false,
        followingCaptured: false,
        reason: "rate_limited",
        restrictedKind: "rate_limited",
      },
    );
    const ctx = setup(browser);
    const target = await seedTarget(ctx);
    const result = await ctx.scan.execute(
      { accountId: "acc1", targetId: target.id },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );

    expect(result.snapshot).not.toBeNull();
    expect(result.snapshot!.followersStatus).toBe("not_scannable");
    expect(result.attempt!.outcome).toBe("partial");
    expect(result.attempt!.reason).toBe("rate_limited");
  });

  test("a rate-limit hard-stop BEFORE the counts were read stores no snapshot", async () => {
    const browser = new ScriptedScanBrowser(
      { state: "restricted", reason: "rate_limited", restrictedKind: "rate_limited" },
      {
        ...fullResult,
        followersTotal: null,
        followingTotal: null,
        followers: null,
        following: null,
        followersCaptured: false,
        followingCaptured: false,
        reason: "rate_limited",
        restrictedKind: "rate_limited",
      },
    );
    const ctx = setup(browser);
    const target = await seedTarget(ctx);
    const result = await ctx.scan.execute(
      { accountId: "acc1", targetId: target.id },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );

    expect(result.snapshot).toBeNull();
    expect(result.attempt!.outcome).toBe("failed");
    expect(result.attempt!.reason).toBe("rate_limited");
  });
});

describe("ScanTargetUseCase — hard-stop and failure outcomes", () => {
  test("a challenge hard-stops with no snapshot and a failed attempt (never retried)", async () => {
    const browser = new ScriptedScanBrowser(
      { state: "restricted", reason: "challenge", restrictedKind: "challenge" },
      {
        ...fullResult,
        followers: null,
        following: null,
        followersCaptured: false,
        followingCaptured: false,
        reason: "challenge",
        restrictedKind: "challenge",
      },
    );
    const ctx = setup(browser);
    const target = await seedTarget(ctx);
    const result = await ctx.scan.execute(
      { accountId: "acc1", targetId: target.id },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );

    // The session is suspect: no snapshot, even though counts were read.
    expect(result.snapshot).toBeNull();
    expect(result.attempt!.outcome).toBe("failed");
    expect(result.attempt!.reason).toBe("challenge");
    // No automatic retry: the scan was started exactly once.
    expect(browser.calls.filter((c) => c === "scan")).toHaveLength(1);
  });

  test("a not-found target stores no snapshot and a failed attempt", async () => {
    const browser = new ScriptedScanBrowser(
      { state: "done", reason: "not_found" },
      {
        ...fullResult,
        followersTotal: null,
        followingTotal: null,
        followers: null,
        following: null,
        followersCaptured: false,
        followingCaptured: false,
        reason: "not_found",
      },
    );
    const ctx = setup(browser);
    const target = await seedTarget(ctx);
    const result = await ctx.scan.execute(
      { accountId: "acc1", targetId: target.id },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );

    expect(result.snapshot).toBeNull();
    expect(result.attempt!.outcome).toBe("failed");
    expect(result.attempt!.reason).toBe("not_found");
  });

  test("a persistent shortfall (neither list complete) stores a partial snapshot", async () => {
    const browser = new ScriptedScanBrowser(
      { state: "done", reason: "incomplete" },
      {
        ...fullResult,
        // Both lists short of their header totals (the platform hard cap).
        followers: { count: 1, people: [fullResult.followers!.people[0]!] },
        following: { count: 1, people: [fullResult.following!.people[0]!] },
        followersCaptured: false,
        followingCaptured: false,
        reason: "incomplete",
      },
    );
    const ctx = setup(browser);
    const target = await seedTarget(ctx);
    const result = await ctx.scan.execute(
      { accountId: "acc1", targetId: target.id },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );

    // The rows that WERE read are kept as a partial snapshot — never
    // discarded, never presented as complete (the platform's lazy-load cap).
    expect(result.snapshot).not.toBeNull();
    expect(result.snapshot!.followersStatus).toBe("partial");
    expect(result.snapshot!.followingStatus).toBe("partial");
    // The short lists' rows are stored (1 follower + 1 following).
    const entries = await ctx.tracking.listSnapshotEntries(result.snapshot!.id);
    expect(entries).toHaveLength(2);
    expect(result.attempt!.outcome).toBe("partial");
    expect(result.attempt!.reason).toBe("incomplete");
  });

  test("a shortfall on one list keeps the complete one scanned and the short one partial", async () => {
    const browser = new ScriptedScanBrowser(
      { state: "done", reason: "incomplete" },
      {
        ...fullResult,
        // Followers complete, following short (the platform hard cap).
        following: { count: 1, people: [fullResult.following!.people[0]!] },
        followingCaptured: false,
        reason: "incomplete",
      },
    );
    const ctx = setup(browser);
    const target = await seedTarget(ctx);
    const result = await ctx.scan.execute(
      { accountId: "acc1", targetId: target.id },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );

    expect(result.snapshot).not.toBeNull();
    expect(result.snapshot!.followersStatus).toBe("scanned");
    expect(result.snapshot!.followingStatus).toBe("partial");
    // Both lists' rows are stored (2 followers + the 1 following row read).
    const entries = await ctx.tracking.listSnapshotEntries(result.snapshot!.id);
    expect(entries).toHaveLength(3);
    expect(entries.filter((e) => e.kind === "follower")).toHaveLength(2);
    expect(entries.filter((e) => e.kind === "following")).toHaveLength(1);
    expect(result.attempt!.outcome).toBe("partial");
    expect(result.attempt!.reason).toBe("incomplete");
  });

  test("a within-tolerance shortfall is scanned (the agent's metTotal is respected)", async () => {
    // The agent's 2-row extraction slack: a list captured within 2 rows of its
    // header total reports metTotal = true (followersCaptured = true). The
    // application respects that honest assessment — the list is `scanned`, not
    // `partial`. (A real 62-follower list captured 60 — within slack — and was
    // wrongly marked partial by an exact-match check.)
    const followers = Array.from({ length: 60 }, (_, i) => ({
      username: `fan${i}`,
      displayName: null,
      following: true,
      avatarKey: null,
    }));
    const browser = new ScriptedScanBrowser(
      { state: "done", reason: null },
      {
        ...fullResult,
        // Followers: 60 of 62 (a 2-row shortfall — exactly the slack). The
        // agent reports it captured (metTotal = true). Following stays complete.
        followersTotal: 62,
        followers: { count: 60, people: followers },
        followersCaptured: true,
        reason: null,
      },
    );
    const ctx = setup(browser);
    const target = await seedTarget(ctx);
    const result = await ctx.scan.execute(
      { accountId: "acc1", targetId: target.id },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );

    // The within-tolerance shortfall (60 of 62) is scanned — the agent's honest
    // assessment is respected, not overridden by an exact-match check.
    expect(result.snapshot!.followersStatus).toBe("scanned");
    expect(result.snapshot!.followingStatus).toBe("scanned");
    expect(result.attempt!.outcome).toBe("success");
    // The 60 followers that WERE read are stored.
    const entries = await ctx.tracking.listSnapshotEntries(result.snapshot!.id);
    expect(entries.filter((e) => e.kind === "follower")).toHaveLength(60);
  });
});

describe("ScanTargetUseCase — privacy refresh (design D10)", () => {
  test("refreshes is_private to the observed state (public → private)", async () => {
    const browser = new ScriptedScanBrowser(
      { state: "done", reason: "private_account", isPrivate: true },
      {
        ...fullResult,
        isPrivate: true,
        followers: null,
        following: null,
        followersCaptured: false,
        followingCaptured: false,
        reason: "private_account",
      },
    );
    const ctx = setup(browser);
    const target = await seedTarget(ctx);
    expect(target.isPrivate).toBeNull(); // never scanned

    await ctx.scan.execute(
      { accountId: "acc1", targetId: target.id },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );

    const refreshed = await ctx.tracking.getById(target.id);
    expect(refreshed!.isPrivate).toBe(true);
  });

  test("refreshes is_private both ways (private → public)", async () => {
    // Shared repositories across two scans of the SAME target.
    const accounts = new MemoryAccountRepository();
    const profiles = new MemoryProfileRepository();
    const tracking = new MemoryTrackingRepository();
    const uow = new MemoryUnitOfWork();
    accounts.create({
      id: "acc1",
      displayName: "Me",
      instagramUsername: "me",
      isPrivate: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const { target } = await new AddTrackedTargetUseCase(accounts, tracking).execute({
      accountId: "acc1",
      username: "target",
      addedFrom: "manual",
    });
    // Seed the target as private (a previous scan observed it).
    await tracking.update({ ...target, isPrivate: true });

    // This scan observes the target is now PUBLIC (a full success).
    const browser = new ScriptedScanBrowser(
      { state: "done", reason: null, isPrivate: false },
      fullResult,
    );
    const scan = new ScanTargetUseCase(accounts, tracking, profiles, browser, uow);
    await scan.execute(
      { accountId: "acc1", targetId: target.id },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );

    const refreshed = await tracking.getById(target.id);
    expect(refreshed!.isPrivate).toBe(false);
  });
});

describe("ScanTargetUseCase — ingest-once and typed errors", () => {
  test("an already-completed job is reported, not re-ingested", async () => {
    const browser = new ScriptedScanBrowser(
      { state: "done", reason: null, isPrivate: false, fresh: false },
      fullResult,
    );
    // Simulate the agent answering a repeat call with the stored (stale) job.
    browser.scanProfile = async () => {
      browser.calls.push("scan");
      return {
        state: "done",
        message: null,
        fresh: false,
        startedAt: "2026-12-23T00:00:00.000Z",
        jobId: 1,
        username: "target",
        isPrivate: false,
        followersTotal: 2,
        followingTotal: 2,
        followers: 2,
        following: 2,
        reason: null,
        restrictedKind: null,
      };
    };
    const ctx = setup(browser);
    const target = await seedTarget(ctx);
    const result = await ctx.scan.execute(
      { accountId: "acc1", targetId: target.id },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );

    expect(result.fresh).toBe(false);
    expect(result.snapshot).toBeNull();
    expect(result.attempt).toBeNull();
    // The result was never fetched (nothing to ingest).
    expect(browser.calls.filter((c) => c === "result")).toHaveLength(0);
    const attempts = await ctx.tracking.listScanAttemptsByTarget(target.id);
    expect(attempts).toHaveLength(0);
  });

  test("an unknown account is rejected", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    await expect(
      ctx.scan.execute(
        { accountId: "missing", targetId: "t" },
        { pollIntervalMs: 1, timeoutMs: 1_000 },
      ),
    ).rejects.toMatchObject({ code: "ACCOUNT_NOT_FOUND" });
  });

  test("a target owned by another account is rejected (isolation)", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx); // owned by acc1
    await expect(
      ctx.scan.execute(
        { accountId: "acc2", targetId: target.id },
        { pollIntervalMs: 1, timeoutMs: 1_000 },
      ),
    ).rejects.toMatchObject({ code: "TRACKED_TARGET_NOT_FOUND" });
  });

  test("a not-logged-in scan surfaces a typed error (no attempt logged)", async () => {
    const browser = new ScriptedScanBrowser({ state: "not_logged_in", message: "Log in first" });
    const ctx = setup(browser);
    const target = await seedTarget(ctx);
    await expect(
      ctx.scan.execute(
        { accountId: "acc1", targetId: target.id },
        { pollIntervalMs: 1, timeoutMs: 1_000 },
      ),
    ).rejects.toMatchObject({ code: "BROWSER_NOT_LOGGED_IN" });
    // The scan never ran → nothing in the attempt log.
    const attempts = await ctx.tracking.listScanAttemptsByTarget(target.id);
    expect(attempts).toHaveLength(0);
  });

  test("an agent error surfaces a typed error", async () => {
    const browser = new ScriptedScanBrowser({ state: "error", message: "boom" });
    const ctx = setup(browser);
    const target = await seedTarget(ctx);
    await expect(
      ctx.scan.execute(
        { accountId: "acc1", targetId: target.id },
        { pollIntervalMs: 1, timeoutMs: 1_000 },
      ),
    ).rejects.toMatchObject({ code: "TRACKED_SCAN_FAILED" });
  });

  test("status relays the browser state and validates the account", async () => {
    const browser = new ScriptedScanBrowser();
    const ctx = setup(browser);
    // No scan started yet → idle.
    expect((await ctx.scan.status("acc1")).state).toBe("idle");
    // Once started, the live state is relayed.
    await browser.scanProfile("acc1", "target");
    expect((await ctx.scan.status("acc1")).state).toBe("running");
    await expect(ctx.scan.status("missing")).rejects.toMatchObject({
      code: "ACCOUNT_NOT_FOUND",
    });
  });
});

// ---------------------------------------------------------------------------
// 6.1 — Movement + trend (spec `account-tracking`)
// ---------------------------------------------------------------------------

/** Builds a tracked snapshot (a plain immutable object). */
function snap(
  id: string,
  targetId: string,
  capturedAt: string,
  counts: { followers: number; following: number },
  statuses: { followers?: TrackedListStatus; following?: TrackedListStatus } = {},
): TrackedSnapshot {
  return {
    id,
    targetId,
    capturedAt,
    followerCount: counts.followers,
    followingCount: counts.following,
    followersStatus: statuses.followers ?? "scanned",
    followingStatus: statuses.following ?? "scanned",
    createdAt: capturedAt,
  };
}

/** Builds a tracked snapshot entry. */
function entry(
  snapshotId: string,
  profileId: string,
  username: string,
  kind: TrackedSnapshotEntry["kind"],
): TrackedSnapshotEntry {
  return { snapshotId, profileId, username, kind };
}

/** A full profile row for the identity store (the avatar enrichment source). */
function profile(
  id: string,
  username: string,
  opts: { displayName?: string | null; profilePicUrl?: string | null } = {},
) {
  return {
    id,
    username,
    displayName: opts.displayName ?? null,
    profilePicUrl: opts.profilePicUrl ?? null,
    isPrivate: null,
    lastSeenAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("GetTrackedMovementUseCase", () => {
  test("reports named gained/lost movement between two full snapshots", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    // Older snapshot: followers alice + bob, following carol.
    await ctx.tracking.createSnapshot(
      snap("snap1", target.id, "2026-01-01T00:00:00.000Z", { followers: 2, following: 1 }),
    );
    await ctx.tracking.insertSnapshotEntries("snap1", [
      entry("snap1", "un:alice", "alice", "follower"),
      entry("snap1", "un:bob", "bob", "follower"),
      entry("snap1", "un:carol", "carol", "following"),
    ]);
    // Newer snapshot: bob left, dave joined the followers; eve joined the following.
    await ctx.tracking.createSnapshot(
      snap("snap2", target.id, "2026-02-01T00:00:00.000Z", { followers: 2, following: 2 }),
    );
    await ctx.tracking.insertSnapshotEntries("snap2", [
      entry("snap2", "un:alice", "alice", "follower"),
      entry("snap2", "un:dave", "dave", "follower"),
      entry("snap2", "un:carol", "carol", "following"),
      entry("snap2", "un:eve", "eve", "following"),
    ]);
    // The identity store knows dave (display name + cached avatar).
    await ctx.profiles.upsertMany([
      profile("un:dave", "dave", { displayName: "Dave", profilePicUrl: "/api/avatars/dave.webp" }),
    ]);

    const movement = await new GetTrackedMovementUseCase(
      ctx.accounts,
      ctx.tracking,
      ctx.profiles,
    ).execute("acc1", target.id);

    expect(movement.hasPair).toBe(true);
    // Both lists scanned → the diff is definitive movement (basis "complete").
    expect(movement.followers.basis).toBe("complete");
    expect(movement.followers.gained.map((r) => r.username)).toEqual(["dave"]);
    expect(movement.followers.lost.map((r) => r.username)).toEqual(["bob"]);
    expect(movement.following.basis).toBe("complete");
    expect(movement.following.gained.map((r) => r.username)).toEqual(["eve"]);
    expect(movement.following.lost).toHaveLength(0);
    // The newer snapshot's captured row counts (2 followers, 2 following).
    expect(movement.followers.capturedCount).toBe(2);
    expect(movement.following.capturedCount).toBe(2);
    // The count deltas (newer − older).
    expect(movement.followerDelta).toBe(0);
    expect(movement.followingDelta).toBe(1);

    // The gained row carries the identity store's avatar reference + display name.
    const dave = movement.followers.gained[0]!;
    expect(dave.profileId).toBe("un:dave");
    expect(dave.profilePicUrl).toBe("/api/avatars/dave.webp");
    expect(dave.displayName).toBe("Dave");
    // The lost row (bob, unknown to the store) falls back to the captured username.
    const bob = movement.followers.lost[0]!;
    expect(bob.username).toBe("bob");
    expect(bob.profilePicUrl).toBeNull();
  });

  test("a rename is not movement (identity is keyed by profile id)", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    // The SAME member (stable profile id "ig:7") under two usernames across the
    // pair. The diff keys on the profile id, so the rename reads as no movement
    // (the mechanism the spec's "identity is keyed by profile id" describes).
    await ctx.tracking.createSnapshot(
      snap("snap1", target.id, "2026-01-01T00:00:00.000Z", { followers: 1, following: 0 }),
    );
    await ctx.tracking.insertSnapshotEntries("snap1", [
      entry("snap1", "ig:7", "old_name", "follower"),
    ]);
    await ctx.tracking.createSnapshot(
      snap("snap2", target.id, "2026-02-01T00:00:00.000Z", { followers: 1, following: 0 }),
    );
    await ctx.tracking.insertSnapshotEntries("snap2", [
      entry("snap2", "ig:7", "new_name", "follower"),
    ]);

    const movement = await new GetTrackedMovementUseCase(
      ctx.accounts,
      ctx.tracking,
      ctx.profiles,
    ).execute("acc1", target.id);

    expect(movement.followers.basis).toBe("complete");
    expect(movement.followers.gained).toHaveLength(0);
    expect(movement.followers.lost).toHaveLength(0);
    expect(movement.followerDelta).toBe(0);
  });

  test("counts-only snapshots report count deltas and mark lists not scannable", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    // Both snapshots are counts-only (the lists were walled — private target).
    await ctx.tracking.createSnapshot(
      snap("snap1", target.id, "2026-01-01T00:00:00.000Z", { followers: 100, following: 50 }, {
        followers: "not_scannable",
        following: "not_scannable",
      }),
    );
    await ctx.tracking.createSnapshot(
      snap("snap2", target.id, "2026-02-01T00:00:00.000Z", { followers: 120, following: 50 }, {
        followers: "not_scannable",
        following: "not_scannable",
      }),
    );

    const movement = await new GetTrackedMovementUseCase(
      ctx.accounts,
      ctx.tracking,
      ctx.profiles,
    ).execute("acc1", target.id);

    expect(movement.hasPair).toBe(true);
    // The member lists are NOT presented (empty + the not-scannable basis)...
    expect(movement.followers.basis).toBe("none");
    expect(movement.following.basis).toBe("none");
    expect(movement.followers.capturedCount).toBe(0);
    expect(movement.following.capturedCount).toBe(0);
    expect(movement.followers.gained).toHaveLength(0);
    expect(movement.followers.lost).toHaveLength(0);
    // ...the count deltas carry the signal instead.
    expect(movement.followerDelta).toBe(20);
    expect(movement.followingDelta).toBe(0);
  });

  test("a mixed pair (scanned then counts-only) does not read the scanned list as movement", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    // Older: full scan. Newer: counts-only (the target went private between scans).
    await ctx.tracking.createSnapshot(
      snap("snap1", target.id, "2026-01-01T00:00:00.000Z", { followers: 2, following: 1 }),
    );
    await ctx.tracking.insertSnapshotEntries("snap1", [
      entry("snap1", "un:alice", "alice", "follower"),
      entry("snap1", "un:bob", "bob", "follower"),
      entry("snap1", "un:carol", "carol", "following"),
    ]);
    await ctx.tracking.createSnapshot(
      snap("snap2", target.id, "2026-02-01T00:00:00.000Z", { followers: 3, following: 1 }, {
        followers: "not_scannable",
        following: "not_scannable",
      }),
    );

    const movement = await new GetTrackedMovementUseCase(
      ctx.accounts,
      ctx.tracking,
      ctx.profiles,
    ).execute("acc1", target.id);

    // Diffing a scanned list against an empty one would read "everyone lost" —
    // misleading. The counts carry the signal instead.
    expect(movement.followers.basis).toBe("none");
    expect(movement.followers.gained).toHaveLength(0);
    expect(movement.followers.lost).toHaveLength(0);
    expect(movement.followerDelta).toBe(1);
  });

  test("a partial list yields no member diff (basis captured, coverage only)", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    // Both snapshots carry a PARTIAL following list (the platform hard cap):
    // the rows are stored, but two partial captures are arbitrary subsets of
    // the same list, so diffing them is false movement — the member diff is
    // WITHHELD (empty gained/lost). The count deltas remain the definitive
    // signal; the capturedCount feeds the dashboard's coverage note.
    await ctx.tracking.createSnapshot(
      snap("snap1", target.id, "2026-01-01T00:00:00.000Z", { followers: 2, following: 100 }, {
        followers: "scanned",
        following: "partial",
      }),
    );
    await ctx.tracking.insertSnapshotEntries("snap1", [
      entry("snap1", "un:alice", "alice", "follower"),
      entry("snap1", "un:bob", "bob", "follower"),
      entry("snap1", "un:carol", "carol", "following"),
      entry("snap1", "un:dave", "dave", "following"),
    ]);
    await ctx.tracking.createSnapshot(
      snap("snap2", target.id, "2026-02-01T00:00:00.000Z", { followers: 2, following: 120 }, {
        followers: "scanned",
        following: "partial",
      }),
    );
    await ctx.tracking.insertSnapshotEntries("snap2", [
      entry("snap2", "un:alice", "alice", "follower"),
      entry("snap2", "un:bob", "bob", "follower"),
      entry("snap2", "un:carol", "carol", "following"),
      entry("snap2", "un:eve", "eve", "following"),
    ]);

    const movement = await new GetTrackedMovementUseCase(
      ctx.accounts,
      ctx.tracking,
      ctx.profiles,
    ).execute("acc1", target.id);

    // The followers list is scanned in both → definitive (basis "complete").
    expect(movement.followers.basis).toBe("complete");
    expect(movement.followers.gained).toHaveLength(0);
    // The following list is partial in both → basis "captured" with NO member
    // diff (dave/eve are NOT reported — two partial captures are arbitrary
    // subsets, so a diff would be false movement).
    expect(movement.following.basis).toBe("captured");
    expect(movement.following.gained).toHaveLength(0);
    expect(movement.following.lost).toHaveLength(0);
    // The newer snapshot's captured row count (2 following rows captured of
    // the 120 counted — the dashboard pairs it with the header total).
    expect(movement.following.capturedCount).toBe(2);
    expect(movement.followingDelta).toBe(20);
  });

  test("a scanned + partial pair is also coverage-only (no member diff)", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    // The older list hit the platform cap (partial); the newer one shrank
    // below the cap and was read completely (scanned). At least one list is
    // partial → basis "captured" with NO member diff (two partial captures
    // are arbitrary subsets, so a diff would be false movement).
    await ctx.tracking.createSnapshot(
      snap("snap1", target.id, "2026-01-01T00:00:00.000Z", { followers: 2, following: 1600 }, {
        followers: "scanned",
        following: "partial",
      }),
    );
    await ctx.tracking.insertSnapshotEntries("snap1", [
      entry("snap1", "un:alice", "alice", "follower"),
      entry("snap1", "un:bob", "bob", "follower"),
      entry("snap1", "un:carol", "carol", "following"),
    ]);
    await ctx.tracking.createSnapshot(
      snap("snap2", target.id, "2026-02-01T00:00:00.000Z", { followers: 2, following: 1400 }, {
        followers: "scanned",
        following: "scanned",
      }),
    );
    await ctx.tracking.insertSnapshotEntries("snap2", [
      entry("snap2", "un:alice", "alice", "follower"),
      entry("snap2", "un:bob", "bob", "follower"),
      entry("snap2", "un:eve", "eve", "following"),
    ]);

    const movement = await new GetTrackedMovementUseCase(
      ctx.accounts,
      ctx.tracking,
      ctx.profiles,
    ).execute("acc1", target.id);

    expect(movement.followers.basis).toBe("complete");
    expect(movement.following.basis).toBe("captured");
    expect(movement.following.gained).toHaveLength(0);
    expect(movement.following.lost).toHaveLength(0);
    expect(movement.following.capturedCount).toBe(1);
  });

  test("fewer than two snapshots yields an empty view", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    const movement = new GetTrackedMovementUseCase(ctx.accounts, ctx.tracking, ctx.profiles);

    // No snapshots at all.
    let result = await movement.execute("acc1", target.id);
    expect(result.hasPair).toBe(false);
    expect(result.newer).toBeNull();
    expect(result.older).toBeNull();
    expect(result.followers.gained).toHaveLength(0);
    expect(result.followerDelta).toBe(0);

    // One snapshot: still no pair to diff.
    await ctx.tracking.createSnapshot(
      snap("snap1", target.id, "2026-01-01T00:00:00.000Z", { followers: 5, following: 5 }),
    );
    result = await movement.execute("acc1", target.id);
    expect(result.hasPair).toBe(false);
    expect(result.newer).not.toBeNull();
    expect(result.older).toBeNull();
  });

  test("a target of another account is not visible (isolation)", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const { target } = await ctx.add.execute({
      accountId: "acc2",
      username: "other_target",
      addedFrom: "manual",
    });
    await expect(
      new GetTrackedMovementUseCase(ctx.accounts, ctx.tracking, ctx.profiles).execute(
        "acc1",
        target.id,
      ),
    ).rejects.toMatchObject({ code: "TRACKED_TARGET_NOT_FOUND" });
  });

  test("an unknown target is rejected", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    await expect(
      new GetTrackedMovementUseCase(ctx.accounts, ctx.tracking, ctx.profiles).execute(
        "acc1",
        "missing",
      ),
    ).rejects.toMatchObject({ code: "TRACKED_TARGET_NOT_FOUND" });
  });
});

describe("GetTrackedTrendUseCase", () => {
  test("returns one point per snapshot, oldest → newest", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    await ctx.tracking.createSnapshot(
      snap("snap1", target.id, "2026-01-01T00:00:00.000Z", { followers: 10, following: 5 }),
    );
    await ctx.tracking.createSnapshot(
      snap("snap2", target.id, "2026-02-01T00:00:00.000Z", { followers: 12, following: 5 }),
    );
    await ctx.tracking.createSnapshot(
      snap("snap3", target.id, "2026-03-01T00:00:00.000Z", { followers: 15, following: 6 }),
    );

    const trend = await new GetTrackedTrendUseCase(ctx.accounts, ctx.tracking).execute(
      "acc1",
      target.id,
    );

    expect(trend).toHaveLength(3);
    // Oldest → newest (the chart's plotting order).
    expect(trend.map((p) => p.snapshotId)).toEqual(["snap1", "snap2", "snap3"]);
    expect(trend[0]!.followerCount).toBe(10);
    expect(trend[2]!.followerCount).toBe(15);
    expect(trend[2]!.followingCount).toBe(6);
  });

  test("counts-only snapshots participate in the trend", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    // The header counts are a complete read even when the lists are walled.
    await ctx.tracking.createSnapshot(
      snap("snap1", target.id, "2026-01-01T00:00:00.000Z", { followers: 100, following: 50 }, {
        followers: "not_scannable",
        following: "not_scannable",
      }),
    );
    await ctx.tracking.createSnapshot(
      snap("snap2", target.id, "2026-02-01T00:00:00.000Z", { followers: 120, following: 50 }, {
        followers: "not_scannable",
        following: "not_scannable",
      }),
    );

    const trend = await new GetTrackedTrendUseCase(ctx.accounts, ctx.tracking).execute(
      "acc1",
      target.id,
    );

    expect(trend).toHaveLength(2);
    expect(trend[1]!.followerCount).toBe(120);
  });

  test("no snapshots yields an empty trend; one snapshot yields one point", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    const trend = new GetTrackedTrendUseCase(ctx.accounts, ctx.tracking);

    expect(await trend.execute("acc1", target.id)).toHaveLength(0);

    await ctx.tracking.createSnapshot(
      snap("snap1", target.id, "2026-01-01T00:00:00.000Z", { followers: 7, following: 3 }),
    );
    const points = await trend.execute("acc1", target.id);
    expect(points).toHaveLength(1);
    expect(points[0]!.snapshotId).toBe("snap1");
  });

  test("a target of another account is not visible (isolation)", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const { target } = await ctx.add.execute({
      accountId: "acc2",
      username: "other_target",
      addedFrom: "manual",
    });
    await expect(
      new GetTrackedTrendUseCase(ctx.accounts, ctx.tracking).execute("acc1", target.id),
    ).rejects.toMatchObject({ code: "TRACKED_TARGET_NOT_FOUND" });
  });
});

// ---------------------------------------------------------------------------
// 6.2 — Captured member lists (spec `account-tracking`): browsing a snapshot's
// captured followers / following
// ---------------------------------------------------------------------------

describe("ListTrackedSnapshotsUseCase", () => {
  test("lists a target's snapshots, newest first", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    await ctx.tracking.createSnapshot(
      snap("snap1", target.id, "2026-01-01T00:00:00.000Z", { followers: 1, following: 1 }),
    );
    await ctx.tracking.createSnapshot(
      snap("snap2", target.id, "2026-02-01T00:00:00.000Z", { followers: 2, following: 2 }),
    );

    const snapshots = await new ListTrackedSnapshotsUseCase(ctx.accounts, ctx.tracking).execute(
      "acc1",
      target.id,
    );
    // Newest first (the picker's default is the latest).
    expect(snapshots.map((s) => s.id)).toEqual(["snap2", "snap1"]);
  });

  test("a target with no snapshots yields an empty list", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    const snapshots = await new ListTrackedSnapshotsUseCase(ctx.accounts, ctx.tracking).execute(
      "acc1",
      target.id,
    );
    expect(snapshots).toHaveLength(0);
  });

  test("a target of another account is not visible (isolation)", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const { target } = await ctx.add.execute({
      accountId: "acc2",
      username: "other_target",
      addedFrom: "manual",
    });
    await expect(
      new ListTrackedSnapshotsUseCase(ctx.accounts, ctx.tracking).execute("acc1", target.id),
    ).rejects.toMatchObject({ code: "TRACKED_TARGET_NOT_FOUND" });
  });
});

describe("GetTrackedSnapshotMembersUseCase", () => {
  test("pages a snapshot's captured members, enriched with the identity store", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    await ctx.tracking.createSnapshot(
      snap("snap1", target.id, "2026-01-01T00:00:00.000Z", { followers: 3, following: 1 }),
    );
    await ctx.tracking.insertSnapshotEntries("snap1", [
      entry("snap1", "un:alice", "alice", "follower"),
      entry("snap1", "un:bob", "bob", "follower"),
      entry("snap1", "un:carol", "carol", "follower"),
      entry("snap1", "un:dave", "dave", "following"),
    ]);
    // The identity store knows alice (display name + cached avatar).
    await ctx.profiles.upsertMany([
      profile("un:alice", "alice", {
        displayName: "Alice",
        profilePicUrl: "/api/avatars/alice.webp",
      }),
    ]);

    const result = await new GetTrackedSnapshotMembersUseCase(
      ctx.accounts,
      ctx.tracking,
      ctx.profiles,
    ).execute({
      accountId: "acc1",
      targetId: target.id,
      snapshotId: "snap1",
      kind: "follower",
      page: 1,
      pageSize: 2,
    });

    expect(result.total).toBe(3);
    expect(result.rows.map((r) => r.username)).toEqual(["alice", "bob"]);
    expect(result.snapshot.id).toBe("snap1");
    // The enriched row carries the identity store's display name + avatar.
    const alice = result.rows[0]!;
    expect(alice.profileId).toBe("un:alice");
    expect(alice.displayName).toBe("Alice");
    expect(alice.profilePicUrl).toBe("/api/avatars/alice.webp");
    // The un-enriched row falls back to the captured username.
    const bob = result.rows[1]!;
    expect(bob.username).toBe("bob");
    expect(bob.displayName).toBeNull();
    expect(bob.profilePicUrl).toBeNull();
  });

  test("the following kind is a separate list", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    await ctx.tracking.createSnapshot(
      snap("snap1", target.id, "2026-01-01T00:00:00.000Z", { followers: 1, following: 1 }),
    );
    await ctx.tracking.insertSnapshotEntries("snap1", [
      entry("snap1", "un:alice", "alice", "follower"),
      entry("snap1", "un:dave", "dave", "following"),
    ]);

    const result = await new GetTrackedSnapshotMembersUseCase(
      ctx.accounts,
      ctx.tracking,
      ctx.profiles,
    ).execute({
      accountId: "acc1",
      targetId: target.id,
      snapshotId: "snap1",
      kind: "following",
      page: 1,
      pageSize: 25,
    });
    expect(result.total).toBe(1);
    expect(result.rows.map((r) => r.username)).toEqual(["dave"]);
  });

  test("search filters the member list", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    await ctx.tracking.createSnapshot(
      snap("snap1", target.id, "2026-01-01T00:00:00.000Z", { followers: 2, following: 0 }),
    );
    await ctx.tracking.insertSnapshotEntries("snap1", [
      entry("snap1", "un:alice", "alice", "follower"),
      entry("snap1", "un:bob", "bob", "follower"),
    ]);

    const result = await new GetTrackedSnapshotMembersUseCase(
      ctx.accounts,
      ctx.tracking,
      ctx.profiles,
    ).execute({
      accountId: "acc1",
      targetId: target.id,
      snapshotId: "snap1",
      kind: "follower",
      searchTerm: "ali",
      page: 1,
      pageSize: 25,
    });
    expect(result.total).toBe(1);
    expect(result.rows.map((r) => r.username)).toEqual(["alice"]);
  });

  test("a not_scannable list has no rows (the snapshot still resolves)", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    await ctx.tracking.createSnapshot(
      snap(
        "snap1",
        target.id,
        "2026-01-01T00:00:00.000Z",
        { followers: 100, following: 50 },
        { followers: "not_scannable", following: "not_scannable" },
      ),
    );

    const result = await new GetTrackedSnapshotMembersUseCase(
      ctx.accounts,
      ctx.tracking,
      ctx.profiles,
    ).execute({
      accountId: "acc1",
      targetId: target.id,
      snapshotId: "snap1",
      kind: "follower",
      page: 1,
      pageSize: 25,
    });
    expect(result.total).toBe(0);
    expect(result.rows).toHaveLength(0);
    expect(result.snapshot.followersStatus).toBe("not_scannable");
  });

  test("a snapshot of another target is rejected (isolation)", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const target = await seedTarget(ctx);
    // A snapshot belonging to a DIFFERENT target of the same account.
    const otherTarget = await seedTarget(ctx, "other_target");
    await ctx.tracking.createSnapshot(
      snap("snap_other", otherTarget.id, "2026-01-01T00:00:00.000Z", {
        followers: 1,
        following: 0,
      }),
    );

    await expect(
      new GetTrackedSnapshotMembersUseCase(ctx.accounts, ctx.tracking, ctx.profiles).execute({
        accountId: "acc1",
        targetId: target.id,
        snapshotId: "snap_other",
        kind: "follower",
        page: 1,
        pageSize: 25,
      }),
    ).rejects.toMatchObject({ code: "TRACKED_SNAPSHOT_NOT_FOUND" });
  });

  test("a target of another account is not visible (isolation)", async () => {
    const ctx = setup(new ScriptedScanBrowser());
    const { target } = await ctx.add.execute({
      accountId: "acc2",
      username: "other_target",
      addedFrom: "manual",
    });
    await expect(
      new GetTrackedSnapshotMembersUseCase(ctx.accounts, ctx.tracking, ctx.profiles).execute({
        accountId: "acc1",
        targetId: target.id,
        snapshotId: "snap1",
        kind: "follower",
        page: 1,
        pageSize: 25,
      }),
    ).rejects.toMatchObject({ code: "TRACKED_TARGET_NOT_FOUND" });
  });
});