import { nowIso } from "@instaanalyzer/shared";
import type { StoryTrayHit } from "@instaanalyzer/domain";

import { ApplicationError } from "../errors";
import type { AccountRepository, BrowserSessionPort, SnapshotRepository } from "../ports";

/**
 * Story-tray scan (spec `story-tray-scan`): read-only discovery of which
 * users have active stories right now, cross-referenced against the latest
 * followings snapshot.
 *
 * The scan is receipt-free by nature — the agent reads the home feed's
 * stories tray and installs NO request interception (design D3). The result
 * is an EPHEMERAL snapshot (design D2): held in memory per account for the
 * session, never written to a table — stories expire in ~24 h, so a
 * persisted list goes stale; the user re-scans to refresh, and the snapshot
 * carries its scan time so staleness is visible.
 *
 * The following cross-reference lives HERE (design D5): the agent stays a
 * pure reader; keeping only the hits that are people the user follows is
 * application logic. Without a followings snapshot the scan cannot filter —
 * it prompts the user to collect their followings first (spec scenario).
 */

/** The cross-referenced, ephemeral result of one scan. */
export interface StoryTraySnapshot {
  readonly accountId: string;
  /** When the scan ran (ISO) — the view shows it so a stale snapshot is honest. */
  readonly scannedAt: string;
  /** Tray hits kept by the following cross-reference (people the user follows). */
  readonly hits: StoryTrayHit[];
  /** Which capture source produced the hits (SSR primary, DOM mirror fallback). */
  readonly source: "ssr" | "dom" | "none";
  /** Tray hits BEFORE the cross-reference (honest reporting of what was filtered). */
  readonly totalTrayHits: number;
  /** The agent's honest message (never a signed URL). */
  readonly message: string | null;
}

export interface StoryTrayScanOutcome {
  readonly accountId: string;
  /** True when a challenge hard-stopped the scan (the held snapshot is untouched). */
  readonly restricted: boolean;
  /** The fresh snapshot; null when the scan was hard-stopped. */
  readonly snapshot: StoryTraySnapshot | null;
  /** Honest aggregate message for the UI. */
  readonly message: string;
}

export class StoryTrayScanUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
    private readonly browser: BrowserSessionPort,
  ) {}

  /**
   * The ephemeral per-account hold (design D2): no DB write. The API's deps
   * are singletons, so the snapshot lives for the app session and is
   * replaced by each clean re-scan.
   */
  private readonly held = new Map<string, StoryTraySnapshot>();

  /**
   * Runs a scan: validates the account, requires a followings snapshot
   * (checked BEFORE opening the browser — there is nothing to filter
   * without it), reads the tray, cross-references the hits, and holds the
   * result. A challenge hard-stops the scan (spec story-tray-scan): the
   * held snapshot stays as-is until a clean scan replaces it; the app never
   * auto-retries.
   */
  async scan(accountId: string): Promise<StoryTrayScanOutcome> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);

    const latest = await this.snapshots.latestByAccount(account.id);
    if (!latest) throw ApplicationError.storyTrayNoFollowingsSnapshot(account.id);

    const run = await this.browser.scanStoryTray(account.id);
    if (run.restricted) {
      return {
        accountId: account.id,
        restricted: true,
        snapshot: null,
        message:
          run.message ??
          "A challenge stopped the scan — resolve it in the browser window, then scan again.",
      };
    }

    const { usernames, userIds } = await this.followingIndex(latest.id);
    const hits = run.hits.filter(
      (hit) =>
        usernames.has(hit.username.toLowerCase()) ||
        (hit.userId !== "" && userIds.has(hit.userId)),
    );
    const snapshot: StoryTraySnapshot = {
      accountId: account.id,
      scannedAt: nowIso(),
      hits,
      source: run.source,
      totalTrayHits: run.hits.length,
      message: run.message,
    };
    this.held.set(account.id, snapshot);
    return {
      accountId: account.id,
      restricted: false,
      snapshot,
      message: buildScanMessage(snapshot),
    };
  }

  /** The current held snapshot (GET re-fetch); null when never scanned. */
  async current(accountId: string): Promise<StoryTraySnapshot | null> {
    return this.held.get(accountId) ?? null;
  }

  /**
   * The latest snapshot's following membership, indexed for the join.
   * Browser collects key people by `un:<username>` (no platform key);
   * legacy export snapshots carry the stable `ig:<pk>` id — the username
   * join covers the former, the pk join covers renames in the latter.
   */
  private async followingIndex(
    snapshotId: string,
  ): Promise<{ usernames: Set<string>; userIds: Set<string> }> {
    const entries = await this.snapshots.listEntries(snapshotId, "following");
    const usernames = new Set<string>();
    const userIds = new Set<string>();
    for (const entry of entries) {
      usernames.add(entry.username.toLowerCase());
      if (entry.profileId.startsWith("ig:")) userIds.add(entry.profileId.slice(3));
    }
    return { usernames, userIds };
  }
}

/** The honest aggregate message: what the tray held, what the filter kept. */
function buildScanMessage(snapshot: StoryTraySnapshot): string {
  if (snapshot.source === "none") {
    return snapshot.message ?? "No stories tray was found on the home feed.";
  }
  const kept = snapshot.hits.length;
  const total = snapshot.totalTrayHits;
  return (
    `Scan found ${total} tray user${total === 1 ? "" : "s"} with active stories; ` +
    `${kept} kept (people you follow).`
  );
}