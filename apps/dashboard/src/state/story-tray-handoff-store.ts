import { create } from "zustand";

/**
 * The story-tray → story-viewing hand-off (spec `story-tray-scan`, design
 * D6): the active-stories screen hands the selected usernames over as ONE
 * run's targets. The store is ephemeral (no persistence): the tray screen
 * sets it and navigates to the story viewer, which consumes it on mount to
 * pre-fill its target selection. The run still requires the opt-in gate and
 * the explicit per-run consent — the hand-off only pre-fills targets.
 */
interface StoryTrayHandoffState {
  /** The usernames waiting to be viewed, or null when nothing is pending. */
  pendingTargets: string[] | null;
  setPendingTargets: (targets: string[] | null) => void;
}

export const useStoryTrayHandoffStore = create<StoryTrayHandoffState>((set) => ({
  pendingTargets: null,
  setPendingTargets: (targets) => set({ pendingTargets: targets }),
}));
