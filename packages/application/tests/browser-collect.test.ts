import { describe, expect, test } from "bun:test";

import { CollectFromBrowserUseCase, ImportInstagramExportUseCase } from "../src/index";
import type {
  BrowserActionItem,
  BrowserActionRunOptions,
  BrowserActionStatus,
  BrowserCollectOptions,
  BrowserCollectResult,
  BrowserCollectStatus,
  BrowserProfileStore,
  BrowserScanOptions,
  BrowserScanResult,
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
  MemoryImportRecordRepository,
  MemoryProfileRepository,
  MemorySnapshotRepository,
  MemoryUnitOfWork,
} from "./fakes";

/**
 * Scripted fake: replays the collection states a real agent would report
 * (running → done), with configurable terminal state and result.
 */
class ScriptedBrowserSession implements BrowserSessionPort, BrowserProfileStore {
  calls: string[] = [];
  /** The options each `collectRelationships` call received (asserted by tests). */
  collectOptions: BrowserCollectOptions[] = [];
  pollCount = 0;
  started = false;
  terminalState: BrowserCollectStatus["state"] = "done";

  constructor(
    private readonly terminalStatus: Partial<BrowserCollectStatus> = {},
    private readonly result: BrowserCollectResult | null = sampleResult,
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

  async collectRelationships(
    _accountId: string,
    options: BrowserCollectOptions = {},
  ): Promise<BrowserCollectStatus> {
    void _accountId;
    this.collectOptions.push(options);
    this.calls.push("collect");
    this.started = true;
    // First call starts the run; a second (in the same process) would see it.
    return {
      state: "running",
      message: null,
      fresh: true,
      startedAt: "2026-11-16T00:00:00.000Z",
      jobId: 1,
      followers: null,
      following: null,
      blocked: null,
      followersTotal: null,
      followingTotal: null,
    };
  }

  async collectStatus(_accountId: string): Promise<BrowserCollectStatus> {
    void _accountId;
    this.calls.push("status");
    // No collection exists yet → idle, mirroring the real adapter.
    if (!this.started) {
      return {
        state: "idle",
        message: null,
        fresh: false,
        startedAt: null,
        jobId: null,
        followers: null,
        following: null,
        blocked: null,
        followersTotal: null,
        followingTotal: null,
      };
    }
    this.pollCount += 1;
    // One "running" poll, then the terminal state.
    if (this.pollCount === 1) {
      return {
        state: "running",
        message: null,
        fresh: true,
        startedAt: "2026-11-16T00:00:00.000Z",
        jobId: 1,
        followers: 2,
        following: null,
        blocked: null,
        followersTotal: 1200,
        followingTotal: null,
      };
    }
    return {
      state: this.terminalState,
      message: "scripted",
      fresh: true,
      startedAt: "2026-11-16T00:00:00.000Z",
      jobId: 1,
      followers: 2,
      following: 3,
      blocked: null,
      followersTotal: 1200,
      followingTotal: 340,
      ...this.terminalStatus,
    };
  }

  async collectResult(_accountId: string): Promise<BrowserCollectResult | null> {
    void _accountId;
    this.calls.push("result");
    return this.result;
  }

  // Tracked scans are covered by the tracking tests; these stubs keep the fake
  // conformant with the port (collection tests never start one).
  async scanProfile(
    _accountId: string,
    _username: string,
    _options: BrowserScanOptions = {},
  ): Promise<BrowserScanStatus> {
    void _accountId;
    void _username;
    void _options;
    return {
      state: "error",
      message: "tracked scans are not used by these tests",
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
  async scanProfileStatus(_accountId: string): Promise<BrowserScanStatus> {
    void _accountId;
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
  async scanProfileResult(_accountId: string): Promise<BrowserScanResult | null> {
    void _accountId;
    return null;
  }

  // Action runs are covered in execute-operation.test.ts; these stubs keep the
  // fake conformant with the port (collection tests never start one).
  async startActionRun(
    _accountId: string,
    _items: readonly BrowserActionItem[],
    _options: BrowserActionRunOptions = {},
  ): Promise<BrowserActionStatus> {
    void _accountId;
    void _items;
    void _options;
    return {
      state: "error",
      message: "action runs are not used by these tests",
      startedAt: null,
      runId: null,
      total: null,
      finished: null,
      results: [],
    };
  }
  async actionStatus(_accountId: string): Promise<BrowserActionStatus> {
    void _accountId;
    return {
      state: "idle",
      message: null,
      startedAt: null,
      runId: null,
      total: null,
      finished: null,
      results: [],
    };
  }
  async cancelActionRun(_accountId: string): Promise<BrowserActionStatus> {
    void _accountId;
    return {
      state: "idle",
      message: null,
      startedAt: null,
      runId: null,
      total: null,
      finished: null,
      results: [],
    };
  }
  async viewStories(_accountId: string, options: StoryViewOptions): Promise<StoryViewRunResult> {
    void _accountId;
    return {
      username: options.username,
      opened: false,
      blockApplied: false,
      abortedCount: 0,
      restricted: false,
      items: [],
      message: null,
    };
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

const sampleResult: BrowserCollectResult = {
  jobId: 1,
  self: "me",
  followers: {
    count: 2,
    people: [
      { username: "user.one", displayName: "User One", following: true, avatarKey: "user.one.webp" },
      { username: "user_two", displayName: null, following: false, avatarKey: null },
    ],
  },
  following: {
    count: 3,
    people: [
      { username: "user.one", displayName: null, following: true, avatarKey: "user.one.webp" },
      { username: "carol", displayName: null, following: true, avatarKey: null },
      { username: "dave", displayName: "Dave D", following: false, avatarKey: "dave.webp" },
    ],
  },
  blocked: { count: 0, people: [] },
  followersTotal: 1200,
  followingTotal: 340,
  capturedAt: "2026-11-16T00:00:00.000Z",
};

function setup(browser: BrowserSessionPort) {
  const accounts = new MemoryAccountRepository();
  const profiles = new MemoryProfileRepository();
  const snapshots = new MemorySnapshotRepository();
  const imports = new MemoryImportRecordRepository();
  const uow = new MemoryUnitOfWork();
  accounts.create({
    id: "acc1",
    displayName: "Me",
    instagramUsername: "me",
    isPrivate: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const importExport = new ImportInstagramExportUseCase(
    accounts,
    profiles,
    snapshots,
    imports,
    uow,
  );
  const useCase = new CollectFromBrowserUseCase(accounts, importExport, browser);
  return { accounts, profiles, snapshots, imports, useCase };
}

describe("CollectFromBrowserUseCase", () => {
  test("imports the collected lists as a browser snapshot", async () => {
    const browser = new ScriptedBrowserSession();
    const ctx = setup(browser);
    const result = await ctx.useCase.execute(
      { accountId: "acc1" },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );

    expect(result.fresh).toBe(true);
    expect(result.snapshot).not.toBeNull();
    expect(result.snapshot!.source).toBe("browser");
    expect(result.snapshot!.sourceLabel).toBe("Browser session");
    expect(result.snapshot!.followerCount).toBe(2);
    expect(result.snapshot!.followingCount).toBe(3);
    expect(result.snapshot!.capturedAt).toBe("2026-11-16T00:00:00.000Z");

    expect(result.import!.sourceFormat).toBe("browser_session");
    expect(result.import!.sourceFileName).toBe("browser-session");
    expect(result.import!.recordCount).toBe(5);
    expect(result.import!.validCount).toBe(5);

    // The result was fetched exactly once per completed job.
    expect(browser.calls.filter((c) => c === "result")).toHaveLength(1);

    const entries = await ctx.snapshots.listEntries(result.snapshot!.id);
    expect(entries).toHaveLength(5); // 2 followers + 3 following (user.one deduped per kind)
    const kinds = entries.map((e) => e.kind);
    expect(kinds.filter((k) => k === "follower")).toHaveLength(2);
    expect(kinds.filter((k) => k === "following")).toHaveLength(3);

    const history = await ctx.imports.listByAccount("acc1");
    expect(history).toHaveLength(1);
    expect(history[0]!.sourceFormat).toBe("browser_session");
  });

  test("maps the avatar cache key to the local serve URL (never a signed URL)", async () => {
    const browser = new ScriptedBrowserSession();
    const ctx = setup(browser);
    await ctx.useCase.execute({ accountId: "acc1" }, { pollIntervalMs: 1, timeoutMs: 1_000 });

    // A person WITH an avatarKey → the profile's profile_pic_url is the local
    // serve URL the API resolves under the avatar cache root (design D3).
    const userOne = await ctx.profiles.getByUsername("user.one");
    expect(userOne).not.toBeNull();
    expect(userOne!.profilePicUrl).toBe("/api/avatars/user.one.webp");

    // A person WITHOUT an avatarKey → null (the initials fallback).
    const userTwo = await ctx.profiles.getByUsername("user_two");
    expect(userTwo).not.toBeNull();
    expect(userTwo!.profilePicUrl).toBeNull();
  });

  test("imports the blocked-accounts channel as a third list (ADR 0023)", async () => {
    const browser = new ScriptedBrowserSession(
      {},
      {
        ...sampleResult,
        blocked: {
          count: 1,
          people: [
            { username: "blocked.user", displayName: null, following: false, avatarKey: null },
          ],
        },
      },
    );
    const ctx = setup(browser);
    const result = await ctx.useCase.execute(
      { accountId: "acc1" },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );

    expect(result.import!.recordCount).toBe(6); // 2 followers + 3 following + 1 blocked
    const entries = await ctx.snapshots.listEntries(result.snapshot!.id);
    expect(entries).toHaveLength(6);
    const kinds = entries.map((e) => e.kind);
    expect(kinds.filter((k) => k === "blocked")).toEqual(["blocked"]);
    // Blocking is platform state — the blocked person never enters the
    // follower/following counts (the snapshot's own counters are unchanged).
    expect(result.snapshot!.followerCount).toBe(2);
    expect(result.snapshot!.followingCount).toBe(3);
  });

  test("forwards the account's known username so the agent opens its profile", async () => {
    const browser = new ScriptedBrowserSession();
    const ctx = setup(browser);
    await ctx.useCase.execute({ accountId: "acc1" }, { pollIntervalMs: 1, timeoutMs: 1_000 });
    expect(browser.collectOptions[0]).toMatchObject({ force: false, username: "me" });
  });

  test("a not-logged-in collection surfaces a typed error", async () => {
    const browser = new ScriptedBrowserSession({
      state: "not_logged_in",
      message: "Log in first",
    });
    const ctx = setup(browser);
    await expect(
      ctx.useCase.execute({ accountId: "acc1" }, { pollIntervalMs: 1, timeoutMs: 1_000 }),
    ).rejects.toMatchObject({
      name: "ApplicationError",
      code: "BROWSER_NOT_LOGGED_IN",
    });
    expect(browser.calls.filter((c) => c === "result")).toHaveLength(0);
  });

  test("a restricted collection surfaces a typed error", async () => {
    const browser = new ScriptedBrowserSession({
      state: "restricted",
      message: "Challenge",
    });
    const ctx = setup(browser);
    await expect(
      ctx.useCase.execute({ accountId: "acc1" }, { pollIntervalMs: 1, timeoutMs: 1_000 }),
    ).rejects.toMatchObject({ code: "BROWSER_RESTRICTED" });
  });

  test("a failed collection surfaces a typed error", async () => {
    const browser = new ScriptedBrowserSession({ state: "error", message: "boom" });
    const ctx = setup(browser);
    await expect(
      ctx.useCase.execute({ accountId: "acc1" }, { pollIntervalMs: 1, timeoutMs: 1_000 }),
    ).rejects.toMatchObject({ code: "BROWSER_COLLECT_FAILED" });
  });

  test("an already-completed job is reported, not re-imported", async () => {
    const browser = new ScriptedBrowserSession();
    // Simulate the agent answering a repeat call with the stored result.
    browser.collectRelationships = async () => {
      browser.calls.push("collect");
      return {
        state: "done",
        message: null,
        fresh: false,
        startedAt: "2026-11-16T00:00:00.000Z",
        jobId: 1,
        followers: 2,
        following: 3,
        blocked: 1,
        followersTotal: 1200,
        followingTotal: 340,
      };
    };
    const ctx = setup(browser);
    const result = await ctx.useCase.execute(
      { accountId: "acc1" },
      { pollIntervalMs: 1, timeoutMs: 1_000 },
    );
    expect(result.fresh).toBe(false);
    expect(result.snapshot).toBeNull();
    expect(result.import).toBeNull();
    const history = await ctx.imports.listByAccount("acc1");
    expect(history).toHaveLength(0);
  });

  test("an unknown account is rejected", async () => {
    const browser = new ScriptedBrowserSession();
    const ctx = setup(browser);
    await expect(
      ctx.useCase.execute({ accountId: "missing" }, { pollIntervalMs: 1, timeoutMs: 1_000 }),
    ).rejects.toMatchObject({ code: "ACCOUNT_NOT_FOUND" });
  });

  test("status relays the browser state and validates the account", async () => {
    const browser = new ScriptedBrowserSession();
    const ctx = setup(browser);
    // No collection started yet → idle.
    expect((await ctx.useCase.status("acc1")).state).toBe("idle");
    // Once started, the live state is relayed.
    await browser.collectRelationships("acc1");
    expect((await ctx.useCase.status("acc1")).state).toBe("running");
    await expect(ctx.useCase.status("missing")).rejects.toMatchObject({
      code: "ACCOUNT_NOT_FOUND",
    });
  });
});
