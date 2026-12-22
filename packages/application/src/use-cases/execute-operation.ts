import {
  deriveOperationStatus,
  InvalidOperationTransitionError,
  transitionOperation,
} from "@instaanalyzer/domain";
import type { Operation, OperationItem, OperationStatus, OperationType } from "@instaanalyzer/domain";

import { ApplicationError } from "../errors";
import type {
  BrowserActionItem,
  BrowserActionResult,
  BrowserActionKind,
  BrowserActionRunOptions,
  BrowserActionStatus,
  BrowserSessionPort,
  LifecycleEventClass,
  LifecycleNotifierPort,
  OperationRepository,
  ProfileRepository,
  UnitOfWork,
} from "../ports";
import {
  assertActiveAccount,
  CancelOperationUseCase,
  ReportItemResultsUseCase,
  type ItemResultReport,
} from "./operations";

/**
 * Executes a prepared operation through the account's supervised browser
 * session (ADR 0013; spec §12.2/§16.3).
 *
 * Lifecycle contract:
 * - `execute` is the explicit consent step: it transitions the operation to
 *   `running` and starts an agent run over the operation's pending/failed
 *   items. The agent performs the actions in the visible window, human-paced,
 *   with a read-back per item, and stops hard on any challenge.
 * - `status` relays the live run and — exactly once, when the run reaches a
 *   terminal state — absorbs its results into the operation items (report →
 *   derive → pause if items remain in flight), then untracks the run.
 * - `cancel` asks the agent to stop, waits for it to settle so every click
 *   that actually happened is recorded, then cancels the operation.
 *
 * The agent-side job is the source of truth and outlives any client: the run
 * keeps going if the dashboard disconnects, and a resumed `status` poll (or a
 * later client) performs the one-time absorption.
 */

/** Statuses from which a supervised run may (re)start; all transition legally to `running`. */
const EXECUTABLE_STATUSES: ReadonlySet<OperationStatus> = new Set([
  "ready",
  "awaiting_confirmation",
  "awaiting_user_action",
  "running",
  "paused",
  "failed",
]);

const TERMINAL_STATUSES: ReadonlySet<OperationStatus> = new Set([
  "completed",
  "cancelled",
  "unsupported",
]);

/**
 * Statuses that settle an operation's run and warrant a completion push
 * (design D6). `paused` is deliberately absent: a paused operation waits for
 * an explicit resume (and a challenge hard-stop notifies separately as
 * `challenge_detected`). `failed` is included — the user should know the run
 * did not succeed even though one retry path exists.
 */
const SETTLED_FOR_PUSH: ReadonlySet<OperationStatus> = new Set([
  "completed",
  "partially_completed",
  "failed",
  "cancelled",
  "unsupported",
]);

/**
 * Hard cap per run — mirrors the agent's `ACTIONS.maxItemsPerRun` (the agent
 * enforces it too). Larger selections run in consecutive batches: after each
 * run settles, the remaining items resume with another `execute`.
 */
const MAX_ITEMS_PER_RUN = 500;

/**
 * Operation types the browser session can perform, and the agent action for
 * each. A complete `Record`: every operation type must map to an action —
 * the compiler, not a runtime 501, is the guard against a type added
 * without an executor.
 */
const ACTION_BY_TYPE: Record<OperationType, BrowserActionKind> = {
  UNFOLLOW_ACCOUNT: "unfollow",
  REMOVE_FOLLOWER: "removeFollower",
  HIDE_STORY_FROM_ACCOUNT: "hideStory",
  HIDE_STORY_FROM_SELECTION: "hideStory",
  SHOW_STORY_TO_ACCOUNT: "includeStory",
  SHOW_STORY_TO_SELECTION: "includeStory",
  APPLY_CLOSE_FRIENDS_SELECTION: "closeFriends",
  BLOCK_ACCOUNT: "block",
  UNBLOCK_ACCOUNT: "unblock",
};

const CANCEL_POLL_MS = 1_000;
/** Worst case for the in-flight item to finish (navigation + dialog + read-back) plus margin. */
const CANCEL_SETTLE_TIMEOUT_MS = 120_000;

export interface OperationExecuteStatus {
  readonly operation: Operation;
  /**
   * The agent run this operation owns, when one is tracked for it (live or
   * the last terminal one). `null` when the operation has no tracked run —
   * including after the results were absorbed.
   */
  readonly run: BrowserActionStatus | null;
}

export class ExecuteOperationUseCase {
  constructor(
    private readonly profiles: ProfileRepository,
    private readonly operations: OperationRepository,
    private readonly uow: UnitOfWork,
    private readonly browser: BrowserSessionPort,
    private readonly reportItemResults: ReportItemResultsUseCase,
    private readonly cancelOperation: CancelOperationUseCase,
    /**
     * Best-effort lifecycle notifier (design D6): operation terminal-state and
     * challenge-detected events are pushed to subscribed devices. Optional —
     * when absent (or when it fails), the operation flow is unaffected.
     */
    private readonly notifier?: LifecycleNotifierPort,
  ) {}

  /**
   * The explicit consent + start step. May be called again on a `paused` or
   * `failed` operation to resume the remaining items, or on a `running` one
   * to report the in-flight run (idempotent).
   */
  async execute(operationId: string, activeAccountId?: string): Promise<OperationExecuteStatus> {
    const operation = await this.operations.getById(operationId);
    if (!operation) throw ApplicationError.operationNotFound(operationId);
    assertActiveAccount(operation, activeAccountId);

    const action = ACTION_BY_TYPE[operation.type];
    if (!EXECUTABLE_STATUSES.has(operation.status)) {
      throw ApplicationError.operationConflict(
        `An operation in status "${operation.status}" cannot be executed`,
        { operationId: operation.id, status: operation.status },
      );
    }

    // Normalizing to `running` records the user's consent in the state
    // machine itself — not in the UI — so the stored operation is the audit
    // trail that execution was approved (ADR 0013).
    const originalStatus = operation.status;
    let op = originalStatus === "running" ? operation : transitionOperation(operation, "running");
    if (op !== operation) {
      await this.operations.updateOperation(op);
    }

    const items = await this.operations.getItems(operationId);
    const targets = items.filter((i) => i.status === "pending" || i.status === "failed");

    // Reconciliation runs (`includeStory` / `closeFriends`) are whole-list,
    // not per-item actions: the run's "items" are the membership entries that
    // tell the agent the COMPLETE target state (who must be in / out), and
    // its work is the platform list itself. A resumed run must therefore
    // carry the COMPLETE member list (not just the pending/failed items):
    // omitting a member a previous run already settled would flip it back
    // (ADR 0014/0015's correctness rule). For these, an empty target list is
    // NOT "nothing to do" — applying an empty Close Friends list is exactly
    // "remove everyone" — so the settle shortcut below skips them.
    const isReconciliation = action === "includeStory" || action === "closeFriends";
    const source = isReconciliation ? items : targets;

    if (targets.length === 0 && !isReconciliation) {
      const settled = await this.settleAggregate(op, items);
      return { operation: settled, run: await this.ownedRun(settled) };
    }

    const profileIds = [...new Set(source.map((t) => t.profileId))];
    const profileMap = await this.profiles.getByIds(profileIds);

    const browserItems: BrowserActionItem[] = [];
    const preReports: ItemResultReport[] = [];
    for (const target of source) {
      const username = profileMap.get(target.profileId)?.username;
      if (username) {
        browserItems.push({ profileId: target.profileId, username, action });
      } else {
        // No external identity to navigate to: fail it explicitly instead of
        // silently skipping (spec §15.3: unsupported work returns a typed result).
        preReports.push({
          profileId: target.profileId,
          outcome: "failed",
          message: "No username is recorded for this profile; it cannot be matched in the browser.",
          verified: false,
        });
      }
    }

    // The agent caps a run at MAX_ITEMS_PER_RUN items; the remainder stays
    // pending/failed and is picked up when the user resumes (execute again).
    // A reconciliation run's items are membership data, not per-item actions
    // — its real work bound is the agent's change count, so they are not
    // item-capped (the agent keeps its own, larger data-size guard).
    const runnable = isReconciliation
      ? browserItems
      : browserItems.slice(0, MAX_ITEMS_PER_RUN);
    const runOptions: BrowserActionRunOptions = {
      whitelist: isReconciliation ? browserItems.map((b) => b.username) : undefined,
      // A Close Friends run additionally carries the known current members
      // the target does not include (ADR 0015): the live page renders at
      // most 200 rows, so a current member the rendered rows omit is reached
      // only through the page's search.
      removals: action === "closeFriends" ? closeFriendsRemovals(op) : undefined,
    };
    let run: BrowserActionStatus;
    try {
      run = await this.browser.startActionRun(operation.accountId, runnable, runOptions);
    } catch (error) {
      // Port implementations that throw: settle, then surface the error.
      op = await this.settleUnstartedRun(op);
      throw error;
    }
    // The adapter converts agent errors into an error status instead of
    // throwing: a run that never started (no live session, agent down, ...)
    // must not leave the operation stranded as `running` with nothing to
    // absorb — settle it to `paused` now; the run's message tells the user
    // what to do (start the session), and `execute` can be called again.
    if (run.state === "error" && run.runId === null) {
      op = await this.settleUnstartedRun(op);
      return { operation: op, run };
    }

    // One run per account: if the agent reported a run that belongs to a
    // different operation, this one did not start.
    if (run.state === "running" && run.runId !== null && trackedRunId(op) !== run.runId) {
      const siblings = await this.operations.listByAccount(operation.accountId, {
        limit: 100,
        offset: 0,
      });
      // Only a `running` sibling can own the in-flight run: run ids are
      // numbered per agent PROCESS but tracked in the operation payload, so
      // they recycle across agent restarts — a stale id on a completed or
      // cancelled operation (observed live 2026-12-07: a November
      // operation's payload collided with a fresh agent's run 3) must never
      // claim a live run.
      const owner = siblings.operations.find(
        (s) => s.id !== op.id && s.status === "running" && trackedRunId(s) === run.runId,
      );
      if (owner) {
        if (originalStatus !== "running") {
          // Do not leave this operation claiming a foreign run.
          op = transitionOperation(op, "paused");
          await this.operations.updateOperation(op);
        }
        throw ApplicationError.operationConflict(
          "This account's browser session is already executing another operation.",
          { operationId: op.id, otherOperationId: owner.id },
        );
      }
    }

    if (run.runId !== null) {
      op = { ...op, payload: { ...op.payload, browserRunId: run.runId } };
      await this.operations.updateOperation(op);
    }
    if (preReports.length > 0) {
      op = await this.reportItemResults.execute(operationId, preReports, activeAccountId);
    }
    return { operation: op, run };
  }

  /**
   * Relays the live run and performs the one-time absorption when it reaches
   * a terminal state. Safe to call on any cadence: once absorbed, the
   * operation leaves `running` and the run is untracked, so later polls only
   * read.
   */
  async status(operationId: string, activeAccountId?: string): Promise<OperationExecuteStatus> {
    const operation = await this.operations.getById(operationId);
    if (!operation) throw ApplicationError.operationNotFound(operationId);
    assertActiveAccount(operation, activeAccountId);

    const run = await this.browser.actionStatus(operation.accountId);
    const tracked = trackedRunId(operation);
    const ours = run.runId !== null && tracked !== null && run.runId === tracked;
    // The agent keeps its job table in memory; an API restart loses it. A
    // tracked run whose status reports "idle" (no job) is gone — unstick the
    // operation instead of leaving it `running` forever.
    const agentLostJob = tracked !== null && run.runId === null;
    // A `running` operation that never tracked a run (its start failed, or
    // the API died between persisting the status and tracking the run) has
    // nothing in flight: unstick it the same way — its items stay pending
    // and the operation settles to `paused`, ready for a fresh start.
    const runNeverTracked = tracked === null && run.runId === null;

    let op = operation;
    let outRun: BrowserActionStatus | null = ours ? run : null;
    if (
      operation.status === "running" &&
      ((ours && run.state !== "running") || agentLostJob || runNeverTracked)
    ) {
      op = await this.absorbRun(op, activeAccountId, ours ? run : null);
      outRun = ours ? run : null;
    }
    return { operation: op, run: outRun };
  }

  /**
   * Stops the run (user decision) and cancels the operation. The in-flight
   * item finishes first, its outcome is recorded, and only then are the
   * remaining items cancelled — no real-world click goes unrecorded.
   */
  async cancel(operationId: string, activeAccountId?: string): Promise<OperationExecuteStatus> {
    const operation = await this.operations.getById(operationId);
    if (!operation) throw ApplicationError.operationNotFound(operationId);
    assertActiveAccount(operation, activeAccountId);
    if (TERMINAL_STATUSES.has(operation.status)) {
      throw ApplicationError.operationConflict(
        `An operation in status "${operation.status}" cannot be stopped`,
        { operationId: operation.id, status: operation.status },
      );
    }

    const tracked = trackedRunId(operation);
    let run = await this.browser.actionStatus(operation.accountId);
    const ours = run.runId !== null && tracked !== null && run.runId === tracked;

    if (ours && run.state === "running") {
      await this.browser.cancelActionRun(operation.accountId);
      const deadline = Date.now() + CANCEL_SETTLE_TIMEOUT_MS;
      while (Date.now() < deadline) {
        run = await this.browser.actionStatus(operation.accountId);
        if (run.state !== "running") break;
        await sleep(CANCEL_POLL_MS);
      }
    }

    let op = operation;
    const outRun: BrowserActionStatus | null = ours ? run : null;
    const needsAbsorb =
      (ours && run.state !== "running") ||
      (run.runId === null && operation.status === "running");
    if (needsAbsorb) {
      op = await this.absorbRun(op, activeAccountId, ours ? run : null);
    }

    // Then cancel the operation itself (remaining items → cancelled), unless
    // the absorbed results already settled it (partially completed, ...).
    let final: Operation;
    try {
      final = await this.cancelOperation.execute(operationId, activeAccountId);
    } catch (error) {
      if (error instanceof InvalidOperationTransitionError) {
        final = (await this.operations.getById(operationId)) ?? op;
      } else {
        throw error;
      }
    }
    return { operation: final, run: outRun };
  }

  /**
   * Reports the run's results, then settles the aggregate: derived from the
   * items, with one override — a stopped run leaves in-flight items, which
   * derive to `running`, but nothing is running anymore, so the operation is
   * forced to `paused` (the one legal edge) and waits for an explicit resume.
   */
  private async absorbRun(
    op: Operation,
    activeAccountId: string | undefined,
    run: BrowserActionStatus | null,
  ): Promise<Operation> {
    const reports = run ? toItemReports(run.results) : [];
    let next = op;
    if (reports.length > 0) {
      next = await this.reportItemResults.execute(op.id, reports, activeAccountId);
    } else {
      next = (await this.operations.getById(op.id)) ?? next;
    }
    const items = await this.operations.getItems(next.id);
    let target: OperationStatus;
    if (next.type === "APPLY_CLOSE_FRIENDS_SELECTION" && items.length === 0 && run !== null) {
      // An empty Close Friends list has no items to derive an aggregate from
      // (deriveOperationStatus([]) is "failed" — a guard for malformed
      // batches). The run's own terminal state IS the outcome: the run
      // verified the whole reconciliation.
      target =
        run.state === "done"
          ? "completed"
          : run.state === "cancelled"
            ? "cancelled"
            : run.state === "restricted" || run.state === "not_logged_in"
              ? "paused"
              : "failed";
    } else {
      const derived = deriveOperationStatus(items);
      target = derived === "running" ? "paused" : derived;
    }
    let settled = next;
    try {
      settled = transitionOperation(next, target);
    } catch {
      // A concurrent poll may have settled it first; keep the persisted state.
    }
    const final = { ...settled, payload: { ...settled.payload, browserRunId: null } };
    await this.uow.run(async () => this.operations.updateOperation(final));
    // Best-effort lifecycle notification (design D6): fire-and-forget so the
    // status poll is never delayed by the outbound push. Failures are
    // swallowed inside `notifyLifecycle` — the operation flow never depends
    // on the push service.
    void this.notifyLifecycle(final, run, items);
    return final;
  }

  /**
   * Emits the lifecycle notification for a settled run (design D6): a
   * challenge hard-stop (`restricted` / `not_logged_in`) notifies
   * `challenge_detected` (resume needed); any other settled status notifies
   * `operation_completed`. The payload carries the event class and aggregate
   * item counts ONLY — never usernames or DM text (spec `remote-access` —
   * mobile-pwa delta: "Minimal notification payloads").
   */
  private async notifyLifecycle(
    operation: Operation,
    run: BrowserActionStatus | null,
    items: readonly OperationItem[],
  ): Promise<void> {
    try {
      if (this.notifier === undefined) return;
      const challenged =
        run !== null && (run.state === "restricted" || run.state === "not_logged_in");
      const event: LifecycleEventClass | null = challenged
        ? "challenge_detected"
        : SETTLED_FOR_PUSH.has(operation.status)
          ? "operation_completed"
          : null;
      if (event === null) return;
      await this.notifier.notify({
        event,
        counts: {
          completed: items.filter((i) => i.status === "completed").length,
          failed: items.filter((i) => i.status === "failed").length,
          pending: items.filter((i) => i.status === "pending").length,
        },
      });
    } catch {
      // Best-effort: a push failure never breaks the operation flow.
    }
  }

  /**
   * Settles an operation whose run never started (no live session, agent
   * down): `running` → `paused` (the one legal edge), untracked, items left
   * pending for a fresh start once the session is back.
   */
  private async settleUnstartedRun(op: Operation): Promise<Operation> {
    if (op.status !== "running") return op;
    const settled = transitionOperation(op, "paused");
    const final = { ...settled, payload: { ...settled.payload, browserRunId: null } };
    await this.uow.run(async () => this.operations.updateOperation(final));
    return final;
  }

  /**
   * Settles the aggregate after a run that had nothing left to do (all items
   * already resolved). Same derive/pause rule as {@link absorbRun}.
   */
  private async settleAggregate(
    op: Operation,
    items: readonly OperationItem[],
  ): Promise<Operation> {
    const derived = deriveOperationStatus(items);
    const target: OperationStatus = derived === "running" ? "paused" : derived;
    let settled: Operation;
    try {
      settled = transitionOperation(op, target);
    } catch {
      return op;
    }
    if (settled === op) return op;
    const final = { ...settled, payload: { ...settled.payload, browserRunId: null } };
    await this.uow.run(async () => this.operations.updateOperation(final));
    return final;
  }

  /** The tracked agent run for an operation, or `null` when none is tracked. */
  private async ownedRun(operation: Operation): Promise<BrowserActionStatus | null> {
    const tracked = trackedRunId(operation);
    if (tracked === null) return null;
    const run = await this.browser.actionStatus(operation.accountId);
    return run.runId !== null && run.runId === tracked ? run : null;
  }
}

/** The browser run id tracked in the operation payload, if any. */
function trackedRunId(operation: Operation): number | null {
  const value = operation.payload.browserRunId;
  return typeof value === "number" ? value : null;
}

/**
 * The known current Close Friends members the apply must remove, recorded in
 * the operation payload at prepare time (the export's point-in-time CF people
 * page, best-effort — ADR 0015 point 4). Defensive about the payload's
 * opacity: anything that is not a string username is dropped.
 */
function closeFriendsRemovals(operation: Operation): string[] {
  const closeFriends = operation.payload.closeFriends;
  const preview =
    closeFriends !== null && typeof closeFriends === "object"
      ? (closeFriends as { preview?: { removed?: unknown } }).preview
      : undefined;
  const removed = preview && Array.isArray(preview.removed) ? preview.removed : [];
  return removed.filter((r): r is string => typeof r === "string");
}

/**
 * Maps agent outcomes to the operation model's report outcomes.
 * `restricted` / `not_logged_in` are `awaiting_user`, never `failed`: the
 * session needs the user, and the item stays retryable — resuming is an
 * explicit user action, so no restricted request is ever retried
 * automatically (spec §16.3).
 */
function toItemReports(results: readonly BrowserActionResult[]): ItemResultReport[] {
  return results.map((r) => {
    if (r.outcome === "succeeded" || r.outcome === "already_done") {
      return {
        profileId: r.profileId,
        outcome: "succeeded",
        message: r.message ?? undefined,
        verified: r.verified,
      };
    }
    if (r.outcome === "restricted" || r.outcome === "not_logged_in") {
      return {
        profileId: r.profileId,
        outcome: "awaiting_user",
        message: r.message ?? undefined,
        verified: false,
      };
    }
    return {
      profileId: r.profileId,
      outcome: "failed",
      message: r.message ?? "Execution failed.",
      verified: false,
    };
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
