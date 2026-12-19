import type {
  BrowserActionItem,
  BrowserActionRunOptions,
  BrowserActionStatus,
  BrowserCollectOptions,
  BrowserCollectResult,
  BrowserCollectStatus,
  BrowserProfileStore,
  BrowserSessionPort,
  BrowserSessionState,
  DMInboxScanOptions,
  DMInboxScanResult,
  DMReadOptions,
  DMReadResult,
  StoryTrayScanOptions,
  StoryTrayScanResult,
  StoryViewOptions,
  StoryViewRunResult,
} from "@instaanalyzer/application";

const DEFAULT_MESSAGE =
  "Browser sessions are not enabled in this build yet; import-based workflows work without one";

/**
 * Fallback adapter used when the Playwright runtime (Bun + Chromium) is
 * not available on this machine. The API contract stays stable: every
 * method reports a clear, non-sensitive state, and the UI offers the
 * import-based workflow instead of pretending a session exists.
 */
export class UnavailableBrowserSession implements BrowserSessionPort, BrowserProfileStore {
  constructor(private readonly reason: string = DEFAULT_MESSAGE) {}

  /** Why the real adapter could not be created (surfaced by `start`/`doctor`). */
  get message(): string {
    return this.reason;
  }

  async launch(accountId: string): Promise<BrowserSessionState> {
    void accountId; // Accepted for interface conformance; the stub holds no session.
    return { phase: "error", message: this.reason, loggedIn: null };
  }

  async close(accountId: string): Promise<BrowserSessionState> {
    void accountId;
    return { phase: "closed", message: this.reason, loggedIn: null };
  }

  async inspect(accountId: string): Promise<BrowserSessionState> {
    void accountId;
    return { phase: "closed", message: this.reason, loggedIn: null };
  }

  async collectRelationships(
    accountId: string,
    _options: BrowserCollectOptions = {},
  ): Promise<BrowserCollectStatus> {
    void accountId;
    void _options;
    return {
      state: "error",
      message: this.reason,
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

  async collectStatus(accountId: string): Promise<BrowserCollectStatus> {
    void accountId;
    return {
      state: "error",
      message: this.reason,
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

  async collectResult(accountId: string): Promise<BrowserCollectResult | null> {
    void accountId;
    return null;
  }

  async startActionRun(
    accountId: string,
    items: readonly BrowserActionItem[],
    options: BrowserActionRunOptions = {},
  ): Promise<BrowserActionStatus> {
    void accountId;
    void items;
    void options;
    return {
      state: "error",
      message: this.reason,
      startedAt: null,
      runId: null,
      total: null,
      finished: null,
      results: [],
    };
  }

  async actionStatus(accountId: string): Promise<BrowserActionStatus> {
    void accountId;
    return {
      state: "error",
      message: this.reason,
      startedAt: null,
      runId: null,
      total: null,
      finished: null,
      results: [],
    };
  }

  async cancelActionRun(accountId: string): Promise<BrowserActionStatus> {
    void accountId;
    return {
      state: "error",
      message: this.reason,
      startedAt: null,
      runId: null,
      total: null,
      finished: null,
      results: [],
    };
  }

  async viewStories(accountId: string, options: StoryViewOptions): Promise<StoryViewRunResult> {
    void accountId;
    return {
      username: options.username,
      opened: false,
      blockApplied: false,
      abortedCount: 0,
      restricted: false,
      items: [],
      message: this.reason,
    };
  }

  async scanStoryTray(
    accountId: string,
    _options: StoryTrayScanOptions = {},
  ): Promise<StoryTrayScanResult> {
    void accountId;
    void _options;
    return {
      hits: [],
      source: "none",
      restricted: false,
      message: this.reason,
    };
  }

  async scanDMInbox(
    accountId: string,
    _options: DMInboxScanOptions = {},
  ): Promise<DMInboxScanResult> {
    void accountId;
    void _options;
    return {
      threads: [],
      source: "none",
      restricted: false,
      message: this.reason,
    };
  }

  async readDMs(accountId: string, options: DMReadOptions): Promise<DMReadResult> {
    void accountId;
    return {
      threadId: options.threadId,
      opened: false,
      blockApplied: false,
      abortedCount: 0,
      restricted: false,
      messages: [],
      message: this.reason,
    };
  }

  /** No profile was ever created, so there is nothing to delete. */
  async deleteProfile(accountId: string): Promise<void> {
    void accountId;
  }

  /** Nothing was ever spawned, so there is nothing to release. */
  async dispose(): Promise<void> {}
}
