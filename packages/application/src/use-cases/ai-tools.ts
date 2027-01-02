import {
  analyzeRelationships,
  transitionOperation,
  type InstagramProfile,
  type Operation,
  type OperationType,
} from "@instaanalyzer/domain";

import type {
  AccountRepository,
  BrowserSessionPort,
  BrowserSessionState,
  ChatRepository,
  DmMessageRepository,
  OperationRepository,
  PrivacyListRepository,
  ProfileRepository,
  RelationshipManagementPort,
  SnapshotRepository,
  StoryMediaRepository,
  TrackingRepository,
  UnitOfWork,
} from "../ports";
import type { RegisteredTool, ToolResult } from "../tool-registry";
import { GetGrowthAnalyticsUseCase } from "./growth";
import { PrepareOperationUseCase } from "./operations";
import {
  CompareSnapshotsUseCase,
  ListRelationshipViewUseCase,
  type ComparedKindDiff,
  type ProfileMovementFlags,
  type ProfileViewRow,
} from "./relationships";
import {
  AddTrackedTargetUseCase,
  GetTrackedMovementUseCase,
  ScanTargetUseCase,
  type TrackedMovementBasis,
  type TrackedMovementKindResult,
} from "./tracking";
import type { MovementKindResult } from "./movement";
import { GetChangeDigestUseCase } from "./watchtower";

/**
 * The assistant's read + sensitive tool handlers (task 6.5; spec `ai-tools`;
 * design D4). Each tool is a thin adapter over the local repositories — the
 * permission gate lives in the registry (design D4), so a handler only runs
 * when its scope is granted. List tools return a BOUNDED page plus the total
 * count and a `hasMore` flag, so a result never exceeds the model's context.
 *
 * Sensitive tools (DMs, story media) return their data only because the
 * scope is granted — the grant is the only gate (design D10, accepted risk).
 * Session-only local paths (story temp files, DM thumbnails) are never
 * returned; the model gets metadata, not filesystem handles.
 */

/** The repositories the read tools adapt over (injected by the composition root). */
export interface AiReadToolDeps {
  readonly accounts: AccountRepository;
  readonly snapshots: SnapshotRepository;
  readonly profiles: ProfileRepository;
  readonly operations: OperationRepository;
  readonly privacyLists: PrivacyListRepository;
  readonly tracking: TrackingRepository;
  readonly dms: DmMessageRepository;
  readonly storyMedia: StoryMediaRepository;
}

/** The default + maximum page size for bounded list tools. */
const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
/** The maximum gained/lost usernames a snapshot comparison samples. */
const MAX_DIFF_SAMPLE = 100;
/**
 * The bounded wait (ms) for a tracked scan the assistant starts. The
 * `ScanTargetUseCase` default is 25 minutes (the dashboard supervises it); a
 * tool call must not block that long, so the scan reports honestly if it is
 * still running past this and the model can retry (picking up the job).
 */
const SCAN_TOOL_TIMEOUT_MS = 120_000;

const RELATIONSHIP_VIEWS = [
  "followers",
  "following",
  "notFollowingBack",
  "fans",
  "mutual",
] as const;
type RelationshipView = (typeof RELATIONSHIP_VIEWS)[number];

function isRelationshipView(value: unknown): value is RelationshipView {
  return (
    typeof value === "string" && (RELATIONSHIP_VIEWS as readonly string[]).includes(value)
  );
}

function clampPageSize(value: unknown): number {
  const n = typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_PAGE_SIZE;
  return Math.min(Math.max(Math.floor(n), 1), MAX_PAGE_SIZE);
}

function clampOffset(value: unknown): number {
  const n = typeof value === "number" && Number.isFinite(value) ? value : 0;
  return Math.max(Math.floor(n), 0);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function noAccount(): ToolResult {
  return { ok: false, error: "This conversation has no account context." };
}

function toProfileView(profile: InstagramProfile): {
  id: string;
  username: string;
  displayName: string | null;
  isPrivate: boolean | null;
} {
  return {
    id: profile.id,
    username: profile.username,
    displayName: profile.displayName,
    isPrivate: profile.isPrivate,
  };
}

function toKindDiffView(diff: ComparedKindDiff): {
  gainedCount: number;
  lostCount: number;
  unchangedCount: number;
  gained: string[];
  lost: string[];
} {
  return {
    gainedCount: diff.gained.length,
    lostCount: diff.lost.length,
    unchangedCount: diff.unchangedCount,
    gained: diff.gained.slice(0, MAX_DIFF_SAMPLE).map((row) => row.username ?? row.profileId),
    lost: diff.lost.slice(0, MAX_DIFF_SAMPLE).map((row) => row.username ?? row.profileId),
  };
}

/**
 * A bounded view of one movement kind (the change digest's followers/following
 * diff): the gained/lost counts and a sampled list of usernames. The digest
 * keys the diff by profile id (a rename is not movement); the view reports
 * usernames for the model to reason over.
 */
function toMovementKindView(kind: MovementKindResult): {
  gainedCount: number;
  lostCount: number;
  gained: string[];
  lost: string[];
} {
  return {
    gainedCount: kind.gained.length,
    lostCount: kind.lost.length,
    gained: kind.gained.slice(0, MAX_DIFF_SAMPLE).map((row) => row.username ?? row.profileId),
    lost: kind.lost.slice(0, MAX_DIFF_SAMPLE).map((row) => row.username ?? row.profileId),
  };
}

/**
 * A bounded view of one tracked-movement kind: the basis (whether the member
 * diff is definitive), the gained/lost counts, the captured row count, and a
 * sampled list of gained/lost usernames. When the basis is not "complete" the
 * gained/lost lists are empty by design (partial or counts-only captures are
 * not diffed — two partial captures are arbitrary subsets) — the counts and
 * deltas carry the signal instead.
 */
function toTrackedKindView(kind: TrackedMovementKindResult): {
  basis: TrackedMovementBasis;
  gainedCount: number;
  lostCount: number;
  capturedCount: number;
  gained: string[];
  lost: string[];
} {
  return {
    basis: kind.basis,
    gainedCount: kind.gained.length,
    lostCount: kind.lost.length,
    capturedCount: kind.capturedCount,
    gained: kind.gained.slice(0, MAX_DIFF_SAMPLE).map((row) => row.username ?? row.profileId),
    lost: kind.lost.slice(0, MAX_DIFF_SAMPLE).map((row) => row.username ?? row.profileId),
  };
}

/**
 * Maps a relationship-view row to the enriched shape the assistant reasons
 * over (design D2/D3): `hasProfilePic` is a BOOLEAN derived from the cached
 * avatar — the local `/api/avatars/<key>` URL is never returned (token cost +
 * it leaks a filesystem detail). Facts only; no computed segment score.
 */
function toEnrichedRelationshipRow(row: ProfileViewRow): {
  profileId: string;
  username: string;
  hasProfilePic: boolean;
  isPrivate: boolean | null;
  lastSeenAt: string | null;
  relationship: string;
  movement: ProfileMovementFlags | null;
} {
  return {
    profileId: row.profileId,
    username: row.username,
    hasProfilePic: row.profilePicUrl !== null,
    isPrivate: row.isPrivate,
    lastSeenAt: row.lastSeenAt,
    relationship: row.relationship,
    movement: row.movement ?? null,
  };
}

/** Builds the read + sensitive tool catalog (the composition root registers these). */
export function buildReadTools(deps: AiReadToolDeps): RegisteredTool[] {
  const compareSnapshots = new CompareSnapshotsUseCase(
    deps.accounts,
    deps.snapshots,
    deps.profiles,
  );
  const listRelationshipView = new ListRelationshipViewUseCase(
    deps.accounts,
    deps.snapshots,
    deps.profiles,
  );
  const getTrackedMovement = new GetTrackedMovementUseCase(
    deps.accounts,
    deps.tracking,
    deps.profiles,
  );
  const growthAnalytics = new GetGrowthAnalyticsUseCase(deps.accounts, deps.snapshots);
  const getChangeDigest = new GetChangeDigestUseCase(
    deps.accounts,
    deps.snapshots,
    deps.profiles,
    deps.tracking,
  );

  return [
    {
      name: "get_analytics",
      description:
        "Get a compact analytics summary of the account's relationship data: follower/following " +
        "counts and the mutual / not-following-back / fans breakdown from the latest snapshot.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      scope: "read.analytics",
      tier: "read",
      handler: async (_args, context) => {
        if (context.accountId === null) return noAccount();
        const snapshot = await deps.snapshots.latestByAccount(context.accountId);
        if (snapshot === null) {
          return { ok: false, error: "No data snapshot has been collected for this account yet." };
        }
        const entries = await deps.snapshots.listEntries(snapshot.id);
        const followers = new Set<string>();
        const following = new Set<string>();
        for (const entry of entries) {
          if (entry.kind === "follower") followers.add(entry.username);
          else if (entry.kind === "following") following.add(entry.username);
        }
        const analysis = analyzeRelationships({ followers, following });
        return {
          ok: true,
          data: {
            snapshotCapturedAt: snapshot.capturedAt,
            followerCount: snapshot.followerCount,
            followingCount: snapshot.followingCount,
            mutual: analysis.counts.mutual,
            notFollowingBack: analysis.counts.notFollowingBack,
            fans: analysis.counts.fans,
          },
        };
      },
    },
    {
      name: "list_relationship_view",
      description:
        "List a bounded page of one relationship view (followers, following, notFollowingBack, " +
        "fans, mutual) from a snapshot. Returns usernames, the total count, and a has-more flag.",
      inputSchema: {
        type: "object",
        properties: {
          view: {
            type: "string",
            enum: [...RELATIONSHIP_VIEWS],
            description: "Which relationship view to list.",
          },
          snapshotId: { type: "string", description: "Defaults to the latest snapshot." },
          searchTerm: { type: "string", description: "Case-insensitive username filter." },
          limit: { type: "integer", description: "Page size (default 25, max 100)." },
          offset: { type: "integer", description: "Page offset (default 0)." },
        },
        required: ["view"],
        additionalProperties: false,
      },
      scope: "read.relationships",
      tier: "read",
      handler: async (args, context) => {
        if (context.accountId === null) return noAccount();
        if (!isRelationshipView(args.view)) {
          return {
            ok: false,
            error:
              `Invalid view: ${String(args.view)}. Must be one of ` +
              RELATIONSHIP_VIEWS.join(", ") +
              ".",
          };
        }
        const snapshotId = optionalString(args.snapshotId);
        const snapshot = snapshotId
          ? await deps.snapshots.getById(snapshotId)
          : await deps.snapshots.latestByAccount(context.accountId);
        if (snapshot === null || snapshot.accountId !== context.accountId) {
          return { ok: false, error: "Snapshot not found for this account." };
        }
        const limit = clampPageSize(args.limit);
        const offset = clampOffset(args.offset);
        const { entries, total } = await deps.snapshots.listRelationshipView(
          snapshot.id,
          args.view,
          { searchTerm: optionalString(args.searchTerm), limit, offset },
        );
        return {
          ok: true,
          data: {
            view: args.view,
            snapshotId: snapshot.id,
            items: entries.map((entry) => entry.username),
            total,
            hasMore: offset + entries.length < total,
          },
        };
      },
    },
    {
      name: "list_enriched_relationship_view",
      description:
        "List a bounded page of one relationship view (followers, following, notFollowingBack, " +
        "fans, mutual) with ENRICHED rows: profileId, username, hasProfilePic (boolean — whether " +
        "a cached profile picture exists; the avatar URL is never returned), isPrivate (null = " +
        "unknown, NOT public), lastSeenAt (last time the profile was observed in any " +
        "snapshot/import — NOT Instagram 'last seen', so never read it as 'active on Instagram'), " +
        "the relationship classification, and movement flags vs the previous snapshot " +
        "(inPreviousSnapshot + followerChange gained/lost/none). Movement needs at least two " +
        "snapshots — with one the flags are null, never 'no movement'. Returns raw facts only, no " +
        "segment score: you reason over the data and the human reviews. Read-only — it changes no " +
        "Instagram account.",
      inputSchema: {
        type: "object",
        properties: {
          view: {
            type: "string",
            enum: [...RELATIONSHIP_VIEWS],
            description: "Which relationship view to list.",
          },
          snapshotId: { type: "string", description: "Defaults to the latest snapshot." },
          searchTerm: { type: "string", description: "Case-insensitive username filter." },
          limit: { type: "integer", description: "Page size (default 25, max 100)." },
          offset: {
            type: "integer",
            description: "Page offset (default 0; page with multiples of limit).",
          },
        },
        required: ["view"],
        additionalProperties: false,
      },
      scope: "read.relationships",
      tier: "read",
      handler: async (args, context) => {
        if (context.accountId === null) return noAccount();
        if (!isRelationshipView(args.view)) {
          return {
            ok: false,
            error:
              `Invalid view: ${String(args.view)}. Must be one of ` +
              RELATIONSHIP_VIEWS.join(", ") +
              ".",
          };
        }
        const limit = clampPageSize(args.limit);
        const offset = clampOffset(args.offset);
        // The use case pages by page/pageSize; express the offset as a page.
        // Aligned offsets (multiples of limit — the assistant's paging pattern)
        // map exactly.
        const page = Math.floor(offset / limit) + 1;
        try {
          const result = await listRelationshipView.execute({
            accountId: context.accountId,
            snapshotId: optionalString(args.snapshotId),
            view: args.view,
            searchTerm: optionalString(args.searchTerm),
            page,
            pageSize: limit,
            includeMovement: true,
          });
          return {
            ok: true,
            data: {
              view: args.view,
              snapshotId: result.snapshot.id,
              items: result.rows.map(toEnrichedRelationshipRow),
              total: result.total,
              hasMore: offset + result.rows.length < result.total,
            },
          };
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      },
    },
    {
      name: "lookup_profile",
      description:
        "Look up a profile by exact username, or search profiles by a term. Returns username, " +
        "display name, and privacy state.",
      inputSchema: {
        type: "object",
        properties: {
          username: { type: "string", description: "Exact username lookup." },
          searchTerm: { type: "string", description: "Substring search (username or display name)." },
          limit: { type: "integer", description: "Page size for search (default 25, max 100)." },
          offset: { type: "integer", description: "Page offset for search (default 0)." },
        },
        additionalProperties: false,
      },
      scope: "read.profiles",
      tier: "read",
      handler: async (args) => {
        // Profile lookup is account-independent — no context needed.
        const username = optionalString(args.username);
        if (username !== undefined) {
          const profile = await deps.profiles.getByUsername(username);
          if (profile === null) {
            return { ok: false, error: `No profile found for username "${username}".` };
          }
          return { ok: true, data: { profile: toProfileView(profile) } };
        }
        const searchTerm = optionalString(args.searchTerm);
        if (searchTerm === undefined) {
          return { ok: false, error: "Provide either a username or a searchTerm." };
        }
        const limit = clampPageSize(args.limit);
        const offset = clampOffset(args.offset);
        const { profiles, total } = await deps.profiles.search({ searchTerm, limit, offset });
        return {
          ok: true,
          data: {
            items: profiles.map(toProfileView),
            total,
            hasMore: offset + profiles.length < total,
          },
        };
      },
    },
    {
      name: "compare_snapshots",
      description:
        "Compare two snapshots of the account and report who was gained/lost in the follower and " +
        "following directions (bounded samples + counts).",
      inputSchema: {
        type: "object",
        properties: {
          olderSnapshotId: { type: "string" },
          newerSnapshotId: { type: "string" },
        },
        required: ["olderSnapshotId", "newerSnapshotId"],
        additionalProperties: false,
      },
      scope: "read.snapshots",
      tier: "read",
      handler: async (args, context) => {
        if (context.accountId === null) return noAccount();
        const olderSnapshotId = optionalString(args.olderSnapshotId);
        const newerSnapshotId = optionalString(args.newerSnapshotId);
        if (olderSnapshotId === undefined || newerSnapshotId === undefined) {
          return { ok: false, error: "Provide olderSnapshotId and newerSnapshotId." };
        }
        const result = await compareSnapshots.execute({
          accountId: context.accountId,
          olderSnapshotId,
          newerSnapshotId,
        });
        return {
          ok: true,
          data: {
            older: { id: result.older.id, capturedAt: result.older.capturedAt },
            newer: { id: result.newer.id, capturedAt: result.newer.capturedAt },
            followers: toKindDiffView(result.followers),
            following: toKindDiffView(result.following),
          },
        };
      },
    },
    {
      name: "growth_trends",
      description:
        "Analyze the account's follower growth across its FULL snapshot series (not just two " +
        "snapshots): net growth, growth rate (per day and as a percent of the oldest count), and " +
        "churn (followers lost between consecutive snapshots, keyed by profile id so a rename is " +
        "not churn). Optionally add a linear forecast — the projected follower count at a future " +
        "date (targetDate) or the date a target count is reached (targetCount). The forecast is a " +
        "projection, not a guarantee, and states the snapshots it is based on. With fewer than " +
        "two snapshots the analysis reports 'not enough history' — no rate is ever fabricated. " +
        "Read-only — it changes no Instagram account.",
      inputSchema: {
        type: "object",
        properties: {
          targetDate: {
            type: "string",
            description: "ISO date — project the follower count at this date.",
          },
          targetCount: {
            type: "integer",
            description: "Target follower count — project the date it is reached.",
          },
        },
        additionalProperties: false,
      },
      scope: "read.snapshots",
      tier: "read",
      handler: async (args, context) => {
        if (context.accountId === null) return noAccount();
        const targetDate = optionalString(args.targetDate);
        if (targetDate !== undefined && Number.isNaN(Date.parse(targetDate))) {
          return { ok: false, error: "targetDate must be an ISO date string." };
        }
        const rawTargetCount = args.targetCount;
        let targetCount: number | undefined;
        if (rawTargetCount !== undefined && rawTargetCount !== null) {
          if (
            typeof rawTargetCount !== "number" ||
            !Number.isInteger(rawTargetCount) ||
            rawTargetCount < 0
          ) {
            return { ok: false, error: "targetCount must be a non-negative integer." };
          }
          targetCount = rawTargetCount;
        }
        if (targetDate !== undefined && targetCount !== undefined) {
          return { ok: false, error: "Provide either targetDate or targetCount, not both." };
        }
        const result = await growthAnalytics.execute({
          accountId: context.accountId,
          targetDate,
          targetCount,
        });
        if (!result.hasHistory) {
          return {
            ok: false,
            error:
              `Not enough history: growth analysis needs at least ${result.minimumSnapshotsForRate} ` +
              `snapshots; this account has ${result.snapshotCount}. Collect again over time — no ` +
              `growth rate is fabricated.`,
          };
        }
        return {
          ok: true,
          data: {
            metrics: result.metrics,
            forecast: result.forecast,
            forecastUnavailableReason: result.forecastUnavailableReason,
          },
        };
      },
    },
    {
      name: "get_change_digest",
      description:
        "Get the account's change digest — what changed between its two most recent snapshots: " +
        "followers/following gained/lost (keyed by profile id, so a rename is not movement), " +
        "tracked-target movement (count deltas), and the actionable segments (unfollow / " +
        "remove-follower candidates with their profile ids). Derived on demand, never stored. " +
        "With fewer than two snapshots the digest is EMPTY (hasPair false) — that is NOT 'no " +
        "changes'; ask the user to collect again. Read-only — it changes no Instagram account.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      scope: "read.snapshots",
      tier: "read",
      handler: async (_args, context) => {
        if (context.accountId === null) return noAccount();
        const digest = await getChangeDigest.execute(context.accountId);
        return {
          ok: true,
          data: {
            hasPair: digest.hasPair,
            older:
              digest.older === null
                ? null
                : { id: digest.older.id, capturedAt: digest.older.capturedAt },
            newer:
              digest.newer === null
                ? null
                : { id: digest.newer.id, capturedAt: digest.newer.capturedAt },
            followers: toMovementKindView(digest.followers),
            following: toMovementKindView(digest.following),
            tracked: digest.tracked,
            actions: digest.actions.map((action) => ({
              type: action.type,
              label: action.label,
              count: action.profileIds.length,
              profileIds: action.profileIds.slice(0, MAX_DIFF_SAMPLE),
            })),
          },
        };
      },
    },
    {
      name: "list_operations",
      description:
        "List a bounded page of the account's operation history (unfollow, remove-follower, block, " +
        "etc.) with their status.",
      inputSchema: {
        type: "object",
        properties: {
          type: { type: "string", description: "Filter by operation type." },
          status: { type: "string", description: "Filter by operation status." },
          limit: { type: "integer", description: "Page size (default 25, max 100)." },
          offset: { type: "integer", description: "Page offset (default 0)." },
        },
        additionalProperties: false,
      },
      scope: "read.operations",
      tier: "read",
      handler: async (args, context) => {
        if (context.accountId === null) return noAccount();
        const limit = clampPageSize(args.limit);
        const offset = clampOffset(args.offset);
        const { operations, total } = await deps.operations.listByAccount(context.accountId, {
          type: optionalString(args.type) as Operation["type"] | undefined,
          status: optionalString(args.status) as Operation["status"] | undefined,
          limit,
          offset,
        });
        return {
          ok: true,
          data: {
            items: operations.map((op) => ({
              id: op.id,
              type: op.type,
              status: op.status,
              title: op.title,
              createdAt: op.createdAt,
              completedAt: op.completedAt,
            })),
            total,
            hasMore: offset + operations.length < total,
          },
        };
      },
    },
    {
      name: "list_privacy_lists",
      description: "List the account's Close Friends / privacy lists with their member counts.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      scope: "read.privacy",
      tier: "read",
      handler: async (_args, context) => {
        if (context.accountId === null) return noAccount();
        const lists = await deps.privacyLists.listByAccount(context.accountId);
        const items = await Promise.all(
          lists.map(async (list) => ({
            id: list.id,
            name: list.name,
            kind: list.kind,
            memberCount: (await deps.privacyLists.listMembers(list.id)).length,
          })),
        );
        return { ok: true, data: { items, total: items.length, hasMore: false } };
      },
    },
    {
      name: "list_tracked_targets",
      description:
        "List the account's tracked targets (third-party accounts monitored for follower movement).",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      scope: "read.tracking",
      tier: "read",
      handler: async (_args, context) => {
        if (context.accountId === null) return noAccount();
        const targets = await deps.tracking.listByAccount(context.accountId);
        return {
          ok: true,
          data: {
            items: targets.map((target) => ({
              id: target.id,
              username: target.username,
              isPrivate: target.isPrivate,
              addedFrom: target.addedFrom,
            })),
            total: targets.length,
            hasMore: false,
          },
        };
      },
    },
    {
      name: "list_tracked_members",
      description:
        "List a bounded page of a tracked target's captured followers or following list (from its " +
        "latest scan snapshot). Returns usernames, the total count, and a has-more flag. The target " +
        "must have been scanned at least once (scan_tracked_target).",
      inputSchema: {
        type: "object",
        properties: {
          username: { type: "string", description: "The tracked target's username." },
          kind: {
            type: "string",
            enum: ["follower", "following"],
            description: "Which captured list to page through.",
          },
          searchTerm: { type: "string", description: "Case-insensitive username filter." },
          limit: { type: "integer", description: "Page size (default 25, max 100)." },
          offset: { type: "integer", description: "Page offset (default 0)." },
        },
        required: ["username", "kind"],
        additionalProperties: false,
      },
      scope: "read.tracking",
      tier: "read",
      handler: async (args, context) => {
        if (context.accountId === null) return noAccount();
        const username = optionalString(args.username);
        if (username === undefined) {
          return { ok: false, error: "Provide the tracked target's username." };
        }
        const kind = args.kind;
        if (kind !== "follower" && kind !== "following") {
          return {
            ok: false,
            error: `Invalid kind: ${String(kind)}. Must be "follower" or "following".`,
          };
        }
        const target = await deps.tracking.getByUsername(context.accountId, username);
        if (target === null) {
          return {
            ok: false,
            error: `No tracked target with username "${username}". Add it with add_tracked_target first.`,
          };
        }
        const snapshots = await deps.tracking.listSnapshotsByTarget(target.id, 1);
        const snapshot = snapshots[0];
        if (snapshot === undefined) {
          return {
            ok: false,
            error: "No scan captured yet — scan the target with scan_tracked_target first.",
          };
        }
        const limit = clampPageSize(args.limit);
        const offset = clampOffset(args.offset);
        const { entries, total } = await deps.tracking.listSnapshotMembersPage(snapshot.id, kind, {
          searchTerm: optionalString(args.searchTerm),
          limit,
          offset,
        });
        return {
          ok: true,
          data: {
            targetId: target.id,
            username: target.username,
            kind,
            snapshotId: snapshot.id,
            capturedAt: snapshot.capturedAt,
            items: entries.map((entry) => entry.username),
            total,
            hasMore: offset + entries.length < total,
          },
        };
      },
    },
    {
      name: "get_tracked_movement",
      description:
        "Diff a tracked target's two most recent scan snapshots: who was gained/lost in its " +
        "followers and following, plus the follower/following count deltas. The member diff is " +
        "definitive only when a kind's basis is 'complete' (both lists scanned fully); a " +
        "'captured' or 'none' basis means the gained/lost lists are empty and the count deltas " +
        "carry the signal. Requires the target to have been scanned at least twice " +
        "(scan_tracked_target).",
      inputSchema: {
        type: "object",
        properties: {
          username: { type: "string", description: "The tracked target's username." },
        },
        required: ["username"],
        additionalProperties: false,
      },
      scope: "read.tracking",
      tier: "read",
      handler: async (args, context) => {
        if (context.accountId === null) return noAccount();
        const username = optionalString(args.username);
        if (username === undefined) {
          return { ok: false, error: "Provide the tracked target's username." };
        }
        const target = await deps.tracking.getByUsername(context.accountId, username);
        if (target === null) {
          return {
            ok: false,
            error: `No tracked target with username "${username}". Add it with add_tracked_target first.`,
          };
        }
        const movement = await getTrackedMovement.execute(context.accountId, target.id);
        if (!movement.hasPair) {
          return {
            ok: false,
            error:
              `"${target.username}" has fewer than two scan snapshots — there is no movement pair ` +
              `to diff. Scan it again with scan_tracked_target.`,
          };
        }
        return {
          ok: true,
          data: {
            targetId: target.id,
            username: target.username,
            older: { capturedAt: movement.older?.capturedAt ?? null },
            newer: { capturedAt: movement.newer?.capturedAt ?? null },
            followerDelta: movement.followerDelta,
            followingDelta: movement.followingDelta,
            followers: toTrackedKindView(movement.followers),
            following: toTrackedKindView(movement.following),
          },
        };
      },
    },
    {
      name: "read_dms",
      description:
        "Read captured Direct messages (session-only captures): a bounded page of message text, " +
        "sender, and thread. Available only when the DM scope is granted.",
      inputSchema: {
        type: "object",
        properties: {
          threadId: { type: "string", description: "Limit to one thread; omit for all threads." },
          limit: { type: "integer", description: "Page size (default 25, max 100)." },
          offset: { type: "integer", description: "Page offset (default 0)." },
        },
        additionalProperties: false,
      },
      scope: "read.dms",
      tier: "sensitive",
      handler: async (args, context) => {
        if (context.accountId === null) return noAccount();
        const limit = clampPageSize(args.limit);
        const offset = clampOffset(args.offset);
        const threadId = optionalString(args.threadId);
        const messages = threadId
          ? await deps.dms.listByThread(context.accountId, threadId)
          : await deps.dms.listByAccount(context.accountId);
        const pageItems = messages.slice(offset, offset + limit);
        return {
          ok: true,
          data: {
            items: pageItems.map((message) => ({
              id: message.id,
              threadId: message.threadId,
              sender: message.sender,
              text: message.text,
              timestampMs: message.timestampMs,
            })),
            total: messages.length,
            hasMore: offset + pageItems.length < messages.length,
          },
        };
      },
    },
    {
      name: "list_story_media",
      description:
        "List captured story media items (session-only) with their author and type. Available only " +
        "when the story-media scope is granted.",
      inputSchema: {
        type: "object",
        properties: {
          limit: { type: "integer", description: "Page size (default 25, max 100)." },
          offset: { type: "integer", description: "Page offset (default 0)." },
        },
        additionalProperties: false,
      },
      scope: "read.story_media",
      tier: "sensitive",
      handler: async (args, context) => {
        if (context.accountId === null) return noAccount();
        const limit = clampPageSize(args.limit);
        const offset = clampOffset(args.offset);
        const media = await deps.storyMedia.listByAccount(context.accountId);
        const pageItems = media.slice(offset, offset + limit);
        return {
          ok: true,
          data: {
            items: pageItems.map((item) => ({
              id: item.id,
              author: item.author,
              mediaType: item.mediaType,
              takenAt: item.takenAt,
            })),
            total: media.length,
            hasMore: offset + pageItems.length < media.length,
          },
        };
      },
    },
  ];
}

// ---------------------------------------------------------------------------
// Action tools (task 6.6): scans, local deletes, Tier C proposals
// ---------------------------------------------------------------------------

/** The repositories/ports the action tools adapt over (composition root). */
export interface AiActionToolDeps {
  readonly accounts: AccountRepository;
  readonly snapshots: SnapshotRepository;
  readonly profiles: ProfileRepository;
  readonly operations: OperationRepository;
  readonly tracking: TrackingRepository;
  readonly chat: ChatRepository;
  readonly browser: BrowserSessionPort;
  readonly uow: UnitOfWork;
  /** External execution capability probe (null = pure local preparation). */
  readonly management: RelationshipManagementPort | null;
}

/** The Instagram-changing operation types a Tier C proposal may create. */
const OPERATION_TYPES = [
  "UNFOLLOW_ACCOUNT",
  "REMOVE_FOLLOWER",
  "HIDE_STORY_FROM_ACCOUNT",
  "HIDE_STORY_FROM_SELECTION",
  "SHOW_STORY_TO_ACCOUNT",
  "SHOW_STORY_TO_SELECTION",
  "APPLY_CLOSE_FRIENDS_SELECTION",
  "BLOCK_ACCOUNT",
  "UNBLOCK_ACCOUNT",
] as const;

function isOperationType(value: unknown): value is OperationType {
  return typeof value === "string" && (OPERATION_TYPES as readonly string[]).includes(value);
}

/**
 * The scan gate (spec `ai-tools`): a scan requires an active browser session.
 * Returns a refusal when the session is not active, or null when the scan may
 * start. The check runs BEFORE the scan is triggered — nothing starts without
 * a session.
 */
async function requireActiveSession(
  deps: AiActionToolDeps,
  accountId: string,
): Promise<ToolResult | null> {
  const session = await deps.browser.inspect(accountId);
  if (session.phase !== "active") {
    return {
      ok: false,
      error:
        "A browser session is required before scanning. Open the browser for this account first.",
    };
  }
  return null;
}

/**
 * The guidance message for an `open_browser_session` result: tells the model
 * what the session state means for the next step (ask the user to log in, or
 * proceed with a scan). Derived only from the non-sensitive session state —
 * never from credentials or page content.
 */
function launchGuidance(state: BrowserSessionState): string {
  if (state.phase === "restricted") {
    return (
      state.message ??
      "Instagram is showing a challenge — the user must resolve it in the open window."
    );
  }
  if (state.phase === "active" && state.loggedIn === true) {
    return "The browser session is open and logged in — scans can run now.";
  }
  if (state.phase === "active" || state.phase === "starting") {
    return (
      "The browser session is open. Ask the user to log in at the window if they are not " +
      "already, then retry the scan once the session is active."
    );
  }
  return "The browser session state is unknown — ask the user to check the open window.";
}

/** Builds the action tool catalog (browser session, scans, local deletes, Tier C proposals). */
export function buildActionTools(deps: AiActionToolDeps): RegisteredTool[] {
  return [
    {
      name: "open_browser_session",
      description:
        "Open the account's visible browser session — the window the user logs into manually. " +
        "A prerequisite for scans: it opens the window but performs no Instagram action and never " +
        "enters credentials (the user logs in themselves). Use this before a scan when the session " +
        "is not active; the result reports the session state so you can ask the user to log in or " +
        "proceed with the scan.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      scope: "action.browser_session",
      tier: "action",
      handler: async (_args, context) => {
        if (context.accountId === null) return noAccount();
        // Mirror the API's /api/browser/start guard: only accounts the
        // application knows about get a session — launching for an unknown id
        // would create an orphan 0700 profile directory + visible window the
        // account-deletion cleanup can never remove.
        const account = await deps.accounts.getById(context.accountId);
        if (account === null) {
          return { ok: false, error: "No account with that id — cannot open a browser session." };
        }
        const state = await deps.browser.launch(context.accountId);
        if (state.phase === "error") {
          return {
            ok: false,
            error: state.message ?? "The browser session could not be opened.",
          };
        }
        return {
          ok: true,
          data: {
            phase: state.phase,
            loggedIn: state.loggedIn,
            message: launchGuidance(state),
          },
        };
      },
    },
    {
      name: "collect_relationships",
      description:
        "Start a followers/following collection in the account's browser session (read-only " +
        "against Instagram). Reports the run status; requires an active browser session.",
      inputSchema: {
        type: "object",
        properties: {
          force: { type: "boolean", description: "Force a new run even if one completed." },
        },
        additionalProperties: false,
      },
      scope: "action.scans",
      tier: "action",
      handler: async (args, context) => {
        if (context.accountId === null) return noAccount();
        const gate = await requireActiveSession(deps, context.accountId);
        if (gate !== null) return gate;
        const status = await deps.browser.collectRelationships(context.accountId, {
          force: args.force === true,
        });
        return {
          ok: true,
          data: {
            state: status.state,
            followers: status.followers,
            following: status.following,
            fresh: status.fresh,
            message: status.message,
          },
        };
      },
    },
    {
      name: "scan_story_tray",
      description:
        "Scan the home feed's stories tray to see which users have active stories right now " +
        "(read-only discovery). Requires an active browser session.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      scope: "action.scans",
      tier: "action",
      handler: async (_args, context) => {
        if (context.accountId === null) return noAccount();
        const gate = await requireActiveSession(deps, context.accountId);
        if (gate !== null) return gate;
        const result = await deps.browser.scanStoryTray(context.accountId);
        return {
          ok: true,
          data: {
            hitCount: result.hits.length,
            source: result.source,
            restricted: result.restricted,
            message: result.message,
          },
        };
      },
    },
    {
      name: "add_tracked_target",
      description:
        "Add a username to the account's tracked targets (a third-party account monitored for " +
        "follower movement). Validates the username; adding a duplicate reports the existing target " +
        "instead of creating a second one. Scan it afterwards with scan_tracked_target.",
      inputSchema: {
        type: "object",
        properties: { username: { type: "string", description: "The username to track." } },
        required: ["username"],
        additionalProperties: false,
      },
      scope: "action.scans",
      tier: "action",
      handler: async (args, context) => {
        if (context.accountId === null) return noAccount();
        const username = optionalString(args.username);
        if (username === undefined) {
          return { ok: false, error: "Provide the username to track." };
        }
        // Design D5: reuse the existing add-target use case — it owns the
        // username validation and the duplicate-add rule (no second target).
        const add = new AddTrackedTargetUseCase(deps.accounts, deps.tracking);
        let result;
        try {
          result = await add.execute({
            accountId: context.accountId,
            username,
            addedFrom: "manual",
          });
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
        return {
          ok: true,
          data: {
            targetId: result.target.id,
            username: result.target.username,
            created: result.created,
            message: result.created
              ? "Target added — scan it with scan_tracked_target to capture its lists."
              : "Already a tracked target — no second one created.",
          },
        };
      },
    },
    {
      name: "scan_tracked_target",
      description:
        "Scan a tracked target's profile in the account's browser session (read-only): waits for " +
        "the scan to finish, ingests the captured lists exactly once, and reports the honest " +
        "outcome. Requires the target to be tracked (add_tracked_target) and an active browser " +
        "session.",
      inputSchema: {
        type: "object",
        properties: {
          username: { type: "string", description: "The target's username." },
          force: { type: "boolean", description: "Force a new scan even if one completed." },
        },
        required: ["username"],
        additionalProperties: false,
      },
      scope: "action.scans",
      tier: "action",
      handler: async (args, context) => {
        if (context.accountId === null) return noAccount();
        const username = optionalString(args.username);
        if (username === undefined) {
          return { ok: false, error: "Provide the target username." };
        }
        const gate = await requireActiveSession(deps, context.accountId);
        if (gate !== null) return gate;
        // The scan ingests into the tracking store, so the username must be a
        // tracked target. Resolve it first; the use case owns the poll +
        // ingest-once + honest-outcome logic (design D5 — no new scan path).
        const target = await deps.tracking.getByUsername(context.accountId, username);
        if (target === null) {
          return {
            ok: false,
            error: `No tracked target with username "${username}". Add it with add_tracked_target first.`,
          };
        }
        const scan = new ScanTargetUseCase(
          deps.accounts,
          deps.tracking,
          deps.profiles,
          deps.browser,
          deps.uow,
        );
        let result;
        try {
          result = await scan.execute(
            { accountId: context.accountId, targetId: target.id, force: args.force === true },
            { timeoutMs: SCAN_TOOL_TIMEOUT_MS },
          );
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
        const status = result.status;
        return {
          ok: true,
          data: {
            state: status.state,
            username: status.username,
            followersTotal: status.followersTotal,
            followingTotal: status.followingTotal,
            fresh: result.fresh,
            message: status.message,
            reason: status.reason,
          },
        };
      },
    },
    {
      name: "delete_snapshot",
      description:
        "Delete a relationship snapshot by its exact id (the snapshot and its entries are " +
        "removed). Never a fuzzy match.",
      inputSchema: {
        type: "object",
        properties: { snapshotId: { type: "string", description: "The exact snapshot id." } },
        required: ["snapshotId"],
        additionalProperties: false,
      },
      scope: "action.local_deletes",
      tier: "action",
      handler: async (args, context) => {
        if (context.accountId === null) return noAccount();
        const snapshotId = optionalString(args.snapshotId);
        if (snapshotId === undefined) {
          return { ok: false, error: "Provide the exact snapshotId." };
        }
        const snapshot = await deps.snapshots.getById(snapshotId);
        if (snapshot === null || snapshot.accountId !== context.accountId) {
          return { ok: false, error: `No snapshot with id "${snapshotId}" for this account.` };
        }
        await deps.snapshots.delete(snapshotId);
        return { ok: true, data: { deleted: "snapshot", id: snapshotId } };
      },
    },
    {
      name: "delete_account",
      description: "Delete an account by its exact id (and its local data). Never a fuzzy match.",
      inputSchema: {
        type: "object",
        properties: { accountId: { type: "string", description: "The exact account id." } },
        required: ["accountId"],
        additionalProperties: false,
      },
      scope: "action.local_deletes",
      tier: "action",
      handler: async (args) => {
        const accountId = optionalString(args.accountId);
        if (accountId === undefined) {
          return { ok: false, error: "Provide the exact accountId." };
        }
        const account = await deps.accounts.getById(accountId);
        if (account === null) {
          return { ok: false, error: `No account with id "${accountId}".` };
        }
        await deps.accounts.delete(accountId);
        return { ok: true, data: { deleted: "account", id: accountId } };
      },
    },
    {
      name: "delete_tracked_target",
      description:
        "Delete a tracked target by its exact id (its snapshots, entries, and attempts cascade). " +
        "Never a fuzzy match.",
      inputSchema: {
        type: "object",
        properties: { targetId: { type: "string", description: "The exact target id." } },
        required: ["targetId"],
        additionalProperties: false,
      },
      scope: "action.local_deletes",
      tier: "action",
      handler: async (args, context) => {
        if (context.accountId === null) return noAccount();
        const targetId = optionalString(args.targetId);
        if (targetId === undefined) {
          return { ok: false, error: "Provide the exact targetId." };
        }
        const target = await deps.tracking.getById(targetId);
        if (target === null || target.accountId !== context.accountId) {
          return { ok: false, error: `No tracked target with id "${targetId}" for this account.` };
        }
        await deps.tracking.delete(targetId);
        return { ok: true, data: { deleted: "tracked_target", id: targetId } };
      },
    },
    {
      name: "delete_conversation",
      description:
        "Delete a chat conversation by its exact id (and its messages). Never a fuzzy match.",
      inputSchema: {
        type: "object",
        properties: {
          conversationId: { type: "string", description: "The exact conversation id." },
        },
        required: ["conversationId"],
        additionalProperties: false,
      },
      scope: "action.local_deletes",
      tier: "action",
      handler: async (args) => {
        const conversationId = optionalString(args.conversationId);
        if (conversationId === undefined) {
          return { ok: false, error: "Provide the exact conversationId." };
        }
        const conversation = await deps.chat.getConversation(conversationId);
        if (conversation === null) {
          return { ok: false, error: `No conversation with id "${conversationId}".` };
        }
        await deps.chat.deleteConversation(conversationId);
        return { ok: true, data: { deleted: "conversation", id: conversationId } };
      },
    },
    {
      name: "propose_instagram_change",
      description:
        "Propose an Instagram-changing action (unfollow, remove follower, block/unblock, story " +
        "privacy, close friends) as a draft operation awaiting dashboard confirmation. This NEVER " +
        "executes an Instagram change — the user confirms the draft in the dashboard, and the " +
        "existing supervised run performs it.",
      inputSchema: {
        type: "object",
        properties: {
          type: { type: "string", enum: [...OPERATION_TYPES], description: "The operation type." },
          profileIds: {
            type: "array",
            items: { type: "string" },
            description: "Target profile ids.",
          },
          usernames: {
            type: "array",
            items: { type: "string" },
            description: "Free-text target usernames (BLOCK_ACCOUNT only).",
          },
          privacyListId: { type: "string", description: "Optional linked privacy list." },
          title: { type: "string", description: "Optional operation title." },
        },
        required: ["type"],
        additionalProperties: false,
      },
      scope: "action.instagram_changes",
      tier: "action",
      handler: async (args, context) => {
        if (context.accountId === null) return noAccount();
        if (!isOperationType(args.type)) {
          return {
            ok: false,
            error: `Provide a valid operation type (one of ${OPERATION_TYPES.join(", ")}).`,
          };
        }
        const profileIds = Array.isArray(args.profileIds)
          ? args.profileIds.filter((id): id is string => typeof id === "string")
          : [];
        const usernames = Array.isArray(args.usernames)
          ? args.usernames.filter((u): u is string => typeof u === "string")
          : undefined;

        // Design D5: reuse the existing prepare-operation use case — it owns
        // the target validation, item creation, and capability probe. The
        // assistant has NO execution path of its own.
        const prepare = new PrepareOperationUseCase(
          deps.accounts,
          deps.snapshots,
          deps.profiles,
          deps.operations,
          deps.uow,
          deps.management,
        );
        let operation;
        try {
          operation = await prepare.execute({
            accountId: context.accountId,
            type: args.type,
            profileIds,
            usernames,
            privacyListId: optionalString(args.privacyListId),
            title: optionalString(args.title),
          });
        } catch (error) {
          return {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          };
        }

        // The platform does not permit this action — report it, propose nothing.
        if (operation.status === "unsupported") {
          return {
            ok: true,
            data: {
              operationId: operation.id,
              status: "unsupported",
              message: "The platform does not support this action.",
            },
          };
        }

        // Mark the draft as awaiting dashboard confirmation (design D5): the
        // user confirms it there; the supervised run is the existing path.
        const awaiting = transitionOperation(operation, "awaiting_confirmation");
        await deps.operations.updateOperation(awaiting);
        return {
          ok: true,
          data: {
            operationId: awaiting.id,
            status: "awaiting_confirmation",
            message: "Operation created — confirm it in the dashboard to run.",
          },
        };
      },
    },
  ];
}