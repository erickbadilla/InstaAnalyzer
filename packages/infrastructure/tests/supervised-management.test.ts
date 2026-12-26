import { describe, expect, test } from "bun:test";

import type {
  BrowserActionItem,
  BrowserActionState,
  BrowserActionStatus,
  BrowserCollectOptions,
  BrowserCollectResult,
  BrowserCollectStatus,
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
} from "@instaanalyzer/application";

import { SupervisedBrowserManagement } from "../src/index";

/**
 * Scripted session for the supervised management adapter: tests script the
 * single-item run the way the agent would — `startActionRun` answers with a
 * state (usually `running`), then `actionStatus` reports the scripted
 * terminal state. Everything else throws: the management adapter only ever
 * uses the action methods.
 */
class ScriptedBrowser implements BrowserSessionPort {
  startResult: BrowserActionStatus;
  report: BrowserActionStatus;
  statusCalls = 0;

  constructor() {
    this.startResult = this.status("running", []);
    this.report = this.status("running", []);
  }

  private status(
    state: BrowserActionState,
    results: BrowserActionStatus["results"],
  ): BrowserActionStatus {
    return {
      state,
      message: state === "restricted" ? "Instagram showed a security challenge." : null,
      startedAt: "2026-11-16T00:00:00.000Z",
      runId: 5,
      total: results.length > 0 ? results.length : null,
      finished: results.length > 0 ? results.length : null,
      results,
    };
  }

  async launch(): Promise<BrowserSessionState> {
    throw new Error("not used");
  }
  async close(): Promise<BrowserSessionState> {
    throw new Error("not used");
  }
  async inspect(): Promise<BrowserSessionState> {
    throw new Error("not used");
  }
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
    throw new Error("not used");
  }
  async scanProfileStatus(_accountId: string): Promise<BrowserScanStatus> {
    void _accountId;
    throw new Error("not used");
  }
  async scanProfileResult(_accountId: string): Promise<BrowserScanResult | null> {
    void _accountId;
    return null;
  }
  async dispose(): Promise<void> {}

  async startActionRun(
    _accountId: string,
    _items: readonly BrowserActionItem[],
  ): Promise<BrowserActionStatus> {
    void _accountId;
    void _items;
    return this.startResult;
  }
  async actionStatus(_accountId: string): Promise<BrowserActionStatus> {
    void _accountId;
    this.statusCalls += 1;
    return this.report;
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

describe("SupervisedBrowserManagement", () => {
  test("reports supervised descriptors with the honesty about story hiding", async () => {
    const management = new SupervisedBrowserManagement(new ScriptedBrowser());
    const caps = await management.getCapabilities();
    expect(caps.unfollow.mode).toBe("supervised");
    expect(caps.unfollow.supported).toBe(true);
    expect(caps.removeFollower.mode).toBe("supervised");
    expect(caps.removeFollower.supported).toBe(true);
    // Verified on the live "Hide story from" page (2026-11-19 census): the
    // page lists the account's followers and each row toggles on click, so a
    // supervised run can perform it — but only for actual followers.
    expect(caps.hideStoryFromSelection.supported).toBe(true);
    expect(caps.hideStoryFromSelection.mode).toBe("supervised");
    expect(caps.hideStoryFromSelection.description).toMatch(/not followers/i);
    // Inclusion is the complement of the same hidden list: the descriptor
    // must disclose the wide blast radius (everyone else is hidden).
    expect(caps.showStoryToSelection.supported).toBe(true);
    expect(caps.showStoryToSelection.mode).toBe("supervised");
    expect(caps.showStoryToSelection.description).toMatch(/every follower is hidden/i);
    expect(caps.showStoryToSelection.description).toMatch(/all of your future stories/i);
  });

  test("reports block/unblock descriptors with the consent disclosures (ADR 0023)", async () => {
    const management = new SupervisedBrowserManagement(new ScriptedBrowser());
    const caps = await management.getCapabilities();
    // Block is the most destructive action in the app: the descriptor must
    // disclose the both-ways severance before the user consents.
    expect(caps.blockAccount.mode).toBe("supervised");
    expect(caps.blockAccount.supported).toBe(true);
    expect(caps.blockAccount.description).toMatch(/BOTH WAYS/i);
    expect(caps.blockAccount.description).toMatch(/most destructive/i);
    expect(caps.blockAccount.description).toMatch(/challenge/i);
    // Unblock must NOT promise the follow comes back — it does not.
    expect(caps.unblockAccount.mode).toBe("supervised");
    expect(caps.unblockAccount.supported).toBe(true);
    expect(caps.unblockAccount.description).toMatch(/does NOT restore any follow/i);
    expect(caps.unblockAccount.description).toMatch(/challenge/i);
  });

  test("a read-back-verified success maps to a verified success", async () => {
    const browser = new ScriptedBrowser();
    browser.report = {
      state: "done",
      message: null,
      startedAt: "2026-11-16T00:00:00.000Z",
      runId: 5,
      total: 1,
      finished: 1,
      results: [
        {
          profileId: "ig:5",
          username: "dave",
          outcome: "succeeded",
          verified: true,
          stateBefore: "following",
          stateAfter: "not_following",
          message: null,
        },
      ],
    };
    const management = new SupervisedBrowserManagement(browser);

    const result = await management.unfollow("acc1", "dave");

    expect(result.outcome).toBe("succeeded");
    expect(result.verified).toBe(true);
  });

  test("already_done maps to an unverified-free success", async () => {
    const browser = new ScriptedBrowser();
    browser.report = {
      state: "done",
      message: null,
      startedAt: "2026-11-16T00:00:00.000Z",
      runId: 5,
      total: 1,
      finished: 1,
      results: [
        {
          profileId: "ig:5",
          username: "dave",
          outcome: "already_done",
          verified: true,
          stateBefore: "not_following",
          stateAfter: "not_following",
          message: "Already not following.",
        },
      ],
    };
    const management = new SupervisedBrowserManagement(browser);

    const result = await management.unfollow("acc1", "dave");

    expect(result.outcome).toBe("succeeded");
    expect(result.verified).toBe(true);
  });

  test("a challenge maps to awaiting_user, not a failure", async () => {
    const browser = new ScriptedBrowser();
    browser.report = {
      state: "restricted",
      message: "Instagram showed a security challenge.",
      startedAt: "2026-11-16T00:00:00.000Z",
      runId: 5,
      total: 1,
      finished: 1,
      results: [
        {
          profileId: "ig:5",
          username: "dave",
          outcome: "restricted",
          verified: false,
          stateBefore: null,
          stateAfter: null,
          message: "Instagram showed a security challenge.",
        },
      ],
    };
    const management = new SupervisedBrowserManagement(browser);

    const result = await management.removeFollower("acc1", "dave");

    expect(result.outcome).toBe("awaiting_user");
    expect(result.verified).toBe(false);
  });

  test("a no-session start error is a failed result without polling", async () => {
    const browser = new ScriptedBrowser();
    browser.startResult = {
      state: "error",
      message: "No browser session is running for this account.",
      startedAt: null,
      runId: null,
      total: null,
      finished: null,
      results: [],
    };
    const management = new SupervisedBrowserManagement(browser);

    const result = await management.unfollow("acc1", "dave");

    expect(result.outcome).toBe("failed");
    expect(result.message ?? "").toMatch(/no browser session/i);
    expect(browser.statusCalls).toBe(0);
  });
});
