/**
 * Repository and infrastructure ports (hexagonal boundaries).
 *
 * The application layer depends only on these interfaces. Infrastructure
 * (bun:sqlite, Playwright, filesystem) provides the implementations. All
 * ports are async so that the database, browser, and any future remote
 * adapter satisfy the same contract.
 */

import type {
  Account,
  ChatConversation,
  ChatMessage,
  DmMessage,
  DmReaction,
  InstagramProfile,
  ImportRecord,
  LlmPermission,
  LlmProvider,
  Operation,
  OperationItem,
  OperationItemStatus,
  PrivacyList,
  RelationshipEntry,
  RelationshipEntryKind,
  RelationshipSnapshot,
  StoryMedia,
  StoryTrayHit,
  TrackedEntryKind,
  TrackedScanAttempt,
  TrackedScanFailureReason,
  TrackedSnapshot,
  TrackedSnapshotEntry,
  TrackedTarget,
} from "@instaanalyzer/domain";

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------

/**
 * Unit-of-work boundary. Use cases wrap multi-repository mutations in
 * `run()` so the infrastructure can execute them in a single transaction.
 */
export interface UnitOfWork {
  run<T>(work: () => Promise<T>): Promise<T>;
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

export interface AccountRepository {
  create(account: Account): Promise<Account>;
  getById(id: string): Promise<Account | null>;
  list(): Promise<Account[]>;
  update(account: Account): Promise<Account>;
  delete(id: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

export interface ProfileSearchQuery {
  /** Case-insensitive substring match on username or display name. */
  searchTerm?: string;
  sort?: "username" | "displayName" | "lastSeenAt" | "id";
  order?: "asc" | "desc";
  limit: number;
  offset: number;
}

export interface ProfileRepository {
  /** Merges observations into existing profiles; returns created/updated count. */
  upsertMany(profiles: readonly InstagramProfile[]): Promise<number>;
  getById(id: string): Promise<InstagramProfile | null>;
  getByIds(ids: readonly string[]): Promise<Map<string, InstagramProfile>>;
  search(query: ProfileSearchQuery): Promise<{ profiles: InstagramProfile[]; total: number }>;
  /**
   * Exact (case-insensitive) username lookup — the free-text block-target
   * resolution (ADR 0023). Deterministic on duplicates: the username index
   * is not unique, so the implementation picks `ORDER BY id LIMIT 1`.
   */
  getByUsername(username: string): Promise<InstagramProfile | null>;
  /** Records the moment profiles were observed (collection/snapshot). */
  touchLastSeen(ids: readonly string[], at: string): Promise<void>;
  /**
   * Sets `profile_pic_url = NULL` for the given serve references (the
   * `/api/avatars/<key>` values stored in the column). The `COALESCE` upsert
   * cannot do this — a null observation never clears a stored reference
   * (design D5) — so the default-avatar cleanup uses this targeted method.
   * Returns the number of rows cleared.
   */
  clearProfilePicUrls(profilePicUrls: readonly string[]): Promise<number>;
}

// ---------------------------------------------------------------------------
// Relationship snapshots
// ---------------------------------------------------------------------------

export interface SnapshotRepository {
  create(snapshot: RelationshipSnapshot): Promise<RelationshipSnapshot>;
  getById(id: string): Promise<RelationshipSnapshot | null>;
  listByAccount(accountId: string, limit?: number): Promise<RelationshipSnapshot[]>;
  latestByAccount(accountId: string): Promise<RelationshipSnapshot | null>;
  countByAccount(accountId: string): Promise<number>;
  /**
   * All entries of a snapshot, optionally one entry kind. The kind includes
   * `close_friend` (legacy export snapshots' CF people page, ADR 0015) and
   * `blocked` (the blocked-accounts page capture, ADR 0023) in addition to
   * the two relationship directions — callers that reason about
   * follower/following views must filter them out explicitly (positively,
   * by follower/following kind, never by excluding the known extras).
   */
  listEntries(snapshotId: string, kind?: RelationshipEntryKind): Promise<RelationshipEntry[]>;
  countEntries(snapshotId: string, kind?: RelationshipEntryKind): Promise<number>;
  /**
   * Paged listing of one derived relationship view. The view semantics are
   * the domain formulas from `analyzeRelationships` (e.g.
   * `notFollowingBack` = following − followers); the adapter may implement
   * them in SQL for performance.
   */
  listRelationshipView(
    snapshotId: string,
    view: "followers" | "following" | "notFollowingBack" | "fans" | "mutual",
    query: {
      searchTerm?: string;
      sort?: "username" | "profileId";
      order?: "asc" | "desc";
      limit: number;
      offset: number;
    },
  ): Promise<{ entries: RelationshipEntry[]; total: number }>;
  /**
   * Paged listing of a snapshot's `blocked` entries (the blocked-accounts
   * page capture, ADR 0023) — the unblock picker's data source. Search is a
   * case-insensitive substring match on the captured username.
   */
  listBlockedEntriesPage(
    snapshotId: string,
    query: {
      searchTerm?: string;
      limit: number;
      offset: number;
    },
  ): Promise<{ entries: RelationshipEntry[]; total: number }>;
  /** Bulk-inserts entries for a snapshot. */
  insertEntries(snapshotId: string, entries: readonly RelationshipEntry[]): Promise<void>;
  /** Deletes a snapshot and its entries (snapshots are immutable, but deletable). */
  delete(id: string): Promise<void>;
}

/**
 * A parsed person record, normalized to the application's contract (produced
 * today by the browser collection's mapping; historically by the export
 * parser).
 */
export interface ParsedPersonRecord {
  /** Platform identifier (`pk`) when the source data provides one. */
  pk: string | null;
  /** Raw (unnormalized) username exactly as captured. */
  username: string;
  fullName: string | null;
  profilePicUrl: string | null;
  isPrivate: boolean | null;
}

/** The complete normalized people lists, as consumed by the ingest use case. */
export interface ParsedExport {
  followers: ParsedPersonRecord[];
  following: ParsedPersonRecord[];
  /**
   * Present only in historical official-export data (the export's
   * point-in-time Close Friends people page, ADR 0015); browser collections
   * pass an empty array. It is a THIRD list — membership is platform state,
   * not a relationship direction — so consumers must never fold it into
   * followers or following.
   */
  closeFriends: ParsedPersonRecord[];
  /**
   * The blocked-accounts page capture (ADR 0023): filled by browser
   * collections (a FULL run always collects it; targeted `lists` runs pass
   * an empty array), empty for any other producer. Same class as
   * `closeFriends`: platform state, never a relationship direction —
   * consumers must never fold it into followers or following.
   */
  blocked: ParsedPersonRecord[];
  /** The account's own record (used to refresh the account row). */
  self: ParsedPersonRecord | null;
  /** When the source data was generated, if present. */
  exportedAt: string | null;
}

// ---------------------------------------------------------------------------
// Privacy lists
// ---------------------------------------------------------------------------

export interface PrivacyListRepository {
  create(list: PrivacyList): Promise<PrivacyList>;
  getById(id: string): Promise<PrivacyList | null>;
  listByAccount(accountId: string): Promise<PrivacyList[]>;
  countByAccount(accountId: string): Promise<number>;
  update(list: PrivacyList): Promise<PrivacyList>;
  delete(id: string): Promise<void>;
  listMembers(listId: string): Promise<string[]>;
  /** Atomically replaces the member set. */
  replaceMembers(listId: string, profileIds: readonly string[]): Promise<void>;
  /** Idempotently adds members. */
  addMembers(listId: string, profileIds: readonly string[]): Promise<void>;
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

export interface OperationListQuery {
  type?: Operation["type"];
  status?: Operation["status"];
  limit: number;
  offset: number;
}

export interface OperationRepository {
  /** Creates the operation and all of its items atomically. */
  create(operation: Operation, items: readonly OperationItem[]): Promise<Operation>;
  getById(id: string): Promise<Operation | null>;
  getItems(operationId: string): Promise<OperationItem[]>;
  /** Paged slice of the items in `getItems` order, plus the whole-operation count. */
  getItemsPage(
    operationId: string,
    limit: number,
    offset: number,
  ): Promise<{ items: OperationItem[]; total: number }>;
  /** Whole-operation item counts by status (independent of any page). */
  countItemsByStatus(operationId: string): Promise<Partial<Record<OperationItemStatus, number>>>;
  listByAccount(
    accountId: string,
    query: OperationListQuery,
  ): Promise<{ operations: Operation[]; total: number }>;
  countByAccount(accountId: string): Promise<number>;
  updateOperation(operation: Operation): Promise<Operation>;
  updateItems(items: readonly OperationItem[]): Promise<void>;
  /** Deletes an operation and its items. */
  delete(id: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// Import history
// ---------------------------------------------------------------------------

export interface ImportRecordRepository {
  create(record: ImportRecord): Promise<ImportRecord>;
  listByAccount(accountId: string, limit?: number): Promise<ImportRecord[]>;
}

// ---------------------------------------------------------------------------
// Application settings
// ---------------------------------------------------------------------------

export interface SettingsRepository {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  getAll(): Promise<Record<string, string>>;
}

// ---------------------------------------------------------------------------
// Browser sessions (Phase 8 adapters)
// ---------------------------------------------------------------------------

export type BrowserSessionPhase = "closed" | "starting" | "active" | "restricted" | "error";

export interface BrowserSessionState {
  phase: BrowserSessionPhase;
  /** Set when the phase is "restricted" or "error" — always non-sensitive. */
  message: string | null;
  /**
   * Whether the user is logged in, derived from the agent's login-page URL
   * signal (no navigation, no page interaction, no credential access).
   * `null` when there is no open session (or the runtime cannot tell) —
   * distinct from `false` ("not logged in").
   */
  loggedIn: boolean | null;
}

/**
 * A single profile row read from the user's logged-in browser (spec §16.1:
 * "inspecting authorized user-visible information"). Only the user-visible
 * bits are kept: the public username, the display name when the page shows
 * one, and the follow state of the row's button when the page exposes it.
 */
export interface CollectedPerson {
  username: string;
  displayName: string | null;
  /** Whether the viewer follows this profile, per the page's button state. */
  following: boolean | null;
  /**
   * The local avatar cache key (`<username>.webp`) when the collect run
   * cached this person's profile picture (design D3); `null` when there is
   * none. The signed CDN URL NEVER crosses this boundary — only the local
   * key, which the API resolves under the avatar cache root.
   */
  avatarKey: string | null;
}

export interface CollectedList {
  count: number;
  people: CollectedPerson[];
}

export type BrowserCollectState =
  "idle" | "running" | "done" | "not_logged_in" | "restricted" | "error";

/**
 * Live status of a browser data collection. Counts are present while a
 * collection runs; `fresh` is true only when this call started a new run
 * (a repeat call on an already-completed job reports the stored result, so
 * the application does not import the same data twice).
 */
export interface BrowserCollectStatus {
  state: BrowserCollectState;
  /** Non-sensitive, user-actionable explanation for non-done states. */
  message: string | null;
  /** Set when `state` is "done": true if the caller started a new run. */
  fresh: boolean;
  startedAt: string | null;
  jobId: number | null;
  /** Rows read so far (live while the collection runs). */
  followers: number | null;
  following: number | null;
  /**
   * Rows read from the blocked-accounts page so far (ADR 0023). `null` when
   * the run does not collect it (targeted `lists` runs) or it has not been
   * read yet; a NON-challenge failure of that one tab leaves it `null` with
   * an explanatory `message` — the core lists never regress on it.
   */
  blocked: number | null;
  /** The profile header's counts (what the user sees on their own profile);
   * `null` until the profile page revealed them. */
  followersTotal: number | null;
  followingTotal: number | null;
}

/** The full result of a completed collection. */
export interface BrowserCollectResult {
  jobId: number;
  /** The collecting account's own username, when the page revealed it. */
  self: string | null;
  followers: CollectedList;
  following: CollectedList;
  /**
   * The blocked-accounts page capture (ADR 0023). A full run always carries
   * it; a targeted `lists` run, or a non-challenge failure of the blocked
   * tab, carries an empty list (the status `message` disambiguates a failed
   * read from a genuinely empty one).
   */
  blocked: CollectedList;
  /** The profile header's counts, when the page revealed them. */
  followersTotal: number | null;
  followingTotal: number | null;
  /** When the collection started (the capture time of the resulting snapshot). */
  capturedAt: string;
}

export interface BrowserCollectOptions {
  /**
   * Collect only these lists instead of the full run. Targeted runs never
   * include the blocked-accounts page (ADR 0023): a snapshot must always
   * carry the two relationship directions, so a blocked-only capture can
   * never become the account's latest snapshot. A run WITHOUT explicit
   * `lists` collects followers + following + blocked.
   */
  lists?: readonly ("followers" | "following")[];
  /** Force a new run even if one already completed. */
  force?: boolean;
  /**
   * The account's best-known username, so the agent can navigate straight to
   * the account's profile (the lists open as modals from there). When
   * absent, the agent detects the logged-in identity from the session.
   */
  username?: string;
}

/**
 * The hard-stop classification when a tracked scan hit a restriction screen
 * (spec `account-tracking`: challenge / rate-limit hard-stop, never auto-
 * retry). A subset of the failure-reason enum — the two restriction kinds.
 */
export type BrowserScanRestrictedKind = "challenge" | "rate_limited";

export type BrowserScanState =
  | "idle"
  | "running"
  | "done"
  | "not_logged_in"
  | "restricted"
  | "error";

/**
 * Live status of a tracked-target scan (spec `account-tracking`). Mirrors
 * `BrowserCollectStatus`: counts are present while the scan runs; `fresh` is
 * true only when this call started a new run (a repeat call on an already-
 * completed job reports the stored result, so the application does not ingest
 * the same result twice).
 */
export interface BrowserScanStatus {
  state: BrowserScanState;
  /** Non-sensitive, user-actionable explanation for non-done states. */
  message: string | null;
  /** Set when `state` is terminal: true if the caller started a new run. */
  fresh: boolean;
  startedAt: string | null;
  jobId: number | null;
  /** The target username being scanned. */
  username: string | null;
  /** The observed privacy state (null = not observed; design D10). */
  isPrivate: boolean | null;
  /** The profile header's counts (visible even on private profiles). */
  followersTotal: number | null;
  followingTotal: number | null;
  /** Rows read so far (live while the scan runs). */
  followers: number | null;
  following: number | null;
  /** The honest reason the scan did not fully succeed (null = success). */
  reason: TrackedScanFailureReason | null;
  /** The hard-stop classification when `state` is "restricted". */
  restrictedKind: BrowserScanRestrictedKind | null;
}

/**
 * The full result of a completed (or hard-stopped) tracked scan. Carries the
 * OBSERVED facts + the honest `reason`; the application maps them to the
 * snapshot rules (design D4). The signed avatar URLs never cross this
 * boundary — only the local cache keys (design D9).
 */
export interface BrowserScanResult {
  jobId: number;
  username: string;
  /** The observed privacy state (null = not observed; design D10). */
  isPrivate: boolean | null;
  /** The profile header's counts, when the page revealed them. */
  followersTotal: number | null;
  followingTotal: number | null;
  /** The captured member lists (null = not captured). */
  followers: CollectedList | null;
  following: CollectedList | null;
  /** Whether each list was captured completely (validated against the total). */
  followersCaptured: boolean;
  followingCaptured: boolean;
  /** The honest reason the scan did not fully succeed (null = success). */
  reason: TrackedScanFailureReason | null;
  /** The hard-stop classification when the scan state is "restricted". */
  restrictedKind: BrowserScanRestrictedKind | null;
  /** When the scan started (the capture time of the resulting snapshot). */
  capturedAt: string;
}

export interface BrowserScanOptions {
  /** Force a new run even if one already completed. */
  force?: boolean;
}

/** The kind of external action a supervised run performs (spec §12/§13.5/§12.6). */
export type BrowserActionKind =
  | "unfollow"
  | "removeFollower"
  | "hideStory"
  | "includeStory"
  | "closeFriends"
  | "block"
  | "unblock";

/** One target of a supervised action run (the username is the platform identity). */
export interface BrowserActionItem {
  profileId: string;
  username: string;
  action: BrowserActionKind;
}

/** Follow-state as read back from the profile/list page after an action. */
export type BrowserFollowState = "following" | "not_following" | "unknown";

/**
 * Story-visibility state as read back from the "Hide story from" list after
 * an action (`hideStory` / `includeStory`). `unknown` = the icon-mask token
 * was not recognized; the agent reports `null` in that case, but a probe that
 * can only say "not the expected token" has nothing more honest.
 */
export type BrowserStoryState = "visible" | "hidden" | "unknown";

/**
 * Close Friends membership as read back from the Close Friends settings page
 * after a `closeFriends` action: whether the person's checkbox is in the list
 * (checked) or not. `unknown` = the checkbox/icon state was not recognized.
 */
export type BrowserCloseFriendsState = "in_list" | "not_in_list" | "unknown";

/**
 * Block state as read back after a `block` / `unblock` action (ADR 0023):
 * whether the person is blocked, read from the profile's ⋯ menu ("Block" vs
 * "Unblock" item) or the blocked-accounts page's row presence. `unknown` =
 * the menu/row state was not recognized; the agent reports `null` then.
 */
export type BrowserBlockState = "blocked" | "not_blocked" | "unknown";

/**
 * The external state a read-back can report, across all action kinds:
 * follow-state for unfollow/remove-follower, story-visibility for the story
 * actions, CF-list membership for `closeFriends`, block state for
 * block/unblock. The field is per-action data, so it is this union, not one
 * family.
 */
export type BrowserActionStateValue =
  | BrowserFollowState
  | BrowserStoryState
  | BrowserCloseFriendsState
  | BrowserBlockState;

/** The outcome of one supervised action, with honest verification (spec §12.5/§15). */
export interface BrowserActionResult {
  profileId: string;
  username: string;
  outcome: "succeeded" | "already_done" | "failed" | "restricted" | "not_found" | "not_logged_in";
  /**
   * True only when a trustworthy read-back confirmed the external effect
   * (the button/list state flipped as expected). `succeeded` without
   * verification stays at the `user_confirmed` tier in the operation model.
   */
  verified: boolean;
  stateBefore: BrowserActionStateValue | null;
  stateAfter: BrowserActionStateValue | null;
  /** Non-sensitive, user-actionable explanation (never contains credentials). */
  message: string | null;
}

export type BrowserActionState =
  "idle" | "running" | "done" | "cancelled" | "restricted" | "not_logged_in" | "error";

/**
 * Live status of a supervised action run (one per account). Items report
 * their outcomes as they finish; a `restricted` state means Instagram
 * challenged the session and the run stopped for user review (spec §16.3).
 */
export interface BrowserActionStatus {
  state: BrowserActionState;
  message: string | null;
  startedAt: string | null;
  runId: number | null;
  total: number | null;
  finished: number | null;
  /** Outcomes of the items that already finished (in run order). */
  results: BrowserActionResult[];
}

export interface BrowserActionRunOptions {
  /**
   * Human-paced inter-item delay, in milliseconds (randomized upward by the
   * agent). Kept out of the run contract otherwise: pacing is a safety
   * property, not a user-facing setting.
   */
  delayMinMs?: number;
  delayMaxMs?: number;
  /**
   * Reconciliation runs only (`includeStory` / `closeFriends`): the COMPLETE
   * target membership, by username. The run reconciles the whole page against
   * this set (for `includeStory`: everything hidden except these; for
   * `closeFriends`: exactly these in the list). It must be the full set, not
   * just this run's remaining items: a resumed run that omitted an earlier
   * member would flip it back on restart. Ignored by the other action kinds.
   */
  whitelist?: readonly string[];
  /**
   * Close Friends run only (`closeFriends`): the account's known Close Friends
   * members that the target membership does NOT include, by username
   * (derived at prepare time from the last snapshot's close_friend entries —
   * best-effort; the live page is the truth the run reconciles against). The
   * run ensures each is NOT in the list, searching the page for the ones the
   * rendered rows omit. Ignored by the other action kinds.
   */
  removals?: readonly string[];
}

// ---------------------------------------------------------------------------
// Story media (experimental silent story viewing, ADR 0024; spec `story-viewing`)
// ---------------------------------------------------------------------------

/**
 * Persistence for captured story media metadata (design D6: metadata in
 * SQLite, media files on disk). The signed fbcdn URL never crosses this
 * boundary — rows carry local paths only.
 */
export interface StoryMediaRepository {
  create(media: StoryMedia): Promise<StoryMedia>;
  getById(id: string): Promise<StoryMedia | null>;
  /** All captured items of an account, newest first. */
  listByAccount(accountId: string): Promise<StoryMedia[]>;
  /** The items of one story-viewing run, in capture order (the viewer's swipe set). */
  listByRun(accountId: string, runId: string): Promise<StoryMedia[]>;
  /** Persists the mutable fields (author, savedPath, updatedAt). */
  update(media: StoryMedia): Promise<StoryMedia>;
  /**
   * Deletes every captured item of an account; returns the deleted rows so the
   * caller can clean up their temp files. Saved copies are the user's files and
   * are never touched (their `savedPath` lives outside the temp root).
   */
  deleteByAccount(accountId: string): Promise<StoryMedia[]>;
  /**
   * Deletes the captured items of one author (`null` = the unknown-author
   * group); returns the deleted rows for temp cleanup.
   */
  deleteByAuthor(accountId: string, author: string | null): Promise<StoryMedia[]>;
  /**
   * Deletes EVERY captured row across all accounts; returns the deleted rows.
   * Called at app startup alongside the temp-folder wipe (design D8): the
   * `story_media` table is the session's record of captured TEMP media, so the
   * rows must not outlive the files — otherwise the viewer would show phantom
   * authors/items whose media is gone. Saved copies are the user's own files
   * (outside the temp root) and are never touched.
   */
  deleteAll(): Promise<StoryMedia[]>;
}

/**
 * Per-run temp storage for story media (design D8). The application layer
 * stays filesystem-free: the infrastructure adapter owns the data-dir layout
 * and the 0700 modes. Run folders live under `<dataDir>/story-temp/<runId>/`.
 */
export interface StoryTempStore {
  /** The per-run temp folder path for `runId` (may not exist yet). */
  runDir(runId: string): string;
  /** Creates the run folder (0700) if absent; returns its path. */
  ensureRunDir(runId: string): Promise<string>;
  /**
   * Removes every run folder. Called at app startup (design D8): temp files
   * persist for the session, and nothing is open at startup, so all existing
   * folders are stale from previous sessions.
   */
  clearAllRuns(): Promise<void>;
  /**
   * Deletes the given temp file paths (best effort — missing files are
   * ignored). Used when the user deletes captured stories, so their temp media
   * does not linger until the next startup cleanup. Paths outside the temp root
   * are skipped (path-traversal guard).
   */
  deleteFiles(paths: readonly string[]): Promise<void>;
}

// ---------------------------------------------------------------------------
// DM reading (experimental, ADR 0025; spec `dm-reading`)
// ---------------------------------------------------------------------------

/**
 * Captured Direct messages (spec `dm-reading`). Message text is SENSITIVE
 * (design D10): it lives in SQLite (0600) + the read-only dashboard viewer
 * ONLY — never logged. Captures are SESSION-ONLY (design D8, amended
 * 2026-12-19): the rows are purged at startup alongside the temp media, so a
 * re-read never duplicates a previous session's captures. A per-thread delete
 * control remains for within-session management.
 */
export interface DmMessageRepository {
  create(message: DmMessage): Promise<DmMessage>;
  /**
   * Re-read dedup (design D8, amended 2026-12-19): the (account, thread,
   * message id) triple is the message's identity — re-capturing a message
   * UPDATES the existing row (latest capture wins) instead of inserting a
   * duplicate; a new message inserts. Returns the stored message (the existing
   * row's id when it updated).
   */
  upsert(message: DmMessage): Promise<DmMessage>;
  /** One message by id (the file endpoint resolves its temp path). */
  getById(id: string): Promise<DmMessage | null>;
  /** All captured messages of one thread, oldest first (the viewer's reading order). */
  listByThread(accountId: string, threadId: string): Promise<DmMessage[]>;
  /** All captured messages of an account (the viewer groups them by thread). */
  listByAccount(accountId: string): Promise<DmMessage[]>;
  /**
   * Deletes every captured message of one thread; returns the deleted rows.
   * NOT gated by the viewing opt-in (design D8: a local-data management
   * action — it never opens the browser).
   */
  deleteByThread(accountId: string, threadId: string): Promise<DmMessage[]>;
  /** Deletes every captured message of an account; returns the deleted rows. */
  deleteByAccount(accountId: string): Promise<DmMessage[]>;
  /**
   * Deletes EVERY captured row across all accounts; returns the deleted rows.
   * Called at app startup alongside the story-media purge and the temp-folder
   * wipe (design D8, amended 2026-12-19): captures are SESSION-ONLY — the rows
   * must not outlive the session that captured them, or a re-read would show
   * the previous session's messages duplicated alongside the new capture.
   */
  deleteAll(): Promise<DmMessage[]>;
}

// ---------------------------------------------------------------------------
// Story viewing (experimental, ADR 0024; spec `story-viewing`)
// ---------------------------------------------------------------------------

/**
 * One story item's download outcome. Metadata + a LOCAL temp path only — the
 * signed fbcdn media URL never crosses this boundary (secret scanner).
 */
export interface StoryViewItemResult {
  readonly pk: string;
  readonly author: string | null;
  readonly mediaType: "image" | "video";
  /** Unix seconds the story was taken, when the bucket carried it. */
  readonly takenAt: number | null;
  readonly ok: boolean;
  /** Present when `ok`: the local temp path of the downloaded file. */
  readonly tempPath?: string;
  readonly bytes?: number;
  readonly contentType?: string | null;
  /** Present when `!ok`: a non-sensitive reason (never a signed URL). */
  readonly error?: string;
}

/** The result of one account's story-viewing run. */
export interface StoryViewRunResult {
  readonly username: string;
  /** Whether the story viewer opened (ringed-avatar click or direct nav). */
  readonly opened: boolean;
  /**
   * True when the agent aborted at least one view-record mutation. This is the
   * agent's best-effort block — NEVER an externally verified suppression (the
   * author-side view list is not read; spec story-viewing).
   */
  readonly blockApplied: boolean;
  readonly abortedCount: number;
  /**
   * True when Instagram presented a challenge / restriction screen during the
   * run. The run hard-stops (spec story-viewing): the user resolves it in the
   * visible window and resumes; the app never auto-retries a restricted request.
   */
  readonly restricted: boolean;
  readonly items: StoryViewItemResult[];
  /** Non-sensitive, honest run message (never contains a signed URL). */
  readonly message: string | null;
}

export interface StoryViewOptions {
  /** The target account's username (followers / followings / free-text public). */
  readonly username: string;
  /** The per-run temp folder the agent downloads the media into. */
  readonly tempDir: string;
  /** Test overrides (production omits them — the agent uses Instagram's pages). */
  readonly profileBaseUrl?: string;
  readonly storyBaseUrl?: string;
  readonly homeUrl?: string;
  /** Timing overrides for tests (production uses the agent's human defaults). */
  readonly bucketTimeoutMs?: number;
  readonly dwellMs?: number;
  readonly viewerTimeoutMs?: number;
  readonly viewerPollMs?: number;
}

export interface StoryTrayScanOptions {
  /** Test override: the home-feed URL the scan navigates to. */
  readonly homeUrl?: string;
  /** Timing overrides for tests (production uses the agent's bounded poll). */
  readonly trayTimeoutMs?: number;
  readonly trayPollMs?: number;
}

/** The result of one account's story-tray scan (spec `story-tray-scan`). */
export interface StoryTrayScanResult {
  /** The tray's users with active stories (raw hits — the use case
   * cross-references them against the latest followings snapshot). */
  readonly hits: readonly StoryTrayHit[];
  /** Which capture source produced the hits: the SSR `"tray":[…]` blob is
   * primary, the DOM `aria-label="Story by …"` mirror the fallback (design
   * D1); `"none"` when no tray was found. */
  readonly source: "ssr" | "dom" | "none";
  /**
   * True when Instagram presented a challenge / restriction screen during the
   * scan. The scan hard-stops (spec story-tray-scan): the user resolves it in
   * the visible window and re-scans; the app never auto-retries.
   */
  readonly restricted: boolean;
  /** Non-sensitive, honest message (e.g. "no tray found"); never a signed URL. */
  readonly message: string | null;
}

/**
 * A captured Direct inbox thread (spec `dm-reading`; ADR 0025). The thread list
 * arrives via the mailbox GraphQL response (`threads_by_folder.edges`), NOT the
 * DOM. `preview` is the most recent message's text — sensitive (design D10):
 * stored locally + shown in the dashboard, never logged.
 */
export interface DMThread {
  readonly threadId: string;
  /** Participant usernames (empty when the response carried none). */
  readonly participants: string[];
  readonly unread: boolean;
  /** Last-message preview text (empty when the thread carried none). */
  readonly preview: string;
  /** Unix milliseconds of the last activity (null if absent). */
  readonly lastActivityMs: number | null;
  readonly isGroup: boolean;
  readonly title: string | null;
}

/**
 * A captured Direct message (spec `dm-reading`; ADR 0025). Message text is
 * sensitive (design D10): it is stored in the local database + shown in the
 * dashboard ONLY — it is never logged.
 *
 * Media (reel/GIF/link messages) is an `xma` rich-link preview: the agent
 * downloads the preview thumbnail SERVER-SIDE to the per-run temp folder, so
 * this shape carries a LOCAL temp path only — the signed fbcdn URL never
 * crosses the agent boundary (secret scanner).
 */
export interface DMMessage {
  readonly threadId: string;
  readonly messageId: string;
  /** The sender's username when the response carried it, else the sender id. */
  readonly sender: string;
  readonly text: string;
  /** Unix milliseconds (the response's `timestamp_ms`, parsed; null if absent). */
  readonly timestampMs: number | null;
  /**
   * The emoji reactions on the message (the node's `reactions` array —
   * `{emoji, senderFbid}` each). Empty when the message carries none. Optional
   * on the port (test fixtures may omit it) — the use case normalizes undefined
   * to an empty array.
   */
  readonly reactions?: readonly DmReaction[];
  /**
   * The media kind when the message carried media: "image" (an `xma` preview
   * thumbnail or an `animated_media` WebP) or "audio" (a voice message), else
   * null. The viewer renders a thumbnail card / audio card accordingly.
   * Optional on the port (the agent always provides it; test fixtures may omit
   * it) — the use case normalizes undefined to null.
   */
  readonly mediaType?: string | null;
  /**
   * The LOCAL temp path of the downloaded thumbnail (session-only; purged at
   * startup). Null when the message has no media or the download failed — the
   * viewer then shows a placeholder. The signed URL never reaches this field.
   */
  readonly mediaTempPath?: string | null;
  /** The `xma` card title (`header_title_text`), when the preview carried one. */
  readonly mediaTitle?: string | null;
  /**
   * The `xma` tap-through permalink (`target_url`) — the reel/GIF link the
   * viewer makes the preview card clickable to. A PUBLIC Instagram permalink
   * (the agent's host guard rejects anything else), so it may cross the agent
   * boundary; null when the message has no preview or no safe link. Optional on
   * the port (test fixtures may omit it) — the use case normalizes to null.
   */
  readonly mediaTargetUrl?: string | null;
  /**
   * The voice message's waveform amplitudes (`waveform_data` — an array of
   * finite numbers, capped at 256 entries). Null when the message is not audio
   * or the data is malformed/absent (never fabricated). Optional on the port
   * (test fixtures may omit it) — the use case normalizes to null.
   */
  readonly audioWaveform?: readonly number[] | null;
  /**
   * The voice message's playable duration in milliseconds
   * (`playable_duration_ms`). Null when the message is not audio or the value
   * is malformed/absent (never fabricated). Optional on the port (test fixtures
   * may omit it) — the use case normalizes to null.
   */
  readonly audioDurationMs?: number | null;
}

export interface DMInboxScanOptions {
  /** Test override: the Direct inbox URL the scan navigates to. */
  readonly inboxUrl?: string;
  /** Timing overrides for tests (production uses the agent's bounded wait). */
  readonly inboxTimeoutMs?: number;
  /**
   * The logged-in account's Instagram username. The agent matches it against
   * each thread's participants to identify the user's own participant id, so
   * the thread preview is the OTHER participant's last message — never the
   * user's own. Null/absent → the preview falls back to the most recent
   * message (never fabricate an identity).
   */
  readonly username?: string | null;
}

/** The result of one account's Direct inbox scan (spec `dm-reading`). */
export interface DMInboxScanResult {
  /** The inbox threads (read-only discovery — no thread was opened). */
  readonly threads: DMThread[];
  /** Which capture source produced the threads: the mailbox GraphQL response
   * (`threads_by_folder.edges`) is the only source (the DOM finds no
   * `/direct/t/` links); `"none"` when no threads were found. */
  readonly source: "graphql-response" | "none";
  /**
   * True when Instagram presented a challenge / restriction screen during the
   * scan. The scan hard-stops (spec dm-reading): the user resolves it in the
   * visible window and re-scans; the app never auto-retries.
   */
  readonly restricted: boolean;
  /** Non-sensitive, honest message (e.g. "no threads found"); never message text. */
  readonly message: string | null;
}

export interface DMReadOptions {
  /** The thread to read (`/direct/t/<threadId>/`). */
  readonly threadId: string;
  /**
   * The per-run temp folder the agent downloads any `xma` preview thumbnails
   * into (server-side — the signed URL never crosses the agent boundary). The
   * returned messages carry local temp paths only. Session-only: the folder is
   * purged at startup (like story media).
   */
  readonly tempDir: string;
  /** Test override: the thread URL the run navigates to. */
  readonly threadUrl?: string;
  /**
   * Test override: the home-feed URL the run redirects to AFTER reading (the
   * safe exit — NOT the back button, which re-opens the chat and fires a NEW
   * read-receipt). Production omits it and the agent uses Instagram's home.
   */
  readonly homeUrl?: string;
  /** Timing overrides for tests (production uses the agent's bounded wait). */
  readonly messagesTimeoutMs?: number;
  readonly dwellMs?: number;
}

/** The result of one account's DM-read run (spec `dm-reading`). */
export interface DMReadResult {
  readonly threadId: string;
  /** Whether the thread opened (the messages response arrived). */
  readonly opened: boolean;
  /**
   * True when the agent aborted at least one read-receipt mutation. This is the
   * agent's best-effort block — NEVER an externally verified suppression (the
   * sender-side seen state is not read; spec dm-reading).
   */
  readonly blockApplied: boolean;
  readonly abortedCount: number;
  /**
   * True when Instagram presented a challenge / restriction screen during the
   * run. The run hard-stops (spec dm-reading): the user resolves it in the
   * visible window and resumes; the app never auto-retries.
   */
  readonly restricted: boolean;
  /** The captured messages (text is sensitive — design D10; never logged). */
  readonly messages: DMMessage[];
  /** Non-sensitive, honest run message (counts only — never message text). */
  readonly message: string | null;
}

// ---------------------------------------------------------------------------
// Account tracking (spec `account-tracking`)
// ---------------------------------------------------------------------------

/**
 * Persistence for tracked third-party targets and their scan data (spec
 * `account-tracking`). Targets, snapshots, entries, and attempts are
 * strictly account-scoped: every listing is filtered by the owning account,
 * and deleting the account cascades (FK) through the whole tree. The
 * by-id getters are NOT account-scoped — callers resolve the target first
 * and verify `target.accountId` before reading its snapshots/attempts.
 */
export interface TrackingRepository {
  /**
   * Creates a target. Duplicate rejection is per account: the UNIQUE
   * (account_id, username) constraint refuses a second target with the same
   * normalized username — callers check {@link getByUsername} first and
   * report the existing target (spec: "no second target is created").
   */
  create(target: TrackedTarget): Promise<TrackedTarget>;
  getById(id: string): Promise<TrackedTarget | null>;
  /** All targets of one account, oldest first (the tracking module's list). */
  listByAccount(accountId: string): Promise<TrackedTarget[]>;
  /**
   * Exact username lookup within one account (the duplicate-add check).
   * Usernames are stored normalized (lowercased), so the comparison is
   * case-insensitive by construction.
   */
  getByUsername(accountId: string, username: string): Promise<TrackedTarget | null>;
  /** Persists the mutable fields (the `is_private` refresh, design D10). */
  update(target: TrackedTarget): Promise<TrackedTarget>;
  /** Deletes a target; its snapshots, entries, and attempts cascade. */
  delete(id: string): Promise<void>;

  /** Creates an immutable snapshot for a target. */
  createSnapshot(snapshot: TrackedSnapshot): Promise<TrackedSnapshot>;
  getSnapshot(id: string): Promise<TrackedSnapshot | null>;
  /** All snapshots of one target, newest first (the trend's series). */
  listSnapshotsByTarget(targetId: string, limit?: number): Promise<TrackedSnapshot[]>;
  /**
   * The two most recent snapshots of one target, newest first — the
   * movement pair (spec: fewer than two snapshots yields an empty view).
   */
  latestTwoSnapshotsByTarget(targetId: string): Promise<TrackedSnapshot[]>;
  /** Bulk-inserts a snapshot's member entries. */
  insertSnapshotEntries(
    snapshotId: string,
    entries: readonly TrackedSnapshotEntry[],
  ): Promise<void>;
  /** All entries of a snapshot, optionally one kind. */
  listSnapshotEntries(
    snapshotId: string,
    kind?: TrackedEntryKind,
  ): Promise<TrackedSnapshotEntry[]>;
  /**
   * Paged listing of one snapshot's member entries for a single kind — the
   * captured member list's data source (the detail view's tabs + pagination +
   * search). Search is a case-insensitive substring match on the captured
   * username OR the profile's display name (the identity store), mirroring the
   * own-account relationship view. Rows are ordered by username, then profile
   * id (a stable tie-break).
   */
  listSnapshotMembersPage(
    snapshotId: string,
    kind: TrackedEntryKind,
    query: {
      searchTerm?: string;
      limit: number;
      offset: number;
    },
  ): Promise<{ entries: TrackedSnapshotEntry[]; total: number }>;

  /** Records one scan attempt (every attempt, success or failure). */
  createScanAttempt(attempt: TrackedScanAttempt): Promise<TrackedScanAttempt>;
  /** All attempts of one target, newest first (the scan history). */
  listScanAttemptsByTarget(targetId: string, limit?: number): Promise<TrackedScanAttempt[]>;
}

export interface BrowserSessionPort {
  launch(accountId: string): Promise<BrowserSessionState>;
  close(accountId: string): Promise<BrowserSessionState>;
  inspect(accountId: string): Promise<BrowserSessionState>;
  /**
   * Starts a fast data collection in the account's browser (or, when a
   * collection already exists for the account, returns its status). The
   * user's visible, logged-in session is navigated to the list pages; the
   * adapter reads only what the user can see (spec §16.1/§16.3).
   */
  collectRelationships(
    accountId: string,
    options?: BrowserCollectOptions,
  ): Promise<BrowserCollectStatus>;
  /** Poll the current collection status for an account. */
  collectStatus(accountId: string): Promise<BrowserCollectStatus>;
  /** Fetch the full people lists of the latest completed collection. */
  collectResult(accountId: string): Promise<BrowserCollectResult | null>;
  /**
   * Starts a tracked-target scan in the account's browser (spec
   * `account-tracking`): navigates to the target's profile, reads the header
   * counts, and opens the followers/following lists the same way a person
   * would — read-only and human-paced. A tracked background job mirroring
   * `collect` (start → poll → ingest exactly once). A challenge/rate-limit
   * hard-stops the run (never auto-retry); the result carries the honest
   * reason. The application enforces the browser gate before calling this.
   */
  scanProfile(
    accountId: string,
    username: string,
    options?: BrowserScanOptions,
  ): Promise<BrowserScanStatus>;
  /** Poll the current tracked-scan status for an account. */
  scanProfileStatus(accountId: string): Promise<BrowserScanStatus>;
  /** Fetch the full result of the latest completed (or hard-stopped) scan. */
  scanProfileResult(accountId: string): Promise<BrowserScanResult | null>;
  /**
   * Starts a supervised action run in the account's visible browser
   * (spec §12.2/§16.3): the user's own session performs each action with
   * the window visible, at a human pace, with a read-back verification per
   * item, and a hard stop on any challenge. One run per account; a repeat
   * call returns the current status instead of starting a second run.
   */
  startActionRun(
    accountId: string,
    items: readonly BrowserActionItem[],
    options?: BrowserActionRunOptions,
  ): Promise<BrowserActionStatus>;
  /** Poll the current action-run status for an account. */
  actionStatus(accountId: string): Promise<BrowserActionStatus>;
  /**
   * Asks a running action run to stop after the current item (the user
   * cancelled, or the session closed). Safe to call on an idle account.
   */
  cancelActionRun(accountId: string): Promise<BrowserActionStatus>;
  /**
   * Runs an experimental silent story-viewing run (ADR 0024; spec
   * `story-viewing`): opens the target's story viewer with the view-record
   * mutation blocked, captures the story-items bucket, and auto-downloads
   * every item to `options.tempDir`. The block is reported as APPLIED by the
   * agent, never as externally verified. The application enforces the opt-in
   * gate + per-run consent before calling this.
   */
  viewStories(accountId: string, options: StoryViewOptions): Promise<StoryViewRunResult>;
  /**
   * Reads the home feed's stories tray (spec `story-tray-scan`): which users
   * have active stories right now, plus the viewer's seen-state. Read-only
   * discovery — the agent installs NO request interception and triggers no
   * view-record (the tray is receipt-free by nature). A challenge
   * hard-stops the scan; the result reports it instead of retrying.
   */
  scanStoryTray(accountId: string, options?: StoryTrayScanOptions): Promise<StoryTrayScanResult>;
  /**
   * Reads the Direct inbox READ-ONLY (spec `dm-reading`; ADR 0025): enumerates
   * the inbox threads (id, participants, preview, unread state) WITHOUT opening
   * a thread or blocking any request. The thread list arrives via the mailbox
   * GraphQL response, NOT the DOM. Discovery is receipt-free — the agent
   * installs NO request interception. A challenge hard-stops the scan.
   */
  scanDMInbox(accountId: string, options?: DMInboxScanOptions): Promise<DMInboxScanResult>;
  /**
   * Reads one Direct thread (spec `dm-reading`; ADR 0025): opens the thread with
   * the read-receipt mutations blocked, captures the messages, and reports the
   * block as APPLIED by the agent, never as externally verified. The
   * application enforces the opt-in gate + per-run consent before calling this.
   */
  readDMs(accountId: string, options: DMReadOptions): Promise<DMReadResult>;
  /** Graceful shutdown hook (close all sessions, release the adapter). No-op for stubs. */
  dispose(): Promise<void>;
}

/**
 * Browser profile storage (spec §10.2: "explicit … browser-profile
 * deletion"). A profile directory can hold the account's session cookies,
 * so deleting the account must delete the profile with it. Implemented by
 * the infrastructure browser adapters.
 */
export interface BrowserProfileStore {
  deleteProfile(accountId: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// Tailscale remote access (spec `remote-access`; design D1/D2)
// ---------------------------------------------------------------------------

/**
 * The Tailscale detection states the setup wizard walks through (spec
 * remote-access): not installed → installed-not-running → not-logged-in →
 * connected. The app detects Tailscale; it never bundles, installs, or
 * auto-updates it, and never handles Tailscale account credentials (the user
 * logs in through the official flow).
 */
export type TailscaleState = "not_installed" | "not_running" | "needs_login" | "connected";

/** The result of probing the local Tailscale install (`status --json`). */
export interface TailscaleStatus {
  readonly state: TailscaleState;
  /**
   * The tailnet hostname (`Self.DNSName`, trailing dot stripped) when
   * connected; `null` otherwise. This is the hostname the security guard
   * allowlists when remote access is enabled (design D7).
   */
  readonly hostname: string | null;
  /** The tailnet addresses (`Self.TailscaleIPs`) when connected; empty otherwise. */
  readonly addresses: string[];
  /** Non-sensitive, user-actionable message for non-connected states. */
  readonly message: string | null;
}

/** The outcome of a `tailscale serve` enable/verify/reset action. */
export interface TailscaleServeResult {
  readonly ok: boolean;
  /** Non-sensitive message (e.g. a port-443 conflict explanation); null on success. */
  readonly message: string | null;
}

/**
 * The Tailscale integration boundary (design D2): the app shells out to the
 * `tailscale` CLI (there is no official TS SDK for `tsnet`). The infrastructure
 * adapter is injectable so tests run without a real Tailscale.
 *
 * Enabling remote access configures `tailscaled` to proxy the tailnet HTTPS
 * endpoint to the app's existing loopback port — the app's own listener stays
 * on `127.0.0.1` (design D1; the loopback binding contract survives).
 */
export interface TailscaleClient {
  /** Detect whether Tailscale is installed, running, and logged in. */
  detect(): Promise<TailscaleStatus>;
  /**
   * Configure `tailscaled` to proxy the tailnet HTTPS endpoint (443) to the
   * app's loopback `port`. The app's listener is unchanged.
   */
  enableServe(port: number): Promise<TailscaleServeResult>;
  /** Verify that serve is active and proxying (after an enable). */
  verifyServe(): Promise<TailscaleServeResult>;
  /** Reset the serve configuration (disable remote exposure). */
  resetServe(): Promise<TailscaleServeResult>;
}

// ---------------------------------------------------------------------------
// Device pairing (spec `remote-access`; design D3/D4)
// ---------------------------------------------------------------------------

/**
 * A paired device (design D3). The plaintext credential is shown to the device
 * ONCE at claim time and never persisted — only its SHA-256 hash is stored, so
 * a database leak does not expose usable credentials.
 */
export interface PairedDevice {
  readonly id: string;
  /** A user-chosen label for the device (e.g. "iPhone"). */
  readonly label: string;
  readonly createdAt: string;
  /** The last time this device's credential was presented; null if never. */
  readonly lastSeenAt: string | null;
  /** Set when the credential was revoked; a revoked device is refused. */
  readonly revokedAt: string | null;
}

/**
 * Persistence for paired device credentials (design D3). Credentials are
 * durable across restarts, so they live in SQLite (the repo's source of truth
 * for durable state, already 0600).
 */
export interface PairedDeviceRepository {
  /**
   * Issues a new device credential: generates a high-entropy plaintext
   * credential, stores only its SHA-256 hash, and returns BOTH the device row
   * and the plaintext credential (shown to the device once, never persisted).
   */
  issue(label: string): Promise<{ device: PairedDevice; credential: string }>;
  /**
   * Verifies a plaintext credential against the stored hashes (timing-safe).
   * On success, updates the device's `last_seen_at` and returns the device;
   * returns `null` for an unknown, malformed, or revoked credential.
   */
  verify(credential: string): Promise<PairedDevice | null>;
  /** All paired devices (including revoked), newest first. */
  list(): Promise<PairedDevice[]>;
  /** Revokes a device's credential; returns true if a device was revoked. */
  revoke(id: string): Promise<boolean>;
}

// ---------------------------------------------------------------------------
// Web Push (spec `remote-access` — mobile-pwa delta; design D6)
// ---------------------------------------------------------------------------

/**
 * A stored Web Push subscription (design D6). `endpoint` is the push-service
 * URL the OS delivers to; `p256dh` / `auth` are the per-subscription
 * encryption keys the browser's PushManager generated (encryption material for
 * the push service — not app secrets). The subscription belongs to a paired
 * device; a revoked device's subscriptions are never delivered (the sender
 * filters on `paired_devices.revoked_at`).
 */
export interface PushSubscriptionRecord {
  readonly id: string;
  readonly deviceId: string;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Input for storing a subscription (the browser PushSubscription shape). */
export interface PushSubscriptionInput {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
}

/**
 * A VAPID key pair (design D6): base64url-encoded raw ECDSA P-256 keys. The
 * PUBLIC key is embedded in the PWA config (the browser's PushManager needs it
 * to subscribe); the PRIVATE key signs the push requests the host sends. The
 * pair is generated once (load-or-generate) and persisted — the private key
 * lives in SQLite (already 0600), never in a log or an API response.
 */
export interface VapidKeyPair {
  readonly publicKey: string;
  readonly privateKey: string;
}

/**
 * Persistence for Web Push subscriptions (design D6). The endpoint is the
 * identity: re-subscribing the same endpoint updates the row (a browser may
 * rotate its encryption keys) rather than inserting a duplicate.
 */
export interface PushSubscriptionRepository {
  /**
   * Stores a device's subscription, upserting by endpoint. Returns the stored
   * record (the existing row's id when it updated).
   */
  upsert(deviceId: string, subscription: PushSubscriptionInput): Promise<PushSubscriptionRecord>;
  /** Removes the subscription with the given endpoint; true if one was removed. */
  deleteByEndpoint(endpoint: string): Promise<boolean>;
  /**
   * Subscriptions eligible for delivery: every subscription whose device is
   * NOT revoked (the sender's target list). Newest first.
   */
  listActive(): Promise<PushSubscriptionRecord[]>;
}

// ---------------------------------------------------------------------------
// Lifecycle push notifications (design D6; spec `remote-access` — mobile-pwa delta)
// ---------------------------------------------------------------------------

/**
 * The event classes that trigger a lifecycle push notification (design D6).
 * Push is a NOTIFICATION channel, not a progress channel: only these two
 * lifecycle events are sent — progress stays on the WebSocket/SSE channel.
 */
export type LifecycleEventClass = "operation_completed" | "challenge_detected";

/**
 * Aggregate counts carried by a lifecycle notification. COUNTS ONLY — no
 * usernames, no DM text, no other sensitive content (spec `remote-access` —
 * mobile-pwa delta: "Minimal notification payloads"). These are tallies of the
 * operation's items, never identities.
 */
export interface LifecycleCounts {
  /** Items that completed successfully. */
  readonly completed: number;
  /** Items that failed. */
  readonly failed: number;
  /** Items still pending (awaiting a resume after a challenge, or not started). */
  readonly pending: number;
}

/**
 * A lifecycle event to deliver to subscribed devices. The payload carries the
 * event class and aggregate counts ONLY.
 */
export interface LifecycleNotification {
  readonly event: LifecycleEventClass;
  readonly counts: LifecycleCounts;
}

/**
 * Best-effort outbound lifecycle notifier (design D6). The implementation
 * sends to each subscribed device via the OS push service (FCM/Mozilla),
 * outbound-only. Failures NEVER propagate — a push failure must not break the
 * operation flow (the notification is a convenience, not a guarantee).
 */
export interface LifecycleNotifierPort {
  notify(notification: LifecycleNotification): Promise<void>;
}

// ---------------------------------------------------------------------------
// Capability-based external execution (spec §15.3)
// ---------------------------------------------------------------------------

/**
 * How an action would be performed externally (spec §15.3):
 * - `authorized_api`: an official, Instagram-authorized integration.
 * - `supervised`: the user's own visible browser session performs the action
 *   under explicit per-run consent (ADR 0013) — attended, paced, verified.
 * - `user_guided`: the application plans and guides; the user performs it.
 * - `unsupported`: the platform does not permit the action.
 */
export type ExecutionMode = "authorized_api" | "supervised" | "user_guided" | "unsupported";

export interface CapabilityDescriptor {
  supported: boolean;
  mode: ExecutionMode;
  /** User-facing explanation of what the mode means and what the user must do. */
  description: string;
}

export interface OperationExecutionResult {
  outcome: "succeeded" | "failed" | "unsupported" | "awaiting_user";
  /** Non-sensitive summary suitable for display and storage. */
  message: string;
  /** True only when the result came from a trustworthy verification mechanism. */
  verified: boolean;
}

export interface RelationshipManagementPort {
  getCapabilities(): Promise<{
    unfollow: CapabilityDescriptor;
    removeFollower: CapabilityDescriptor;
    hideStoryFromSelection: CapabilityDescriptor;
    showStoryToSelection: CapabilityDescriptor;
    applyCloseFriendsSelection: CapabilityDescriptor;
    blockAccount: CapabilityDescriptor;
    unblockAccount: CapabilityDescriptor;
  }>;
  /**
   * Performs one action. `username` is the platform identity (the local
   * profile id stays with the application layer, which resolves it before
   * calling): external execution needs the Instagram handle, not a row id.
   */
  unfollow(accountId: string, username: string): Promise<OperationExecutionResult>;
  removeFollower(accountId: string, username: string): Promise<OperationExecutionResult>;
}

// ---------------------------------------------------------------------------
// LLM assistant (spec `ai-providers` / `ai-permissions` / `ai-tools` / `ai-chat`)
// ---------------------------------------------------------------------------

/**
 * One tool call the model requested (design D1). `args` is the parsed JSON
 * arguments object; `id` correlates the call with its tool-result message.
 */
export interface LlmToolCall {
  readonly id: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
}

/** A tool's wire schema — what the model sees in its tool list (design D4). */
export interface LlmToolSchema {
  readonly name: string;
  readonly description: string;
  /** JSON Schema for the tool's input. */
  readonly inputSchema: Record<string, unknown>;
}

/**
 * One message of an LLM conversation, in the protocol-agnostic shape (design
 * D1). `toolCalls` rides an assistant message; `toolCallId` binds a `tool`
 * message to the call it answers.
 */
export interface LlmChatMessage {
  readonly role: "system" | "user" | "assistant" | "tool";
  readonly content: string;
  readonly toolCalls?: readonly LlmToolCall[];
  readonly toolCallId?: string;
}

/** Token usage reported by the endpoint, when it reports any (design D1). */
export interface LlmUsage {
  readonly promptTokens: number | null;
  readonly completionTokens: number | null;
}

/**
 * The streaming event union (design D1): `text-delta` (incremental response
 * text), `tool-call` (a requested tool call), and `done` (the completion
 * signal, carrying usage and — on failure — a non-sensitive error). A
 * mid-stream failure emits `done` with `error` set and closes the stream
 * (design D7).
 */
export type LlmStreamEvent =
  | { readonly type: "text-delta"; readonly text: string }
  | { readonly type: "tool-call"; readonly call: LlmToolCall }
  | { readonly type: "done"; readonly usage: LlmUsage | null; readonly error: string | null };

/**
 * One completion request (design D1): the message history, the permitted tool
 * schemas, the model, and the resolved API key. The base URL and protocol
 * live on the adapter (selected from the provider's `protocol`), not here —
 * the use case stays protocol-agnostic.
 */
export interface LlmRequest {
  readonly model: string;
  readonly messages: readonly LlmChatMessage[];
  readonly tools: readonly LlmToolSchema[];
  /** The resolved API key (from the credential store); null for keyless endpoints. */
  readonly apiKey: string | null;
}

/**
 * The LLM boundary (design D1): one streaming chat completion. The port
 * performs ONE completion — the tool loop and its iteration cap live in the
 * use case (design D2). Implementations are the three protocol adapters
 * (OpenAI-compatible, Anthropic, Gemini), selected by the provider's
 * protocol.
 */
export interface LlmPort {
  stream(req: LlmRequest): AsyncIterable<LlmStreamEvent>;
}

/**
 * Builds the protocol adapter for a provider (design D1). The composition
 * root injects the infrastructure factory; the use cases (connection check,
 * chat) depend on this type, never on the adapter classes.
 */
export type LlmAdapterFactory = (
  provider: Pick<LlmProvider, "baseUrl" | "protocol">,
) => LlmPort;

/**
 * Persistence for LLM provider records (design D6). Records carry
 * NON-SECRET config only — the API key lives in the credential store,
 * referenced by `credentialRef`; no read ever returns a key.
 */
export interface LlmProviderRepository {
  create(provider: LlmProvider): Promise<LlmProvider>;
  getById(id: string): Promise<LlmProvider | null>;
  /** All providers, oldest first (the selectable list). */
  list(): Promise<LlmProvider[]>;
  update(provider: LlmProvider): Promise<LlmProvider>;
  delete(id: string): Promise<void>;
}

/**
 * Persistence for permission override rows (design D3). A row is
 * `(surface, providerId, scope, granted)` with at most one of `surface` /
 * `providerId` set; the unique layer key is `(COALESCE(surface), COALESCE(providerId), scope)`.
 */
export interface LlmPermissionRepository {
  /** Inserts or updates the row for the (surface, providerId, scope) layer. */
  upsert(permission: LlmPermission): Promise<LlmPermission>;
  /** All override rows across every layer. */
  list(): Promise<LlmPermission[]>;
  /** Removes one override row; true if a row was removed. */
  delete(id: string): Promise<boolean>;
}

/**
 * Persistence for assistant conversations and messages (design D9). History
 * is per-user and clearable; conversations carry the account context they
 * started with.
 */
export interface ChatRepository {
  createConversation(conversation: ChatConversation): Promise<ChatConversation>;
  getConversation(id: string): Promise<ChatConversation | null>;
  /** Conversations, most recently updated first. */
  listConversations(limit?: number): Promise<ChatConversation[]>;
  updateConversation(conversation: ChatConversation): Promise<ChatConversation>;
  /** Deletes a conversation and its messages (cascade). */
  deleteConversation(id: string): Promise<void>;
  /** Removes ALL conversations and messages (the clear-history control). */
  clearHistory(): Promise<void>;
  addMessage(message: ChatMessage): Promise<ChatMessage>;
  /** One conversation's messages, oldest first (the replay order). */
  listMessages(conversationId: string): Promise<ChatMessage[]>;
}

/**
 * The LLM API-key credential store (design D6): keys live OUTSIDE ordinary
 * tables, under the same credential-storage discipline as other secrets
 * (0600 files). `ref` is the opaque reference a provider record carries.
 */
export interface LlmCredentialStore {
  /** Stores the key under `ref` (0600), replacing any previous value. */
  store(ref: string, apiKey: string): Promise<void>;
  /** Reads the key under `ref`; null when absent. */
  read(ref: string): Promise<string | null>;
  /** Deletes the key under `ref`; no-op when absent. */
  delete(ref: string): Promise<void>;
}
