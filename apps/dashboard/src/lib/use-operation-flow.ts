import { navigate } from "../app/router";
import { useConfirmOperation, useExecuteOperation, usePrepareOperation } from "./queries";
import type { OperationType } from "./types";

/**
 * The supervised operation flow (ADR 0013): prepare an operation from an
 * explicit target set, confirm it, start the run — and land on the
 * operation screen, where the live run is visible and stoppable. Shared by
 * the privacy lists (Privacy.tsx) and the block/unblock screen (Blocked.tsx):
 * the Apply click is the explicit per-run consent; the run itself is
 * user-initiated, visible and paced, never autonomous.
 */
export function useOperationFlow() {
  const prepare = usePrepareOperation();
  const confirm = useConfirmOperation();
  const execute = useExecuteOperation();

  const run = async (input: {
    accountId: string;
    type: OperationType;
    profileIds: readonly string[];
    /** Free-text usernames — BLOCK_ACCOUNT only (ADR 0023). */
    usernames?: readonly string[];
    title: string;
    privacyListId?: string;
  }) => {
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