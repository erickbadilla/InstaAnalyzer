import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { LlmPermissionPreset, LlmPermissionScope, LlmProtocol } from "@instaanalyzer/domain";

import { api, call } from "./api";
import {
  getExistingSubscription,
  getPushStatus,
  serializeSubscription,
  subscribeToPush,
} from "./push";
import type {
  MovementDirection,
  MovementKind,
  OperationStatus,
  OperationType,
  PrivacyListKind,
  ViewName,
} from "./types";

/**
 * TanStack Query hooks for every API endpoint the dashboard uses.
 *
 * The Eden client gives each hook a fully typed result (from the API's
 * Elysia app type); `call()` unwraps Eden's `{data, error, status}` tuple
 * into `data` or a thrown `ApiError`. Query keys are stable per resource so
 * mutations can invalidate by prefix.
 */

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

export function useAccounts() {
  return useQuery({
    queryKey: ["accounts"],
    queryFn: () => call(api("/api/accounts", { method: "GET" })),
  });
}

export function useAccount(id: string | null) {
  return useQuery({
    queryKey: ["accounts", id ?? ""],
    queryFn: () => call(api("/api/accounts/:id", { method: "GET", params: { id: id! } })),
    enabled: id !== null,
  });
}

export function useCreateAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      displayName: string;
      instagramUsername?: string | null;
      isPrivate?: boolean | null;
    }) =>
      call(
        api("/api/accounts", {
          method: "POST",
          body: {
            displayName: input.displayName,
            ...(input.instagramUsername !== undefined
              ? { instagramUsername: input.instagramUsername }
              : {}),
            ...(input.isPrivate !== undefined ? { isPrivate: input.isPrivate } : {}),
          },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["accounts"] }),
  });
}

export function useUpdateAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id: string;
      displayName?: string;
      instagramUsername?: string | null;
      isPrivate?: boolean | null;
    }) =>
      call(
        api("/api/accounts/:id", {
          method: "PATCH",
          params: { id: input.id },
          body: {
            ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
            ...(input.instagramUsername !== undefined
              ? { instagramUsername: input.instagramUsername }
              : {}),
            ...(input.isPrivate !== undefined ? { isPrivate: input.isPrivate } : {}),
          },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["accounts"] }),
  });
}

export function useDeleteAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; force?: boolean }) =>
      call(
        api("/api/accounts/:id", {
          method: "DELETE",
          params: { id: input.id },
          query: { ...(input.force ? { force: true } : {}) },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["accounts"] }),
  });
}

// ---------------------------------------------------------------------------
// Relationships
// ---------------------------------------------------------------------------

export function useAnalysis(accountId: string | null, snapshotId?: string | null) {
  return useQuery({
    queryKey: ["relationships", "analysis", accountId, snapshotId ?? ""],
    queryFn: () =>
      call(
        api("/api/relationships/analysis", {
          method: "GET",
          query: {
            accountId: accountId!,
            ...(snapshotId ? { snapshotId } : {}),
          },
        }),
      ),
    enabled: accountId !== null,
  });
}

export interface RelationshipViewParams {
  accountId: string | null;
  view: ViewName;
  searchTerm?: string;
  sort?: "username" | "profileId";
  order?: "asc" | "desc";
  page: number;
  pageSize?: number;
  snapshotId?: string | null;
}

export function useRelationshipView(p: RelationshipViewParams) {
  return useQuery({
    queryKey: [
      "relationships",
      "view",
      p.accountId,
      p.snapshotId ?? "",
      p.view,
      p.searchTerm ?? "",
      p.sort ?? "",
      p.order ?? "",
      p.page,
      p.pageSize ?? 50,
    ],
    queryFn: () =>
      call(
        api("/api/relationships/:view", {
          method: "GET",
          params: { view: p.view },
          query: {
            accountId: p.accountId!,
            ...(p.snapshotId ? { snapshotId: p.snapshotId } : {}),
            ...(p.searchTerm ? { searchTerm: p.searchTerm } : {}),
            ...(p.sort ? { sort: p.sort } : {}),
            ...(p.order ? { order: p.order } : {}),
            page: p.page,
            ...(p.pageSize ? { pageSize: p.pageSize } : {}),
          },
        }),
      ),
    enabled: p.accountId !== null,
    placeholderData: keepPreviousData,
  });
}

export interface BlockedListParams {
  accountId: string | null;
  searchTerm?: string;
  page: number;
  pageSize?: number;
  snapshotId?: string | null;
}

/**
 * The blocked-accounts list (ADR 0023): the unblock picker's data source —
 * the `blocked` entries of the latest snapshot. The stored list is only the
 * picker's cache (an unblock run executes against the live page), so the
 * caller labels the snapshot's staleness.
 */
export function useBlockedList(p: BlockedListParams) {
  return useQuery({
    queryKey: [
      "blocked",
      p.accountId,
      p.snapshotId ?? "",
      p.searchTerm ?? "",
      p.page,
      p.pageSize ?? 50,
    ],
    queryFn: () =>
      call(
        api("/api/blocked/list", {
          method: "GET",
          query: {
            accountId: p.accountId!,
            ...(p.snapshotId ? { snapshotId: p.snapshotId } : {}),
            ...(p.searchTerm ? { searchTerm: p.searchTerm } : {}),
            page: p.page,
            ...(p.pageSize ? { pageSize: p.pageSize } : {}),
          },
        }),
      ),
    enabled: p.accountId !== null,
    placeholderData: keepPreviousData,
  });
}

/** Server-side "select all matching the current filter" (spec §11.3). */
export function useSelectViewSelection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      accountId: string;
      snapshotId?: string | null;
      view: ViewName;
      searchTerm?: string;
    }) =>
      call(
        api("/api/relationships/selection", {
          method: "POST",
          body: {
            accountId: input.accountId,
            ...(input.snapshotId ? { snapshotId: input.snapshotId } : {}),
            view: input.view,
            ...(input.searchTerm ? { searchTerm: input.searchTerm } : {}),
          },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["relationships"] }),
  });
}

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

export function useSnapshots(accountId: string | null) {
  return useQuery({
    queryKey: ["snapshots", accountId],
    queryFn: () =>
      call(
        api("/api/snapshots", {
          method: "GET",
          query: { accountId: accountId!, limit: 100 },
        }),
      ),
    enabled: accountId !== null,
  });
}

export function useCompareSnapshots() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { accountId: string; olderSnapshotId: string; newerSnapshotId: string }) =>
      call(
        api("/api/snapshots/compare", {
          method: "POST",
          body: {
            accountId: input.accountId,
            olderSnapshotId: input.olderSnapshotId,
            newerSnapshotId: input.newerSnapshotId,
          },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["snapshots"] }),
  });
}

export function useDeleteSnapshot() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { accountId: string; id: string }) =>
      call(
        api("/api/snapshots/:id", {
          method: "DELETE",
          params: { id: input.id },
          query: { accountId: input.accountId },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["snapshots"] }),
  });
}

// ---------------------------------------------------------------------------
// Follower movement (ADR 0016)
// ---------------------------------------------------------------------------

/**
 * The movement view for an account: the per-kind diff of its two most recent
 * snapshots, the actionable bridge subsets, and the growth trend.
 */
export function useMovement(accountId: string | null) {
  return useQuery({
    queryKey: ["movement", accountId],
    queryFn: () =>
      call(
        api("/api/movement", {
          method: "GET",
          query: { accountId: accountId! },
        }),
      ),
    enabled: accountId !== null,
  });
}

/** One paged slice of the movement list (a kind + a direction). */
export function useMovementRows(p: {
  accountId: string | null;
  kind: MovementKind;
  direction: MovementDirection;
  page: number;
  pageSize?: number;
}) {
  return useQuery({
    queryKey: ["movement", p.accountId, p.kind, p.direction, p.page, p.pageSize ?? 50],
    queryFn: () =>
      call(
        api("/api/movement/rows", {
          method: "GET",
          query: {
            accountId: p.accountId!,
            kind: p.kind,
            direction: p.direction,
            page: p.page,
            ...(p.pageSize ? { pageSize: p.pageSize } : {}),
          },
        }),
      ),
    enabled: p.accountId !== null,
    placeholderData: keepPreviousData,
  });
}

// ---------------------------------------------------------------------------
// Watchtower change digest (spec `watchtower`)
// ---------------------------------------------------------------------------

/**
 * The account's change digest: derived on demand from the two most recent
 * snapshots, never stored (ADR 0016). The assistant widget surfaces its
 * actionable segments as suggested-action buttons (propose-only — the button
 * creates a draft `awaiting_confirmation`; the user confirms separately).
 */
export function useChangeDigest(accountId: string | null) {
  return useQuery({
    queryKey: ["watchtower", "digest", accountId],
    queryFn: () =>
      call(
        api("/api/watchtower/digest", {
          method: "GET",
          query: { accountId: accountId! },
        }),
      ),
    enabled: accountId !== null,
  });
}

// ---------------------------------------------------------------------------
// Account tracking (spec `account-tracking`)
// ---------------------------------------------------------------------------

/**
 * The account's tracked targets, each enriched with its latest snapshot
 * (the latest counts) and latest scan attempt (the last-scan status,
 * including a failed scan's reason).
 */
export function useTrackedTargets(accountId: string | null) {
  return useQuery({
    queryKey: ["tracking", "targets", accountId],
    queryFn: () =>
      call(
        api("/api/tracking/targets", {
          method: "GET",
          query: { accountId: accountId! },
        }),
      ),
    enabled: accountId !== null,
  });
}

/**
 * Adds a tracked target — from the account's own followers/following
 * (`own_follower` / `own_following`) or any username (`manual`). A duplicate
 * add reports the existing target (`created: false`), never a second one.
 */
export function useAddTrackedTarget() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      accountId: string;
      username: string;
      addedFrom: "own_follower" | "own_following" | "manual";
    }) => call(api("/api/tracking/targets", { method: "POST", body: input })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["tracking"] }),
  });
}

/** Removes a tracked target (its snapshots, entries, and attempts cascade). */
export function useRemoveTrackedTarget() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { accountId: string; targetId: string }) =>
      call(
        api("/api/tracking/targets/:id", {
          method: "DELETE",
          params: { id: input.targetId },
          query: { accountId: input.accountId },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["tracking"] }),
  });
}

/**
 * Starts a tracked-target scan. The POST stays open for the whole scan
 * (minutes); the status query below polls for live counts while it is in
 * flight. An honest scan outcome (private, not found, shortfall, hard-stop)
 * is reported through the result + attempt log, never thrown.
 */
export function useScanTarget() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { accountId: string; targetId: string; force?: boolean }) =>
      call(
        api("/api/tracking/targets/:id/scan", {
          method: "POST",
          params: { id: input.targetId },
          body: { accountId: input.accountId, force: input.force },
        }),
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["tracking"] });
      qc.invalidateQueries({ queryKey: ["browser", "scan"] });
    },
    onError: () => qc.invalidateQueries({ queryKey: ["browser", "scan"] }),
  });
}

/**
 * The live status of the account's tracked-target scan (the browser job is
 * per-account). Polls while `enabled` — the screen enables it while a scan
 * is in flight or the last reading was still `running`.
 */
export function useScanStatus(accountId: string | null, targetId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ["browser", "scan", accountId, targetId],
    queryFn: () =>
      call(
        api("/api/tracking/targets/:id/scan", {
          method: "GET",
          params: { id: targetId! },
          query: { accountId: accountId! },
        }),
      ),
    enabled: enabled && accountId !== null && targetId !== null,
    refetchInterval: enabled ? 3_000 : false,
    retry: false,
  });
}

/** A target's scan attempts, newest first (the scan history). */
export function useTrackedScanAttempts(accountId: string | null, targetId: string | null) {
  return useQuery({
    queryKey: ["tracking", "attempts", accountId, targetId],
    queryFn: () =>
      call(
        api("/api/tracking/targets/:id/attempts", {
          method: "GET",
          params: { id: targetId! },
          query: { accountId: accountId! },
        }),
      ),
    enabled: accountId !== null && targetId !== null,
  });
}

/**
 * A target's on-demand movement view (design D2): the two most recent
 * snapshots, the per-kind gained/lost diff, and the count deltas. Counts-only
 * snapshots degrade to deltas + the not-scannable marker.
 */
export function useTrackedMovement(accountId: string | null, targetId: string | null) {
  return useQuery({
    queryKey: ["tracking", "movement", accountId, targetId],
    queryFn: () =>
      call(
        api("/api/tracking/targets/:id/movement", {
          method: "GET",
          params: { id: targetId! },
          query: { accountId: accountId! },
        }),
      ),
    enabled: accountId !== null && targetId !== null,
  });
}

/**
 * A target's count trend: one point per snapshot, oldest → newest (the
 * dashboard's inline SVG chart). Counts-only snapshots participate.
 */
export function useTrackedTrend(accountId: string | null, targetId: string | null) {
  return useQuery({
    queryKey: ["tracking", "trend", accountId, targetId],
    queryFn: () =>
      call(
        api("/api/tracking/targets/:id/trend", {
          method: "GET",
          params: { id: targetId! },
          query: { accountId: accountId! },
        }),
      ),
    enabled: accountId !== null && targetId !== null,
  });
}

/**
 * A target's snapshots, newest first — the member-list card's snapshot picker
 * (any snapshot from history is browsable, not just the latest).
 */
export function useTrackedSnapshots(accountId: string | null, targetId: string | null) {
  return useQuery({
    queryKey: ["tracking", "snapshots", accountId, targetId],
    queryFn: () =>
      call(
        api("/api/tracking/targets/:id/snapshots", {
          method: "GET",
          params: { id: targetId! },
          query: { accountId: accountId! },
        }),
      ),
    enabled: accountId !== null && targetId !== null,
  });
}

export interface TrackedSnapshotMembersParams {
  accountId: string | null;
  targetId: string | null;
  snapshotId: string | null;
  /** Which captured list to page through. */
  kind: "follower" | "following";
  searchTerm?: string;
  page: number;
  pageSize?: number;
}

/**
 * One page of a snapshot's captured member list (tabs + pagination + search).
 * A `not_scannable` list has no rows; a `partial` list keeps its readable rows.
 */
export function useTrackedSnapshotMembers(p: TrackedSnapshotMembersParams) {
  return useQuery({
    queryKey: [
      "tracking",
      "members",
      p.accountId,
      p.targetId,
      p.snapshotId,
      p.kind,
      p.searchTerm ?? "",
      p.page,
      p.pageSize ?? 25,
    ],
    queryFn: () =>
      call(
        api("/api/tracking/targets/:id/snapshots/:snapshotId/members", {
          method: "GET",
          params: { id: p.targetId!, snapshotId: p.snapshotId! },
          query: {
            accountId: p.accountId!,
            kind: p.kind,
            ...(p.searchTerm ? { searchTerm: p.searchTerm } : {}),
            page: p.page,
            ...(p.pageSize ? { pageSize: p.pageSize } : {}),
          },
        }),
      ),
    enabled: p.accountId !== null && p.targetId !== null && p.snapshotId !== null,
    placeholderData: keepPreviousData,
  });
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

export function usePrepareOperation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      accountId: string;
      type: OperationType;
      profileIds: readonly string[];
      /** Free-text usernames — BLOCK_ACCOUNT only (ADR 0023). */
      usernames?: readonly string[];
      title?: string;
      privacyListId?: string;
    }) =>
      call(
        api("/api/operations", {
          method: "POST",
          body: {
            accountId: input.accountId,
            type: input.type,
            profileIds: [...input.profileIds],
            ...(input.usernames ? { usernames: [...input.usernames] } : {}),
            ...(input.title ? { title: input.title } : {}),
            ...(input.privacyListId ? { privacyListId: input.privacyListId } : {}),
          },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["operations"] }),
  });
}

export function useOperations(
  accountId: string | null,
  filters: { type?: OperationType | null; status?: OperationStatus | null } = {},
) {
  return useQuery({
    queryKey: ["operations", accountId, filters.type ?? "", filters.status ?? ""],
    queryFn: () =>
      call(
        api("/api/operations", {
          method: "GET",
          query: {
            accountId: accountId!,
            ...(filters.type ? { type: filters.type } : {}),
            ...(filters.status ? { status: filters.status } : {}),
            page: 1,
            pageSize: 100,
          },
        }),
      ),
    enabled: accountId !== null,
  });
}

export function useOperation(
  id: string | null,
  activeAccountId?: string | null,
  page = 1,
  pageSize = 50,
) {
  return useQuery({
    queryKey: ["operations", id ?? "", page, pageSize],
    queryFn: () =>
      call(
        api("/api/operations/:id", {
          method: "GET",
          params: { id: id! },
          query: {
            ...(activeAccountId ? { activeAccountId: activeAccountId } : {}),
            page,
            pageSize,
          },
        }),
      ),
    enabled: id !== null,
    refetchInterval: 10_000,
    placeholderData: keepPreviousData,
  });
}

export function useConfirmOperation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id: string;
      decision: "confirmed" | "cancelled";
      activeAccountId?: string | null;
    }) =>
      call(
        api("/api/operations/:id/confirm", {
          method: "POST",
          params: { id: input.id },
          body: {
            decision: input.decision,
            ...(input.activeAccountId ? { activeAccountId: input.activeAccountId } : {}),
          },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["operations"] }),
  });
}

export function useCancelOperation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; activeAccountId?: string | null }) =>
      call(
        api("/api/operations/:id/cancel", {
          method: "POST",
          params: { id: input.id },
          body: {
            ...(input.activeAccountId ? { activeAccountId: input.activeAccountId } : {}),
          },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["operations"] }),
  });
}

export interface ItemResultInput {
  profileId: string;
  outcome: "succeeded" | "failed" | "unsupported" | "awaiting_user";
  message?: string;
  verified?: boolean;
}

/**
 * Supervised browser execution (ADR 0013). The POST is the explicit consent
 * step and returns immediately; the run then lives in the agent, so the
 * dashboard tracks it with the status query instead of keeping a request open.
 */
export function useExecuteOperation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; activeAccountId?: string | null }) =>
      call(
        api("/api/operations/:id/execute", {
          method: "POST",
          params: { id: input.id },
          body: { ...(input.activeAccountId ? { activeAccountId: input.activeAccountId } : {}) },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["operations"] }),
  });
}

export function useCancelOperationRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; activeAccountId?: string | null }) =>
      call(
        api("/api/operations/:id/execute/cancel", {
          method: "POST",
          params: { id: input.id },
          body: { ...(input.activeAccountId ? { activeAccountId: input.activeAccountId } : {}) },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["operations"] }),
  });
}

/**
 * Live progress of the operation's browser run. Enabled only while the
 * operation is `running`/`paused` with a tracked run, so a finished or
 * never-started operation costs no polling.
 */
export function useOperationExecuteStatus(
  id: string | null,
  activeAccountId: string | null,
  enabled: boolean,
) {
  return useQuery({
    queryKey: ["operations", id ?? "", "execute"],
    queryFn: () =>
      call(
        api("/api/operations/:id/execute", {
          method: "GET",
          params: { id: id! },
          query: { ...(activeAccountId ? { activeAccountId } : {}) },
        }),
      ),
    enabled: enabled && id !== null,
    refetchInterval: enabled ? 2_500 : false,
    retry: false,
  });
}

export function useReportResults() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id: string;
      results: readonly ItemResultInput[];
      activeAccountId?: string | null;
    }) =>
      call(
        api("/api/operations/:id/results", {
          method: "POST",
          params: { id: input.id },
          body: {
            results: input.results.map((r) => ({
              profileId: r.profileId,
              outcome: r.outcome,
              ...(r.message ? { message: r.message } : {}),
              ...(r.verified !== undefined ? { verified: r.verified } : {}),
            })),
            ...(input.activeAccountId ? { activeAccountId: input.activeAccountId } : {}),
          },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["operations"] }),
  });
}

// ---------------------------------------------------------------------------
// Privacy lists
// ---------------------------------------------------------------------------

export function usePrivacyLists(accountId: string | null) {
  return useQuery({
    queryKey: ["privacy", "lists", accountId],
    queryFn: () =>
      call(api("/api/privacy/lists", { method: "GET", query: { accountId: accountId! } })),
    enabled: accountId !== null,
  });
}

export function usePrivacyListDetail(id: string | null, accountId?: string | null) {
  return useQuery({
    queryKey: ["privacy", "lists", id ?? ""],
    queryFn: () =>
      call(
        api("/api/privacy/lists/:id", {
          method: "GET",
          params: { id: id! },
          query: { ...(accountId ? { accountId } : {}) },
        }),
      ),
    enabled: id !== null,
  });
}

export function useCreatePrivacyList() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      accountId: string;
      name: string;
      kind: PrivacyListKind;
      description?: string | null;
      profileIds?: readonly string[];
    }) =>
      call(
        api("/api/privacy/lists", {
          method: "POST",
          body: {
            accountId: input.accountId,
            name: input.name,
            kind: input.kind,
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.profileIds ? { profileIds: [...input.profileIds] } : {}),
          },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["privacy"] }),
  });
}

export function useReplacePrivacyListMembers() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; accountId?: string | null; profileIds: readonly string[] }) =>
      call(
        api("/api/privacy/lists/:id/members", {
          method: "PUT",
          params: { id: input.id },
          body: {
            ...(input.accountId ? { accountId: input.accountId } : {}),
            profileIds: [...input.profileIds],
          },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["privacy"] }),
  });
}

export function useDeletePrivacyList() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; accountId?: string | null }) =>
      call(
        api("/api/privacy/lists/:id", {
          method: "DELETE",
          params: { id: input.id },
          query: { ...(input.accountId ? { accountId: input.accountId } : {}) },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["privacy"] }),
  });
}

/** Strictly local preview of a privacy selection (spec §13.2). */
export function usePrivacySelection() {
  return useMutation({
    mutationFn: (input: {
      accountId: string;
      source:
        | { kind: "profiles"; profileIds: readonly string[] }
        | { kind: "privacy_list"; privacyListId: string }
        | { kind: "all_followers"; snapshotId?: string | null }
        | { kind: "all_following"; snapshotId?: string | null }
        | { kind: "close_friends"; snapshotId?: string | null };
    }) =>
      call(
        api("/api/privacy/selection", {
          method: "POST",
          body: {
            accountId: input.accountId,
            source:
              input.source.kind === "profiles"
                ? { kind: "profiles" as const, profileIds: [...input.source.profileIds] }
                : input.source.kind === "privacy_list"
                  ? { kind: "privacy_list" as const, privacyListId: input.source.privacyListId }
                  : {
                      kind: input.source.kind,
                      ...(input.source.snapshotId ? { snapshotId: input.source.snapshotId } : {}),
                    },
          },
        }),
      ),
  });
}

// ---------------------------------------------------------------------------
// Browser session
// ---------------------------------------------------------------------------

/**
 * The account's browser session state. `intervalMs` sets the polling cadence
 * while `polling` is on: screens keep the 5 s default; the browser gate
 * dialog polls faster (~2 s) while it is open (design decision 7).
 */
export function useBrowserState(accountId: string | null, polling = true, intervalMs = 5_000) {
  return useQuery({
    queryKey: ["browser", "state", accountId],
    queryFn: () =>
      call(api("/api/browser/state", { method: "GET", query: { accountId: accountId! } })),
    enabled: accountId !== null,
    refetchInterval: polling ? intervalMs : false,
  });
}

export function useLaunchBrowser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (accountId: string) =>
      call(api("/api/browser/start", { method: "POST", body: { accountId } })),
    onSettled: () => qc.invalidateQueries({ queryKey: ["browser"] }),
  });
}

export function useCloseBrowser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (accountId: string) =>
      call(api("/api/browser/close", { method: "POST", body: { accountId } })),
    onSettled: () => qc.invalidateQueries({ queryKey: ["browser"] }),
  });
}

/**
 * Fast data path: fetch the account's relationship lists from the logged-in
 * browser. The POST stays open for the whole collection (minutes); the
 * status query polls for live counts while it is in flight.
 */
export function useCollectFromBrowser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { accountId: string; force?: boolean }) =>
      call(api("/api/browser/collect", { method: "POST", body: input })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["browser"] });
      qc.invalidateQueries({ queryKey: ["snapshots"] });
      qc.invalidateQueries({ queryKey: ["relationships"] });
      qc.invalidateQueries({ queryKey: ["movement"] });
      // A full collect captures the blocked-accounts page too (ADR 0023).
      qc.invalidateQueries({ queryKey: ["blocked"] });
    },
    onError: () => qc.invalidateQueries({ queryKey: ["browser", "collect"] }),
  });
}

export function useCollectStatus(accountId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ["browser", "collect", accountId],
    queryFn: () =>
      call(api("/api/browser/collect", { method: "GET", query: { accountId: accountId! } })),
    enabled: enabled && accountId !== null,
    refetchInterval: enabled ? 3_000 : false,
    retry: false,
  });
}

/**
 * What browser execution can do (spec §15.3). The descriptions are the
 * consent wording in the operations UI — single source of truth on the server.
 */
export function useCapabilities() {
  return useQuery({
    queryKey: ["browser", "capabilities"],
    queryFn: () => call(api("/api/browser/capabilities", { method: "GET" })),
    retry: false,
  });
}

// ---------------------------------------------------------------------------
// Story viewing (experimental — ADR 0024; spec `story-viewing`)
// ---------------------------------------------------------------------------

/** The global opt-in gate (off by default). */
export function useStoryViewingOptIn() {
  return useQuery({
    queryKey: ["story-viewing", "opt-in"],
    queryFn: () => call(api("/api/story-viewing/opt-in", { method: "GET" })),
    retry: false,
  });
}

export function useSetStoryViewingOptIn() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) =>
      call(api("/api/story-viewing/opt-in", { method: "POST", body: { enabled } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["story-viewing", "opt-in"] }),
  });
}

/**
 * Prepares a run: validates the gate + targets and returns the run descriptor
 * + the consent text. Opens no browser (the consent dialog shows the server's
 * `consentMessage` — single source of truth).
 */
export function usePrepareStoryViewing() {
  return useMutation({
    mutationFn: (input: { accountId: string; usernames: readonly string[] }) =>
      call(
        api("/api/story-viewing/prepare", {
          method: "POST",
          body: { accountId: input.accountId, usernames: [...input.usernames] },
        }),
      ),
  });
}

/**
 * Executes a run with the explicit per-run consent. The POST stays open for
 * the whole run (like the collect endpoint); a challenge hard-stops it.
 */
export function useExecuteStoryViewing() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      accountId: string;
      usernames: readonly string[];
      consent: boolean;
      runId?: string;
    }) =>
      call(
        api("/api/story-viewing/execute", {
          method: "POST",
          body: {
            accountId: input.accountId,
            usernames: [...input.usernames],
            consent: input.consent,
            ...(input.runId ? { runId: input.runId } : {}),
          },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["story-media"] }),
  });
}

/** The captured story-media rows of an account (optionally one run). */
export function useStoryMedia(accountId: string | null, runId?: string | null) {
  return useQuery({
    queryKey: ["story-media", accountId, runId ?? ""],
    queryFn: () =>
      call(
        api("/api/story-media", {
          method: "GET",
          query: {
            accountId: accountId!,
            ...(runId ? { runId } : {}),
          },
        }),
      ),
    enabled: accountId !== null,
  });
}

/** Copies one captured item from temp to a user-chosen folder (a copy). */
export function useSaveStoryMedia() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; destinationFolder: string }) =>
      call(
        api("/api/story-media/:id/save", {
          method: "POST",
          params: { id: input.id },
          body: { destinationFolder: input.destinationFolder },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["story-media"] }),
  });
}

/**
 * Opens the SERVER's native "choose folder" dialog (design D8) so any browser
 * gets a real picker and the saved path is recorded. Resolves with the chosen
 * absolute path, or `null` when the user cancels. Throws when the dialog tool
 * is unavailable — the UI then falls back to a typed path.
 */
export function usePickStoryFolder() {
  return useMutation({
    mutationFn: () => call(api("/api/story-media/pick-folder", { method: "POST" })),
  });
}

/**
 * Deletes captured stories: ALL of an account (`author` omitted) or one
 * author's (`author` set). Removes the rows + their temp files; saved copies
 * (the user's own files) are kept. Returns the number of deleted rows.
 */
export function useDeleteStoryMedia() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { accountId: string; author?: string }) =>
      call(
        api("/api/story-media", {
          method: "DELETE",
          query: {
            accountId: input.accountId,
            ...(input.author !== undefined ? { author: input.author } : {}),
          },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["story-media"] }),
  });
}

// ---------------------------------------------------------------------------
// Story tray scan (spec `story-tray-scan`)
// ---------------------------------------------------------------------------

/**
 * The current held tray snapshot (GET re-fetch): null when never scanned.
 * The snapshot is ephemeral (design D2) — re-scanning refreshes it.
 */
export function useStoryTrayCurrent(accountId: string | null) {
  return useQuery({
    queryKey: ["story-tray", accountId],
    queryFn: () =>
      call(api("/api/story-tray", { method: "GET", query: { accountId: accountId! } })),
    enabled: accountId !== null,
  });
}

/**
 * Runs the read-only tray scan. The POST stays open for the scan (like the
 * collect endpoint); a challenge hard-stops it and the held snapshot stays
 * as-is until a clean scan replaces it.
 */
export function useScanStoryTray() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (accountId: string) =>
      call(api("/api/story-tray/scan", { method: "POST", body: { accountId } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["story-tray"] }),
  });
}

// ---------------------------------------------------------------------------
// Silent DM reading (experimental — ADR 0025; spec `dm-reading`)
// ---------------------------------------------------------------------------

/** The global opt-in gate (off by default). */
export function useDMReadingOptIn() {
  return useQuery({
    queryKey: ["dm-reading", "opt-in"],
    queryFn: () => call(api("/api/dm-reading/opt-in", { method: "GET" })),
    retry: false,
  });
}

export function useSetDMReadingOptIn() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) =>
      call(api("/api/dm-reading/opt-in", { method: "POST", body: { enabled } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["dm-reading", "opt-in"] }),
  });
}

/**
 * Runs the read-only inbox scan: enumerates the Direct threads WITHOUT opening
 * one, marking anything read, or blocking any request (design D9). The POST
 * stays open for the scan; a challenge hard-stops it. The result is ephemeral
 * (the thread list the user picks from).
 */
export function useScanDMInbox() {
  return useMutation({
    mutationFn: (accountId: string) =>
      call(api("/api/dm-reading/inbox-scan", { method: "POST", body: { accountId } })),
  });
}

/**
 * Prepares a run: validates the gate + thread selection and returns the run
 * descriptor + the consent text. Opens no browser (the consent dialog shows
 * the server's `consentMessage` — single source of truth).
 */
export function usePrepareDMReading() {
  return useMutation({
    mutationFn: (input: { accountId: string; threadIds: readonly string[] }) =>
      call(
        api("/api/dm-reading/prepare", {
          method: "POST",
          body: { accountId: input.accountId, threadIds: [...input.threadIds] },
        }),
      ),
  });
}

/**
 * Executes a run with the explicit per-run consent. The POST stays open for
 * the whole run (like the collect endpoint); a challenge hard-stops it.
 */
export function useExecuteDMReading() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      accountId: string;
      threadIds: readonly string[];
      consent: boolean;
      runId?: string;
    }) =>
      call(
        api("/api/dm-reading/execute", {
          method: "POST",
          body: {
            accountId: input.accountId,
            threadIds: [...input.threadIds],
            consent: input.consent,
            ...(input.runId ? { runId: input.runId } : {}),
          },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["dm-messages"] }),
  });
}

/** The captured DM messages of an account (the viewer groups them by thread). */
export function useDMMessages(accountId: string | null) {
  return useQuery({
    queryKey: ["dm-messages", accountId],
    queryFn: () => call(api("/api/dm-messages", { method: "GET", query: { accountId: accountId! } })),
    enabled: accountId !== null,
  });
}

/**
 * Deletes captured DM messages: ALL of an account (`threadId` omitted) or one
 * thread's (`threadId` set). A local-data management action — it does NOT open
 * the browser and is NOT gated by the viewing opt-in (design D8). Returns the
 * number of deleted rows.
 */
export function useDeleteDMMessages() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { accountId: string; threadId?: string }) =>
      call(
        api("/api/dm-messages", {
          method: "DELETE",
          query: {
            accountId: input.accountId,
            ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
          },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["dm-messages"] }),
  });
}

// ---------------------------------------------------------------------------
// Remote access (spec `remote-access`)
// ---------------------------------------------------------------------------

/**
 * The remote-access status: the persisted enabled state + live Tailscale
 * detection + whether `tailscale serve` is actually proxying. The wizard
 * renders its state machine from this.
 */
export function useRemoteAccessStatus() {
  return useQuery({
    queryKey: ["remote-access", "status"],
    queryFn: () => call(api("/api/remote-access/status", { method: "GET" })),
    retry: false,
  });
}

/**
 * Enables remote access: configures `tailscale serve` to the loopback port,
 * verifies it is serving, and syncs the security guard. Refuses (409) unless
 * Tailscale is connected; surfaces a serve failure (502) honestly.
 */
export function useEnableRemoteAccess() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => call(api("/api/remote-access/enable", { method: "POST" })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["remote-access"] }),
  });
}

/** Disables remote access: resets `tailscale serve` and clears the guard. */
export function useDisableRemoteAccess() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => call(api("/api/remote-access/disable", { method: "POST" })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["remote-access"] }),
  });
}

/**
 * Generates a one-time pairing session (short token + expiry, design D4). The
 * token is rendered as a QR + typed code; it is single-use and never persisted.
 */
export function useCreatePairingSession() {
  return useMutation({
    mutationFn: (label: string) =>
      call(api("/api/pairing/session", { method: "POST", body: { label } })),
  });
}

/** The paired-device list (label + created/last-seen/revoked times). */
export function usePairedDevices() {
  return useQuery({
    queryKey: ["paired-devices"],
    queryFn: () => call(api("/api/paired-devices", { method: "GET" })),
  });
}

/** Revokes a paired device's credential (subsequent requests are refused). */
export function useRevokePairedDevice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      call(api("/api/paired-devices/:id", { method: "DELETE", params: { id } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["paired-devices"] }),
  });
}

// ---------------------------------------------------------------------------
// Push notifications (spec `remote-access` — mobile-pwa delta; design D6)
// ---------------------------------------------------------------------------

/**
 * The device's push state (support + permission + subscription), read in one
 * pass. The notifications toggle renders from this; the enable/disable
 * mutations invalidate it so the UI reflects the new state. `enabled` gates the
 * read (only a paired device can subscribe, so the host never queries it).
 */
export function usePushStatus(enabled: boolean = true) {
  return useQuery({
    queryKey: ["push", "status"],
    queryFn: getPushStatus,
    enabled,
    retry: false,
  });
}

/**
 * Enables notifications on this device: fetches the VAPID public key, requests
 * permission + subscribes the PushManager (browser side), then stores the
 * subscription on the host (a paired-device credential is required — the host's
 * session token is refused). Resolves false when permission is denied or
 * dismissed (not an error); a subscription failure throws.
 */
export function useEnablePushNotifications() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<boolean> => {
      const { publicKey } = await call(api("/api/push/vapid-public-key", { method: "GET" }));
      const subscription = await subscribeToPush(publicKey);
      if (subscription === null) return false;
      await call(
        api("/api/push/subscribe", {
          method: "POST",
          body: serializeSubscription(subscription),
        }),
      );
      return true;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["push"] }),
  });
}

/**
 * Disables notifications on this device: unsubscribes the PushManager (browser
 * side) and removes the stored subscription from the host by endpoint.
 * Resolves false when there was no subscription to remove.
 */
export function useDisablePushNotifications() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<boolean> => {
      const subscription = await getExistingSubscription();
      if (subscription === null) return false;
      const { endpoint } = subscription;
      await subscription.unsubscribe();
      await call(api("/api/push/subscribe", { method: "DELETE", body: { endpoint } }));
      return true;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["push"] }),
  });
}

// ---------------------------------------------------------------------------
// Health / server info
// ---------------------------------------------------------------------------

export function useHealth() {
  return useQuery({
    queryKey: ["health"],
    queryFn: () => call(api("/api/health", { method: "GET" })),
    retry: false,
  });
}

// ---------------------------------------------------------------------------
// AI assistant (ADR 0029; specs `ai-providers` / `ai-chat`)
// ---------------------------------------------------------------------------

/** The configured LLM providers (the API key is never in this view). */
export function useLlmProviders() {
  return useQuery({
    queryKey: ["llm-providers"],
    queryFn: () => call(api("/api/llm/providers", { method: "GET" })),
  });
}

/**
 * Save a provider: `id` absent creates, present updates. `apiKey`: a non-empty
 * string stores/replaces the key; `null` clears it; absent leaves it unchanged
 * (the key travels in this request body only — never returned by a read).
 */
export function useSaveLlmProvider() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id?: string;
      name: string;
      baseUrl: string;
      protocol: LlmProtocol;
      model: string;
      apiKey?: string | null;
    }) => {
      const body = {
        name: input.name,
        baseUrl: input.baseUrl,
        protocol: input.protocol,
        model: input.model,
        ...(input.apiKey !== undefined ? { apiKey: input.apiKey } : {}),
      };
      return input.id !== undefined
        ? call(api("/api/llm/providers/:id", { method: "PUT", params: { id: input.id }, body }))
        : call(api("/api/llm/providers", { method: "POST", body }));
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["llm-providers"] }),
  });
}

export function useDeleteLlmProvider() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      call(api("/api/llm/providers/:id", { method: "DELETE", params: { id } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["llm-providers"] }),
  });
}

/** A minimal completion through the provider — success or a redacted reason. */
export function useCheckLlmProviderConnection() {
  return useMutation({
    mutationFn: (id: string) =>
      call(api("/api/llm/providers/:id/check", { method: "POST", params: { id } })),
  });
}

/** The assistant's server-side disable flag (design D8). */
export function useAssistantSettings() {
  return useQuery({
    queryKey: ["llm-settings"],
    queryFn: () => call(api("/api/llm/settings", { method: "GET" })),
  });
}

/** Sets the assistant's server-side disable flag (opt-out: off = disabled). */
export function useSetAssistantEnabled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) =>
      call(api("/api/llm/settings", { method: "PUT", body: { enabled } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["llm-settings"] }),
  });
}

/** Removes ALL stored conversations + messages (spec `ai-chat`). */
export function useClearChatHistory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => call(api("/api/llm/chat/history", { method: "DELETE" })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["chat-conversations"] });
      qc.invalidateQueries({ queryKey: ["chat-conversation"] });
    },
  });
}

/**
 * The permission view: the effective grant per scope (provider > surface >
 * global > defaults) plus the raw override rows. Absent interaction = the
 * global layer (what the Settings editor edits); pass `{ surface, providerId }`
 * to resolve the effective map for a specific interaction — e.g. the assistant
 * running against one provider (the per-provider editor).
 */
export function useLlmPermissions(interaction?: {
  surface?: string | null;
  providerId?: string | null;
}) {
  const surface = interaction?.surface ?? null;
  const providerId = interaction?.providerId ?? null;
  const query: { surface?: string; providerId?: string } = {};
  if (surface !== null) query.surface = surface;
  if (providerId !== null) query.providerId = providerId;
  return useQuery({
    queryKey: ["llm-permissions", surface, providerId],
    queryFn: () => call(api("/api/llm/permissions", { method: "GET", query })),
  });
}

/** Set one permission override at any layer (global / surface / provider). */
export function useSetLlmPermission() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      scope: LlmPermissionScope;
      granted: boolean;
      surface?: string | null;
      providerId?: string | null;
    }) => call(api("/api/llm/permissions", { method: "POST", body: input })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["llm-permissions"] }),
  });
}

/** Apply a preset at one layer (defaults to the global layer). */
export function useApplyLlmPermissionPreset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      preset: LlmPermissionPreset;
      surface?: string | null;
      providerId?: string | null;
    }) => call(api("/api/llm/permissions/preset", { method: "POST", body: input })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["llm-permissions"] }),
  });
}

/** Clear one override row — the scope falls back to the less specific layer. */
export function useDeleteLlmPermission() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      call(api("/api/llm/permissions/:id", { method: "DELETE", params: { id } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["llm-permissions"] }),
  });
}

/** The stored conversations (newest activity first is the server's order). */
export function useChatConversations(enabled: boolean = true) {
  return useQuery({
    queryKey: ["chat-conversations"],
    // The route declares a `query` object (optional `limit`); Eden requires
    // the key even when empty.
    queryFn: () => call(api("/api/llm/chat/conversations", { method: "GET", query: {} })),
    // The history switcher is the only consumer; fetch only while it is open.
    enabled,
  });
}

/** One conversation with its full message history (oldest first). */
export function useChatConversation(id: string | null) {
  return useQuery({
    queryKey: ["chat-conversation", id ?? ""],
    queryFn: () =>
      call(api("/api/llm/chat/conversations/:id", { method: "GET", params: { id: id! } })),
    enabled: id !== null,
  });
}

export function useCreateChatConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { providerId: string; accountId?: string | null; title?: string }) =>
      call(
        api("/api/llm/chat/conversations", {
          method: "POST",
          body: {
            providerId: input.providerId,
            ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
            ...(input.title !== undefined ? { title: input.title } : {}),
          },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["chat-conversations"] }),
  });
}

export function useUpdateChatConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id: string;
      title?: string;
      providerId?: string | null;
      accountId?: string | null;
    }) =>
      call(
        api("/api/llm/chat/conversations/:id", {
          method: "PATCH",
          params: { id: input.id },
          body: {
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.providerId !== undefined ? { providerId: input.providerId } : {}),
            ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
          },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["chat-conversations"] }),
  });
}

export function useDeleteChatConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      call(api("/api/llm/chat/conversations/:id", { method: "DELETE", params: { id } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["chat-conversations"] }),
  });
}
