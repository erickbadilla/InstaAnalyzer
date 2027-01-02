import { t, type Static } from "elysia";

/**
 * Request/response schemas for the API. These are the source of the Eden-T
 * type inference in the dashboard — keep them in lockstep with the domain
 * and application types.
 */

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------

export const accountSchema = t.Object({
  id: t.String(),
  displayName: t.String(),
  instagramUsername: t.Union([t.String(), t.Null()]),
  isPrivate: t.Union([t.Boolean(), t.Null()]),
  createdAt: t.String(),
  updatedAt: t.String(),
});
export type AccountDto = Static<typeof accountSchema>;

export const profileSchema = t.Object({
  id: t.String(),
  username: t.String(),
  displayName: t.Union([t.String(), t.Null()]),
  profilePicUrl: t.Union([t.String(), t.Null()]),
  isPrivate: t.Union([t.Boolean(), t.Null()]),
  lastSeenAt: t.Union([t.String(), t.Null()]),
});
export type ProfileDto = Static<typeof profileSchema>;

export const snapshotSchema = t.Object({
  id: t.String(),
  accountId: t.String(),
  source: t.UnionEnum(["instagram_export", "browser", "manual"]),
  sourceLabel: t.String(),
  capturedAt: t.String(),
  followerCount: t.Number(),
  followingCount: t.Number(),
  createdAt: t.String(),
});
export type SnapshotDto = Static<typeof snapshotSchema>;

export const relationshipCountsSchema = t.Object({
  followers: t.Number(),
  following: t.Number(),
  mutual: t.Number(),
  notFollowingBack: t.Number(),
  fans: t.Number(),
});
export type RelationshipCountsDto = Static<typeof relationshipCountsSchema>;

export const importRecordSchema = t.Object({
  id: t.String(),
  accountId: t.String(),
  sourceFileName: t.String(),
  sourceFormat: t.UnionEnum(["instagram_data", "browser_session"]),
  snapshotId: t.String(),
  recordCount: t.Number(),
  validCount: t.Number(),
  invalidCount: t.Number(),
  duplicateCount: t.Number(),
  importedAt: t.String(),
});
export type ImportRecordDto = Static<typeof importRecordSchema>;

export const operationType = t.UnionEnum([
  "UNFOLLOW_ACCOUNT",
  "REMOVE_FOLLOWER",
  "HIDE_STORY_FROM_ACCOUNT",
  "HIDE_STORY_FROM_SELECTION",
  "SHOW_STORY_TO_ACCOUNT",
  "SHOW_STORY_TO_SELECTION",
  "APPLY_CLOSE_FRIENDS_SELECTION",
  "BLOCK_ACCOUNT",
  "UNBLOCK_ACCOUNT",
]);
export const operationStatus = t.UnionEnum([
  "draft",
  "ready",
  "awaiting_confirmation",
  "awaiting_user_action",
  "running",
  "paused",
  "completed",
  "partially_completed",
  "failed",
  "cancelled",
  "unsupported",
]);
export const verificationStatus = t.UnionEnum([
  "unverified",
  "user_confirmed",
  "externally_verified",
]);

/**
 * Request-side enum filters.
 *
 * Elysia 1.4.x's `t.UnionEnum` codec substitutes the *first* member when a
 * key is missing — for optional keys it silently filters the list, and for
 * required keys it silently accepts an absent field instead of returning a
 * 422. A `Union` of `Literal`s validates the identical member set without the
 * substitution: a missing key stays missing, a wrong value is a 422.
 *
 * Response schemas keep `t.UnionEnum`: responses are always complete, so the
 * substitution quirk cannot fire. (Verified against elysia 1.4.32.)
 */
export const operationTypeFilter = t.Union([
  t.Literal("UNFOLLOW_ACCOUNT"),
  t.Literal("REMOVE_FOLLOWER"),
  t.Literal("HIDE_STORY_FROM_ACCOUNT"),
  t.Literal("HIDE_STORY_FROM_SELECTION"),
  t.Literal("SHOW_STORY_TO_ACCOUNT"),
  t.Literal("SHOW_STORY_TO_SELECTION"),
  t.Literal("APPLY_CLOSE_FRIENDS_SELECTION"),
  t.Literal("BLOCK_ACCOUNT"),
  t.Literal("UNBLOCK_ACCOUNT"),
]);
export const operationStatusFilter = t.Union([
  t.Literal("draft"),
  t.Literal("ready"),
  t.Literal("awaiting_confirmation"),
  t.Literal("awaiting_user_action"),
  t.Literal("running"),
  t.Literal("paused"),
  t.Literal("completed"),
  t.Literal("partially_completed"),
  t.Literal("failed"),
  t.Literal("cancelled"),
  t.Literal("unsupported"),
]);

export const operationSchema = t.Object({
  id: t.String(),
  accountId: t.String(),
  type: operationType,
  status: operationStatus,
  verificationStatus: verificationStatus,
  title: t.String(),
  /**
   * Opaque, application-owned metadata (the CF apply's preview diff and
   * linked privacy list live here). Kept deliberately loose: it is data for
   * the consent UI, not a contract the API interprets.
   */
  payload: t.Record(t.String(), t.Unknown()),
  createdAt: t.String(),
  updatedAt: t.String(),
  startedAt: t.Union([t.String(), t.Null()]),
  completedAt: t.Union([t.String(), t.Null()]),
});
export type OperationDto = Static<typeof operationSchema>;

export const operationItemSchema = t.Object({
  id: t.String(),
  operationId: t.String(),
  profileId: t.String(),
  username: t.Union([t.String(), t.Null()]),
  displayName: t.Union([t.String(), t.Null()]),
  profilePicUrl: t.Union([t.String(), t.Null()]),
  status: t.UnionEnum([
    "pending",
    "running",
    "completed",
    "failed",
    "skipped",
    "cancelled",
    "unsupported",
  ]),
  verificationStatus: verificationStatus,
  attempts: t.Number(),
  lastError: t.Union([t.String(), t.Null()]),
  updatedAt: t.String(),
});
export type OperationItemDto = Static<typeof operationItemSchema>;

export const privacyListSchema = t.Object({
  id: t.String(),
  accountId: t.String(),
  name: t.String(),
  kind: t.UnionEnum(["story_exclusion", "story_inclusion", "close_friends"]),
  description: t.Union([t.String(), t.Null()]),
  createdAt: t.String(),
  updatedAt: t.String(),
});
export type PrivacyListDto = Static<typeof privacyListSchema>;

export const browserStateSchema = t.Object({
  phase: t.UnionEnum(["closed", "starting", "active", "restricted", "error"]),
  message: t.Union([t.String(), t.Null()]),
  /** Whether the user is logged in; null when there is no open session. */
  loggedIn: t.Union([t.Boolean(), t.Null()]),
});
export type BrowserStateDto = Static<typeof browserStateSchema>;

export const browserCollectStatusSchema = t.Object({
  state: t.UnionEnum(["idle", "running", "done", "not_logged_in", "restricted", "error"]),
  message: t.Union([t.String(), t.Null()]),
  fresh: t.Boolean(),
  startedAt: t.Union([t.String(), t.Null()]),
  jobId: t.Union([t.Number(), t.Null()]),
  followers: t.Union([t.Number(), t.Null()]),
  following: t.Union([t.Number(), t.Null()]),
  /** Rows read from the blocked-accounts page (ADR 0023); null when the run does not collect it. */
  blocked: t.Union([t.Number(), t.Null()]),
  followersTotal: t.Union([t.Number(), t.Null()]),
  followingTotal: t.Union([t.Number(), t.Null()]),
});
export type BrowserCollectStatusDto = Static<typeof browserCollectStatusSchema>;

/**
 * One supervised action's outcome, as reported by the browser agent.
 * `stateBefore`/`stateAfter` stay loose strings: the agent is a co-process,
 * and a layout change on Instagram may yield a state this schema never saw.
 */
export const browserActionResultSchema = t.Object({
  profileId: t.String(),
  username: t.String(),
  outcome: t.UnionEnum([
    "succeeded",
    "already_done",
    "failed",
    "restricted",
    "not_found",
    "not_logged_in",
  ]),
  verified: t.Boolean(),
  stateBefore: t.Union([t.String(), t.Null()]),
  stateAfter: t.Union([t.String(), t.Null()]),
  message: t.Union([t.String(), t.Null()]),
});
export type BrowserActionResultDto = Static<typeof browserActionResultSchema>;

export const browserActionStatusSchema = t.Object({
  state: t.UnionEnum([
    "idle",
    "running",
    "done",
    "cancelled",
    "restricted",
    "not_logged_in",
    "error",
  ]),
  message: t.Union([t.String(), t.Null()]),
  startedAt: t.Union([t.String(), t.Null()]),
  runId: t.Union([t.Number(), t.Null()]),
  total: t.Union([t.Number(), t.Null()]),
  finished: t.Union([t.Number(), t.Null()]),
  results: t.Array(browserActionResultSchema),
});
export type BrowserActionStatusDto = Static<typeof browserActionStatusSchema>;

export const capabilitySchema = t.Object({
  supported: t.Boolean(),
  mode: t.UnionEnum(["authorized_api", "supervised", "user_guided", "unsupported"]),
  description: t.String(),
});
export type CapabilityDto = Static<typeof capabilitySchema>;

export const capabilitiesSchema = t.Object({
  unfollow: capabilitySchema,
  removeFollower: capabilitySchema,
  hideStoryFromSelection: capabilitySchema,
  showStoryToSelection: capabilitySchema,
  applyCloseFriendsSelection: capabilitySchema,
  blockAccount: capabilitySchema,
  unblockAccount: capabilitySchema,
});
export type CapabilitiesDto = Static<typeof capabilitiesSchema>;

export const browserCollectResultSchema = t.Object({
  fresh: t.Boolean(),
  status: browserCollectStatusSchema,
  snapshot: t.Union([snapshotSchema, t.Null()]),
  import: t.Union([importRecordSchema, t.Null()]),
});
export type BrowserCollectResultDto = Static<typeof browserCollectResultSchema>;

// ---------------------------------------------------------------------------
// Composed responses
// ---------------------------------------------------------------------------

export const healthSchema = t.Object({
  status: t.Literal("ok"),
  version: t.String(),
  schemaVersion: t.Number(),
  time: t.String(),
});
export type HealthDto = Static<typeof healthSchema>;

export const analysisSchema = t.Object({
  snapshot: snapshotSchema,
  counts: relationshipCountsSchema,
});
export type AnalysisDto = Static<typeof analysisSchema>;

export const profileViewRowSchema = t.Object({
  profileId: t.String(),
  username: t.String(),
  displayName: t.Union([t.String(), t.Null()]),
  profilePicUrl: t.Union([t.String(), t.Null()]),
  isPrivate: t.Union([t.Boolean(), t.Null()]),
  usernameAtCapture: t.String(),
  relationship: t.UnionEnum(["mutual", "fan", "not-following-back", "none"]),
});
export type ProfileViewRowDto = Static<typeof profileViewRowSchema>;

export const relationshipViewSchema = t.Object({
  snapshot: snapshotSchema,
  total: t.Number(),
  rows: t.Array(profileViewRowSchema),
  counts: relationshipCountsSchema,
});
export type RelationshipViewDto = Static<typeof relationshipViewSchema>;

/**
 * The blocked-accounts list (the unblock picker's data source, ADR 0023):
 * the `blocked` entries of the account's latest snapshot. Same row shape as
 * the relationship views minus the derived badge (blocking is its own
 * state, never a relationship bucket).
 */
export const blockedListSchema = t.Object({
  snapshot: snapshotSchema,
  total: t.Number(),
  rows: t.Array(
    t.Object({
      profileId: t.String(),
      username: t.String(),
      displayName: t.Union([t.String(), t.Null()]),
      profilePicUrl: t.Union([t.String(), t.Null()]),
      isPrivate: t.Union([t.Boolean(), t.Null()]),
      usernameAtCapture: t.String(),
    }),
  ),
});
export type BlockedListDto = Static<typeof blockedListSchema>;

export const operationDetailSchema = t.Object({
  operation: operationSchema,
  /** Whole-operation item count (independent of the page). */
  total: t.Number(),
  page: t.Number(),
  pageSize: t.Number(),
  /** Whole-operation status aggregates for the progress bar and confirm count. */
  completed: t.Number(),
  unsupported: t.Number(),
  items: t.Array(operationItemSchema),
});
export type OperationDetailDto = Static<typeof operationDetailSchema>;

export const comparedProfileRowSchema = t.Object({
  profileId: t.String(),
  username: t.Union([t.String(), t.Null()]),
  displayName: t.Union([t.String(), t.Null()]),
  usernameInOlder: t.Union([t.String(), t.Null()]),
  usernameInNewer: t.Union([t.String(), t.Null()]),
});
export type ComparedProfileRowDto = Static<typeof comparedProfileRowSchema>;

/** Gained/lost membership for ONE relationship direction (per-kind, never merged). */
export const comparedKindDiffSchema = t.Object({
  gained: t.Array(comparedProfileRowSchema),
  lost: t.Array(comparedProfileRowSchema),
  unchangedCount: t.Number(),
});
export type ComparedKindDiffDto = Static<typeof comparedKindDiffSchema>;

export const compareSnapshotsResultSchema = t.Object({
  older: snapshotSchema,
  newer: snapshotSchema,
  followers: comparedKindDiffSchema,
  following: comparedKindDiffSchema,
});
export type CompareSnapshotsResultDto = Static<typeof compareSnapshotsResultSchema>;

// Follower movement (ADR 0016, spec §11.5): derived on demand from the two most
// recent snapshots, per kind. Responses are always complete, so `UnionEnum`
// is safe here (the missing-key substitution quirk only bites request schemas).

export const movementProfileRowSchema = t.Object({
  profileId: t.String(),
  username: t.Union([t.String(), t.Null()]),
  displayName: t.Union([t.String(), t.Null()]),
});
export type MovementProfileRowDto = Static<typeof movementProfileRowSchema>;

export const movementKindSchema = t.Object({
  gained: t.Array(movementProfileRowSchema),
  lost: t.Array(movementProfileRowSchema),
});
export type MovementKindDto = Static<typeof movementKindSchema>;

export const movementTrendPointSchema = t.Object({
  snapshotId: t.String(),
  capturedAt: t.String(),
  source: t.UnionEnum(["instagram_export", "browser", "manual"]),
  sourceLabel: t.String(),
  followerCount: t.Number(),
  followingCount: t.Number(),
});
export type MovementTrendPointDto = Static<typeof movementTrendPointSchema>;

export const followerMovementSchema = t.Object({
  accountId: t.String(),
  hasPair: t.Boolean(),
  newer: t.Union([snapshotSchema, t.Null()]),
  older: t.Union([snapshotSchema, t.Null()]),
  followers: movementKindSchema,
  following: movementKindSchema,
  unfollowCandidates: t.Array(t.String()),
  removeFollowerCandidates: t.Array(t.String()),
  trend: t.Array(movementTrendPointSchema),
});
export type FollowerMovementDto = Static<typeof followerMovementSchema>;

// Watchtower change digest (spec `watchtower`): derived on demand from the two
// most recent snapshots, never stored (ADR 0016). The only stored state is the
// lightweight surfacing marker. `hasPair: false` is the honest "no pair to
// diff" signal — distinct from a pair with empty gained/lost lists ("no
// changes"). Responses are always complete, so `UnionEnum` is safe here.

/** One of the two snapshots the digest diffs, labelled for staleness. */
export const changeDigestSnapshotRefSchema = t.Object({
  id: t.String(),
  capturedAt: t.String(),
});
export type ChangeDigestSnapshotRefDto = Static<typeof changeDigestSnapshotRefSchema>;

/** A tracked target's movement summary inside the digest. */
export const changeDigestTrackedTargetSchema = t.Object({
  targetId: t.String(),
  username: t.String(),
  /** False when the target has fewer than two scan snapshots. */
  hasPair: t.Boolean(),
  followerDelta: t.Number(),
  followingDelta: t.Number(),
});
export type ChangeDigestTrackedTargetDto = Static<typeof changeDigestTrackedTargetSchema>;

/**
 * One actionable segment the watchtower suggests. Triggering it is propose-only
 * (ADR 0013): the dashboard creates a draft operation (`awaiting_confirmation`)
 * for the shown segment; the user confirms and the supervised run performs it.
 */
export const changeDigestActionSchema = t.Object({
  type: t.UnionEnum(["UNFOLLOW_ACCOUNT", "REMOVE_FOLLOWER"]),
  profileIds: t.Array(t.String()),
  /** The specific proposal the button names (e.g. "Unfollow these 3"). */
  label: t.String(),
});
export type ChangeDigestActionDto = Static<typeof changeDigestActionSchema>;

export const changeDigestSchema = t.Object({
  accountId: t.String(),
  /** False when the account has fewer than two snapshots (no pair to diff). */
  hasPair: t.Boolean(),
  newer: t.Union([changeDigestSnapshotRefSchema, t.Null()]),
  older: t.Union([changeDigestSnapshotRefSchema, t.Null()]),
  followers: movementKindSchema,
  following: movementKindSchema,
  tracked: t.Array(changeDigestTrackedTargetSchema),
  actions: t.Array(changeDigestActionSchema),
});
export type ChangeDigestDto = Static<typeof changeDigestSchema>;

export const movementPageSchema = t.Object({
  total: t.Number(),
  page: t.Number(),
  pageSize: t.Number(),
  rows: t.Array(movementProfileRowSchema),
});
export type MovementPageDto = Static<typeof movementPageSchema>;

export const privacySelectionPreviewSchema = t.Object({
  total: t.Number(),
  profileIds: t.Array(t.String()),
  sourceLabel: t.String(),
  capturedAt: t.Union([t.String(), t.Null()]),
});
export type PrivacySelectionPreviewDto = Static<typeof privacySelectionPreviewSchema>;

export const privacyListDetailSchema = t.Object({
  list: privacyListSchema,
  members: t.Array(profileSchema),
});
export type PrivacyListDetailDto = Static<typeof privacyListDetailSchema>;

// ---------------------------------------------------------------------------
// Story viewing (experimental, ADR 0024; spec `story-viewing`)
// ---------------------------------------------------------------------------

export const storyMediaType = t.UnionEnum(["image", "video"]);

/**
 * One captured story item. `tempPath` / `savedPath` are LOCAL paths only —
 * the signed fbcdn media URL never reaches the API (secret scanner).
 */
export const storyMediaSchema = t.Object({
  id: t.String(),
  accountId: t.String(),
  runId: t.String(),
  itemId: t.String(),
  author: t.Union([t.String(), t.Null()]),
  mediaType: storyMediaType,
  takenAt: t.Union([t.Number(), t.Null()]),
  tempPath: t.String(),
  savedPath: t.Union([t.String(), t.Null()]),
  createdAt: t.String(),
  updatedAt: t.String(),
});
export type StoryMediaDto = Static<typeof storyMediaSchema>;

export const storyMediaListSchema = t.Object({
  items: t.Array(storyMediaSchema),
});

/** The result of a delete-captured-stories call: how many rows were removed. */
export const storyMediaDeleteResultSchema = t.Object({
  deleted: t.Number(),
});

export const storyViewingOptInSchema = t.Object({
  enabled: t.Boolean(),
});

export const prepareStoryViewingBody = t.Object({
  accountId: t.String(),
  usernames: t.Array(t.String()),
});

export const preparedStoryViewingRunSchema = t.Object({
  runId: t.String(),
  accountId: t.String(),
  targets: t.Array(t.String()),
  tempDir: t.String(),
  consentMessage: t.String(),
});
export type PreparedStoryViewingRunDto = Static<typeof preparedStoryViewingRunSchema>;

export const executeStoryViewingBody = t.Object({
  accountId: t.String(),
  usernames: t.Array(t.String()),
  consent: t.Boolean(),
  runId: t.Optional(t.String()),
});

export const storyViewTargetResultSchema = t.Object({
  username: t.String(),
  opened: t.Boolean(),
  blockApplied: t.Boolean(),
  abortedCount: t.Number(),
  restricted: t.Boolean(),
  items: t.Array(storyMediaSchema),
  message: t.Union([t.String(), t.Null()]),
});

export const storyViewingResultSchema = t.Object({
  runId: t.String(),
  accountId: t.String(),
  results: t.Array(storyViewTargetResultSchema),
  stoppedEarly: t.Boolean(),
  message: t.String(),
});
export type StoryViewingResultDto = Static<typeof storyViewingResultSchema>;

export const saveStoryMediaBody = t.Object({
  destinationFolder: t.String(),
});

export const savedStoryMediaSchema = t.Object({
  id: t.String(),
  savedPath: t.Union([t.String(), t.Null()]),
});

/**
 * The result of the native folder picker: the chosen absolute folder path, or
 * `null` when the user cancelled the dialog.
 */
export const pickFolderResultSchema = t.Object({
  path: t.Union([t.String(), t.Null()]),
});

// ---------------------------------------------------------------------------
// Story tray scan (spec `story-tray-scan`)
// ---------------------------------------------------------------------------

/** One tray hit: a user with an active story (the tray's raw shape). */
export const storyTrayHitSchema = t.Object({
  username: t.String(),
  /** The tray user's pk; `""` when the DOM mirror carried no id. */
  userId: t.String(),
  /** Last-view timestamp of the reel; `0` = never seen. */
  seen: t.Number(),
  latestReelMedia: t.Union([t.Number(), t.Null()]),
  profilePicUrl: t.Union([t.String(), t.Null()]),
  rankedPosition: t.Union([t.Number(), t.Null()]),
});

/**
 * The cross-referenced, ephemeral result of one scan (design D2): held in
 * memory per account for the session, never persisted. `scannedAt` makes a
 * stale snapshot honest.
 */
export const storyTraySnapshotSchema = t.Object({
  accountId: t.String(),
  scannedAt: t.String(),
  hits: t.Array(storyTrayHitSchema),
  source: t.Union([t.Literal("ssr"), t.Literal("dom"), t.Literal("none")]),
  /** Tray hits BEFORE the following cross-reference (honest filtering). */
  totalTrayHits: t.Number(),
  message: t.Union([t.String(), t.Null()]),
});
export type StoryTraySnapshotDto = Static<typeof storyTraySnapshotSchema>;

/** The scan outcome: the fresh snapshot, or the challenge hard-stop report. */
export const storyTrayScanOutcomeSchema = t.Object({
  accountId: t.String(),
  restricted: t.Boolean(),
  snapshot: t.Union([storyTraySnapshotSchema, t.Null()]),
  message: t.String(),
});
export type StoryTrayScanOutcomeDto = Static<typeof storyTrayScanOutcomeSchema>;

/** The GET re-fetch: the held snapshot, or `null` when never scanned. */
export const storyTrayCurrentSchema = t.Object({
  snapshot: t.Union([storyTraySnapshotSchema, t.Null()]),
});
export type StoryTrayCurrentDto = Static<typeof storyTrayCurrentSchema>;

// ---------------------------------------------------------------------------
// Silent DM reading (spec `dm-reading`; ADR 0025)
// ---------------------------------------------------------------------------

export const dmReadingOptInSchema = t.Object({
  enabled: t.Boolean(),
});

export const prepareDmReadingBody = t.Object({
  accountId: t.String(),
  threadIds: t.Array(t.String()),
});

export const preparedDmReadingRunSchema = t.Object({
  runId: t.String(),
  accountId: t.String(),
  threadIds: t.Array(t.String()),
  consentMessage: t.String(),
});
export type PreparedDmReadingRunDto = Static<typeof preparedDmReadingRunSchema>;

export const executeDmReadingBody = t.Object({
  accountId: t.String(),
  threadIds: t.Array(t.String()),
  consent: t.Boolean(),
  runId: t.Optional(t.String()),
});

/**
 * One captured Direct message. `text` is SENSITIVE (design D10): it travels
 * only to the local DB + the read-only dashboard viewer — never to logs.
 */
export const dmMessageSchema = t.Object({
  id: t.String(),
  accountId: t.String(),
  threadId: t.String(),
  messageId: t.String(),
  sender: t.String(),
  text: t.String(),
  timestampMs: t.Union([t.Number(), t.Null()]),
  capturedAt: t.String(),
  /**
   * The emoji reactions on the message (the node's `reactions` array —
   * `{emoji, senderFbid}` each). Empty when the message carries none. The
   * viewer aggregates them by emoji for display.
   */
  reactions: t.Array(
    t.Object({
      emoji: t.String(),
      senderFbid: t.String(),
    }),
  ),
  /**
   * The media kind when the message carried media: "image" (an `xma` preview
   * thumbnail or an `animated_media` WebP) or "audio" (a voice message), else
   * null. The viewer renders a thumbnail card / audio card accordingly.
   */
  mediaType: t.Union([t.String(), t.Null()]),
  /**
   * The LOCAL temp path of the downloaded media file (session-only; purged at
   * startup). Null when the message has no media or the download failed — the
   * viewer then shows a placeholder. The signed fbcdn URL never reaches this
   * field (secret scanner).
   */
  mediaTempPath: t.Union([t.String(), t.Null()]),
  /** The `xma` card title (`header_title_text`), when the preview carried one. */
  mediaTitle: t.Union([t.String(), t.Null()]),
  /**
   * The `xma` tap-through permalink (`target_url`) — the reel/GIF link the
   * viewer makes the preview card clickable to. A PUBLIC Instagram permalink
   * (the agent's host guard rejects anything else), so it is returned here;
   * null when the message has no preview or no safe link.
   */
  mediaTargetUrl: t.Union([t.String(), t.Null()]),
  /**
   * The voice message's waveform amplitudes (`waveform_data` — an array of
   * finite numbers, capped at 256 entries). Null when the message is not audio
   * or the data is malformed/absent (never fabricated). Message metadata (like
   * reactions) — the viewer renders the waveform bars from it.
   */
  audioWaveform: t.Union([t.Array(t.Number()), t.Null()]),
  /**
   * The voice message's playable duration in milliseconds
   * (`playable_duration_ms`). Null when the message is not audio or the value
   * is malformed/absent (never fabricated). Message metadata (like reactions).
   */
  audioDurationMs: t.Union([t.Number(), t.Null()]),
});
export type DmMessageDto = Static<typeof dmMessageSchema>;

export const dmMessageListSchema = t.Object({
  items: t.Array(dmMessageSchema),
});

/** The result of a delete-captured-messages call: how many rows were removed. */
export const dmMessagesDeleteResultSchema = t.Object({
  deleted: t.Number(),
});

/** One inbox thread (read-only discovery — no thread was opened). */
export const dmThreadSchema = t.Object({
  threadId: t.String(),
  participants: t.Array(t.String()),
  unread: t.Boolean(),
  /** Last-message preview text — sensitive (design D10), never logged. */
  preview: t.String(),
  lastActivityMs: t.Union([t.Number(), t.Null()]),
  isGroup: t.Boolean(),
  title: t.Union([t.String(), t.Null()]),
});

/** The read-only inbox-scan result (spec dm-reading). */
export const dmInboxScanResultSchema = t.Object({
  threads: t.Array(dmThreadSchema),
  source: t.Union([t.Literal("graphql-response"), t.Literal("none")]),
  restricted: t.Boolean(),
  message: t.Union([t.String(), t.Null()]),
});
export type DmInboxScanResultDto = Static<typeof dmInboxScanResultSchema>;

export const dmReadingThreadResultSchema = t.Object({
  threadId: t.String(),
  opened: t.Boolean(),
  blockApplied: t.Boolean(),
  abortedCount: t.Number(),
  restricted: t.Boolean(),
  messages: t.Array(dmMessageSchema),
  message: t.Union([t.String(), t.Null()]),
});

export const dmReadingResultSchema = t.Object({
  runId: t.String(),
  accountId: t.String(),
  results: t.Array(dmReadingThreadResultSchema),
  stoppedEarly: t.Boolean(),
  message: t.String(),
});
export type DmReadingResultDto = Static<typeof dmReadingResultSchema>;

// ---------------------------------------------------------------------------
// Account tracking (spec `account-tracking`)
// ---------------------------------------------------------------------------

/**
 * A tracked third-party target. `isPrivate` is the privacy state observed at
 * the last scan (null = never scanned; design D10). `addedFrom` is the
 * provenance the spec records.
 */
export const trackedTargetSchema = t.Object({
  id: t.String(),
  accountId: t.String(),
  username: t.String(),
  addedFrom: t.UnionEnum(["own_follower", "own_following", "manual"]),
  isPrivate: t.Union([t.Boolean(), t.Null()]),
  createdAt: t.String(),
  updatedAt: t.String(),
});
export type TrackedTargetDto = Static<typeof trackedTargetSchema>;

/** The add-target result: the target + whether it was newly created. */
export const addTrackedTargetResultSchema = t.Object({
  target: trackedTargetSchema,
  /** False when the username was already a target (the existing one is reported). */
  created: t.Boolean(),
});
export type AddTrackedTargetResultDto = Static<typeof addTrackedTargetResultSchema>;

/**
 * An immutable per-target snapshot. Each list carries its own scan status:
 * `scanned` (the member list was captured completely), `partial` (the list
 * was captured only partially — the platform's list modal lazy-loads a hard
 * cap of rows, so a bigger list can never be read completely; the rows that
 * WERE read are stored), or `not_scannable` (walled / blocked — the attempt
 * log carries the precise reason).
 */
export const trackedSnapshotSchema = t.Object({
  id: t.String(),
  targetId: t.String(),
  capturedAt: t.String(),
  followerCount: t.Number(),
  followingCount: t.Number(),
  followersStatus: t.UnionEnum(["scanned", "partial", "not_scannable"]),
  followingStatus: t.UnionEnum(["scanned", "partial", "not_scannable"]),
  createdAt: t.String(),
});
export type TrackedSnapshotDto = Static<typeof trackedSnapshotSchema>;

/** The honest failure reasons (a subset of the domain enum; null = success). */
export const trackedScanFailureReasonSchema = t.UnionEnum([
  "private_account",
  "rate_limited",
  "challenge",
  "not_found",
  "incomplete",
]);
export type TrackedScanFailureReasonDto = Static<typeof trackedScanFailureReasonSchema>;

/** One scan attempt — every attempt lands in the log, success or failure. */
export const trackedScanAttemptSchema = t.Object({
  id: t.String(),
  targetId: t.String(),
  startedAt: t.String(),
  finishedAt: t.String(),
  outcome: t.UnionEnum(["success", "partial", "failed"]),
  reason: t.Union([trackedScanFailureReasonSchema, t.Null()]),
});
export type TrackedScanAttemptDto = Static<typeof trackedScanAttemptSchema>;

/**
 * A target enriched with its latest persisted state — the dashboard's target
 * list shows the latest counts (from the latest snapshot) and the last-scan
 * status (from the latest attempt, including a failed scan's reason). Both
 * are null until the first scan stores them.
 */
export const trackedTargetSummarySchema = t.Object({
  target: trackedTargetSchema,
  latestSnapshot: t.Union([trackedSnapshotSchema, t.Null()]),
  latestAttempt: t.Union([trackedScanAttemptSchema, t.Null()]),
});
export type TrackedTargetSummaryDto = Static<typeof trackedTargetSummarySchema>;

/**
 * Live status of a tracked-target scan (mirrors `browserCollectStatusSchema`).
 * `reason` is the honest reason the scan did not fully succeed; `restrictedKind`
 * classifies a hard-stop.
 */
export const trackedScanStatusSchema = t.Object({
  state: t.UnionEnum(["idle", "running", "done", "not_logged_in", "restricted", "error"]),
  message: t.Union([t.String(), t.Null()]),
  fresh: t.Boolean(),
  startedAt: t.Union([t.String(), t.Null()]),
  jobId: t.Union([t.Number(), t.Null()]),
  username: t.Union([t.String(), t.Null()]),
  isPrivate: t.Union([t.Boolean(), t.Null()]),
  followersTotal: t.Union([t.Number(), t.Null()]),
  followingTotal: t.Union([t.Number(), t.Null()]),
  followers: t.Union([t.Number(), t.Null()]),
  following: t.Union([t.Number(), t.Null()]),
  reason: t.Union([trackedScanFailureReasonSchema, t.Null()]),
  restrictedKind: t.Union([t.UnionEnum(["challenge", "rate_limited"]), t.Null()]),
});
export type TrackedScanStatusDto = Static<typeof trackedScanStatusSchema>;

/**
 * The scan result: the live status + the stored snapshot (when the outcome
 * persisted one) + the logged attempt. `fresh` is false when the scan had
 * already completed (nothing re-ingested).
 */
export const trackedScanResultSchema = t.Object({
  fresh: t.Boolean(),
  status: trackedScanStatusSchema,
  snapshot: t.Union([trackedSnapshotSchema, t.Null()]),
  attempt: t.Union([trackedScanAttemptSchema, t.Null()]),
});
export type TrackedScanResultDto = Static<typeof trackedScanResultSchema>;

/**
 * One profile in a tracked movement list, enriched with the identity store:
 * the display name + the LOCAL avatar serve reference (`/api/avatars/...`) the
 * gained/lost lists render — never a signed CDN URL (design D9).
 */
export const trackedMovementProfileRowSchema = t.Object({
  profileId: t.String(),
  username: t.Union([t.String(), t.Null()]),
  displayName: t.Union([t.String(), t.Null()]),
  profilePicUrl: t.Union([t.String(), t.Null()]),
});
export type TrackedMovementProfileRowDto = Static<typeof trackedMovementProfileRowSchema>;

/**
 * Gained and lost rows for one relationship direction. `basis` labels what
 * the diff is based on: `"complete"` (both lists scanned — definitive
 * movement), `"captured"` (both have rows, at least one partial — NO member
 * diff: two partial captures are arbitrary subsets, so the gained/lost lists
 * are empty and the dashboard shows a partial-capture note + the
 * captured-vs-total counts instead), or `"none"` (the member lists were not
 * captured — counts-only / walled: the empty lists must NOT be read as "no
 * movement", the count deltas carry the signal). `capturedCount` is the newer
 * snapshot's captured row count for the kind (the dashboard pairs it with the
 * snapshot's header total).
 */
export const trackedMovementKindSchema = t.Object({
  gained: t.Array(trackedMovementProfileRowSchema),
  lost: t.Array(trackedMovementProfileRowSchema),
  basis: t.UnionEnum(["complete", "captured", "none"]),
  capturedCount: t.Number(),
});
export type TrackedMovementKindDto = Static<typeof trackedMovementKindSchema>;

/**
 * The on-demand movement view for one tracked target (design D2): the two most
 * recent snapshots, the per-kind gained/lost diff (profile-id keyed, so a
 * rename is not movement), and the count deltas.
 */
export const trackedMovementSchema = t.Object({
  targetId: t.String(),
  hasPair: t.Boolean(),
  newer: t.Union([trackedSnapshotSchema, t.Null()]),
  older: t.Union([trackedSnapshotSchema, t.Null()]),
  followers: trackedMovementKindSchema,
  following: trackedMovementKindSchema,
  followerDelta: t.Number(),
  followingDelta: t.Number(),
});
export type TrackedMovementDto = Static<typeof trackedMovementSchema>;

/** One point of a target's count trend (a snapshot's counts). */
export const trackedTrendPointSchema = t.Object({
  snapshotId: t.String(),
  capturedAt: t.String(),
  followerCount: t.Number(),
  followingCount: t.Number(),
});
export type TrackedTrendPointDto = Static<typeof trackedTrendPointSchema>;

/**
 * One captured member of a snapshot's list, enriched with the identity store:
 * the display name + the LOCAL avatar serve reference (`/api/avatars/...`) the
 * member row renders — never a signed CDN URL (design D9). The same row shape
 * as a movement row.
 */
export const trackedSnapshotMemberRowSchema = t.Object({
  profileId: t.String(),
  username: t.Union([t.String(), t.Null()]),
  displayName: t.Union([t.String(), t.Null()]),
  profilePicUrl: t.Union([t.String(), t.Null()]),
});
export type TrackedSnapshotMemberRowDto = Static<typeof trackedSnapshotMemberRowSchema>;

/**
 * One page of a snapshot's captured member list: the snapshot (carries the
 * per-list scan status — a `not_scannable` list has no rows), the total
 * matching rows (the pagination's denominator), and the page's rows.
 */
export const trackedSnapshotMembersSchema = t.Object({
  snapshot: trackedSnapshotSchema,
  total: t.Number(),
  rows: t.Array(trackedSnapshotMemberRowSchema),
});
export type TrackedSnapshotMembersDto = Static<typeof trackedSnapshotMembersSchema>;

// ---------------------------------------------------------------------------
// Remote access (spec `remote-access`)
// ---------------------------------------------------------------------------

/** A paired device (design D3). The credential hash never leaves the repo. */
export const pairedDeviceSchema = t.Object({
  id: t.String(),
  label: t.String(),
  createdAt: t.String(),
  lastSeenAt: t.Union([t.String(), t.Null()]),
  revokedAt: t.Union([t.String(), t.Null()]),
});
export type PairedDeviceDto = Static<typeof pairedDeviceSchema>;

/** A one-time pairing session: the short token + its expiry (design D4). */
export const pairingSessionSchema = t.Object({
  token: t.String(),
  expiresAt: t.String(),
});
export type PairingSessionDto = Static<typeof pairingSessionSchema>;

/** The claim result: the paired device + the plaintext credential, shown once. */
export const pairingClaimResultSchema = t.Object({
  device: pairedDeviceSchema,
  credential: t.String(),
});
export type PairingClaimResultDto = Static<typeof pairingClaimResultSchema>;

/** The paired-device list (spec: list with last-seen time). */
export const pairedDeviceListSchema = t.Object({
  devices: t.Array(pairedDeviceSchema),
});
export type PairedDeviceListDto = Static<typeof pairedDeviceListSchema>;

/** The revoke result: whether a credential was actually invalidated. */
export const revokeResultSchema = t.Object({
  revoked: t.Boolean(),
});
export type RevokeResultDto = Static<typeof revokeResultSchema>;

/** Live Tailscale detection (design D2): the state the wizard renders. */
export const tailscaleStatusSchema = t.Object({
  state: t.UnionEnum(["not_installed", "not_running", "needs_login", "connected"]),
  hostname: t.Union([t.String(), t.Null()]),
  addresses: t.Array(t.String()),
  message: t.Union([t.String(), t.Null()]),
});
export type TailscaleStatusDto = Static<typeof tailscaleStatusSchema>;

/**
 * The remote-access status (design D1/D2): the persisted enabled state +
 * live Tailscale detection + whether `tailscale serve` is actually proxying.
 */
export const remoteAccessStatusSchema = t.Object({
  enabled: t.Boolean(),
  tailscale: tailscaleStatusSchema,
  hostname: t.Union([t.String(), t.Null()]),
  serving: t.Boolean(),
});
export type RemoteAccessStatusDto = Static<typeof remoteAccessStatusSchema>;

/**
 * The VAPID public key (design D6): the PWA embeds it to subscribe (the
 * browser's PushManager needs it). The PUBLIC key is the only key material
 * that leaves the host — the private key signs push requests server-side only.
 */
export const vapidPublicKeySchema = t.Object({
  publicKey: t.String(),
});
export type VapidPublicKeyDto = Static<typeof vapidPublicKeySchema>;

/** The subscribe result: the stored subscription's id (keys are never echoed). */
export const pushSubscribeResultSchema = t.Object({
  id: t.String(),
});
export type PushSubscribeResultDto = Static<typeof pushSubscribeResultSchema>;

/** The unsubscribe result: whether a subscription was actually removed. */
export const pushUnsubscribeResultSchema = t.Object({
  removed: t.Boolean(),
});
export type PushUnsubscribeResultDto = Static<typeof pushUnsubscribeResultSchema>;

/** Generic error envelope for every non-2xx response. */
export const errorSchema = t.Object({
  error: t.Object({
    code: t.String(),
    message: t.String(),
    details: t.Optional(t.Record(t.String(), t.Unknown())),
  }),
});
export type ErrorDto = Static<typeof errorSchema>;

/**
 * The full set of error statuses the error plugin can produce.
 *
 * Elysia has no global error-response schema, so every route spreads this
 * map into its own `response` declaration. That keeps the Eden-T client
 * honest: every route's `error` union covers everything the server can
 * actually send.
 */
export const errorResponses = {
  400: errorSchema,
  401: errorSchema,
  403: errorSchema,
  404: errorSchema,
  405: errorSchema,
  409: errorSchema,
  422: errorSchema,
  500: errorSchema,
  503: errorSchema,
} as const;

// ---------------------------------------------------------------------------
// Shared request fragments
// ---------------------------------------------------------------------------

// `Union` of literals (not `UnionEnum`): `viewName` backs a request body
// field, where the UnionEnum missing-key substitution would apply a silent
// default. `Static` is unchanged, so the Eden-T client types are identical.
export const viewName = t.Union([
  t.Literal("followers"),
  t.Literal("following"),
  t.Literal("notFollowingBack"),
  t.Literal("fans"),
  t.Literal("mutual"),
]);
export type ViewNameDto = Static<typeof viewName>;
// `Union` of literals rather than `UnionEnum`: this backs a *request*
// parameter (the relationships query), where the UnionEnum missing-key
// substitution would otherwise apply the first member as a silent default.
export const sortDirection = t.Union([t.Literal("asc"), t.Literal("desc")]);

export const viewSelectionSchema = t.Object({
  snapshotId: t.String(),
  view: viewName,
  total: t.Number(),
  profileIds: t.Array(t.String()),
});
export type ViewSelectionDto = Static<typeof viewSelectionSchema>;
export const accountIdParam = t.Object({ id: t.String() });
export const snapshotIdParam = t.Object({ id: t.String() });

// ---------------------------------------------------------------------------
// AI assistant (ADR 0029; specs `ai-providers` / `ai-permissions` / `ai-chat`)
// ---------------------------------------------------------------------------

// Request-side enums use a `Union` of `Literal`s (not `t.UnionEnum`): the
// UnionEnum codec substitutes the first member for a missing key, which would
// silently accept an absent protocol/scope/preset instead of a 422. Response
// schemas keep `t.UnionEnum` (responses are always complete).

/** The three supported LLM wire protocols (request side). */
export const llmProtocol = t.Union([
  t.Literal("openai-compatible"),
  t.Literal("anthropic"),
  t.Literal("gemini"),
]);
export type LlmProtocolDto = Static<typeof llmProtocol>;

/**
 * A provider view. The API key is NEVER here — only whether one is stored
 * (`keyConfigured`), per spec `ai-providers` ("key is never echoed back").
 */
export const llmProviderSchema = t.Object({
  id: t.String(),
  name: t.String(),
  baseUrl: t.String(),
  protocol: t.UnionEnum(["openai-compatible", "anthropic", "gemini"]),
  model: t.String(),
  keyConfigured: t.Boolean(),
  createdAt: t.String(),
  updatedAt: t.String(),
});
export type LlmProviderDto = Static<typeof llmProviderSchema>;

export const llmProviderListSchema = t.Object({ items: t.Array(llmProviderSchema) });
export type LlmProviderListDto = Static<typeof llmProviderListSchema>;

/**
 * Save a provider. `apiKey`: a non-empty string stores/replaces the key;
 * `null` clears any stored key; absent leaves it unchanged. The key travels
 * IN this request body only — it is stored in the credential store and never
 * returned by any read.
 */
export const saveLlmProviderBody = t.Object({
  name: t.String(),
  baseUrl: t.String(),
  protocol: llmProtocol,
  model: t.String(),
  apiKey: t.Optional(t.Union([t.String(), t.Null()])),
});
export type SaveLlmProviderBodyDto = Static<typeof saveLlmProviderBody>;

/** The connection-check result (success, or a specific failure reason). */
export const llmConnectionCheckSchema = t.Object({
  ok: t.Boolean(),
  reason: t.Union([t.String(), t.Null()]),
});
export type LlmConnectionCheckDto = Static<typeof llmConnectionCheckSchema>;

/** The permission-scope catalog (request side; the granular toggles). */
export const llmPermissionScope = t.Union([
  t.Literal("read.analytics"),
  t.Literal("read.relationships"),
  t.Literal("read.profiles"),
  t.Literal("read.snapshots"),
  t.Literal("read.operations"),
  t.Literal("read.privacy"),
  t.Literal("read.tracking"),
  t.Literal("read.dms"),
  t.Literal("read.story_media"),
  t.Literal("action.scans"),
  t.Literal("action.browser_session"),
  t.Literal("action.local_deletes"),
  t.Literal("action.instagram_changes"),
]);
export type LlmPermissionScopeDto = Static<typeof llmPermissionScope>;

/** The permission presets (request side). */
export const llmPermissionPreset = t.Union([
  t.Literal("read_only"),
  t.Literal("read_and_scans"),
  t.Literal("full"),
]);
export type LlmPermissionPresetDto = Static<typeof llmPermissionPreset>;

/** One permission override row. */
export const llmPermissionSchema = t.Object({
  id: t.String(),
  surface: t.Union([t.String(), t.Null()]),
  providerId: t.Union([t.String(), t.Null()]),
  scope: t.UnionEnum([
    "read.analytics",
    "read.relationships",
    "read.profiles",
    "read.snapshots",
    "read.operations",
    "read.privacy",
    "read.tracking",
    "read.dms",
    "read.story_media",
    "action.scans",
    "action.browser_session",
    "action.local_deletes",
    "action.instagram_changes",
  ]),
  granted: t.Boolean(),
});
export type LlmPermissionDto = Static<typeof llmPermissionSchema>;

/**
 * The permissions view: the effective grant per scope (provider > surface >
 * global > defaults) plus the raw override rows (Settings shows which layers
 * hold overrides).
 */
export const llmPermissionsViewSchema = t.Object({
  effective: t.Record(t.String(), t.Boolean()),
  rows: t.Array(llmPermissionSchema),
});
export type LlmPermissionsViewDto = Static<typeof llmPermissionsViewSchema>;

/**
 * Set one permission override. At most one of `surface` / `providerId` is set
 * (the layer invariant, design D3); the use case refuses both.
 */
export const setLlmPermissionBody = t.Object({
  surface: t.Optional(t.Union([t.String(), t.Null()])),
  providerId: t.Optional(t.Union([t.String(), t.Null()])),
  scope: llmPermissionScope,
  granted: t.Boolean(),
});
export type SetLlmPermissionBodyDto = Static<typeof setLlmPermissionBody>;

/** Apply a preset at one layer (defaults to the global layer). */
export const applyLlmPermissionPresetBody = t.Object({
  preset: llmPermissionPreset,
  surface: t.Optional(t.Union([t.String(), t.Null()])),
  providerId: t.Optional(t.Union([t.String(), t.Null()])),
});
export type ApplyLlmPermissionPresetBodyDto = Static<typeof applyLlmPermissionPresetBody>;

/** One tool call the assistant requested (persisted on the assistant message). */
export const chatToolCallSchema = t.Object({
  id: t.String(),
  name: t.String(),
  args: t.Record(t.String(), t.Unknown()),
});
export type ChatToolCallDto = Static<typeof chatToolCallSchema>;

/** One persisted chat message (user / assistant / tool). */
export const chatMessageSchema = t.Object({
  id: t.String(),
  conversationId: t.String(),
  role: t.UnionEnum(["user", "assistant", "tool"]),
  content: t.String(),
  toolCalls: t.Union([t.Array(chatToolCallSchema), t.Null()]),
  toolCallId: t.Union([t.String(), t.Null()]),
  createdAt: t.String(),
});
export type ChatMessageDto = Static<typeof chatMessageSchema>;

/** A conversation (provider + account context it started with). */
export const chatConversationSchema = t.Object({
  id: t.String(),
  providerId: t.Union([t.String(), t.Null()]),
  accountId: t.Union([t.String(), t.Null()]),
  title: t.String(),
  createdAt: t.String(),
  updatedAt: t.String(),
});
export type ChatConversationDto = Static<typeof chatConversationSchema>;

export const chatConversationListSchema = t.Object({
  items: t.Array(chatConversationSchema),
});
export type ChatConversationListDto = Static<typeof chatConversationListSchema>;

/** A conversation with its full message history (oldest first). */
export const chatConversationDetailSchema = t.Object({
  conversation: chatConversationSchema,
  messages: t.Array(chatMessageSchema),
});
export type ChatConversationDetailDto = Static<typeof chatConversationDetailSchema>;

/** Create a conversation (select the provider; the account context is optional). */
export const createConversationBody = t.Object({
  providerId: t.String(),
  accountId: t.Optional(t.Union([t.String(), t.Null()])),
  title: t.Optional(t.String()),
});
export type CreateConversationBodyDto = Static<typeof createConversationBody>;

/** Update a conversation (title / provider / account context). */
export const updateConversationBody = t.Object({
  title: t.Optional(t.String()),
  providerId: t.Optional(t.Union([t.String(), t.Null()])),
  accountId: t.Optional(t.Union([t.String(), t.Null()])),
});
export type UpdateConversationBodyDto = Static<typeof updateConversationBody>;

/** Send one chat message (the SSE endpoint streams the response). */
export const chatMessageBody = t.Object({ message: t.String() });
export type ChatMessageBodyDto = Static<typeof chatMessageBody>;

/** The assistant's server-side disable flag (design D8). */
export const assistantSettingsSchema = t.Object({ enabled: t.Boolean() });
export type AssistantSettingsDto = Static<typeof assistantSettingsSchema>;

export const setAssistantSettingsBody = t.Object({ enabled: t.Boolean() });
export type SetAssistantSettingsBodyDto = Static<typeof setAssistantSettingsBody>;

/** The clear-history result (how many conversations were removed). */
export const clearHistoryResultSchema = t.Object({ deleted: t.Number() });
export type ClearHistoryResultDto = Static<typeof clearHistoryResultSchema>;

/** A single-row delete result (provider / permission / conversation). */
export const deleteResultSchema = t.Object({ deleted: t.Boolean() });
export type DeleteResultDto = Static<typeof deleteResultSchema>;

/** The preset-apply result. */
export const presetAppliedSchema = t.Object({ applied: t.Boolean() });
export type PresetAppliedDto = Static<typeof presetAppliedSchema>;
