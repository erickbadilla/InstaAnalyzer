import type {
  BrowserActionResult,
  BrowserSessionPort,
  CapabilityDescriptor,
  OperationExecutionResult,
  RelationshipManagementPort,
} from "@instaanalyzer/application";

/**
 * `RelationshipManagementPort` implementation backed by the account's own
 * visible browser session (ADR 0013, spec §12.2/§15.3/§16.3).
 *
 * This is the _supervised_ execution mode: the user's own logged-in session
 * performs the action in the visible window, at a human pace, with a
 * read-back verification per item and a hard stop on any challenge. It is
 * not an authorized Instagram integration — the capability descriptor says
 * so — and the application layer requires an explicit per-run user
 * confirmation before the agent clicks anything.
 */
export class SupervisedBrowserManagement implements RelationshipManagementPort {
  constructor(private readonly browser: BrowserSessionPort) {}

  async getCapabilities(): Promise<{
    unfollow: CapabilityDescriptor;
    removeFollower: CapabilityDescriptor;
    hideStoryFromSelection: CapabilityDescriptor;
    showStoryToSelection: CapabilityDescriptor;
    applyCloseFriendsSelection: CapabilityDescriptor;
    blockAccount: CapabilityDescriptor;
    unblockAccount: CapabilityDescriptor;
  }> {
    return {
      unfollow: {
        supported: true,
        mode: "supervised",
        description:
          "Performed in your own visible browser session, one account at a time, " +
          "at a human pace, with a read-back check after each action. You start " +
          "it and can stop it at any time; the app stops immediately if Instagram " +
          "shows a challenge.",
      },
      removeFollower: {
        supported: true,
        mode: "supervised",
        description:
          "Performed in your own visible browser session from your followers list, " +
          "one account at a time, at a human pace, with a read-back check after " +
          "each removal. You start it and can stop it at any time.",
      },
      hideStoryFromSelection: {
        supported: true,
        mode: "supervised",
        description:
          "Performed in your own visible browser session on the 'Hide story from' " +
          "settings page: each person in the list is searched for, and the row is " +
          "toggled only if it is not already hidden, with a read-back check after " +
          "each toggle. You start it and can stop it at any time. People who are " +
          "not followers of the account cannot be hidden this way.",
      },
      showStoryToSelection: {
        supported: true,
        mode: "supervised",
        description:
          "Performed in your own visible browser session on the 'Hide story from' " +
          "settings page: Instagram only offers a HIDDEN list, so applying the " +
          "inclusion list reconciles the whole page — every follower is hidden " +
          "from your stories and the listed people are unhidden, one change at a " +
          "time, at a human pace, with a read-back check after each change. The " +
          "result applies to all of your future stories, and people who are not " +
          "followers cannot be included this way. You start it and can stop it at " +
          "any time; large follower lists run in resumable passes.",
      },
      applyCloseFriendsSelection: {
        supported: true,
        mode: "supervised",
        description:
          "Performed in your own visible browser session on the Close Friends settings " +
            "page: the whole list is reconciled — every person on the page is checked or " +
            "unchecked to match your selection, one change at a time, at a human pace, with " +
            "a read-back check after each change. Applying a list makes your Close Friends " +
            "list exactly the selected people; everyone else is removed, which changes who " +
            "can see existing content shared to the Close Friends audience. You start it " +
            "and can stop it at any time; large lists run in resumable passes.",
      },
      blockAccount: {
        supported: true,
        mode: "supervised",
        description:
          "Performed in your own visible browser session from each person's profile " +
          "menu, one account at a time, at a human pace, with a read-back check after " +
          "each block. BLOCKING IS THE MOST DESTRUCTIVE ACTION IN THE APP: it severs " +
          "the relationship BOTH WAYS — the person can no longer see your content, " +
          "message you, or follow you, and you stop following them; they are not " +
          "notified, but they can tell. The app stops immediately if Instagram shows " +
          "a challenge. You start it and can stop it at any time.",
      },
      unblockAccount: {
        supported: true,
        mode: "supervised",
        description:
          "Performed in your own visible browser session on your blocked-accounts " +
          "page, one account at a time, at a human pace, with a read-back check after " +
          "each unblock. Unblocking does NOT restore any follow: the person can see " +
          "your public content and message you again, but they would have to follow " +
          "you again themselves. The app stops immediately if Instagram shows a " +
          "challenge. You start it and can stop it at any time.",
      },
    };
  }

  async unfollow(accountId: string, username: string): Promise<OperationExecutionResult> {
    return this.runSingle(accountId, { profileId: username, username, action: "unfollow" });
  }

  async removeFollower(accountId: string, username: string): Promise<OperationExecutionResult> {
    return this.runSingle(accountId, {
      profileId: username,
      username,
      action: "removeFollower",
    });
  }

  /**
   * Starts a single-item supervised run and polls to completion.
   * Single-item runs finish in seconds, so a short poll loop is the whole
   * lifecycle here.
   */
  private async runSingle(
    accountId: string,
    item: { profileId: string; username: string; action: "unfollow" | "removeFollower" },
  ): Promise<OperationExecutionResult> {
    const status = await this.browser.startActionRun(accountId, [item]);
    if (status.state === "error") {
      return {
        outcome: "failed",
        message: status.message ?? "The browser could not perform the action.",
        verified: false,
      };
    }
    const runId = status.runId;
    const deadline = Date.now() + 15 * 60_000;
    for (;;) {
      const current = await this.browser.actionStatus(accountId);
      // A different run replaced ours (or the window closed): report what we
      // have rather than reading a foreign run's results.
      if (runId !== null && current.runId !== null && current.runId !== runId) {
        return toExecutionResult(current.results[0], current);
      }
      if (current.state !== "running") {
        return toExecutionResult(current.results[0], current);
      }
      if (Date.now() > deadline) {
        return { outcome: "failed", message: "The action run timed out.", verified: false };
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
}

function toExecutionResult(
  result: BrowserActionResult | undefined,
  status: { state: string; message: string | null },
): OperationExecutionResult {
  if (!result) {
    return {
      outcome: "failed",
      message: status.message ?? "The action did not complete.",
      verified: false,
    };
  }
  // `restricted` and `not_logged_in` are not failures: the session needs the
  // user (review the challenge / log in), then the action can be retried.
  const outcome =
    result.outcome === "succeeded" || result.outcome === "already_done"
      ? "succeeded"
      : result.outcome === "restricted" || result.outcome === "not_logged_in"
        ? "awaiting_user"
        : "failed";
  return {
    outcome,
    message:
      result.message ??
      (outcome === "succeeded"
        ? "Action completed."
        : outcome === "awaiting_user"
          ? "Your attention is needed in the browser window."
          : "Action failed."),
    verified: result.verified,
  };
}
