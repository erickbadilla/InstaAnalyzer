import { describe, expect, test } from "bun:test";
import {
  canTransition,
  createOperation,
  createOperationItem,
  deriveOperationStatus,
  InvalidOperationTransitionError,
  transitionOperation,
} from "../src/operation";
import type {
  Operation,
  OperationItem,
  OperationItemStatus,
  OperationStatus,
} from "../src/operation";

function operation(status: OperationStatus = "draft"): Operation {
  const op = createOperation("op1", {
    accountId: "acc1",
    type: "UNFOLLOW_ACCOUNT",
    title: "Unfollow 3 accounts",
  });
  // Force the fixture status without touching the state machine
  return { ...op, status };
}

describe("operation state machine", () => {
  test("happy path draft → ready → awaiting_confirmation → running → completed", () => {
    let op = operation("draft");
    op = transitionOperation(op, "ready");
    op = transitionOperation(op, "awaiting_confirmation");
    op = transitionOperation(op, "running");
    expect(op.startedAt).not.toBeNull();
    op = transitionOperation(op, "completed");
    expect(op.status).toBe("completed");
    expect(op.completedAt).not.toBeNull();
  });

  test("user-guided path through awaiting_user_action", () => {
    let op = operation("ready");
    op = transitionOperation(op, "awaiting_confirmation");
    op = transitionOperation(op, "awaiting_user_action");
    op = transitionOperation(op, "running");
    op = transitionOperation(op, "partially_completed");
    expect(op.status).toBe("partially_completed");
  });

  test("pausing and resuming", () => {
    let op = operation("running");
    op = transitionOperation(op, "paused");
    op = transitionOperation(op, "running");
    expect(op.status).toBe("running");
  });

  test("retry after failure", () => {
    const op = transitionOperation(operation("failed"), "running");
    expect(op.status).toBe("running");
  });

  test("terminal states reject all transitions", () => {
    for (const from of ["completed", "cancelled", "unsupported"] as const) {
      for (const to of ["draft", "ready", "running", "completed", "failed", "cancelled"] as const) {
        expect(canTransition(from, to), `${from} → ${to}`).toBe(false);
      }
    }
  });

  test("illegal transitions throw a typed error", () => {
    expect(() => transitionOperation(operation("draft"), "completed")).toThrow(
      InvalidOperationTransitionError,
    );
    expect(() => transitionOperation(operation("completed"), "running")).toThrow(
      InvalidOperationTransitionError,
    );
  });

  test("transitions stamp completion time", () => {
    const op = transitionOperation(operation("running"), "failed");
    expect(op.completedAt).not.toBeNull();
  });
});

describe("deriveOperationStatus", () => {
  function item(status: OperationItemStatus, profileId = "p"): OperationItem {
    return { ...createOperationItem("i", "op", profileId), status };
  }

  test("all completed → completed", () => {
    expect(deriveOperationStatus([item("completed"), item("completed")])).toBe("completed");
  });

  test("all unsupported counts as completed (nothing was possible)", () => {
    expect(deriveOperationStatus([item("unsupported"), item("unsupported")])).toBe("completed");
  });

  test("mixed → partially_completed", () => {
    expect(deriveOperationStatus([item("completed"), item("failed")])).toBe("partially_completed");
  });

  test("all failed → failed", () => {
    expect(deriveOperationStatus([item("failed"), item("failed")])).toBe("failed");
  });

  test("pending items keep it running", () => {
    expect(deriveOperationStatus([item("completed"), item("pending")])).toBe("running");
  });

  test("cancelled items do not count as failure", () => {
    expect(deriveOperationStatus([item("completed"), item("cancelled")])).toBe("completed");
  });

  test("empty batch is a failure (nothing to complete)", () => {
    expect(deriveOperationStatus([])).toBe("failed");
  });
});
