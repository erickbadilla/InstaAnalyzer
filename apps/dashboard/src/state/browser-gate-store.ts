import { create } from "zustand";

/**
 * The browser gate (design decision 1): ONE pending prompt shared by every
 * screen. `openGate(reason)` returns a `Promise<boolean>` that resolves when
 * the dialog completes — `true` = the session is ready and the action should
 * continue, `false` = the user cancelled and the action must abort (no
 * operation is created). A re-trigger while a gate is open reuses the pending
 * promise — no stacked dialogs.
 *
 * The store holds the one pending `{ reason, resolve }` (mirroring the
 * `useToastStore` pattern); the dialog (`components/browser-gate.tsx`) reads
 * `reason` to render and calls `complete()` to settle the promise.
 */
interface BrowserGateState {
  /** The pending prompt's reason; `null` when the gate is closed. */
  reason: string | null;
  /** The one pending promise + its resolver; `null` when the gate is closed. */
  pending: { promise: Promise<boolean>; resolve: (result: boolean) => void } | null;
  /**
   * Whether THIS gate instance launched the session (design decision 4):
   * after the gate's own launch the logged-in reading is confirmed once
   * (~1.5 s later) before the action continues. Reset on every `openGate`.
   */
  launchedByGate: boolean;
  /** Opens the gate (or reuses the open one) and returns its outcome. */
  openGate(reason: string): Promise<boolean>;
  /** The dialog calls this when it completes: true = continue, false = cancelled. */
  complete(result: boolean): void;
  /** The dialog calls this when its Open button launches the session. */
  markLaunched(): void;
}

export const useBrowserGateStore = create<BrowserGateState>((set, get) => ({
  reason: null,
  pending: null,
  launchedByGate: false,
  openGate: (reason) => {
    // A gate is already open — reuse its pending promise (no stacked dialogs).
    const existing = get().pending;
    if (existing !== null) return existing.promise;
    let resolve!: (result: boolean) => void;
    const promise = new Promise<boolean>((r) => {
      resolve = r;
    });
    set({ reason, pending: { promise, resolve }, launchedByGate: false });
    return promise;
  },
  complete: (result) => {
    const existing = get().pending;
    if (existing === null) return;
    existing.resolve(result);
    set({ reason: null, pending: null, launchedByGate: false });
  },
  markLaunched: () => set({ launchedByGate: true }),
}));
