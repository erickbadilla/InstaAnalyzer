import { describe, expect, test } from "bun:test";

import {
  CancelOperationUseCase,
  ExecuteOperationUseCase,
  ReportItemResultsUseCase,
  type BrowserActionItem,
  type BrowserActionRunOptions,
  type BrowserActionState,
  type BrowserActionStatus,
  type BrowserCollectOptions,
  type BrowserCollectResult,
  type BrowserCollectStatus,
  type BrowserScanOptions,
  type BrowserScanResult,
  type BrowserScanStatus,
  type BrowserSessionPort,
  type BrowserSessionState,
  type DMInboxScanResult,
  type DMReadResult,
  type LifecycleNotification,
  type LifecycleNotifierPort,
  type StoryTrayScanResult,
  type StoryViewOptions,
  type StoryViewRunResult,
} from "../src/index";
import { MemoryOperationRepository, MemoryProfileRepository, MemoryUnitOfWork } from "./fakes";
import {
  createOperation,
  createOperationItem,
  type InstagramProfile,
  type Operation,
  type OperationItem,
  type OperationStatus,
  type OperationType,
} from "@instaanalyzer/domain";

/**
 * Scripted fake of the browser session for supervised action runs. Tests
 * drive the agent's job table the way a real one would: `startActionRun`
 * records the items and flips to `running` (or returns the existing run when
 * one is in flight — one job per account); tests then push results and set
 * the terminal state, and `actionStatus`/`cancelActionRun` report it.
 */
class ScriptedActionBrowser implements BrowserSessionPort {
  sessionActive = true;
  errorReason: string | null = null;
  hasJob = false;
  items: BrowserActionItem[] = [];
  results: BrowserActionStatus["results"] = [];
  runState: BrowserActionState = "idle";
  message: string | null = null;
  runId = 0;
  statusCalls = 0;
  cancelCalls = 0;
  options: BrowserActionRunOptions | null = null;

  async launch(): Promise<BrowserSessionState> {
    return { phase: "active", message: null, loggedIn: true };
  }
  async close(): Promise<BrowserSessionState> {
    return { phase: "closed", message: null, loggedIn: null };
  }
  async inspect(): Promise<BrowserSessionState> {
    return { phase: "active", message: null, loggedIn: true };
  }
  async collectRelationships(
    _accountId: string,
    _options: BrowserCollectOptions = {},
  ): Promise<BrowserCollectStatus> {
    void _accountId;
    void _options;
    throw new Error("collect is not used by these tests");
  }
  async collectStatus(_accountId: string): Promise<BrowserCollectStatus> {
    void _accountId;
    throw new Error("collect is not used by these tests");
  }
  async collectResult(_accountId: string): Promise<BrowserCollectResult | null> {
    void _accountId;
    return null;
  }
  async scanProfile(
    _accountId: string,
    _username: string,
    _options: BrowserScanOptions = {},
  ): Promise<BrowserScanStatus> {
    void _accountId;
    void _username;
    void _options;
    throw new Error("scan is not used by these tests");
  }
  async scanProfileStatus(_accountId: string): Promise<BrowserScanStatus> {
    void _accountId;
    throw new Error("scan is not used by these tests");
  }
  async scanProfileResult(_accountId: string): Promise<BrowserScanResult | null> {
    void _accountId;
    return null;
  }
  async dispose(): Promise<void> {}

  async startActionRun(
    _accountId: string,
    items: readonly BrowserActionItem[],
    _options: BrowserActionRunOptions = {},
  ): Promise<BrowserActionStatus> {
    void _accountId;
    if (!this.sessionActive) {
      return {
        state: "error",
        message: this.errorReason ?? "No browser session is running for this account.",
        startedAt: null,
        runId: null,
        total: null,
        finished: null,
        results: [],
      };
    }
    // The real agent keeps one job per account: a repeat call while a run is
    // in flight reports the existing run instead of starting a second one.
    if (this.hasJob && this.runState === "running") return this.actionStatus(_accountId);
    this.hasJob = true;
    this.options = _options;
    this.items = [...items];
    this.runId += 1;
    this.runState = "running";
    this.message = null;
    this.results = [];
    return this.actionStatus(_accountId);
  }

  async actionStatus(_accountId: string): Promise<BrowserActionStatus> {
    void _accountId;
    this.statusCalls += 1;
    if (!this.hasJob) {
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
    return {
      state: this.runState,
      message: this.message,
      startedAt: "2026-11-16T00:00:00.000Z",
      runId: this.runId,
      total: this.items.length > 0 ? this.items.length : null,
      finished: this.results.length > 0 ? this.results.length : null,
      results: [...this.results],
    };
  }

  async cancelActionRun(_accountId: string): Promise<BrowserActionStatus> {
    void _accountId;
    this.cancelCalls += 1;
    if (this.runState === "running") {
      this.runState = "cancelled";
      this.message = "Stopped: the user cancelled the run.";
    }
    return this.actionStatus(_accountId);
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

let sequence = 0;
function opId(): string {
  return `op-${++sequence}`;
}
function itemId(): string {
  return `item-${++sequence}`;
}

/** Creates an operation with a forced status (the state machine itself is covered by the domain tests). */
function makeOperation(
  id: string,
  type: OperationType,
  status: OperationStatus,
  profileIds: readonly string[],
  accountId = "acc1",
): { operation: Operation; items: OperationItem[] } {
  const operation = {
    ...createOperation(id, { accountId, type, title: `Test ${type}` }),
    status,
  };
  const items = profileIds.map((profileId) => createOperationItem(itemId(), id, profileId));
  return { operation, items };
}

/**
 * Records the lifecycle notifications a use case emits (design D6). The
 * recording is synchronous inside `notify`, so a fire-and-forget call is
 * observable as soon as the triggering `status()`/`execute()` returns.
 */
class RecordingNotifier implements LifecycleNotifierPort {
  readonly calls: LifecycleNotification[] = [];
  async notify(notification: LifecycleNotification): Promise<void> {
    this.calls.push(notification);
  }
}

function setup(notifier?: LifecycleNotifierPort) {
  const profiles = new MemoryProfileRepository();
  const operations = new MemoryOperationRepository();
  const uow = new MemoryUnitOfWork();
  const browser = new ScriptedActionBrowser();
  const reportItemResults = new ReportItemResultsUseCase(operations, uow);
  const cancelOperation = new CancelOperationUseCase(operations, uow);
  const useCase = new ExecuteOperationUseCase(
    profiles,
    operations,
    uow,
    browser,
    reportItemResults,
    cancelOperation,
    notifier,
  );
  profiles.upsertMany([profile("p1", "alice"), profile("p2", "bob")]);
  return { profiles, operations, uow, browser, useCase };
}

describe("ExecuteOperationUseCase.execute", () => {
  test("starts a run over the pending items with resolved usernames", async () => {
    const ctx = setup();
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "ready", ["p1", "p2"]);
    ctx.operations.create(operation, items);

    const result = await ctx.useCase.execute(operation.id);

    expect(result.operation.status).toBe("running");
    expect(result.run?.state).toBe("running");
    expect(ctx.browser.items).toEqual([
      { profileId: "p1", username: "alice", action: "unfollow" },
      { profileId: "p2", username: "bob", action: "unfollow" },
    ]);
  });

  test("maps REMOVE_FOLLOWER to the removeFollower action", async () => {
    const ctx = setup();
    const { operation, items } = makeOperation(opId(), "REMOVE_FOLLOWER", "ready", ["p1"]);
    ctx.operations.create(operation, items);

    await ctx.useCase.execute(operation.id);

    expect(ctx.browser.items).toEqual([
      { profileId: "p1", username: "alice", action: "removeFollower" },
    ]);
  });

  test("maps HIDE_STORY_FROM_SELECTION to the hideStory action", async () => {
    const ctx = setup();
    const { operation, items } = makeOperation(opId(), "HIDE_STORY_FROM_SELECTION", "ready", [
      "p1",
      "p2",
    ]);
    ctx.operations.create(operation, items);

    const result = await ctx.useCase.execute(operation.id);

    expect(result.operation.status).toBe("running");
    expect(ctx.browser.items).toEqual([
      { profileId: "p1", username: "alice", action: "hideStory" },
      { profileId: "p2", username: "bob", action: "hideStory" },
    ]);
  });

  test("maps SHOW_STORY_TO_SELECTION to includeStory with the complete whitelist", async () => {
    const ctx = setup();
    const { operation, items } = makeOperation(opId(), "SHOW_STORY_TO_SELECTION", "ready", [
      "p1",
      "p2",
    ]);
    ctx.operations.create(operation, items);

    const result = await ctx.useCase.execute(operation.id);

    expect(result.operation.status).toBe("running");
    expect(ctx.browser.items).toEqual([
      { profileId: "p1", username: "alice", action: "includeStory" },
      { profileId: "p2", username: "bob", action: "includeStory" },
    ]);
    // The whitelist tells the agent which rendered rows to keep visible —
    // it must be the complete member list.
    expect(ctx.browser.options?.whitelist).toEqual(["alice", "bob"]);
  });

  test("a resumed inclusion run carries every member — completed ones included", async () => {
    const ctx = setup();
    const { operation, items } = makeOperation(opId(), "SHOW_STORY_TO_SELECTION", "paused", [
      "p1",
      "p2",
    ]);
    ctx.operations.create(operation, items);
    // An earlier pass confirmed p1; p2 is still pending. The agent's
    // reconciliation hides every non-member, so a resume that dropped the
    // completed member would hide it again — the whitelist must stay whole.
    await ctx.operations.updateItems(
      items.map((i) =>
        i.profileId === "p1" ? { ...i, status: "completed" as const } : i,
      ),
    );

    await ctx.useCase.execute(operation.id);

    // Only the pending item is a run "target", but both members are carried.
    expect(ctx.browser.items).toEqual([
      { profileId: "p1", username: "alice", action: "includeStory" },
      { profileId: "p2", username: "bob", action: "includeStory" },
    ]);
    expect(ctx.browser.options?.whitelist).toEqual(["alice", "bob"]);
  });

  test("an inclusion run is not item-capped: its work bound is the agent's toggle count", async () => {
    const ctx = setup();
    const ids = Array.from({ length: 505 }, (_, i) => `cap-${i}`);
    for (let i = 0; i < 505; i++) {
      ctx.profiles.upsertMany([profile(ids[i]!, `user${i}`)]);
    }
    const { operation, items } = makeOperation(opId(), "SHOW_STORY_TO_ACCOUNT", "ready", ids);
    ctx.operations.create(operation, items);

    await ctx.useCase.execute(operation.id);

    // 505 > MAX_ITEMS_PER_RUN (500): a sliced whitelist would re-hide the
    // tail on the next resume, so every member goes into the run.
    expect(ctx.browser.items).toHaveLength(505);
    expect(ctx.browser.options?.whitelist).toHaveLength(505);
  });

  test("maps APPLY_CLOSE_FRIENDS_SELECTION to closeFriends with the whole list and known removals", async () => {
    const ctx = setup();
    const made = makeOperation(opId(), "APPLY_CLOSE_FRIENDS_SELECTION", "ready", ["p1", "p2"]);
    const operation = {
      ...made.operation,
      payload: {
        // The prepare-time diff: bob joins, carol is a known current member
        // the selection drops — she must travel to the run for the search.
        closeFriends: {
          preview: { kept: ["alice"], added: ["bob"], removed: ["carol"], currentKnown: true },
        },
      },
    };
    ctx.operations.create(operation, made.items);

    const result = await ctx.useCase.execute(operation.id);

    expect(result.operation.status).toBe("running");
    expect(ctx.browser.items).toEqual([
      { profileId: "p1", username: "alice", action: "closeFriends" },
      { profileId: "p2", username: "bob", action: "closeFriends" },
    ]);
    expect(ctx.browser.options?.whitelist).toEqual(["alice", "bob"]);
    expect(ctx.browser.options?.removals).toEqual(["carol"]);
  });

  test("a resumed close friends run carries every member — completed ones included", async () => {
    const ctx = setup();
    const made = makeOperation(opId(), "APPLY_CLOSE_FRIENDS_SELECTION", "paused", ["p1", "p2"]);
    const operation = {
      ...made.operation,
      payload: {
        closeFriends: {
          preview: { kept: ["alice"], added: ["bob"], removed: [], currentKnown: true },
        },
      },
    };
    ctx.operations.create(operation, made.items);
    // An earlier pass confirmed p1; p2 is still pending. The reconciliation
    // must keep the complete membership, not just the remainder (ADR 0015).
    await ctx.operations.updateItems(
      made.items.map((i) =>
        i.profileId === "p1" ? { ...i, status: "completed" as const } : i,
      ),
    );

    await ctx.useCase.execute(operation.id);

    expect(ctx.browser.items).toEqual([
      { profileId: "p1", username: "alice", action: "closeFriends" },
      { profileId: "p2", username: "bob", action: "closeFriends" },
    ]);
    expect(ctx.browser.options?.whitelist).toEqual(["alice", "bob"]);
  });

  test("an empty close friends apply still starts a run (it clears the platform list)", async () => {
    const ctx = setup();
    const made = makeOperation(opId(), "APPLY_CLOSE_FRIENDS_SELECTION", "ready", []);
    const operation = {
      ...made.operation,
      payload: {
        closeFriends: {
          preview: { kept: [], added: [], removed: ["carol"], currentKnown: true },
        },
      },
    };
    ctx.operations.create(operation, made.items);

    const result = await ctx.useCase.execute(operation.id);

    // Zero items is legal for a Close Friends apply — the run exists to
    // remove the known current members, so it must start, not settle.
    expect(result.operation.status).toBe("running");
    expect(ctx.browser.items).toEqual([]);
    expect(ctx.browser.options?.whitelist).toEqual([]);
    expect(ctx.browser.options?.removals).toEqual(["carol"]);
  });

  test("maps BLOCK_ACCOUNT to the block action", async () => {
    const ctx = setup();
    const { operation, items } = makeOperation(opId(), "BLOCK_ACCOUNT", "ready", ["p1"]);
    ctx.operations.create(operation, items);

    const result = await ctx.useCase.execute(operation.id);

    expect(result.operation.status).toBe("running");
    expect(ctx.browser.items).toEqual([{ profileId: "p1", username: "alice", action: "block" }]);
  });

  test("maps UNBLOCK_ACCOUNT to the unblock action", async () => {
    const ctx = setup();
    const { operation, items } = makeOperation(opId(), "UNBLOCK_ACCOUNT", "ready", ["p1", "p2"]);
    ctx.operations.create(operation, items);

    await ctx.useCase.execute(operation.id);

    expect(ctx.browser.items).toEqual([
      { profileId: "p1", username: "alice", action: "unblock" },
      { profileId: "p2", username: "bob", action: "unblock" },
    ]);
  });

  test("a resumed block run carries only the pending/failed items", async () => {
    const ctx = setup();
    const { operation, items } = makeOperation(opId(), "BLOCK_ACCOUNT", "paused", ["p1", "p2"]);
    ctx.operations.create(operation, items);
    // p1 was already blocked in the earlier pass; p2 is still pending. A
    // re-block of p1 would fail its read-back ("Unblock" never appears), so
    // the resume must carry only what is left.
    await ctx.operations.updateItems(
      items.map((i) => (i.profileId === "p1" ? { ...i, status: "completed" as const } : i)),
    );

    await ctx.useCase.execute(operation.id);

    expect(ctx.browser.items).toEqual([{ profileId: "p2", username: "bob", action: "block" }]);
  });

  test("refuses terminal operations", async () => {
    const ctx = setup();
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "completed", ["p1"]);
    ctx.operations.create(operation, items);

    await expect(ctx.useCase.execute(operation.id)).rejects.toMatchObject({
      code: "OPERATION_CONFLICT",
    });
  });

  test("enforces the active account", async () => {
    const ctx = setup();
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "ready", ["p1"]);
    ctx.operations.create(operation, items);

    await expect(ctx.useCase.execute(operation.id, "other-account")).rejects.toMatchObject({
      code: "OPERATION_CONFLICT",
    });
  });

  test("settles to paused (not a stranded run) when no session exists", async () => {
    const ctx = setup();
    ctx.browser.sessionActive = false;
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "ready", ["p1"]);
    ctx.operations.create(operation, items);

    const result = await ctx.useCase.execute(operation.id);

    expect(result.run?.state).toBe("error");
    expect(result.run?.message ?? "").toMatch(/no browser session/i);
    // Settled, not stranded: the consent is recorded (it left `ready`), but
    // the run never started, so the operation is `paused` — not a zombie
    // `running` op with no run to ever absorb — and `execute` can be called
    // again once the session is back.
    expect(result.operation.status).toBe("paused");

    const status = await ctx.useCase.status(operation.id);
    expect(status.operation.status).toBe("paused");
    expect(status.run).toBeNull();
    const itemsAfter = await ctx.operations.getItems(operation.id);
    expect(itemsAfter.every((i) => i.status === "pending")).toBe(true);
  });

  test("fails items without a resolvable profile explicitly", async () => {
    const ctx = setup();
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "ready", [
      "p1",
      "ghost", // no profile row: no username to navigate to
    ]);
    ctx.operations.create(operation, items);

    await ctx.useCase.execute(operation.id);

    const itemsAfter = await ctx.operations.getItems(operation.id);
    const ghost = itemsAfter.find((i) => i.profileId === "ghost")!;
    expect(ghost.status).toBe("failed");
    expect(ctx.browser.items).toHaveLength(1);
  });

  test("caps a run at 500 items and leaves the rest for a resume", async () => {
    const ctx = setup();
    const ids = Array.from({ length: 505 }, (_, i) => `cap-${i}`);
    for (let i = 0; i < 505; i++) {
      ctx.profiles.upsertMany([profile(ids[i]!, `user${i}`)]);
    }
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "ready", ids);
    ctx.operations.create(operation, items);

    await ctx.useCase.execute(operation.id);

    expect(ctx.browser.items).toHaveLength(500);
  });

  test("conflicts when another operation owns the in-flight run", async () => {
    const ctx = setup();
    const first = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "running", ["p1"]);
    const second = makeOperation(opId(), "REMOVE_FOLLOWER", "ready", ["p2"]);
    // `payload` is read-only on the entity: rebuild it with the tracked run.
    first.operation = { ...first.operation, payload: { browserRunId: 7 } };
    ctx.operations.create(first.operation, first.items);
    ctx.operations.create(second.operation, second.items);

    // The agent has a run in flight, owned by the first operation.
    ctx.browser.hasJob = true;
    ctx.browser.runId = 7;
    ctx.browser.runState = "running";

    await expect(ctx.useCase.execute(second.operation.id)).rejects.toMatchObject({
      code: "OPERATION_CONFLICT",
    });
    // The foreign op did not claim the run.
    const rolled = await ctx.operations.getById(second.operation.id);
    expect(rolled?.status).toBe("paused");
  });

  test("a completed operation's stale run id never claims the in-flight run", async () => {
    // Run ids are numbered per agent PROCESS but tracked in the payload, so
    // they recycle across agent restarts (observed live 2026-12-07: a
    // November operation's payload.browserRunId collided with a fresh
    // agent's run 3 and blocked the resume with OPERATION_CONFLICT). Only
    // `running` siblings own a live run.
    const ctx = setup();
    const stale = makeOperation(opId(), "HIDE_STORY_FROM_SELECTION", "completed", ["p1"]);
    stale.operation = { ...stale.operation, payload: { browserRunId: 7 } };
    const second = makeOperation(opId(), "BLOCK_ACCOUNT", "failed", ["p2"]);
    ctx.operations.create(stale.operation, stale.items);
    ctx.operations.create(second.operation, second.items);

    ctx.browser.hasJob = true;
    ctx.browser.runId = 7;
    ctx.browser.runState = "running";

    const result = await ctx.useCase.execute(second.operation.id);
    expect(result.run?.state).toBe("running");
  });
});

describe("ExecuteOperationUseCase.status (absorption)", () => {
  test("absorbs a completed run exactly once and settles the operation", async () => {
    const ctx = setup();
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "ready", ["p1", "p2"]);
    ctx.operations.create(operation, items);
    await ctx.useCase.execute(operation.id);

    // The run finishes with both actions verified.
    ctx.browser.results = [
      {
        profileId: "p1",
        username: "alice",
        outcome: "succeeded",
        verified: true,
        stateBefore: "following",
        stateAfter: "not_following",
        message: null,
      },
      {
        profileId: "p2",
        username: "bob",
        outcome: "succeeded",
        verified: true,
        stateBefore: "following",
        stateAfter: "not_following",
        message: null,
      },
    ];
    ctx.browser.runState = "done";

    const status = await ctx.useCase.status(operation.id);
    expect(status.operation.status).toBe("completed");
    expect(status.run?.state).toBe("done");
    const itemsAfter = await ctx.operations.getItems(operation.id);
    for (const item of itemsAfter) {
      expect(item.status).toBe("completed");
      expect(item.verificationStatus).toBe("externally_verified");
    }

    // A repeat poll must not re-report the results (attempts untouched, state stable).
    const again = await ctx.useCase.status(operation.id);
    expect(again.operation.status).toBe("completed");
    expect(again.run).toBeNull(); // untracked after absorption
    const itemsAgain = await ctx.operations.getItems(operation.id);
    for (const item of itemsAgain) {
      expect(item.attempts).toBe(0);
    }
  });

  test("maps already_done to a verified success", async () => {
    const ctx = setup();
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "ready", ["p1"]);
    ctx.operations.create(operation, items);
    await ctx.useCase.execute(operation.id);

    ctx.browser.results = [
      {
        profileId: "p1",
        username: "alice",
        outcome: "already_done",
        verified: true,
        stateBefore: "not_following",
        stateAfter: "not_following",
        message: "Already not following — nothing to do.",
      },
    ];
    ctx.browser.runState = "done";

    const status = await ctx.useCase.status(operation.id);
    const item = (await ctx.operations.getItems(operation.id))[0]!;
    expect(status.operation.status).toBe("completed");
    expect(item.status).toBe("completed");
    expect(item.verificationStatus).toBe("externally_verified");
  });

  test("a challenge stops the run: verified work kept, the rest paused for resume", async () => {
    const ctx = setup();
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "ready", ["p1", "p2"]);
    ctx.operations.create(operation, items);
    await ctx.useCase.execute(operation.id);

    ctx.browser.results = [
      {
        profileId: "p1",
        username: "alice",
        outcome: "succeeded",
        verified: true,
        stateBefore: "following",
        stateAfter: "not_following",
        message: null,
      },
      {
        profileId: "p2",
        username: "bob",
        outcome: "restricted",
        verified: false,
        stateBefore: null,
        stateAfter: null,
        message: "Instagram showed a security challenge.",
      },
    ];
    ctx.browser.runState = "restricted";

    const status = await ctx.useCase.status(operation.id);
    expect(status.operation.status).toBe("paused");
    const itemsAfter = await ctx.operations.getItems(operation.id);
    expect(itemsAfter.find((i) => i.profileId === "p1")?.status).toBe("completed");
    expect(itemsAfter.find((i) => i.profileId === "p2")?.status).toBe("pending");

    // Resume: only the in-flight item goes into the new run.
    await ctx.useCase.execute(operation.id);
    expect(ctx.browser.items).toEqual([{ profileId: "p2", username: "bob", action: "unfollow" }]);
  });

  test("a lost agent job un-sticks a running operation to paused", async () => {
    const ctx = setup();
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "ready", ["p1"]);
    ctx.operations.create(operation, items);
    await ctx.useCase.execute(operation.id);

    // The API/agent restarted: the job table is gone.
    ctx.browser.hasJob = false;
    ctx.browser.runState = "idle";

    const status = await ctx.useCase.status(operation.id);
    expect(status.operation.status).toBe("paused");
    expect(status.run).toBeNull();
  });

  test("a running op that never tracked a run (API died mid-start) un-sticks to paused", async () => {
    const ctx = setup();
    // Simulates the crash window: the consent write (`running`) landed, but
    // the tracking write never did — no `browserRunId` in the payload, and no
    // job in the agent's table.
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "running", ["p1"]);
    ctx.operations.create(operation, items);

    const status = await ctx.useCase.status(operation.id);
    expect(status.operation.status).toBe("paused");
    expect(status.run).toBeNull();
    const itemsAfter = await ctx.operations.getItems(operation.id);
    expect(itemsAfter.every((i) => i.status === "pending")).toBe(true);
  });
});

describe("ExecuteOperationUseCase.cancel", () => {
  test("stops the run, records what happened, then cancels the operation", async () => {
    const ctx = setup();
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "ready", ["p1", "p2"]);
    ctx.operations.create(operation, items);
    await ctx.useCase.execute(operation.id);
    // The first action completed before the user hit stop.
    ctx.browser.results = [
      {
        profileId: "p1",
        username: "alice",
        outcome: "succeeded",
        verified: true,
        stateBefore: "following",
        stateAfter: "not_following",
        message: null,
      },
    ];

    const result = await ctx.useCase.cancel(operation.id);

    expect(ctx.browser.cancelCalls).toBe(1);
    expect(result.operation.status).toBe("cancelled");
    const itemsAfter = await ctx.operations.getItems(operation.id);
    expect(itemsAfter.find((i) => i.profileId === "p1")?.status).toBe("completed");
    expect(itemsAfter.find((i) => i.profileId === "p2")?.status).toBe("cancelled");
  });

  test("refuses to stop a terminal operation", async () => {
    const ctx = setup();
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "cancelled", ["p1"]);
    ctx.operations.create(operation, items);

    await expect(ctx.useCase.cancel(operation.id)).rejects.toMatchObject({
      code: "OPERATION_CONFLICT",
    });
  });
});

// ---------------------------------------------------------------------------
// Lifecycle push notifications (design D6; task 6.3). The use case emits a
// notification when a run settles: `operation_completed` for a terminal
// status, `challenge_detected` for a challenge hard-stop. The payload carries
// the event class and aggregate counts ONLY — never usernames or DM text.
// ---------------------------------------------------------------------------

describe("ExecuteOperationUseCase lifecycle notifications", () => {
  test("a completed run notifies operation_completed with aggregate counts", async () => {
    const notifier = new RecordingNotifier();
    const ctx = setup(notifier);
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "ready", ["p1", "p2"]);
    ctx.operations.create(operation, items);
    await ctx.useCase.execute(operation.id);

    ctx.browser.results = [
      {
        profileId: "p1",
        username: "alice",
        outcome: "succeeded",
        verified: true,
        stateBefore: "following",
        stateAfter: "not_following",
        message: null,
      },
      {
        profileId: "p2",
        username: "bob",
        outcome: "succeeded",
        verified: true,
        stateBefore: "following",
        stateAfter: "not_following",
        message: null,
      },
    ];
    ctx.browser.runState = "done";

    await ctx.useCase.status(operation.id);

    expect(notifier.calls).toHaveLength(1);
    expect(notifier.calls[0]!.event).toBe("operation_completed");
    expect(notifier.calls[0]!.counts).toEqual({ completed: 2, failed: 0, pending: 0 });
  });

  test("a challenge hard-stop notifies challenge_detected (resume needed)", async () => {
    const notifier = new RecordingNotifier();
    const ctx = setup(notifier);
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "ready", ["p1", "p2"]);
    ctx.operations.create(operation, items);
    await ctx.useCase.execute(operation.id);

    ctx.browser.results = [
      {
        profileId: "p1",
        username: "alice",
        outcome: "succeeded",
        verified: true,
        stateBefore: "following",
        stateAfter: "not_following",
        message: null,
      },
      {
        profileId: "p2",
        username: "bob",
        outcome: "restricted",
        verified: false,
        stateBefore: null,
        stateAfter: null,
        message: "Instagram showed a security challenge.",
      },
    ];
    ctx.browser.runState = "restricted";

    await ctx.useCase.status(operation.id);

    expect(notifier.calls).toHaveLength(1);
    expect(notifier.calls[0]!.event).toBe("challenge_detected");
    // p1 completed, p2 is pending (awaiting the resume).
    expect(notifier.calls[0]!.counts).toEqual({ completed: 1, failed: 0, pending: 1 });
  });

  test("the notification carries only the event class and counts — no usernames", async () => {
    const notifier = new RecordingNotifier();
    const ctx = setup(notifier);
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "ready", ["p1", "p2"]);
    ctx.operations.create(operation, items);
    await ctx.useCase.execute(operation.id);

    ctx.browser.results = [
      {
        profileId: "p1",
        username: "alice",
        outcome: "succeeded",
        verified: true,
        stateBefore: "following",
        stateAfter: "not_following",
        message: null,
      },
      {
        profileId: "p2",
        username: "bob",
        outcome: "restricted",
        verified: false,
        stateBefore: null,
        stateAfter: null,
        message: "Instagram showed a security challenge.",
      },
    ];
    ctx.browser.runState = "restricted";

    await ctx.useCase.status(operation.id);

    expect(notifier.calls).toHaveLength(1);
    const notification = notifier.calls[0]!;
    // The shape is exactly { event, counts } — nothing else can ride along.
    expect(Object.keys(notification).sort()).toEqual(["counts", "event"]);
    // The serialized payload names the event and counts only: no usernames,
    // no profile ids, no DM text (spec `remote-access` — minimal payloads).
    const serialized = JSON.stringify(notification);
    expect(serialized).not.toContain("alice");
    expect(serialized).not.toContain("bob");
    expect(serialized).not.toContain("p1");
    expect(serialized).not.toContain("p2");
    // The item's message text ("Instagram showed a security challenge.") must
    // not ride along either — only the event class and the counts.
    expect(serialized).not.toContain("Instagram");
    expect(serialized).not.toContain("security challenge");
  });

  test("a non-challenge pause (lost agent job) does not notify", async () => {
    const notifier = new RecordingNotifier();
    const ctx = setup(notifier);
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "ready", ["p1"]);
    ctx.operations.create(operation, items);
    await ctx.useCase.execute(operation.id);

    // The API/agent restarted: the job table is gone (not a challenge).
    ctx.browser.hasJob = false;
    ctx.browser.runState = "idle";

    await ctx.useCase.status(operation.id);

    expect(notifier.calls).toHaveLength(0);
  });

  test("the completion notification fires exactly once (repeat polls do not re-notify)", async () => {
    const notifier = new RecordingNotifier();
    const ctx = setup(notifier);
    const { operation, items } = makeOperation(opId(), "UNFOLLOW_ACCOUNT", "ready", ["p1"]);
    ctx.operations.create(operation, items);
    await ctx.useCase.execute(operation.id);

    ctx.browser.results = [
      {
        profileId: "p1",
        username: "alice",
        outcome: "succeeded",
        verified: true,
        stateBefore: "following",
        stateAfter: "not_following",
        message: null,
      },
    ];
    ctx.browser.runState = "done";

    await ctx.useCase.status(operation.id);
    await ctx.useCase.status(operation.id); // repeat poll — already absorbed

    expect(notifier.calls).toHaveLength(1);
  });
});
