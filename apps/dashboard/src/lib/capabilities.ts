import type { OperationType } from "./types";

/**
 * The capability descriptor from `GET /api/browser/capabilities` (spec
 * §15.3). Shared by the Operations screen (supervised vs user-guided UI) and
 * the operation flow (whether the browser gate applies — design decision 5).
 */
export type Capability = { supported: boolean; mode: string; description: string };

export type CapabilityMap = {
  unfollow: Capability;
  removeFollower: Capability;
  hideStoryFromSelection: Capability;
  showStoryToSelection: Capability;
  applyCloseFriendsSelection: Capability;
  blockAccount: Capability;
  unblockAccount: Capability;
};

/**
 * The capability descriptor for an operation type, or `null` for
 * non-executable types. Story *inclusion* maps to `showStoryToSelection`:
 * the agent performs it on the same "Hide story from" page as hiding
 * (reconciling the whole list against the inclusion whitelist). Close
 * *friends* maps to `applyCloseFriendsSelection`: a whole-list
 * reconciliation on the Close Friends page (ADR 0015).
 */
export function capabilityFor(type: OperationType, caps: CapabilityMap): Capability | null {
  switch (type) {
    case "UNFOLLOW_ACCOUNT":
      return caps.unfollow;
    case "REMOVE_FOLLOWER":
      return caps.removeFollower;
    case "HIDE_STORY_FROM_ACCOUNT":
    case "HIDE_STORY_FROM_SELECTION":
      return caps.hideStoryFromSelection;
    case "SHOW_STORY_TO_ACCOUNT":
    case "SHOW_STORY_TO_SELECTION":
      return caps.showStoryToSelection;
    case "APPLY_CLOSE_FRIENDS_SELECTION":
      return caps.applyCloseFriendsSelection;
    case "BLOCK_ACCOUNT":
      return caps.blockAccount;
    case "UNBLOCK_ACCOUNT":
      return caps.unblockAccount;
    default:
      return null;
  }
}
