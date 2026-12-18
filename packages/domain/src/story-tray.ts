/**
 * One user's entry in the home feed's stories tray (spec `story-tray-scan`).
 *
 * The tray is the receipt-free discovery source: the home page's SSR ships a
 * `"tray":[…]` array telling which users have active stories right now, plus
 * the viewer's seen-state (census 2026-12-07, re-verified 2026-12-17 —
 * docs/feasibility §5.8). Hits are ephemeral: stories expire in ~24 h, so a
 * scan result is never persisted (design D2).
 *
 * `profilePicUrl` is a fbcdn avatar URL that carries a query string — it may
 * be delivered to the loopback dashboard, but must never be embedded in
 * committed fixtures or logs (secret scanner).
 */
export interface StoryTrayHit {
  readonly username: string;
  /** The tray user's pk (`user.pk` in the SSR blob). */
  readonly userId: string;
  /**
   * The viewer's last-view timestamp of the reel; `0` = never seen. The
   * CURRENT story is unseen when `seen === 0 || seen < latestReelMedia`
   * (census 2026-12-17: the DOM "not seen|seen" label matches that rule).
   */
  readonly seen: number;
  /** Unix seconds of the latest reel media, when the tray carried it. */
  readonly latestReelMedia: number | null;
  readonly profilePicUrl: string | null;
  /** The tray's rank position, when present (monotonic on the census run). */
  readonly rankedPosition: number | null;
}

/**
 * Whether the hit's CURRENT story is new (unseen) to the viewer — the
 * active-stories view marks these and sorts them first (spec
 * `story-tray-scan`). A hit with no `latestReelMedia` falls back to the
 * seen-state alone (`seen === 0`).
 */
export function isUnseenStory(hit: StoryTrayHit): boolean {
  if (hit.seen === 0) return true;
  if (hit.latestReelMedia === null) return false;
  return hit.seen < hit.latestReelMedia;
}