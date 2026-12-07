import { nowIso } from "@instaanalyzer/shared";

/**
 * Generic operation model (spec §15).
 *
 * An Operation is a user-initiated batch of external Instagram actions
 * (unfollow, remove follower, hide story, ...). Execution status and
 * verification status are deliberately separate: an operation may be
 * *completed* (all items processed) yet only *user-confirmed*, because a
 * successful click is not proof the external action took effect.
 */

export type OperationType =
  | "UNFOLLOW_ACCOUNT"
  | "REMOVE_FOLLOWER"
  | "HIDE_STORY_FROM_ACCOUNT"
  | "HIDE_STORY_FROM_SELECTION"
  | "SHOW_STORY_TO_ACCOUNT"
  | "SHOW_STORY_TO_SELECTION"
  | "APPLY_CLOSE_FRIENDS_SELECTION"
  | "BLOCK_ACCOUNT"
  | "UNBLOCK_ACCOUNT";

export type OperationStatus =
  | "draft"
  | "ready"
  | "awaiting_confirmation"
  | "awaiting_user_action"
  | "running"
  | "paused"
  | "completed"
  | "partially_completed"
  | "failed"
  | "cancelled"
  | "unsupported";

/** Kept independent of OperationStatus on purpose (spec §15). */
export type VerificationStatus = "unverified" | "user_confirmed" | "externally_verified";

export interface Operation {
  readonly id: string;
  readonly accountId: string;
  readonly type: OperationType;
  readonly status: OperationStatus;
  readonly verificationStatus: VerificationStatus;
  /** Human-facing summary, e.g. "Unfollow 128 accounts". */
  readonly title: string;
  /** Type-specific data (e.g. linked privacy list id), opaque to the state machine. */
  readonly payload: Record<string, unknown>;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

export type OperationItemStatus =
  "pending" | "running" | "completed" | "failed" | "skipped" | "cancelled" | "unsupported";

export interface OperationItem {
  readonly id: string;
  readonly operationId: string;
  readonly profileId: string;
  readonly status: OperationItemStatus;
  readonly verificationStatus: VerificationStatus;
  readonly attempts: number;
  /** Last error message, redacted of any sensitive material. */
  readonly lastError: string | null;
  readonly updatedAt: string;
}

export interface CreateOperationInput {
  readonly accountId: string;
  readonly type: OperationType;
  readonly title: string;
  readonly payload?: Record<string, unknown>;
}

export function createOperation(
  id: string,
  input: CreateOperationInput,
  now: string = nowIso(),
): Operation {
  const title = input.title.trim();
  if (title.length < 1 || title.length > 200) {
    throw new Error("Operation title must be 1-200 characters");
  }
  return {
    id,
    accountId: input.accountId,
    type: input.type,
    status: "draft",
    verificationStatus: "unverified",
    title,
    payload: input.payload ?? {},
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    completedAt: null,
  };
}

export function createOperationItem(
  id: string,
  operationId: string,
  profileId: string,
  now: string = nowIso(),
): OperationItem {
  return {
    id,
    operationId,
    profileId,
    status: "pending",
    verificationStatus: "unverified",
    attempts: 0,
    lastError: null,
    updatedAt: now,
  };
}

/**
 * Legal transitions for the operation lifecycle. Terminal states have no
 * successors. `unsupported` is a terminal classification, not a failure:
 * it records that the platform does not permit the action at all.
 */
const TRANSITIONS: ReadonlyMap<OperationStatus, readonly OperationStatus[]> = new Map([
  // `unsupported` is reachable from the planning states: capability checks
  // run while an operation is still being prepared (spec §15.3).
  // Confirmation may jump straight to execution states when the user
  // confirms without an intermediate review step.
  ["draft", ["ready", "awaiting_user_action", "running", "unsupported", "cancelled"]],
  [
    "ready",
    ["awaiting_confirmation", "awaiting_user_action", "running", "unsupported", "cancelled"],
  ],
  ["awaiting_confirmation", ["awaiting_user_action", "running", "cancelled"]],
  // The user-guided (local, no-executor) path can end straight from
  // `awaiting_user_action`: the user reports the outcome of the action they
  // performed in the browser and the aggregate status is derived from the
  // items — the operation never passes through `running`.
  [
    "awaiting_user_action",
    ["running", "paused", "completed", "partially_completed", "failed", "cancelled"],
  ],
  // A running batch can always be aborted: `CancelOperationUseCase`
  // transitions it (and its in-flight items) straight to `cancelled`.
  ["running", ["paused", "completed", "partially_completed", "failed", "cancelled"]],
  ["paused", ["running", "cancelled"]],
  ["completed", []],
  ["partially_completed", []],
  ["failed", ["running"]], // retry after failure is allowed
  ["cancelled", []],
  ["unsupported", []],
]);

export function canTransition(from: OperationStatus, to: OperationStatus): boolean {
  return TRANSITIONS.get(from)?.includes(to) ?? false;
}

export function assertTransition(
  from: OperationStatus,
  to: OperationStatus,
  operationId: string,
): void {
  if (from === to) return;
  if (!canTransition(from, to)) {
    throw new InvalidOperationTransitionError(operationId, from, to);
  }
}

/** Applies a status transition, stamping start/completion times correctly. */
export function transitionOperation(
  operation: Operation,
  to: OperationStatus,
  now: string = nowIso(),
): Operation {
  assertTransition(operation.status, to, operation.id);
  if (to === operation.status) return operation;
  return {
    ...operation,
    status: to,
    updatedAt: now,
    startedAt: operation.startedAt ?? (to === "running" ? now : operation.startedAt),
    completedAt:
      to === "completed" || to === "partially_completed" || to === "failed" || to === "cancelled"
        ? now
        : operation.completedAt,
  };
}

/** Terminal statuses that must never change again. */
/** `failed` is also effectively terminal except that it allows one retry path back to `running`. */
export const TERMINAL_STATUSES: ReadonlySet<OperationStatus> = new Set([
  "completed",
  "cancelled",
  "unsupported",
]);

/**
 * Derives the aggregate operation status from item statuses.
 * Used when an executor finishes a batch to pick completed /
 * partially_completed / failed consistently.
 */
export function deriveOperationStatus(items: readonly OperationItem[]): OperationStatus {
  if (items.length === 0) return "failed";
  let completed = 0;
  let unsupported = 0;
  let inFlight = 0;
  let cancelled = 0;
  for (const item of items) {
    switch (item.status) {
      case "completed":
        completed++;
        break;
      case "failed":
        // Nothing to tally: a failure is whatever remains once the completed,
        // unsupported, in-flight, and cancelled items are accounted for (see
        // the checks below).
        break;
      case "unsupported":
        unsupported++;
        break;
      case "pending":
      case "running":
      case "skipped":
        inFlight++;
        break;
      case "cancelled":
        // Cancelled items are intentional non-actions; they are excluded from
        // the aggregate entirely (they count as neither success nor failure).
        cancelled++;
        break;
    }
  }
  if (inFlight > 0) return "running";
  const effective = items.length - cancelled;
  if (effective === 0) return "cancelled"; // every item was cancelled
  if (completed === effective) return "completed";
  if (completed + unsupported === effective) return "completed";
  if (completed > 0) return "partially_completed";
  return "failed";
}

export class InvalidOperationTransitionError extends Error {
  constructor(
    readonly operationId: string,
    readonly from: OperationStatus,
    readonly to: OperationStatus,
  ) {
    super(`Illegal operation transition for ${operationId}: ${from} → ${to}`);
    this.name = "InvalidOperationTransitionError";
  }
}
