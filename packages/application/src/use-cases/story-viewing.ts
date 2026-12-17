import { generateId, isValidId } from "@instaanalyzer/shared";
import { createStoryMedia, ProfileUsername } from "@instaanalyzer/domain";
import type { StoryMedia } from "@instaanalyzer/domain";

import { ApplicationError } from "../errors";
import type {
  AccountRepository,
  BrowserSessionPort,
  SettingsRepository,
  StoryMediaRepository,
  StoryTempStore,
  StoryViewItemResult,
} from "../ports";

/**
 * Experimental silent story viewing (ADR 0024; spec `story-viewing`).
 *
 * The feature is OFF by default and gated twice (design D7): a global opt-in
 * setting, then an explicit per-run consent that restates the experimental
 * nature and the account risk (ADR 0013 disclosure style). Preparation and
 * confirmation never open the browser or block any request — only `execute`
 * drives the agent.
 *
 * Orchestration: for each target, the agent opens the story viewer with the
 * view-record mutation blocked, captures the story-items bucket, and
 * auto-downloads every item to the per-run temp folder (before the signed
 * URLs expire). Each downloaded item is recorded as a `story_media` row
 * (metadata in SQLite, media on disk — design D6). The view-record block is
 * reported as APPLIED BY THE AGENT, never as externally verified (the
 * author-side view list is not read). A challenge hard-stops the run: the
 * loop never continues to the next target and never auto-retries.
 */

/** The global opt-in setting key (off unless explicitly set to "true"). */
export const STORY_VIEWING_OPT_IN_KEY = "story_viewing_opt_in";

/**
 * The per-run consent wording (ADR 0013 disclosure style): experimental,
 * at the user's own risk, the block is best-effort (not a guarantee, Instagram
 * is not asked), the account may still be restricted or suspended, the run
 * stops at the first challenge, and no safe volume is claimed.
 */
export const STORY_VIEWING_CONSENT_MESSAGE =
  "Experimental feature, at your own risk. Each run opens the target's story viewer in your " +
  "visible browser window and blocks Instagram's view-record request — the block is the app's " +
  "best effort, not a guarantee, and Instagram is not asked to confirm it. Instagram may still " +
  "restrict or suspend the account. The run stops at the first challenge and never retries; " +
  "no safe volume is claimed.";

export interface StoryViewingCommand {
  readonly accountId: string;
  /**
   * Target usernames — picked from the followers / followings lists or typed
   * as free-text public accounts (spec story-viewing: target selection). The
   * use case validates, normalizes, and de-duplicates them; it does not
   * require them to be in the latest snapshot (free-text targets are the
   * point).
   */
  readonly usernames: readonly string[];
}

export interface ExecuteStoryViewingCommand extends StoryViewingCommand {
  /** The explicit per-run consent (spec story-viewing). Must be `true`. */
  readonly consent: boolean;
  /** Reuse a prepared run's id (and its temp folder). Generated when absent. */
  readonly runId?: string;
}

export interface PreparedStoryViewingRun {
  readonly runId: string;
  readonly accountId: string;
  /** The validated, normalized, de-duplicated targets. */
  readonly targets: string[];
  /** Where the media will land (created at execute time, 0700). */
  readonly tempDir: string;
  /** The consent text the UI must show before executing. */
  readonly consentMessage: string;
}

export interface StoryViewTargetResult {
  readonly username: string;
  readonly opened: boolean;
  readonly blockApplied: boolean;
  readonly abortedCount: number;
  readonly restricted: boolean;
  /** The recorded `story_media` rows for this target's downloaded items. */
  readonly items: StoryMedia[];
  readonly message: string | null;
}

export interface StoryViewingResult {
  readonly runId: string;
  readonly accountId: string;
  readonly results: StoryViewTargetResult[];
  /** True when a challenge hard-stopped the run before all targets ran. */
  readonly stoppedEarly: boolean;
  /** Honest aggregate message (never claims external verification). */
  readonly message: string;
}

export class StoryViewingUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly settings: SettingsRepository,
    private readonly storyMedia: StoryMediaRepository,
    private readonly tempStore: StoryTempStore,
    private readonly browser: BrowserSessionPort,
  ) {}

  /** The global opt-in gate (design D7): off unless explicitly enabled. */
  async isOptedIn(): Promise<boolean> {
    return (await this.settings.get(STORY_VIEWING_OPT_IN_KEY)) === "true";
  }

  /** Enables / disables the global opt-in setting. */
  async setOptIn(enabled: boolean): Promise<void> {
    await this.settings.set(STORY_VIEWING_OPT_IN_KEY, enabled ? "true" : "false");
  }

  /**
   * Prepares a run: enforces the opt-in gate, validates the targets, and
   * returns the run descriptor + consent text. Opens no browser and blocks no
   * request (spec story-viewing).
   */
  async prepare(cmd: StoryViewingCommand): Promise<PreparedStoryViewingRun> {
    await this.assertOptedIn();
    const account = await this.accounts.getById(cmd.accountId);
    if (!account) throw ApplicationError.accountNotFound(cmd.accountId);
    const targets = this.validateTargets(cmd.usernames);
    const runId = generateId();
    return {
      runId,
      accountId: account.id,
      targets,
      tempDir: this.tempStore.runDir(runId),
      consentMessage: STORY_VIEWING_CONSENT_MESSAGE,
    };
  }

  /**
   * Executes a run: requires the explicit per-run consent, re-checks the
   * opt-in gate, then drives the agent per target and records each downloaded
   * item. A challenge hard-stops the loop (never retries, never continues).
   */
  async execute(cmd: ExecuteStoryViewingCommand): Promise<StoryViewingResult> {
    if (!cmd.consent) throw ApplicationError.storyViewingConsentRequired();
    await this.assertOptedIn();
    const account = await this.accounts.getById(cmd.accountId);
    if (!account) throw ApplicationError.accountNotFound(cmd.accountId);
    const targets = this.validateTargets(cmd.usernames);

    const runId = cmd.runId ?? generateId();
    if (!isValidId(runId)) {
      throw ApplicationError.database(`Invalid story-viewing run id: ${runId.slice(0, 64)}`, {
        runId: runId.slice(0, 64),
      });
    }
    const tempDir = await this.tempStore.ensureRunDir(runId);

    const results: StoryViewTargetResult[] = [];
    let stoppedEarly = false;
    for (const username of targets) {
      const run = await this.browser.viewStories(account.id, { username, tempDir });
      const items: StoryMedia[] = [];
      for (const item of run.items) {
        const recorded = await this.recordItem(account.id, runId, username, item);
        if (recorded) items.push(recorded);
      }
      results.push({
        username,
        opened: run.opened,
        blockApplied: run.blockApplied,
        abortedCount: run.abortedCount,
        restricted: run.restricted,
        items,
        message: run.message,
      });
      if (run.restricted) {
        // Challenge hard-stop (spec story-viewing): never retry, never continue
        // to the next target — the user resolves it in the window and resumes.
        stoppedEarly = true;
        break;
      }
    }

    return {
      runId,
      accountId: account.id,
      results,
      stoppedEarly,
      message: buildRunMessage(results, stoppedEarly),
    };
  }

  /**
   * Deletes captured stories for an account — ALL of them, or just one author's
   * (`author` selects the group; `null` = the unknown-author group). Returns the
   * number of deleted items. The deleted items' temp files are removed (best
   * effort); SAVED copies are the user's own files (outside the temp root) and
   * are never touched. This is a local-data management action — it does not open
   * the browser and is not gated by the viewing opt-in.
   */
  async deleteCaptured(accountId: string, author?: string | null): Promise<number> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);
    const deleted =
      author === undefined
        ? await this.storyMedia.deleteByAccount(accountId)
        : await this.storyMedia.deleteByAuthor(accountId, author);
    if (deleted.length > 0) {
      await this.tempStore.deleteFiles(deleted.map((media) => media.tempPath));
    }
    return deleted.length;
  }

  private async assertOptedIn(): Promise<void> {
    if (!(await this.isOptedIn())) throw ApplicationError.storyViewingNotEnabled();
  }

  /**
   * Validates, normalizes, and de-duplicates the targets (case-insensitive —
   * Instagram usernames are case-insensitive). Free-text public accounts are
   * accepted; snapshot membership is NOT required (spec story-viewing).
   */
  private validateTargets(usernames: readonly string[]): string[] {
    if (usernames.length === 0) {
      throw new ApplicationError(
        "PRIVACY_SELECTION_INCOMPLETE",
        "No story-viewing targets selected",
        {},
      );
    }
    const seen = new Set<string>();
    const targets: string[] = [];
    for (const raw of usernames) {
      const parsed = ProfileUsername.parse(raw);
      if (!parsed.ok) {
        throw ApplicationError.invalidUsername(raw, parsed.error.message);
      }
      const username = parsed.value.value;
      const key = username.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      targets.push(username);
    }
    return targets;
  }

  /** Records one successfully downloaded item; returns null for failures. */
  private async recordItem(
    accountId: string,
    runId: string,
    targetUsername: string,
    item: StoryViewItemResult,
  ): Promise<StoryMedia | null> {
    if (!item.ok || !item.tempPath) return null;
    const media = createStoryMedia(generateId(), {
      accountId,
      runId,
      itemId: item.pk,
      // The bucket's author wins; the target username is the fallback (the
      // run viewed that account's story, so it is the author unless the
      // bucket said otherwise).
      author: item.author ?? targetUsername,
      mediaType: item.mediaType,
      takenAt: item.takenAt,
      tempPath: item.tempPath,
    });
    return this.storyMedia.create(media);
  }
}

/**
 * The honest aggregate message: how many targets opened, how many had the
 * view-record blocked BY THE AGENT (best effort — never externally verified),
 * how many items landed in temp, and whether a challenge stopped the run.
 */
function buildRunMessage(
  results: readonly StoryViewTargetResult[],
  stoppedEarly: boolean,
): string {
  const opened = results.filter((r) => r.opened).length;
  const blocked = results.filter((r) => r.blockApplied).length;
  const downloaded = results.reduce((sum, r) => sum + r.items.length, 0);
  const parts = [
    `${opened}/${results.length} target${results.length === 1 ? "" : "s"} opened`,
    `view-record blocked by the agent for ${blocked} (best effort — NOT externally verified)`,
    `${downloaded} item${downloaded === 1 ? "" : "s"} downloaded to temp`,
  ];
  if (stoppedEarly) {
    parts.push("the run stopped at a challenge — resolve it in the browser window, then resume");
  }
  return `${parts.join("; ")}.`;
}
