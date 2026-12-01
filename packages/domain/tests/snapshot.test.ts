import { describe, expect, test } from "bun:test";
import { canonicalizeEntryIds, createRelationshipSnapshot, diffSnapshots } from "../src/snapshot";
import type { RelationshipEntry } from "../src/snapshot";

describe("createRelationshipSnapshot", () => {
  test("creates an immutable snapshot", () => {
    const snapshot = createRelationshipSnapshot("s1", {
      accountId: "acc1",
      source: "instagram_export",
      sourceLabel: "instagram_data.zip",
      capturedAt: "2026-11-01T00:00:00.000Z",
      followerCount: 100,
      followingCount: 200,
    });
    expect(snapshot.id).toBe("s1");
    expect(snapshot.source).toBe("instagram_export");
    expect(snapshot.followerCount).toBe(100);
  });

  test("rejects negative counts", () => {
    expect(() =>
      createRelationshipSnapshot("s1", {
        accountId: "acc1",
        source: "manual",
        sourceLabel: "manual",
        followerCount: -1,
        followingCount: 0,
      }),
    ).toThrow();
  });

  test("defaults capturedAt to now", () => {
    const snapshot = createRelationshipSnapshot("s1", {
      accountId: "acc1",
      source: "manual",
      sourceLabel: "manual",
      followerCount: 0,
      followingCount: 0,
    });
    expect(snapshot.capturedAt).toBe(snapshot.createdAt);
  });
});

describe("diffSnapshots", () => {
  test("gained, lost, and unchanged by profile id", () => {
    const older = new Map([
      ["ig:1", "alice"],
      ["ig:2", "bob"],
      ["ig:3", "carol"],
    ]);
    const newer = new Map([
      ["ig:2", "bob"],
      ["ig:3", "carol"],
      ["ig:4", "dave"],
    ]);
    const diff = diffSnapshots(older, newer);
    expect(diff.gained).toEqual(["ig:4"]);
    expect(diff.lost).toEqual(["ig:1"]);
    expect(diff.unchanged).toEqual(["ig:2", "ig:3"]);
  });

  test("a rename within a profile is not movement (id-keyed)", () => {
    const older = new Map([["ig:1", "old_name"]]);
    const newer = new Map([["ig:1", "new_name"]]);
    const diff = diffSnapshots(older, newer);
    expect(diff.gained).toEqual([]);
    expect(diff.lost).toEqual([]);
    expect(diff.unchanged).toEqual(["ig:1"]);
  });

  test("empty snapshots", () => {
    const diff = diffSnapshots(new Map([["ig:1", "a"]]), new Map<string, string>());
    expect(diff.lost).toEqual(["ig:1"]);
    expect(diff.gained).toEqual([]);
  });
});

describe("canonicalizeEntryIds", () => {
  const entry = (
    snapshotId: string,
    profileId: string,
    username: string,
    kind: RelationshipEntry["kind"] = "follower",
  ): RelationshipEntry => ({ snapshotId, profileId, username, kind });

  test("resolves a collect `un:` id to the export `ig:` id of the same username", () => {
    // Older snapshot from an export (stable pk); newer from a browser collect
    // (no pk → `un:`). The same person "alice" must canonicalize to one id.
    const older = entry("s1", "ig:1", "alice");
    const newer = entry("s2", "un:alice", "alice");
    const canonical = canonicalizeEntryIds([older, newer]);
    expect(canonical.map((e) => e.profileId)).toEqual(["ig:1", "ig:1"]);
  });

  test("a mixed-source pair no longer reads shared people as both gained and lost", () => {
    const older = [entry("s1", "ig:1", "alice"), entry("s1", "ig:2", "bob")];
    const newer = [entry("s2", "un:alice", "alice"), entry("s2", "un:bob", "bob")];
    const canonical = canonicalizeEntryIds([...older, ...newer]);
    const olderMap = new Map(
      canonical
        .filter((e) => e.snapshotId === "s1")
        .map((e): [string, string] => [e.profileId, e.username]),
    );
    const newerMap = new Map(
      canonical
        .filter((e) => e.snapshotId === "s2")
        .map((e): [string, string] => [e.profileId, e.username]),
    );
    const diff = diffSnapshots(olderMap, newerMap);
    expect(diff.gained).toEqual([]);
    expect(diff.lost).toEqual([]);
    expect(diff.unchanged).toEqual(["ig:1", "ig:2"]);
  });

  test("resolves in both directions (a `un:` id in the older snapshot)", () => {
    // Collect first, then an export: the older snapshot is the `un:` one.
    const older = entry("s1", "un:alice", "alice");
    const newer = entry("s2", "ig:1", "alice");
    const canonical = canonicalizeEntryIds([older, newer]);
    expect(canonical.map((e) => e.profileId)).toEqual(["ig:1", "ig:1"]);
  });

  test("keeps a `un:` id with no stable counterpart (no platform key ever seen)", () => {
    // "zoe" appears only via collect → no `ig:` to resolve against → stays `un:`.
    const older = entry("s1", "ig:1", "alice");
    const newer = [entry("s2", "ig:1", "alice"), entry("s2", "un:zoe", "zoe")];
    const canonical = canonicalizeEntryIds([older, ...newer]);
    expect(canonical.map((e) => e.profileId)).toEqual(["ig:1", "ig:1", "un:zoe"]);
  });

  test("never rewrites a stable `ig:` id (username reuse stays two people)", () => {
    // Two distinct stable ids sharing a username must not be merged.
    const older = entry("s1", "ig:1", "alice");
    const newer = entry("s2", "ig:9", "alice");
    const canonical = canonicalizeEntryIds([older, newer]);
    expect(canonical.map((e) => e.profileId)).toEqual(["ig:1", "ig:9"]);
  });

  test("returns a fresh array (same entry refs) when there is no stable id to resolve against", () => {
    const a = entry("s1", "un:alice", "alice");
    const b = entry("s2", "un:bob", "bob");
    const canonical = canonicalizeEntryIds([a, b]);
    expect(canonical).toEqual([a, b]);
    expect(canonical[0]).toBe(a);
    expect(canonical[1]).toBe(b);
  });

  test("a rename that coincides with a source switch keeps the accepted fallback", () => {
    // Person renamed alice → bob between an export and a collect. The collect
    // exposes no pk and there is no stable "bob" to resolve against, so the
    // `un:` id stands: the diff reports a lost alice and a gained bob (the
    // documented rename-duplication fallback, not a regression).
    const older = entry("s1", "ig:1", "alice");
    const newer = entry("s2", "un:bob", "bob");
    const canonical = canonicalizeEntryIds([older, newer]);
    expect(canonical.map((e) => e.profileId)).toEqual(["ig:1", "un:bob"]);
  });
});
