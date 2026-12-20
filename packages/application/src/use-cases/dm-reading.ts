import { generateId, isValidId } from "@instaanalyzer/shared";
import { createDmMessage } from "@instaanalyzer/domain";
import type { DmMessage } from "@instaanalyzer/domain";

import { ApplicationError } from "../errors";
import type {
  AccountRepository,
  BrowserSessionPort,
  DMInboxScanResult,
  DmMessageRepository,
  SettingsRepository,
  StoryTempStore,
} from "../ports";

/**
 * Experimental silent DM reading (ADR 0025; spec `dm-reading`).
 *
 * The feature is OFF by default and gated twice (design D7): a global opt-in
 * setting, then an explicit per-run consent that restates the experimental
 * nature and the account risk (ADR 0013 disclosure style). Preparation and
 * confirmation never open the browser or block any request — only `execute`
 * drives the agent.
 *
 * Orchestration: the user discovers threads with a read-only inbox scan, picks
 * the ones to read, and the agent opens each with the read-receipt mutations
 * blocked, capturing the recent messages (text + `xma` preview thumbnails,
 * recent-only — v1 scope). Each captured message is recorded as a `dm_messages`
 * row (design D6). The read-receipt block is reported as APPLIED BY THE AGENT,
 * never as externally verified (the sender-side seen state is not read). A
 * challenge hard-stops the run: the loop never continues to the next thread and
 * never auto-retries.
 *
 * Message text is SENSITIVE (design D10): it is stored in SQLite + shown in the
 * read-only dashboard viewer ONLY — it is never logged here. Media (reel/GIF
 * link previews) is downloaded SERVER-SIDE to the per-run temp folder, so the
 * row carries a LOCAL temp path only (the signed URL never reaches this layer).
 * Captures are SESSION-ONLY (design D8, amended 2026-12-19): the rows AND the
 * temp files are purged at startup (like story media), so a re-read never
 * duplicates a previous session's captures.
 */

/** The global opt-in setting key (off unless explicitly set to "true"). */
export const DM_READING_OPT_IN_KEY = "dm_reading_opt_in";

/**
 * The per-run consent wording (ADR 0013 disclosure style): experimental,
 * at the user's own risk, the block is best-effort (not a guarantee, Instagram
 * is not asked), the account may still be restricted or suspended, the run
 * stops at the first challenge, and no safe volume is claimed.
 */
export const DM_READING_CONSENT_MESSAGE =
  "Experimental feature, at your own risk. Each run opens the selected Direct threads in your " +
  "visible browser window and blocks Instagram's read-receipt ('Seen') request — the block is the " +
  "app's best effort, not a guarantee, and Instagram is not asked to confirm it. Instagram may " +
  "still restrict or suspend the account. The run stops at the first challenge and never retries; " +
  "no safe volume is claimed.";

export interface DmReadingCommand {
  readonly accountId: string;
  /**
   * The thread ids to read — picked from the inbox scan (spec dm-reading:
   * thread selection). Only selected threads are opened during a run. The use
   * case validates and de-duplicates them.
   */
  readonly threadIds: readonly string[];
}

export interface ExecuteDmReadingCommand extends DmReadingCommand {
  /** The explicit per-run consent (spec dm-reading). Must be `true`. */
  readonly consent: boolean;
  /** Reuse a prepared run's id. Generated when absent. */
  readonly runId?: string;
}

export interface PreparedDmReadingRun {
  readonly runId: string;
  readonly accountId: string;
  /** The validated, de-duplicated thread ids. */
  readonly threadIds: string[];
  /** The consent text the UI must show before executing. */
  readonly consentMessage: string;
}

export interface DmReadingThreadResult {
  readonly threadId: string;
  readonly opened: boolean;
  readonly blockApplied: boolean;
  readonly abortedCount: number;
  readonly restricted: boolean;
  /** The recorded `dm_messages` rows for this thread's captured messages. */
  readonly messages: DmMessage[];
  readonly message: string | null;
}

export interface DmReadingResult {
  readonly runId: string;
  readonly accountId: string;
  readonly results: DmReadingThreadResult[];
  /** True when a challenge hard-stopped the run before all threads ran. */
  readonly stoppedEarly: boolean;
  /** Honest aggregate message (never claims external verification). */
  readonly message: string;
}

export class DmReadingUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly settings: SettingsRepository,
    private readonly dmMessages: DmMessageRepository,
    private readonly tempStore: StoryTempStore,
    private readonly browser: BrowserSessionPort,
  ) {}

  /** The global opt-in gate (design D7): off unless explicitly enabled. */
  async isOptedIn(): Promise<boolean> {
    return (await this.settings.get(DM_READING_OPT_IN_KEY)) === "true";
  }

  /** Enables / disables the global opt-in setting. */
  async setOptIn(enabled: boolean): Promise<void> {
    await this.settings.set(DM_READING_OPT_IN_KEY, enabled ? "true" : "false");
  }

  /**
   * Read-only inbox discovery (spec dm-reading): enumerates the threads the
   * user can pick from. Gated by the opt-in (the feature is off by default).
   * Opens no thread, marks nothing read, and blocks no request. The account's
   * username is passed so the agent can identify the user's own participant id
   * — each thread's preview is then the OTHER participant's last message.
   */
  async scanInbox(accountId: string): Promise<DMInboxScanResult> {
    await this.assertOptedIn();
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);
    return this.browser.scanDMInbox(account.id, { username: account.instagramUsername });
  }

  /**
   * Prepares a run: enforces the opt-in gate, validates the thread ids, and
   * returns the run descriptor + consent text. Opens no browser and blocks no
   * request (spec dm-reading).
   */
  async prepare(cmd: DmReadingCommand): Promise<PreparedDmReadingRun> {
    await this.assertOptedIn();
    const account = await this.accounts.getById(cmd.accountId);
    if (!account) throw ApplicationError.accountNotFound(cmd.accountId);
    const threadIds = this.validateThreadIds(cmd.threadIds);
    const runId = generateId();
    return {
      runId,
      accountId: account.id,
      threadIds,
      consentMessage: DM_READING_CONSENT_MESSAGE,
    };
  }

  /**
   * Executes a run: requires the explicit per-run consent, re-checks the
   * opt-in gate, then drives the agent per thread and records each captured
   * message. A challenge hard-stops the loop (never retries, never continues).
   */
  async execute(cmd: ExecuteDmReadingCommand): Promise<DmReadingResult> {
    if (!cmd.consent) throw ApplicationError.dmReadingConsentRequired();
    await this.assertOptedIn();
    const account = await this.accounts.getById(cmd.accountId);
    if (!account) throw ApplicationError.accountNotFound(cmd.accountId);
    const threadIds = this.validateThreadIds(cmd.threadIds);

    const runId = cmd.runId ?? generateId();
    if (!isValidId(runId)) {
      throw ApplicationError.database(`Invalid DM-reading run id: ${runId.slice(0, 64)}`, {
        runId: runId.slice(0, 64),
      });
    }
    // The per-run temp folder the agent downloads any xma preview thumbnails
    // into (session-only; purged at startup like story media). Created once per
    // run — every thread's media lands in the same folder.
    const tempDir = await this.tempStore.ensureRunDir(runId);

    const results: DmReadingThreadResult[] = [];
    let stoppedEarly = false;
    for (const threadId of threadIds) {
      const run = await this.browser.readDMs(account.id, { threadId, tempDir });
      const messages: DmMessage[] = [];
      for (const captured of run.messages) {
        // Map the agent's captured message to the domain entity (adding the
        // row id + account + capture time). The agent guarantees a non-empty
        // threadId + messageId (it skips messages without identity), so
        // createDmMessage never throws here. The media fields are the agent's
        // LOCAL temp paths (the signed URL never reaches this layer).
        // `upsert` (not `create`): re-reading a thread UPDATES the existing
        // rows by message identity instead of duplicating them (design D8,
        // amended 2026-12-19).
        const message = createDmMessage(generateId(), {
          accountId: account.id,
          threadId: captured.threadId,
          messageId: captured.messageId,
          sender: captured.sender,
          text: captured.text,
          timestampMs: captured.timestampMs,
          reactions: captured.reactions ?? [],
          mediaType: captured.mediaType ?? null,
          mediaTempPath: captured.mediaTempPath ?? null,
          mediaTitle: captured.mediaTitle ?? null,
          mediaTargetUrl: captured.mediaTargetUrl ?? null,
          // Voice-message metadata (waveform + duration) — message metadata
          // like reactions; the port makes them optional, so undefined
          // normalizes to null (a text-only message).
          audioWaveform: captured.audioWaveform ?? null,
          audioDurationMs: captured.audioDurationMs ?? null,
        });
        messages.push(await this.dmMessages.upsert(message));
      }
      results.push({
        threadId,
        opened: run.opened,
        blockApplied: run.blockApplied,
        abortedCount: run.abortedCount,
        restricted: run.restricted,
        messages,
        message: run.message,
      });
      if (run.restricted) {
        // Challenge hard-stop (spec dm-reading): never retry, never continue
        // to the next thread — the user resolves it in the window and resumes.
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
   * Deletes captured DM messages for an account — ALL of them, or just one
   * thread's (`threadId` selects the thread). Returns the number of deleted
   * rows. The deleted messages' downloaded thumbnails are removed (best effort)
   * so they do not linger until the next startup cleanup. This is a local-data
   * management action — it does not open the browser and is NOT gated by the
   * viewing opt-in (spec dm-reading).
   */
  async deleteCaptured(accountId: string, threadId?: string): Promise<number> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);
    const deleted =
      threadId === undefined
        ? await this.dmMessages.deleteByAccount(accountId)
        : await this.dmMessages.deleteByThread(accountId, threadId);
    if (deleted.length > 0) {
      const tempPaths = deleted
        .map((message) => message.mediaTempPath)
        .filter((path): path is string => path !== null);
      if (tempPaths.length > 0) await this.tempStore.deleteFiles(tempPaths);
    }
    return deleted.length;
  }

  private async assertOptedIn(): Promise<void> {
    if (!(await this.isOptedIn())) throw ApplicationError.dmReadingNotEnabled();
  }

  /** Validates + de-duplicates the thread ids (order preserved). */
  private validateThreadIds(threadIds: readonly string[]): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const raw of threadIds) {
      const threadId = raw.trim();
      if (!threadId || seen.has(threadId)) continue;
      seen.add(threadId);
      result.push(threadId);
    }
    if (result.length === 0) {
      throw new ApplicationError(
        "PRIVACY_SELECTION_INCOMPLETE",
        "No DM-reading threads selected",
        {},
      );
    }
    return result;
  }
}

/**
 * The honest aggregate message: how many threads opened, how many had the
 * read-receipt blocked BY THE AGENT (best effort — never externally verified),
 * how many messages were captured, and whether a challenge stopped the run.
 * Counts only — never message text (design D10).
 */
function buildRunMessage(
  results: readonly DmReadingThreadResult[],
  stoppedEarly: boolean,
): string {
  const opened = results.filter((r) => r.opened).length;
  const blocked = results.filter((r) => r.blockApplied).length;
  const captured = results.reduce((sum, r) => sum + r.messages.length, 0);
  const parts = [
    `${opened}/${results.length} thread${results.length === 1 ? "" : "s"} opened`,
    `read-receipt blocked by the agent for ${blocked} (best effort — NOT externally verified)`,
    `${captured} message${captured === 1 ? "" : "s"} captured`,
  ];
  if (stoppedEarly) {
    parts.push("the run stopped at a challenge — resolve it in the browser window, then resume");
  }
  return `${parts.join("; ")}.`;
}
