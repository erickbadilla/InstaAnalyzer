import type { ImportRecord, RelationshipSnapshot } from "@instaanalyzer/domain";

import type {
  AccountRepository,
  BrowserCollectOptions,
  BrowserCollectResult,
  BrowserCollectStatus,
  BrowserSessionPort,
  CollectedPerson,
  ParsedExport,
  ParsedPersonRecord,
} from "../ports";

import { ApplicationError } from "../errors";
import { ImportInstagramExportUseCase, type ImportExportCommand } from "./imports";

const DEFAULT_POLL_INTERVAL_MS = 2_500;
/** A 10k-follow list is the worst realistic case; 15 minutes covers it with margin. */
const DEFAULT_TIMEOUT_MS = 15 * 60_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface CollectFromBrowserCommand {
  readonly accountId: string;
  /** Force a new collection even if one already completed. */
  readonly force?: boolean;
}

export interface CollectFromBrowserResult {
  /**
   * False when the requested collection had already completed and no new
   * snapshot was created (the existing data stands).
   */
  readonly fresh: boolean;
  readonly status: BrowserCollectStatus;
  readonly snapshot: RelationshipSnapshot | null;
  readonly import: ImportRecord | null;
}

/**
 * The app's data path (spec §16.1): reads the account's followers and
 * following lists from the user's own logged-in, visible browser session,
 * then ingests the result as a new immutable snapshot.
 *
 * This is the only way new snapshots are created: a full refresh in minutes
 * from the user's own session, replacing the old multi-hour official-export
 * loop that the export-import feature used to serve.
 *
 * Safety model (spec §16.3): the collection runs in the user's visible
 * window, is started by an explicit user action, and follows the same steps
 * a person would: it opens the account's own profile, reads the
 * follower/following counts from the profile header, and clicks a count to
 * open its list as a modal, which it then scrolls at a human rhythm. It
 * stops immediately (never auto-retrying) if Instagram shows a challenge or
 * restriction. The clicks are the user's own profile's own counts — a
 * read-only step — and the collection never mutates anything on the
 * platform and never touches credentials.
 *
 * The collection itself runs in the browser adapter (a tracked background
 * job there), so this use case is a thin supervisor: start, poll, and —
 * exactly once per completed job — ingest. If the client disconnects
 * mid-run, the job keeps going in the agent and the next status call
 * finalizes it, so a page refresh never loses the data.
 */
export class CollectFromBrowserUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly importExport: ImportInstagramExportUseCase,
    private readonly browser: BrowserSessionPort,
  ) {}

  /**
   * Starts the collection (or picks up an in-flight one), polls until it
   * finishes, and imports the result. Throws a typed `ApplicationError`
   * with an actionable message on every non-done terminal state.
   */
  async execute(
    command: CollectFromBrowserCommand,
    options: { pollIntervalMs?: number; timeoutMs?: number } = {},
  ): Promise<CollectFromBrowserResult> {
    const account = await this.accounts.getById(command.accountId);
    if (!account) throw ApplicationError.accountNotFound(command.accountId);

    const pollMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

    const collectOptions: BrowserCollectOptions = {
      force: command.force ?? false,
      username: account.instagramUsername ?? undefined,
    };
    let status = await this.browser.collectRelationships(account.id, collectOptions);

    while (status.state === "running" && Date.now() < deadline) {
      await sleep(pollMs);
      status = await this.browser.collectStatus(account.id);
    }

    if (status.state === "running") {
      status = await this.browser.collectStatus(account.id);
    }

    switch (status.state) {
      case "error":
        throw ApplicationError.browserCollectFailed(
          status.message ?? "The browser collection failed. Try again.",
        );
      case "not_logged_in":
        throw ApplicationError.browserNotLoggedIn(
          status.message ??
            "The browser is not logged in. Log in in the open browser window, then try again.",
        );
      case "restricted":
        throw ApplicationError.browserRestricted(
          status.message ??
            "Instagram is showing a security challenge. Resolve it in the browser window, then try again.",
        );
      case "idle":
        throw ApplicationError.browserCollectFailed(
          "No browser collection is running. Start the browser session first.",
        );
      case "done":
        break;
    }

    // An already-completed job (no force): the data is recent; do not
    // create a duplicate snapshot.
    if (!status.fresh) {
      return { fresh: false, status, snapshot: null, import: null };
    }

    const result = await this.browser.collectResult(account.id);
    if (result === null) {
      throw ApplicationError.browserCollectFailed(
        "The browser collection finished but returned no data.",
      );
    }

    const { snapshot, import: importRecord } = await this.importExport.execute(
      toImportCommand(account.id, result),
    );
    return { fresh: true, status, snapshot, import: importRecord };
  }

  /** Lightweight status for polling (the browser screen shows live counts). */
  async status(accountId: string): Promise<BrowserCollectStatus> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);
    return this.browser.collectStatus(accountId);
  }
}

function toImportCommand(accountId: string, result: BrowserCollectResult): ImportExportCommand {
  const toRecord = (person: CollectedPerson): ParsedPersonRecord => ({
    pk: null, // Browser rows expose no platform key; identity is the username.
    username: person.username,
    fullName: person.displayName,
    // The local avatar serve URL (design D3): the collect run cached the
    // picture under `<username>.webp` and reports the LOCAL cache key — the
    // signed CDN URL never reaches here. The API serves the file loopback-only.
    profilePicUrl: person.avatarKey !== null ? `/api/avatars/${person.avatarKey}` : null,
    isPrivate: null,
  });

  const parsedExport: ParsedExport = {
    followers: result.followers.people.map(toRecord),
    following: result.following.people.map(toRecord),
    // The blocked-accounts page is the third channel of a *full* collect
    // (ADR 0023); a targeted `lists` run carries an empty list here. It is
    // platform state — never folded into views/movement (the ingest use case
    // writes it under its own entry kind).
    blocked: result.blocked.people.map(toRecord),
    // Close Friends entries exist only in legacy export-era snapshots
    // (ADR 0015); the browser collection does not read them.
    closeFriends: [],
    self: result.self
      ? { pk: null, username: result.self, fullName: null, profilePicUrl: null, isPrivate: null }
      : null,
    exportedAt: result.capturedAt,
  };

  return {
    accountId,
    sourceFileName: "browser-session",
    snapshotSource: "browser",
    sourceLabel: "Browser session",
    export: parsedExport,
  };
}
