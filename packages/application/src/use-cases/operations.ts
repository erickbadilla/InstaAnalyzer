import { generateId } from "@instaanalyzer/shared";
import {
  CLOSE_FRIENDS_MAX_MEMBERS,
  createOperation,
  createOperationItem,
  deriveOperationStatus,
  normalizeUsername,
  transitionOperation,
} from "@instaanalyzer/domain";
import type {
  Operation,
  OperationItem,
  OperationItemStatus,
  OperationType,
  VerificationStatus,
} from "@instaanalyzer/domain";

import { ApplicationError } from "../errors";
import type {
  AccountRepository,
  OperationListQuery,
  OperationRepository,
  ProfileRepository,
  RelationshipManagementPort,
  SnapshotRepository,
  UnitOfWork,
} from "../ports";

/**
 * Account safety (spec §10.3): any operation that touches the outside world
 * must be bound to the account whose session will perform it. Callers pass
 * the *active* account (the one currently authenticated in the browser);
 * these use cases refuse to proceed when it does not match.
 */
export function assertActiveAccount(
  operation: Operation,
  activeAccountId: string | undefined,
): void {
  if (activeAccountId !== undefined && activeAccountId !== operation.accountId) {
    throw ApplicationError.operationConflict(
      "The active account does not match the operation's account",
      { operationId: operation.id, expected: operation.accountId, active: activeAccountId },
    );
  }
}

// ---------------------------------------------------------------------------
// Preparation
// ---------------------------------------------------------------------------

export interface PrepareOperationCommand {
  readonly accountId: string;
  readonly type: OperationType;
  /** Target profile ids (already resolved from the UI selection). */
  readonly profileIds: readonly string[];
  readonly title?: string;
  /** Optional linked privacy list, recorded in the payload. */
  readonly privacyListId?: string;
}

export class PrepareOperationUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly snapshots: SnapshotRepository,
    private readonly profiles: ProfileRepository,
    private readonly operations: OperationRepository,
    private readonly uow: UnitOfWork,
    /**
     * External execution capability probe. May be null when no execution
     * adapter is available (pure local preparation mode).
     */
    private readonly management: RelationshipManagementPort | null,
  ) {}

  async execute(cmd: PrepareOperationCommand): Promise<Operation> {
    const account = await this.accounts.getById(cmd.accountId);
    if (!account) throw ApplicationError.accountNotFound(cmd.accountId);

    const uniqueIds = [...new Set(cmd.profileIds)];
    // A Close Friends apply may legitimately select NOBODY: applying an empty
    // list removes everyone from the platform's list (ADR 0015 point 3).
    // Every other type needs at least one target.
    if (uniqueIds.length === 0 && cmd.type !== "APPLY_CLOSE_FRIENDS_SELECTION") {
      throw new ApplicationError("PRIVACY_SELECTION_INCOMPLETE", "No target accounts selected", {
        type: cmd.type,
      });
    }

    const profileMap = await this.profiles.getByIds(uniqueIds);
    const missing = uniqueIds.filter((id) => !profileMap.has(id));
    if (missing.length > 0) {
      throw ApplicationError.profileNotFound(missing[0]!);
    }

    const snapshot = await this.snapshots.latestByAccount(cmd.accountId);

    // Guard against selecting accounts that do not actually have the
    // relationship the operation assumes (e.g. "unfollow" a profile that is
    // not in our following set). Enforced only when a snapshot exists.
    // A Close Friends apply assumes the following set too: the web page's
    // committable pool IS the people the account follows, so a pick outside
    // it could never be committed (ADR 0015 point 2).
    if (snapshot) {
      const entries = await this.snapshots.listEntries(
        snapshot.id,
        cmd.type === "UNFOLLOW_ACCOUNT" || cmd.type === "APPLY_CLOSE_FRIENDS_SELECTION"
          ? "following"
          : cmd.type === "REMOVE_FOLLOWER"
            ? "follower"
            : undefined,
      );
      const expected = new Set(entries.map((e) => e.profileId));
      const unexpected = uniqueIds.filter((id) => !expected.has(id));
      if (unexpected.length > 0) {
        throw new ApplicationError(
          "PRIVACY_SELECTION_INCOMPLETE",
          `${unexpected.length} selected accounts are not in the expected relationship set of the latest snapshot`,
          { snapshotId: snapshot.id, unexpected: unexpected.slice(0, 20) },
        );
      }
    }

    // The platform's Close Friends cap is a workflow bound the user can see
    // (ADR 0015): refused with both numbers, never truncated.
    if (
      cmd.type === "APPLY_CLOSE_FRIENDS_SELECTION" &&
      uniqueIds.length > CLOSE_FRIENDS_MAX_MEMBERS
    ) {
      throw ApplicationError.listLimitExceeded(
        "close_friends",
        CLOSE_FRIENDS_MAX_MEMBERS,
        uniqueIds.length,
      );
    }

    let payload: Record<string, unknown> = cmd.privacyListId
      ? { privacyListId: cmd.privacyListId }
      : {};

    if (cmd.type === "APPLY_CLOSE_FRIENDS_SELECTION") {
      // Apply preview diff (ADR 0015 point 4): the export's point-in-time
      // Close Friends people page is the only authorized read of the current
      // platform list. The diff is informational — the live page is the truth
      // the run reconciles against, and its absence never blocks an apply —
      // but its removals are named in the consent and passed to the run,
      // which searches the page for the members the rendered rows omit.
      const targetNames = uniqueIds
        .map((id) => profileMap.get(id)?.username)
        .filter((u): u is string => u !== undefined);
      const target = new Set(targetNames.map(normalizeUsername));
      const currentEntries = snapshot
        ? await this.snapshots.listEntries(snapshot.id, "close_friend")
        : [];
      const current = new Map(
        currentEntries.map((e) => [normalizeUsername(e.username), e.username]),
      );
      const kept: string[] = [];
      const added: string[] = [];
      for (const username of targetNames) {
        const currentName = current.get(normalizeUsername(username));
        if (currentName !== undefined) kept.push(currentName);
        else added.push(username);
      }
      const removed = [...current.values()].filter((name) => !target.has(normalizeUsername(name)));
      payload = {
        ...payload,
        closeFriends: {
          preview: {
            kept,
            added,
            removed,
            // False when the export carried no Close Friends section (most
            // exports do not): the current list is unknown, and the consent
            // says the run will reconcile the live page as its truth.
            currentKnown: currentEntries.length > 0,
          },
        },
      };
    }

    const operation = createOperation(generateId(), {
      accountId: account.id,
      type: cmd.type,
      title: cmd.title ?? defaultTitle(cmd.type, uniqueIds.length),
      payload,
    });

    let status: Operation["status"] = "ready";
    if (this.management) {
      const capabilities = await this.management.getCapabilities();
      const capability = capabilityForType(cmd.type, capabilities);
      if (!capability.supported) {
        status = "unsupported";
      }
    }

    const items = uniqueIds.map((profileId) =>
      createOperationItem(generateId(), operation.id, profileId),
    );

    return this.uow.run(async () => {
      const created = await this.operations.create(operation, items);
      if (status !== created.status) {
        const transitioned = transitionOperation(created, status);
        await this.operations.updateOperation(transitioned);
        return transitioned;
      }
      return created;
    });
  }
}

function defaultTitle(type: OperationType, count: number): string {
  if (type === "APPLY_CLOSE_FRIENDS_SELECTION") {
    return count === 0
      ? "Apply Close Friends list (clear the list)"
      : `Apply Close Friends list (${count} people)`;
  }
  const label: Record<OperationType, string> = {
    UNFOLLOW_ACCOUNT: "Unfollow",
    REMOVE_FOLLOWER: "Remove followers",
    HIDE_STORY_FROM_ACCOUNT: "Hide stories from",
    HIDE_STORY_FROM_SELECTION: "Hide stories from selection",
    SHOW_STORY_TO_ACCOUNT: "Show stories to",
    SHOW_STORY_TO_SELECTION: "Show stories to selection",
    APPLY_CLOSE_FRIENDS_SELECTION: "Apply Close Friends list",
    PREPARE_POST_AUDIENCE: "Prepare post audience",
  };
  return `${label[type]} ${count} account${count === 1 ? "" : "s"}`;
}

function capabilityForType(
  type: OperationType,
  capabilities: Awaited<ReturnType<RelationshipManagementPort["getCapabilities"]>>,
) {
  switch (type) {
    case "UNFOLLOW_ACCOUNT":
      return capabilities.unfollow;
    case "REMOVE_FOLLOWER":
      return capabilities.removeFollower;
    case "HIDE_STORY_FROM_ACCOUNT":
    case "HIDE_STORY_FROM_SELECTION":
      return capabilities.hideStoryFromSelection;
    case "SHOW_STORY_TO_ACCOUNT":
    case "SHOW_STORY_TO_SELECTION":
      return capabilities.showStoryToSelection;
    case "APPLY_CLOSE_FRIENDS_SELECTION":
      return capabilities.applyCloseFriendsSelection;
    case "PREPARE_POST_AUDIENCE":
      // Post audience planning is local by design; no external capability.
      return { supported: true, mode: "user_guided" as const, description: "Local planning" };
  }
}

// ---------------------------------------------------------------------------
// Confirmation and execution lifecycle
// ---------------------------------------------------------------------------

export class ConfirmOperationUseCase {
  constructor(
    private readonly operations: OperationRepository,
    private readonly uow: UnitOfWork,
    private readonly management: RelationshipManagementPort | null,
  ) {}

  /**
   * Confirms (or cancels) a prepared operation.
   * A *supervised* browser run needs the separate, explicit execute consent
   * (ADR 0013), so a confirmed supervised operation waits at
   * `awaiting_user_action` until the user presses Execute. Everything else
   * that is supported — user-guided work, or a reserved `authorized_api`
   * executor — moves to `running` at confirm time: the user is the executor
   * and the confirmation is the consent that the work starts.
   */
  async execute(
    operationId: string,
    decision: "confirmed" | "cancelled",
    activeAccountId?: string,
  ): Promise<Operation> {
    const operation = await this.operations.getById(operationId);
    if (!operation) throw ApplicationError.operationNotFound(operationId);
    assertActiveAccount(operation, activeAccountId);

    let next: Operation["status"];
    if (decision === "cancelled") {
      next = "cancelled";
    } else if (this.management) {
      const capabilities = await this.management.getCapabilities();
      const capability = capabilityForType(operation.type, capabilities);
      next =
        capability.mode === "supervised" || !capability.supported
          ? "awaiting_user_action"
          : "running";
    } else {
      next = "awaiting_user_action";
    }

    return this.uow.run(async () => {
      const transitioned = transitionOperation(operation, next);
      if (next === "cancelled") {
        const items = await this.operations.getItems(operationId);
        const cancelledItems = items.map((item) =>
          item.status === "pending"
            ? {
                ...item,
                status: "cancelled" as OperationItemStatus,
                updatedAt: transitioned.updatedAt,
              }
            : item,
        );
        await this.operations.updateItems(cancelledItems);
      }
      return this.operations.updateOperation(transitioned);
    });
  }
}

/**
 * Reports execution outcomes for individual items (from the user-guided
 * flow or an authorized executor), then derives and persists the aggregate
 * operation status and verification level.
 */
export interface ItemResultReport {
  readonly profileId: string;
  readonly outcome: "succeeded" | "failed" | "unsupported" | "awaiting_user";
  readonly message?: string;
  readonly verified?: boolean;
}

export class ReportItemResultsUseCase {
  constructor(
    private readonly operations: OperationRepository,
    private readonly uow: UnitOfWork,
  ) {}

  async execute(
    operationId: string,
    results: readonly ItemResultReport[],
    activeAccountId?: string,
  ): Promise<Operation> {
    const operation = await this.operations.getById(operationId);
    if (!operation) throw ApplicationError.operationNotFound(operationId);
    assertActiveAccount(operation, activeAccountId);
    if (results.length === 0) return operation;
    if (
      operation.status !== "running" &&
      operation.status !== "awaiting_user_action" &&
      operation.status !== "paused"
    ) {
      throw ApplicationError.operationConflict(
        `Cannot report results for an operation in status "${operation.status}"`,
        { operationId },
      );
    }

    const items = await this.operations.getItems(operationId);

    const updatedItems = items.map((item) => {
      const report = results.find((r) => r.profileId === item.profileId);
      if (!report || item.status === "completed" || item.status === "cancelled") {
        return item;
      }
      const now = operation.updatedAt;
      const status: OperationItemStatus =
        report.outcome === "succeeded"
          ? "completed"
          : report.outcome === "failed"
            ? "failed"
            : report.outcome === "unsupported"
              ? "unsupported"
              : item.status === "running"
                ? "pending"
                : item.status;
      return {
        ...item,
        status,
        // A "succeeded" report with no verification evidence still means the
        // user says they did it: that is exactly `user_confirmed`. Only a
        // trustworthy verification mechanism raises the level to
        // `externally_verified` (spec §15: the two are never conflated).
        verificationStatus:
          report.verified === true
            ? "externally_verified"
            : report.outcome === "succeeded"
              ? "user_confirmed"
              : item.verificationStatus,
        attempts: report.outcome === "failed" ? item.attempts + 1 : item.attempts,
        lastError:
          report.outcome === "failed" ? (report.message ?? "execution failed").slice(0, 500) : null,
        updatedAt: now,
      };
    });

    const derived = deriveOperationStatus(updatedItems);
    let next = operation;
    try {
      next = transitionOperation(operation, derived);
    } catch {
      // Defensive: a repeat report on an already-final operation would be an
      // illegal transition; keep the operation in its current state.
    }

    const verification: VerificationStatus = updatedItems.every(
      (item) => item.verificationStatus === "externally_verified",
    )
      ? "externally_verified"
      : updatedItems.some((item) => item.verificationStatus === "user_confirmed")
        ? "user_confirmed"
        : next.verificationStatus;

    const persisted = {
      ...next,
      verificationStatus: verification,
      updatedAt: next.updatedAt,
    };

    return this.uow.run(async () => {
      await this.operations.updateItems(updatedItems);
      return this.operations.updateOperation(persisted);
    });
  }
}

export class CancelOperationUseCase {
  constructor(
    private readonly operations: OperationRepository,
    private readonly uow: UnitOfWork,
  ) {}

  async execute(operationId: string, activeAccountId?: string): Promise<Operation> {
    const operation = await this.operations.getById(operationId);
    if (!operation) throw ApplicationError.operationNotFound(operationId);
    assertActiveAccount(operation, activeAccountId);

    return this.uow.run(async () => {
      const transitioned = transitionOperation(operation, "cancelled");
      const items = await this.operations.getItems(operationId);
      const updatedItems = items.map((item) =>
        item.status === "pending" || item.status === "running"
          ? {
              ...item,
              status: "cancelled" as OperationItemStatus,
              updatedAt: transitioned.updatedAt,
            }
          : item,
      );
      await this.operations.updateItems(updatedItems);
      return this.operations.updateOperation(transitioned);
    });
  }
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export class ListOperationsUseCase {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly operations: OperationRepository,
  ) {}

  async execute(
    accountId: string,
    query: Omit<OperationListQuery, "limit" | "offset"> & {
      page: number;
      pageSize: number;
    },
  ): Promise<{ operations: Operation[]; total: number }> {
    const account = await this.accounts.getById(accountId);
    if (!account) throw ApplicationError.accountNotFound(accountId);
    const pageSize = Math.min(Math.max(query.pageSize, 1), 100);
    const page = Math.max(query.page, 1);
    return this.operations.listByAccount(accountId, {
      type: query.type,
      status: query.status,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });
  }
}

/** Upper bound on the detail's item page size (the movement rows' bound). */
const MAX_PAGE_SIZE = 200;

/**
 * The operation detail for the dashboard: the operation, one page of its
 * items (DB-paged — `prepareBody` allows up to 100k items, and the detail
 * polls while a run is live), and the whole-operation status aggregates the
 * progress bar and confirm count need regardless of the page.
 */
export class GetOperationUseCase {
  constructor(
    private readonly operations: OperationRepository,
    private readonly profiles: ProfileRepository,
  ) {}

  async execute(
    operationId: string,
    activeAccountId?: string,
    page = 1,
    pageSize = 50,
  ): Promise<{
    operation: Operation;
    total: number;
    page: number;
    pageSize: number;
    completed: number;
    unsupported: number;
    items: Array<OperationItem & { username: string | null; displayName: string | null }>;
  }> {
    const operation = await this.operations.getById(operationId);
    if (!operation) throw ApplicationError.operationNotFound(operationId);
    assertActiveAccount(operation, activeAccountId);

    const clampedPageSize = Math.min(Math.max(Math.floor(pageSize) || 50, 1), MAX_PAGE_SIZE);
    const clampedPage = Math.max(Math.floor(page) || 1, 1);

    const [paged, counts] = await Promise.all([
      this.operations.getItemsPage(
        operationId,
        clampedPageSize,
        (clampedPage - 1) * clampedPageSize,
      ),
      this.operations.countItemsByStatus(operationId),
    ]);
    const profileIds = [...new Set(paged.items.map((item) => item.profileId))];
    const profiles =
      profileIds.length > 0 ? await this.profiles.getByIds(profileIds) : new Map<string, never>();

    return {
      operation,
      total: paged.total,
      page: clampedPage,
      pageSize: clampedPageSize,
      completed: counts.completed ?? 0,
      unsupported: counts.unsupported ?? 0,
      items: paged.items.map((item) => {
        const profile = profiles.get(item.profileId);
        return {
          ...item,
          username: profile?.username ?? null,
          displayName: profile?.displayName ?? null,
        };
      }),
    };
  }
}
