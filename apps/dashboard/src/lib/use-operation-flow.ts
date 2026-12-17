import { navigate } from "../app/router";
import { capabilityFor } from "./capabilities";
import {
  useCapabilities,
  useConfirmOperation,
  useExecuteOperation,
  usePrepareOperation,
} from "./queries";
import { useRequireBrowser } from "./use-require-browser";
import type { OperationType } from "./types";

/**
 * The supervised operation flow (ADR 0013): prepare an operation from an
 * explicit target set, confirm it, start the run — and land on the
 * operation screen, where the live run is visible and stoppable. Shared by
 * the privacy lists (Privacy.tsx) and the block/unblock screen (Blocked.tsx):
 * the Apply click is the explicit per-run consent; the run itself is
 * user-initiated, visible and paced, never autonomous.
 *
 * The browser gate runs BEFORE prepare (design decisions 5/8): a cancelled
 * prompt creates no operation. It is capability-aware — a `user_guided`
 * operation (automation unavailable) skips the gate and runs the existing
 * user-guided flow unchanged; while the capability is still loading, the
 * gate applies (the safe default).
 */
export function useOperationFlow() {
  const prepare = usePrepareOperation();
  const confirm = useConfirmOperation();
  const execute = useExecuteOperation();
  const capabilities = useCapabilities();
  const { requireBrowser } = useRequireBrowser();

  const run = async (input: {
    accountId: string;
    type: OperationType;
    profileIds: readonly string[];
    /** Free-text usernames — BLOCK_ACCOUNT only (ADR 0023). */
    usernames?: readonly string[];
    title: string;
    privacyListId?: string;
  }) => {
    const caps = capabilities.data;
    const capability = caps !== undefined ? capabilityFor(input.type, caps) : null;
    const userGuided = capability !== null && capability.mode === "user_guided";
    if (!userGuided) {
      const ok = await requireBrowser("operation");
      if (!ok) return; // Cancelled — no operation is created.
    }
    const op = await prepare.mutateAsync({
      accountId: input.accountId,
      type: input.type,
      profileIds: input.profileIds,
      ...(input.usernames ? { usernames: input.usernames } : {}),
      title: input.title,
      ...(input.privacyListId ? { privacyListId: input.privacyListId } : {}),
    });
    const confirmed = await confirm.mutateAsync({
      id: op.id,
      decision: "confirmed",
      activeAccountId: input.accountId,
    });
    await execute.mutateAsync({ id: confirmed.id, activeAccountId: input.accountId });
    navigate(`/operations/${op.id}`);
  };

  return {
    run,
    isPending: prepare.isPending || confirm.isPending || execute.isPending,
  };
}
