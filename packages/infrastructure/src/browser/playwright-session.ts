import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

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
  DMInboxScanOptions,
  DMInboxScanResult,
  DMReadOptions,
  DMReadResult,
  StoryTrayScanOptions,
  StoryTrayScanResult,
  StoryViewOptions,
  StoryViewRunResult,
} from "@instaanalyzer/application";

import {
  PlaywrightBroker,
  type AgentProbe,
  type AgentSessionReport,
} from "./playwright-broker";
import { resolveAgentRuntime } from "./agent-payload";
import { UnavailableBrowserSession } from "./unavailable-session";

/** Where the visible browser lands when a session is started. */
export const DEFAULT_START_URL = "https://www.instagram.com/";

/**
 * Non-sensitive copy shown when the restriction heuristic fires (spec §10:
 * user-controlled authentication; spec §16.3: stop and never auto-retry).
 */
const RESTRICTION_MESSAGE =
  "Instagram appears to be showing a security challenge or restriction. " +
  "Review it in the browser window — the app never acts on your behalf automatically.";

export interface PlaywrightBrowserSessionOptions {
  /** Base directory for per-account browser profiles (layout.browserProfilesDir). */
  profilesDir: string;
  /** URL opened at launch. Tests point this at a local fixture page. */
  startUrl?: string;
  /** Headless for automated tests. The real app launches visible (spec §10.2). */
  headless?: boolean;
  /**
   * Runtime binary that runs the agent. Default: `process.execPath` (the app's
   * own runtime). Test-only option — forces the spawn to fail so the factory's
   * fallback path can be exercised.
   */
  executable?: string;
  /** Agent script path (dev mode only). Default: resolved from the embedded payload or beside this module. */
  agentPath?: string;
  /** Navigation timeout for the initial page load. Default: 60s. */
  launchTimeoutMs?: number;
  /**
   * The account's own profile page, for the browser collection. Production
   * omits this (the agent derives it from the logged-in identity); fixture
   * tests point it at a local profile page.
   */
  collectionUrls?: {
    profileUrl?: string;
  };
  /** Scroll pacing for tests (milliseconds); production uses the human default. */
  collectionDelaysMs?: { min?: number; max?: number };
  /**
   * Bounded header-render wait for tests (milliseconds); production uses the
   * agent's default (15s). The live profile header hydrates a few hundred ms
   * after `domcontentloaded`; tests with a never-rendering header shrink it
   * so the timeout branch is exercised quickly.
   */
  collectionHeaderWaitMs?: { timeout?: number; poll?: number };
  /**
   * Bounded list-modal render wait for tests (milliseconds); production
   * uses the agent's default (10s). Tests that model the hydration race
   * shrink it so the click-retry branches are exercised quickly.
   */
  collectionDialogWaitMs?: { timeout?: number; poll?: number };
  /**
   * Bounded page-hydration wait for the blocked-accounts third channel (the
   * "Blocked accounts" panel render gate, `waitForBlockedPage`) for tests
   * (milliseconds); production uses the agent's default (15s). Tests that
   * model a panel that never renders shrink it so the failure-isolation
   * branch is exercised quickly.
   */
  collectionBlockedWaitMs?: { timeout?: number; poll?: number };
  /**
   * Whether both lists are collected in parallel — one per tab, the second
   * a plain page in the same visible window (the agent default is `true`,
   * so a two-list run's wall clock is the slower list, not the sum). Tests
   * that want the one-tab flow set `false`.
   */
  collectionParallelLists?: boolean;
  /**
   * Avatar cache root (`<dataDir>/avatars/`, design D3). The collect run
   * downloads each collected person's profile picture here at capture time
   * (server-side, CDN-allowlisted); the API serves the cached WebP files.
   * Production passes `layout.avatarsDir`; tests that don't exercise avatars
   * omit it (the run then skips the download and reports null keys).
   */
  avatarsDir?: string;
  /**
   * CDN-host suffixes an avatar URL may point at (design D5). Production
   * omits this (the agent uses the Instagram CDN suffixes); the avatar
   * collect test points it at the loopback fixture server's host.
   */
  avatarHostSuffixes?: readonly string[];
  /**
   * Permit `http:` avatar fetches (the hermetic fixture server is plain
   * http). Production omits this — only `https:` CDN URLs are fetched.
   */
  avatarAllowInsecureHttp?: boolean;
  /**
   * Page overrides for supervised actions. Production omits this (the agent
   * uses Instagram's own pages); fixture tests point it at local pages.
   * `hideStoryUrl` overrides the "Hide story from" settings page, and
   * `closeFriendsUrl` the Close Friends settings page.
   */
  actionUrls?: {
    profileBaseUrl?: string;
    hideStoryUrl?: string;
    closeFriendsUrl?: string;
    /** Overrides the blocked-accounts settings page (the unblock target). */
    blockedAccountsUrl?: string;
  };
  /**
   * Page overrides for tracked-target scans (spec `account-tracking`).
   * Production omits this (the agent navigates to instagram.com/<username>);
   * fixture tests point `profileBaseUrl` at a loopback server that serves
   * `/<username>/` routes.
   */
  trackingUrls?: {
    profileBaseUrl?: string;
  };
  /**
   * Bounded wait for the profile's GraphQL privacy signal (the target's true
   * `is_private` flag) during a tracked-target scan. Production omits this
   * (the agent uses its own budget); fixture tests that fire no GraphQL query
   * shrink it so the no-wall scans stay fast.
   */
  trackingPrivacySignalMs?: number;
  /** Inter-item pacing for tests (milliseconds); production uses the human default. */
  actionDelaysMs?: { min?: number; max?: number };
  /**
   * Bounded follow-button render wait for tests (milliseconds); production
   * uses the agent's default (15s). The live profile button hydrates a few
   * hundred ms after `domcontentloaded` (see `waitForFollowState` in the
   * agent); tests with a never-rendering button shrink it so the timeout
   * branch is exercised quickly.
   */
  actionFollowWaitMs?: { timeout?: number; poll?: number };
  /**
   * Bounded wait for the global-search results to render for supervised
   * actions (see the agent's `navigateBySearch`, 2026-11-20 census): the
   * search results resolve over the network a few hundred ms after the last
   * keystroke. Production uses the agent's default (12s); tests shrink it so
   * the no-exact-match → direct-page fallback branch is exercised quickly.
   */
  actionSearchWaitMs?: { timeout?: number; poll?: number };
  /** Bounded profile-header render wait for supervised actions (see collectionHeaderWaitMs). */
  actionHeaderWaitMs?: { timeout?: number; poll?: number };
  /**
   * Bounded list-modal render wait for supervised actions (see
   * collectionDialogWaitMs). The remove-follower flow retries the list
   * click on this budget; tests shrink it so the retry branches are fast.
   */
  actionDialogWaitMs?: { timeout?: number; poll?: number };
  /**
   * The inter-scroll pace for the list-scan loops (remove-follower, hide
   * story, story inclusion) for tests: `min`/`max` bound the randomized
   * sleep between scrolls. Production uses the agent's human pace
   * (900–2400 ms — a slow, deliberate scroll); tests shrink it so the
   * exhaustion scans (stableStops consecutive scrolls) resolve quickly.
   * The exhaustion logic is unchanged — only the pace between scrolls.
   */
  actionScrollDelayMs?: { min?: number; max?: number };
  /**
   * Bounded waits for the "Hide story from" settings page for tests (see
   * `actionHeaderWaitMs`): `timeout`/`poll` bound the list-hydration wait;
   * `stateTimeout`/`statePoll` bound the post-click state-flip wait, and
   * `filterTimeout`/`filterPoll` bound the search-filter result wait.
   * Production uses the agent's human defaults.
   */
  actionHideStoryWaitMs?: {
    timeout?: number;
    poll?: number;
    filterTimeout?: number;
    filterPoll?: number;
    stateTimeout?: number;
    statePoll?: number;
  };
  /**
   * Bounds for the story-inclusion reconciliation pass (the includeStory
   * action) for tests: `maxToggles` caps the changes per run (production
   * default 500 — a run stopped at the cap is resumable), `maxPassMs` the
   * pass wall clock, `maxWhitelist` the per-run member count, and
   * `delayMinMs`/`delayMaxMs` the inter-change pace (production default
   * 150–500 ms randomized since 2026-12-19 — an aggressive pace for the
   * whole-list reconciliation; see the agent's `includeStoryDelay*`).
   * Production omits this; the agent's defaults apply.
   */
  actionIncludeStory?: {
    maxToggles?: number;
    maxPassMs?: number;
    maxWhitelist?: number;
    delayMinMs?: number;
    delayMaxMs?: number;
  };
  /**
   * Bounds for the Close Friends reconciliation pass (the closeFriends
   * action) for tests: `maxToggles` caps the changes per run, `maxPassMs`
   * the pass wall clock, `maxWhitelist` the per-run member count,
   * `maxRemovals` the known-removal tail the pass searches for, and
   * `delayMinMs`/`delayMaxMs` the inter-change pace — all mirroring the
   * agent's `closeFriends*` defaults (which production omits). The waits:
   * `timeout`/`poll` bound the list-hydration gate,
   * `searchTimeout`/`searchPoll` the panel's GLOBAL people-search wait
   * (debounce + spinner — tests shrink it so silent no-matches resolve
   * quickly), and `stateTimeout`/`statePoll` the post-click state-flip
   * wait.
   */
  actionCloseFriends?: {
    maxToggles?: number;
    maxPassMs?: number;
    maxWhitelist?: number;
    maxRemovals?: number;
    delayMinMs?: number;
    delayMaxMs?: number;
    searchTimeout?: number;
    searchPoll?: number;
    timeout?: number;
    poll?: number;
    stateTimeout?: number;
    statePoll?: number;
  };
  /**
   * Bounds for the blocked-accounts page (the block/unblock actions and the
   * collect run's third channel, ADR 0023) for tests: `timeout`/`poll` bound
   * the page-hydration gate (the census: the heading renders ~0.3 s but the
   * rows ~0.8–1.2 s behind a spinner — the gate keys on rows),
   * `stateTimeout`/`statePoll` the post-click read-back (the row-absence
   * poll after an unblock), and `menuTimeout`/`menuPoll` the ⋯ menu open +
   * item read (the block-state oracle). Production omits this; the agent's
   * human defaults apply.
   */
  actionBlocked?: {
    timeout?: number;
    poll?: number;
    stateTimeout?: number;
    statePoll?: number;
    menuTimeout?: number;
    menuPoll?: number;
  };
}

/**
 * Visible Playwright browser session adapter (Phase 8).
 *
 * Each account gets a dedicated persistent profile under `profilesDir`
 * (spec §10.2: dedicated per-account profile, stored outside SQLite, mode
 * 0700). The user authenticates manually in the visible window; the app
 * never sees or touches credentials (spec §10.1). Browsers are driven from
 * a Bun-run agent through {@link PlaywrightBroker} — the ordinary Bun runtime
 * in a source checkout, or the compiled executable re-invoked as the Bun CLI
 * (`BUN_BE_BUN=1`) in production.
 */
export class PlaywrightBrowserSession implements BrowserSessionPort, BrowserProfileStore {
  private broker: PlaywrightBroker | null = null;

  constructor(private readonly options: PlaywrightBrowserSessionOptions) {}

  async launch(accountId: string): Promise<BrowserSessionState> {
    try {
      const profileDir = this.ensureProfileDir(accountId);
      const broker = await this.ensureBroker();
      const report = await broker.request<AgentSessionReport>("launch", {
        accountId,
        userDataDir: profileDir,
        headless: this.options.headless ?? false,
        url: this.options.startUrl ?? DEFAULT_START_URL,
        timeoutMs: this.options.launchTimeoutMs ?? 60_000,
      });
      if (!report.active) return { phase: "closed", message: null, loggedIn: null };
      // The login-state signal: the session is logged in unless the agent
      // sees the Instagram login page (design decision 2 — the same URL
      // signal the runs use for `not_logged_in`; no navigation involved).
      const loggedIn = !report.onLoginPage;
      return report.looksRestricted
        ? { phase: "restricted", message: RESTRICTION_MESSAGE, loggedIn }
        : { phase: "active", message: null, loggedIn };
    } catch (error) {
      return { phase: "error", message: safeMessage(error), loggedIn: null };
    }
  }

  async close(accountId: string): Promise<BrowserSessionState> {
    const broker = this.broker;
    if (broker && broker.isAlive) {
      try {
        await broker.request("close", { accountId });
      } catch {
        // The agent died mid-request — the session is closed either way.
      }
    }
    return { phase: "closed", message: null, loggedIn: null };
  }

  async inspect(accountId: string): Promise<BrowserSessionState> {
    const broker = this.broker;
    if (!broker || !broker.isAlive) return { phase: "closed", message: null, loggedIn: null };
    try {
      const report = await broker.request<AgentSessionReport>("inspect", { accountId });
      if (!report.active) return { phase: "closed", message: null, loggedIn: null };
      const loggedIn = !report.onLoginPage;
      return report.looksRestricted
        ? { phase: "restricted", message: RESTRICTION_MESSAGE, loggedIn }
        : { phase: "active", message: null, loggedIn };
    } catch {
      return {
        phase: "error",
        message: "The browser agent stopped unexpectedly. Start the session again.",
        loggedIn: null,
      };
    }
  }

  /**
   * Starts (or reports) the fast data collection in the account's browser.
   * The agent runs the job in the background; this returns its status.
   */
  async collectRelationships(
    accountId: string,
    options: BrowserCollectOptions = {},
  ): Promise<BrowserCollectStatus> {
    const broker = this.broker;
    if (!broker || !broker.isAlive) {
      return {
        state: "error",
        message: "No browser session is running for this account. Start the session first.",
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
    try {
      return await broker.request<BrowserCollectStatus>("collect", {
        accountId,
        force: options.force ?? false,
        // Absent `lists` is the FULL run (the agent adds the blocked-accounts
        // page as the third channel, ADR 0023); explicit lists are a targeted
        // run that never carries it. The old adapter-side default would have
        // silently downgraded every full run to targeted.
        lists: options.lists,
        profileUrl: this.options.collectionUrls?.profileUrl,
        username: options.username,
        homeUrl: this.options.startUrl ?? DEFAULT_START_URL,
        delayMinMs: this.options.collectionDelaysMs?.min,
        delayMaxMs: this.options.collectionDelaysMs?.max,
        headerTimeoutMs: this.options.collectionHeaderWaitMs?.timeout,
        headerPollMs: this.options.collectionHeaderWaitMs?.poll,
        dialogTimeoutMs: this.options.collectionDialogWaitMs?.timeout,
        dialogPollMs: this.options.collectionDialogWaitMs?.poll,
        parallelLists: this.options.collectionParallelLists,
        // Avatar capture (spec data-collection): the cache root + the CDN-host
        // allowlist. Production passes layout.avatarsDir and omits the test
        // overrides; the avatar collect test points them at the fixture server.
        avatarsDir: this.options.avatarsDir,
        avatarHostSuffixes: this.options.avatarHostSuffixes,
        avatarAllowInsecureHttp: this.options.avatarAllowInsecureHttp,
        // The third channel's page override (fixture tests point it at a
        // local page; production omits it — the agent uses Instagram's own).
        blockedAccountsUrl: this.options.actionUrls?.blockedAccountsUrl,
        // The third channel's page-hydration gate (`waitForBlockedPage`);
        // production omits it (the agent's 15s default), tests shrink it.
        blockedTimeoutMs: this.options.collectionBlockedWaitMs?.timeout,
        blockedPollMs: this.options.collectionBlockedWaitMs?.poll,
      });
    } catch (error) {
      return collectErrorStatus(safeMessage(error));
    }
  }

  async collectStatus(accountId: string): Promise<BrowserCollectStatus> {
    const broker = this.broker;
    if (!broker || !broker.isAlive) {
      return {
        state: "idle",
        message: "No browser session is running for this account.",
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
    try {
      return await broker.request<BrowserCollectStatus>("collectStatus", { accountId });
    } catch (error) {
      return collectErrorStatus(safeMessage(error));
    }
  }

  async collectResult(accountId: string): Promise<BrowserCollectResult | null> {
    const broker = this.broker;
    if (!broker || !broker.isAlive) return null;
    try {
      return await broker.request<BrowserCollectResult | null>("collectResult", { accountId });
    } catch {
      return null;
    }
  }

  /**
   * Starts (or reports) a tracked-target scan in the account's browser (spec
   * `account-tracking`). The agent runs the job in the background; this returns
   * its status. The target profile is navigated to directly (the agent derives
   * `instagram.com/<username>`; fixture tests override the base URL).
   */
  async scanProfile(
    accountId: string,
    username: string,
    options: BrowserScanOptions = {},
  ): Promise<BrowserScanStatus> {
    const broker = this.broker;
    if (!broker || !broker.isAlive) {
      return scanErrorStatus("No browser session is running for this account. Start the session first.");
    }
    try {
      return await broker.request<BrowserScanStatus>("scanProfile", {
        accountId,
        username,
        force: options.force ?? false,
        // The target profile's base URL (fixture tests point it at a loopback
        // server; production omits it — the agent uses instagram.com).
        profileBaseUrl: this.options.trackingUrls?.profileBaseUrl,
        homeUrl: this.options.startUrl ?? DEFAULT_START_URL,
        delayMinMs: this.options.collectionDelaysMs?.min,
        delayMaxMs: this.options.collectionDelaysMs?.max,
        headerTimeoutMs: this.options.collectionHeaderWaitMs?.timeout,
        headerPollMs: this.options.collectionHeaderWaitMs?.poll,
        dialogTimeoutMs: this.options.collectionDialogWaitMs?.timeout,
        dialogPollMs: this.options.collectionDialogWaitMs?.poll,
        // The target's TRUE privacy comes from the profile's GraphQL user-data
        // query (census 2026-12-25); this bounds the wait for that signal.
        // Production omits it (the agent uses its own budget); tests shrink it.
        privacySignalTimeoutMs: this.options.trackingPrivacySignalMs,
        // Avatar capture (spec account-tracking, design D9): the cache root +
        // the CDN-host allowlist. Production passes layout.avatarsDir and
        // omits the test overrides; the scan avatar test points them at the
        // fixture server.
        avatarsDir: this.options.avatarsDir,
        avatarHostSuffixes: this.options.avatarHostSuffixes,
        avatarAllowInsecureHttp: this.options.avatarAllowInsecureHttp,
      });
    } catch (error) {
      return scanErrorStatus(safeMessage(error));
    }
  }

  async scanProfileStatus(accountId: string): Promise<BrowserScanStatus> {
    const broker = this.broker;
    if (!broker || !broker.isAlive) {
      // Polling status with nothing running is "idle" (mirrors collectStatus):
      // the absence of a session is not an error for a status poll.
      return {
        state: "idle",
        message: "No browser session is running for this account.",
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
    try {
      return await broker.request<BrowserScanStatus>("scanProfileStatus", { accountId });
    } catch (error) {
      return scanErrorStatus(safeMessage(error));
    }
  }

  async scanProfileResult(accountId: string): Promise<BrowserScanResult | null> {
    const broker = this.broker;
    if (!broker || !broker.isAlive) return null;
    try {
      return await broker.request<BrowserScanResult | null>("scanProfileResult", { accountId });
    } catch {
      return null;
    }
  }

  /**
   * Starts (or reports) a supervised action run in the account's visible
   * browser (spec §12.2/§16.3, ADR 0013). The agent performs the items in
   * the background, one at a time, human-paced, with a read-back per item.
   * Two exceptions — the whole-list reconciliations: `includeStory`
   * reconciles the "Hide story from" page (the hidden list's complement),
   * and `closeFriends` reconciles the Close Friends settings page (ADR
   * 0015); both additionally receive the COMPLETE whitelist
   * (`options.whitelist`) — the application passes every member, not just
   * this run's slice — and `closeFriends` also receives the known
   * removals (`options.removals`). The request carries the run's `action`
   * kind so the agent can dispatch a ZERO-item Close Friends apply (an
   * empty list removes everyone), which an empty items array alone cannot
   * express.
   */
  async startActionRun(
    accountId: string,
    items: readonly BrowserActionItem[],
    options: BrowserActionRunOptions = {},
  ): Promise<BrowserActionStatus> {
    const broker = this.broker;
    if (!broker || !broker.isAlive) {
      return actionErrorStatus(
        "No browser session is running for this account. Start the session first.",
      );
    }
    // Runs are homogeneous (the application builds them that way); the
    // marker is what the agent dispatches on, and for a zero-item run it
    // falls back to the CF-only `removals` option (ADR 0015).
    const action =
      items.length > 0
        ? items.every((i) => i.action === "closeFriends")
          ? "closeFriends"
          : items.every((i) => i.action === "includeStory")
            ? "includeStory"
            : items[0]!.action
        : options.removals !== undefined
          ? "closeFriends"
          : "none";
    try {
      return await broker.request<BrowserActionStatus>("startActionRun", {
        accountId,
        action,
        items,
        whitelist: options.whitelist,
        removals: options.removals,
        profileBaseUrl: this.options.actionUrls?.profileBaseUrl,
        hideStoryUrl: this.options.actionUrls?.hideStoryUrl,
        closeFriendsUrl: this.options.actionUrls?.closeFriendsUrl,
        blockedAccountsUrl: this.options.actionUrls?.blockedAccountsUrl,
        homeUrl: this.options.startUrl ?? DEFAULT_START_URL,
        delayMinMs: options.delayMinMs ?? this.options.actionDelaysMs?.min,
        delayMaxMs: options.delayMaxMs ?? this.options.actionDelaysMs?.max,
        followTimeoutMs: this.options.actionFollowWaitMs?.timeout,
        followPollMs: this.options.actionFollowWaitMs?.poll,
        searchTimeoutMs: this.options.actionSearchWaitMs?.timeout,
        searchPollMs: this.options.actionSearchWaitMs?.poll,
        headerTimeoutMs: this.options.actionHeaderWaitMs?.timeout,
        headerPollMs: this.options.actionHeaderWaitMs?.poll,
        dialogTimeoutMs: this.options.actionDialogWaitMs?.timeout,
        dialogPollMs: this.options.actionDialogWaitMs?.poll,
        scrollDelayMinMs: this.options.actionScrollDelayMs?.min,
        scrollDelayMaxMs: this.options.actionScrollDelayMs?.max,
        hideStoryTimeoutMs: this.options.actionHideStoryWaitMs?.timeout,
        hideStoryPollMs: this.options.actionHideStoryWaitMs?.poll,
        hideStoryFilterTimeoutMs: this.options.actionHideStoryWaitMs?.filterTimeout,
        hideStoryFilterPollMs: this.options.actionHideStoryWaitMs?.filterPoll,
        hideStoryStateTimeoutMs: this.options.actionHideStoryWaitMs?.stateTimeout,
        hideStoryStatePollMs: this.options.actionHideStoryWaitMs?.statePoll,
        includeStoryMaxToggles: this.options.actionIncludeStory?.maxToggles,
        includeStoryMaxPassMs: this.options.actionIncludeStory?.maxPassMs,
        includeStoryMaxWhitelist: this.options.actionIncludeStory?.maxWhitelist,
        includeStoryDelayMinMs: this.options.actionIncludeStory?.delayMinMs,
        includeStoryDelayMaxMs: this.options.actionIncludeStory?.delayMaxMs,
        closeFriendsMaxToggles: this.options.actionCloseFriends?.maxToggles,
        closeFriendsMaxPassMs: this.options.actionCloseFriends?.maxPassMs,
        closeFriendsMaxWhitelist: this.options.actionCloseFriends?.maxWhitelist,
        closeFriendsMaxRemovals: this.options.actionCloseFriends?.maxRemovals,
        closeFriendsDelayMinMs: this.options.actionCloseFriends?.delayMinMs,
        closeFriendsDelayMaxMs: this.options.actionCloseFriends?.delayMaxMs,
        closeFriendsSearchTimeoutMs: this.options.actionCloseFriends?.searchTimeout,
        closeFriendsSearchPollMs: this.options.actionCloseFriends?.searchPoll,
        closeFriendsTimeoutMs: this.options.actionCloseFriends?.timeout,
        closeFriendsPollMs: this.options.actionCloseFriends?.poll,
        closeFriendsStateTimeoutMs: this.options.actionCloseFriends?.stateTimeout,
        closeFriendsStatePollMs: this.options.actionCloseFriends?.statePoll,
        blockedTimeoutMs: this.options.actionBlocked?.timeout,
        blockedPollMs: this.options.actionBlocked?.poll,
        blockedStateTimeoutMs: this.options.actionBlocked?.stateTimeout,
        blockedStatePollMs: this.options.actionBlocked?.statePoll,
        blockedMenuTimeoutMs: this.options.actionBlocked?.menuTimeout,
        blockedMenuPollMs: this.options.actionBlocked?.menuPoll,
      });
    } catch (error) {
      return actionErrorStatus(safeMessage(error));
    }
  }

  async actionStatus(accountId: string): Promise<BrowserActionStatus> {
    const broker = this.broker;
    if (!broker || !broker.isAlive) {
      return {
        state: "idle",
        message: "No browser session is running for this account.",
        startedAt: null,
        runId: null,
        total: null,
        finished: null,
        results: [],
      };
    }
    try {
      return await broker.request<BrowserActionStatus>("actionStatus", { accountId });
    } catch (error) {
      return actionErrorStatus(safeMessage(error));
    }
  }

  async cancelActionRun(accountId: string): Promise<BrowserActionStatus> {
    const broker = this.broker;
    if (!broker || !broker.isAlive) {
      return actionErrorStatus("No browser session is running for this account.");
    }
    try {
      return await broker.request<BrowserActionStatus>("cancelActionRun", { accountId });
    } catch (error) {
      return actionErrorStatus(safeMessage(error));
    }
  }

  /**
   * Runs an experimental silent story-viewing run (ADR 0024; spec
   * `story-viewing`). The agent opens the target's story viewer with the
   * view-record mutation blocked, captures the bucket, and downloads every
   * item to `options.tempDir`. The block is reported as APPLIED by the agent,
   * never as externally verified. The application enforces the opt-in gate +
   * per-run consent before calling this.
   */
  async viewStories(accountId: string, options: StoryViewOptions): Promise<StoryViewRunResult> {
    const broker = this.broker;
    if (!broker || !broker.isAlive) {
      return storyViewErrorStatus(
        "No browser session is running for this account. Start the session first.",
      );
    }
    try {
      return await broker.request<StoryViewRunResult>("viewStories", {
        accountId,
        username: options.username,
        tempDir: options.tempDir,
        profileBaseUrl: this.options.actionUrls?.profileBaseUrl ?? options.profileBaseUrl,
        storyBaseUrl: options.storyBaseUrl,
        homeUrl: this.options.startUrl ?? options.homeUrl,
        bucketTimeoutMs: options.bucketTimeoutMs,
        dwellMs: options.dwellMs,
        viewerTimeoutMs: options.viewerTimeoutMs,
        viewerPollMs: options.viewerPollMs,
      });
    } catch (error) {
      return storyViewErrorStatus(safeMessage(error));
    }
  }

  /**
   * Reads the home feed's stories tray (spec `story-tray-scan`): which users
   * have active stories right now, plus the viewer's seen-state. Read-only
   * discovery — the agent installs NO request interception and triggers no
   * view-record. A challenge hard-stops the scan (the result reports it).
   */
  async scanStoryTray(
    accountId: string,
    options: StoryTrayScanOptions = {},
  ): Promise<StoryTrayScanResult> {
    const broker = this.broker;
    if (!broker || !broker.isAlive) {
      return storyTrayErrorStatus(
        "No browser session is running for this account. Start the session first.",
      );
    }
    try {
      return await broker.request<StoryTrayScanResult>("scanStoryTray", {
        accountId,
        // The explicit override wins (tests point it at a fixture page);
        // production omits it and the session's start URL is the home feed.
        homeUrl: options.homeUrl ?? this.options.startUrl,
        trayTimeoutMs: options.trayTimeoutMs,
        trayPollMs: options.trayPollMs,
      });
    } catch (error) {
      return storyTrayErrorStatus(safeMessage(error));
    }
  }

  /**
   * Reads the Direct inbox READ-ONLY (spec `dm-reading`; ADR 0025): enumerates
   * the inbox threads without opening a thread or blocking any request. The
   * thread list arrives via the mailbox GraphQL response, NOT the DOM.
   * Discovery is receipt-free — the agent installs NO request interception.
   */
  async scanDMInbox(
    accountId: string,
    options: DMInboxScanOptions = {},
  ): Promise<DMInboxScanResult> {
    const broker = this.broker;
    if (!broker || !broker.isAlive) {
      return dmInboxErrorStatus(
        "No browser session is running for this account. Start the session first.",
      );
    }
    try {
      return await broker.request<DMInboxScanResult>("scanDMInbox", {
        accountId,
        // The explicit override wins (tests point it at a fixture page);
        // production omits it and the agent uses Instagram's inbox.
        inboxUrl: options.inboxUrl,
        inboxTimeoutMs: options.inboxTimeoutMs,
        // The logged-in account's username — the agent matches it against the
        // thread participants so the preview is the OTHER participant's last
        // message (never the user's own).
        username: options.username,
      });
    } catch (error) {
      return dmInboxErrorStatus(safeMessage(error));
    }
  }

  /**
   * Reads one Direct thread (spec `dm-reading`; ADR 0025). The agent opens the
   * thread with the read-receipt mutations blocked, captures the messages, and
   * reports the block as APPLIED by the agent, never as externally verified.
   * The application enforces the opt-in gate + per-run consent before calling
   * this.
   */
  async readDMs(accountId: string, options: DMReadOptions): Promise<DMReadResult> {
    const broker = this.broker;
    if (!broker || !broker.isAlive) {
      return dmReadErrorStatus(
        "No browser session is running for this account. Start the session first.",
      );
    }
    try {
      return await broker.request<DMReadResult>("readDMs", {
        accountId,
        threadId: options.threadId,
        // The per-run temp folder the xma preview thumbnails are downloaded
        // into (server-side — the signed URL never crosses the agent boundary).
        tempDir: options.tempDir,
        // The explicit override wins (tests point it at a fixture page);
        // production omits it and the agent uses Instagram's thread URL.
        threadUrl: options.threadUrl,
        // The safe-exit redirect target (tests point it at a fixture page);
        // production omits it and the agent uses Instagram's home feed.
        homeUrl: options.homeUrl,
        messagesTimeoutMs: options.messagesTimeoutMs,
        dwellMs: options.dwellMs,
      });
    } catch (error) {
      return dmReadErrorStatus(safeMessage(error));
    }
  }

  /**
   * Explicit browser-profile deletion (spec §10.2). Invoked when the
   * account is deleted: close the session first, then remove the profile
   * directory, which may hold the Instagram session cookie.
   */
  async deleteProfile(accountId: string): Promise<void> {
    await this.close(accountId).catch(() => {});
    rmSync(this.profileDir(accountId), { recursive: true, force: true });
  }

  /**
   * The profile directory for an account, resolvable by callers (the UI may
   * show where the sensitive profile lives). Traversal-safe by construction.
   */
  profileDir(accountId: string): string {
    return join(this.options.profilesDir, sanitizeProfileSegment(accountId));
  }

  /**
   * One-shot runtime probe: asks the agent whether the Chromium executable
   * for this Playwright version is present, and reports the runtime that runs
   * it. Used by `start` and `doctor` to decide between the real adapter and
   * the unavailable stub.
   */
  async probe(): Promise<AgentProbe> {
    return (await this.ensureBroker()).request<AgentProbe>("probe", {});
  }

  /** Graceful shutdown: closes all browser windows and stops the agent. */
  async dispose(): Promise<void> {
    const broker = this.broker;
    this.broker = null;
    if (broker) await broker.close().catch(() => {});
  }

  private ensureProfileDir(accountId: string): string {
    const dir = this.profileDir(accountId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  private async ensureBroker(): Promise<PlaywrightBroker> {
    if (!this.broker || !this.broker.isAlive) {
      // An explicit agentPath is a test-only dev-mode override; otherwise the
      // runtime (path + compiled/dev mode) is resolved from the embedded
      // payload or beside this module.
      const agentPath = this.options.agentPath;
      const runtime = agentPath !== undefined
        ? { agentPath, compiled: false }
        : await resolveAgentRuntime();
      this.broker = new PlaywrightBroker(runtime.agentPath, {
        compiled: runtime.compiled,
        executable: this.options.executable,
      });
    }
    return this.broker;
  }
}

/**
 * Composition helper (spec §10.2): builds the real Playwright adapter when
 * the runtime is present, otherwise the unavailable stub carrying an
 * actionable reason. The probe broker is stopped again — the agent only
 * runs while sessions exist, never idle in the background.
 */
export async function createBrowserSession(
  profilesDir: string,
  options: Omit<PlaywrightBrowserSessionOptions, "profilesDir"> = {},
): Promise<PlaywrightBrowserSession | UnavailableBrowserSession> {
  const session = new PlaywrightBrowserSession({ profilesDir, ...options });
  let probeError: string | null = null;
  const probe = await session.probe().catch((error: unknown) => {
    // Usually a failed spawn (browser runtime missing/broken); keep the reason for
    // the fallback message, redacted like any other adapter error.
    probeError = safeMessage(error);
    return null;
  });
  if (probe === null) {
    await session.dispose();
    return new UnavailableBrowserSession(
      "Browser automation is unavailable — the browser agent could not start. " +
        "Restart the app; if this persists, check that the browser runtime is installed." +
        (probeError ? ` Last attempt: ${probeError}` : ""),
      "agent-unavailable",
    );
  }
  if (!probe.chromium.installed) {
    await session.dispose();
    return new UnavailableBrowserSession(
      "Chromium is not installed for this Playwright version. Run `browser install` " +
        "(or `bun browser install` in a source checkout) and restart.",
      "chromium-missing",
    );
  }
  await session.dispose(); // Do not idle the agent; it re-spawns on first session start.
  return session;
}

/**
 * Maps an accountId to a safe single directory name (no path separators
 * survive). A degenerate id is a
 * programming error and throws rather than escaping the profiles root.
 */
function sanitizeProfileSegment(accountId: string): string {
  const base = accountId.split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .slice(0, 64);
  if (cleaned.length < 1 || cleaned === "." || cleaned === "..") {
    throw new Error(`Invalid account id for a browser profile: "${accountId.slice(0, 40)}"`);
  }
  return cleaned;
}

/**
 * The agent builds its messages non-sensitive, but anything that resembles
 * a credential is redacted before it reaches the API response or the logs
 * (spec §10.2: no sensitive authentication data in logs).
 */
function safeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const redacted = message
    .replace(/(password|token|cookie|sessionid)[^,.;]{0,80}/gi, "$1 [redacted]")
    .slice(0, 300);
  return redacted === "" ? "Browser session could not be started." : redacted;
}

function collectErrorStatus(message: string): BrowserCollectStatus {
  return {
    state: "error",
    message,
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

function scanErrorStatus(message: string): BrowserScanStatus {
  return {
    state: "error",
    message,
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

function actionErrorStatus(message: string): BrowserActionStatus {
  return {
    state: "error",
    message,
    startedAt: null,
    runId: null,
    total: null,
    finished: null,
    results: [],
  };
}

function storyViewErrorStatus(message: string): StoryViewRunResult {
  return {
    username: "",
    opened: false,
    blockApplied: false,
    abortedCount: 0,
    restricted: false,
    items: [],
    message,
  };
}

function storyTrayErrorStatus(message: string): StoryTrayScanResult {
  return {
    hits: [],
    source: "none",
    restricted: false,
    message,
  };
}

function dmInboxErrorStatus(message: string): DMInboxScanResult {
  return {
    threads: [],
    source: "none",
    restricted: false,
    message,
  };
}

function dmReadErrorStatus(message: string): DMReadResult {
  return {
    threadId: "",
    opened: false,
    blockApplied: false,
    abortedCount: 0,
    restricted: false,
    messages: [],
    message,
  };
}
