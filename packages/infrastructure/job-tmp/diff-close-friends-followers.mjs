#!/usr/bin/env node
/**
 * Diffs the probe outputs to settle followers-vs-following for the CF page
 * (ADR 0015):
 *   A = CF page rows          (/tmp/close-friends-full/full-list.json, 200)
 *   B = LIVE followers modal  (/tmp/close-friends-followers/followers-list.json)
 *   C = snapshot followers    (DB, 210, 2026-11-21)
 *   D = snapshot following    (DB, 234, 2026-11-21)
 * Verdict rules:
 *   A ⊆ B  → the page lists FOLLOWERS (the user's reading; 200 = render cap)
 *   A ⊆ D  → the page lists FOLLOWING (the long-standing platform model)
 *   else   → mixed: print the three intersection sizes and examples.
 */
import { readFileSync } from "node:fs";
import { Database } from "bun:sqlite";

const DB = "/Users/erickbadilla/Library/Application Support/instagram-privacy-manager/instagram-privacy.db";
const SNAPSHOT_ID = "01M7ZH31PJAK54RHD6VDHYHCV2"; // 2026-11-21, 210/234
const ACCOUNT_ID = "01M7EKAA1YGWMH4C6JBK8145QG"; // erickbadilla_

// Both probe outputs are single pretty-printed JSON documents.
const A = JSON.parse(readFileSync("/tmp/close-friends-full/full-list.json", "utf8"))
  .map((r) => r.username)
  .filter(Boolean);
const B = JSON.parse(readFileSync("/tmp/close-friends-followers/followers-list.json", "utf8"))
  .map((v) => (typeof v === "string" ? v : v.username))
  .filter(Boolean);

const db = new Database(DB, { readonly: true });
const rows = db
  .query(`SELECT username, kind FROM relationship_entries WHERE snapshot_id = ?`)
  .all(SNAPSHOT_ID);
const lower = new Set(["p", "reel", "reels", "tv", "stories", "story", "explore", "accounts", "direct", "web", "channels", "about", "developer"]);
const C = new Set();
const D = new Set();
for (const r of rows) {
  const u = r.username.toLowerCase();
  if (lower.has(u)) continue;
  (r.kind === "follower" ? C : D).add(u);
}
const aSet = new Set(A.map((u) => u.toLowerCase()));
const bSet = new Set(B.map((u) => u.toLowerCase()));

const inter = (x, y) => [...x].filter((u) => y.has(u));
const onlyIn = (x, y) => [...x].filter((u) => !y.has(u));

const report = {
  sizes: { A_cfPage: A.length, B_liveFollowers: B.length, C_snapshotFollowers: C.size, D_snapshotFollowing: D.size },
  subsets: {
    A_within_B_liveFollowers: aSet.size === new Set([...aSet].filter((u) => bSet.has(u))).size,
    A_within_D_snapshotFollowing: aSet.size === new Set([...aSet].filter((u) => D.has(u))).size,
    A_within_snapshotFollowersC: aSet.size === new Set([...aSet].filter((u) => C.has(u))).size,
  },
  intersections: {
    A_and_B: inter(aSet, bSet).length,
    A_and_C: inter(aSet, C).length,
    A_and_D: inter(aSet, D).length,
    B_and_C: inter(bSet, C).length,
    B_and_D: inter(bSet, D).length,
  },
  samples: {
    A_not_in_B_liveFollowers: onlyIn(aSet, bSet).slice(0, 25),
    A_not_in_D_snapshotFollowing: onlyIn(aSet, D).slice(0, 25),
    B_not_in_A: onlyIn(bSet, aSet).slice(0, 25),
    B_not_in_C_snapshot: onlyIn(bSet, C).slice(0, 25),
    C_not_in_B_live: onlyIn(C, bSet).slice(0, 25),
  },
};
console.log(JSON.stringify(report, null, 2));
