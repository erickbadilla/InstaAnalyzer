import { describe, expect, test } from "bun:test";
import {
  analyzeRelationships,
  classifyUsername,
  viewsContainingUsername,
} from "../src/relationships";
import type { RelationshipAnalysis } from "../src/relationships";

function analysis(followers: string[], following: string[]): RelationshipAnalysis {
  return analyzeRelationships({
    followers: new Set(followers),
    following: new Set(following),
  });
}

describe("analyzeRelationships", () => {
  test("computes the three derived views", () => {
    const result = analysis(["alice", "bob", "carol", "dave"], ["bob", "carol", "eve", "frank"]);
    expect(result.mutual).toEqual(["bob", "carol"]);
    expect(result.notFollowingBack).toEqual(["eve", "frank"]);
    expect(result.fans).toEqual(["alice", "dave"]);
  });

  test("reports raw counts even when lists overlap fully", () => {
    const result = analysis(["a", "b"], ["a", "b"]);
    expect(result.counts).toEqual({
      followers: 2,
      following: 2,
      mutual: 2,
      notFollowingBack: 0,
      fans: 0,
    });
  });

  test("handles empty inputs", () => {
    const result = analysis([], []);
    expect(result.counts).toEqual({
      followers: 0,
      following: 0,
      mutual: 0,
      notFollowingBack: 0,
      fans: 0,
    });
    expect(result.mutual).toEqual([]);
  });

  test("handles asymmetric sizes (more followers than following)", () => {
    const result = analysis(["a", "b", "c", "d", "e"], ["a"]);
    expect(result.mutual).toEqual(["a"]);
    expect(result.fans).toEqual(["b", "c", "d", "e"]);
    expect(result.notFollowingBack).toEqual([]);
  });

  test("outputs are sorted", () => {
    const result = analysis(["z", "m", "a"], ["m", "q"]);
    expect(result.fans).toEqual(["a", "z"]);
    expect(result.mutual).toEqual(["m"]);
    expect(result.notFollowingBack).toEqual(["q"]);
  });

  test("scales to tens of thousands of profiles", () => {
    const followers = Array.from({ length: 50_000 }, (_, i) => `follower_${i}`);
    const following = Array.from({ length: 30_000 }, (_, i) => `following_${i}`);
    // 5k overlap: the first 5k people I follow also follow me back, so their
    // *actual* (following_) names must appear in the follower list.
    const mixed = [...followers.slice(0, 45_000), ...following.slice(0, 5_000)];
    const start = performance.now();
    const result = analysis(mixed, following);
    const elapsed = performance.now() - start;
    expect(result.counts.mutual).toBe(5_000);
    expect(result.counts.notFollowingBack).toBe(25_000);
    expect(result.counts.fans).toBe(45_000);
    // Sanity: well under a second for 80k memberships
    expect(elapsed).toBeLessThan(1000);
  });
});

describe("classifyUsername", () => {
  const result = analysis(["alice", "bob", "carol"], ["bob", "carol", "eve"]);

  test("mutual", () => expect(classifyUsername(result, "bob")).toBe("mutual"));
  test("fan", () => expect(classifyUsername(result, "alice")).toBe("fan"));
  test("not-following-back", () =>
    expect(classifyUsername(result, "eve")).toBe("not-following-back"));
  test("none", () => expect(classifyUsername(result, "mallory")).toBe("none"));
});

describe("viewsContainingUsername", () => {
  const result = analysis(["alice", "bob"], ["bob", "eve"]);

  test("mutual appears in both views", () => {
    expect(viewsContainingUsername(result, "bob")).toEqual(["follower", "following"]);
  });
  test("fan appears only in followers", () => {
    expect(viewsContainingUsername(result, "alice")).toEqual(["follower"]);
  });
  test("non-follower appears only in following", () => {
    expect(viewsContainingUsername(result, "eve")).toEqual(["following"]);
  });
  test("unrelated appears in neither", () => {
    expect(viewsContainingUsername(result, "z")).toEqual([]);
  });
});
