import { describe, expect, test } from "bun:test";

import {
  ASSISTANT_SURFACE,
  createAccount,
  createDmMessage,
  createOperation,
  createPrivacyList,
  createRelationshipSnapshot,
  createStoryMedia,
  createTrackedSnapshot,
  createTrackedTarget,
  type InstagramProfile,
} from "@instaanalyzer/domain";

import {
  buildActionTools,
  buildReadTools,
  LlmPermissionService,
  ToolRegistry,
} from "../src/index";
import type { RegisteredTool, ToolContext } from "../src/tool-registry";
import type { LlmToolCall } from "../src/ports";
import {
  FakeAssistantBrowser,
  MemoryAccountRepository,
  MemoryChatRepository,
  MemoryDmMessageRepository,
  MemoryLlmPermissionRepository,
  MemoryOperationRepository,
  MemoryPrivacyListRepository,
  MemoryProfileRepository,
  MemorySnapshotRepository,
  MemoryStoryMediaRepository,
  MemoryTrackingRepository,
  MemoryUnitOfWork,
} from "./fakes";

/**
 * Read + sensitive tool handler tests (task 6.5; spec `ai-tools`). Each tool
 * is exercised against the in-memory repositories; list tools are checked for
 * bounded pagination (page + total + hasMore).
 */

const ACCOUNT_ID = "acc-1";

function makeDeps() {
  return {
    accounts: new MemoryAccountRepository(),
    snapshots: new MemorySnapshotRepository(),
    profiles: new MemoryProfileRepository(),
    operations: new MemoryOperationRepository(),
    privacyLists: new MemoryPrivacyListRepository(),
    tracking: new MemoryTrackingRepository(),
    dms: new MemoryDmMessageRepository(),
    storyMedia: new MemoryStoryMediaRepository(),
  };
}

function makeContext(accountId: string | null = ACCOUNT_ID): ToolContext {
  return { accountId, providerId: null, surface: ASSISTANT_SURFACE };
}

function toolByName(tools: RegisteredTool[], name: string): RegisteredTool {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`tool not found: ${name}`);
  return tool;
}

function makeProfile(id: string, username: string, displayName: string | null = null): InstagramProfile {
  return {
    id,
    username,
    displayName,
    profilePicUrl: null,
    isPrivate: null,
    lastSeenAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

async function seedAccount(deps: { accounts: MemoryAccountRepository }): Promise<void> {
  await deps.accounts.create(
    createAccount(ACCOUNT_ID, { displayName: "Test User", instagramUsername: "testuser" }),
  );
}

/** Seeds a snapshot with the given follower/following usernames. */
async function seedSnapshot(
  deps: { snapshots: MemorySnapshotRepository },
  snapshotId: string,
  followers: string[],
  following: string[],
): Promise<void> {
  const snapshot = createRelationshipSnapshot(snapshotId, {
    accountId: ACCOUNT_ID,
    source: "browser",
    sourceLabel: "test",
    capturedAt: "2026-12-01T00:00:00.000Z",
    followerCount: followers.length,
    followingCount: following.length,
  });
  await deps.snapshots.create(snapshot);
  const entries = [
    ...followers.map((username) => ({
      snapshotId,
      profileId: `f-${username}`,
      username,
      kind: "follower" as const,
    })),
    ...following.map((username) => ({
      snapshotId,
      profileId: `g-${username}`,
      username,
      kind: "following" as const,
    })),
  ];
  await deps.snapshots.insertEntries(snapshotId, entries);
}

describe("get_analytics", () => {
  test("returns counts and the relationship breakdown from the latest snapshot", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    // followers: alice, bob; following: bob, carol → mutual: bob, fans: alice, nfb: carol
    await seedSnapshot(deps, "snap-1", ["alice", "bob"], ["bob", "carol"]);

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "get_analytics").handler({}, makeContext());

    expect(result.ok).toBe(true);
    expect(result.data).toEqual({
      snapshotCapturedAt: "2026-12-01T00:00:00.000Z",
      followerCount: 2,
      followingCount: 2,
      mutual: 1,
      notFollowingBack: 1,
      fans: 1,
    });
  });

  test("reports no snapshot when the account has no data", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "get_analytics").handler({}, makeContext());
    expect(result.ok).toBe(false);
    expect(result.error).toContain("No data snapshot");
  });

  test("refuses without an account context", async () => {
    const deps = makeDeps();
    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "get_analytics").handler({}, makeContext(null));
    expect(result.ok).toBe(false);
    expect(result.error).toContain("no account context");
  });
});

describe("list_relationship_view", () => {
  test("returns a bounded page of usernames with total and hasMore", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await seedSnapshot(deps, "snap-1", ["alice", "bob", "carol", "dave"], []);

    const tools = buildReadTools(deps);
    const tool = toolByName(tools, "list_relationship_view");

    const first = await tool.handler({ view: "followers", limit: 2, offset: 0 }, makeContext());
    expect(first.ok).toBe(true);
    const firstData = first.data as { items: string[]; total: number; hasMore: boolean };
    expect(firstData.items).toHaveLength(2);
    expect(firstData.total).toBe(4);
    expect(firstData.hasMore).toBe(true);

    const second = await tool.handler({ view: "followers", limit: 2, offset: 2 }, makeContext());
    const secondData = second.data as { items: string[]; total: number; hasMore: boolean };
    expect(secondData.items).toHaveLength(2);
    expect(secondData.hasMore).toBe(false);
  });

  test("computes the derived views (notFollowingBack, fans, mutual)", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    // followers: alice, bob; following: bob, carol
    await seedSnapshot(deps, "snap-1", ["alice", "bob"], ["bob", "carol"]);

    const tools = buildReadTools(deps);
    const tool = toolByName(tools, "list_relationship_view");

    const mutual = await tool.handler({ view: "mutual" }, makeContext());
    expect((mutual.data as { items: string[] }).items).toEqual(["bob"]);

    const fans = await tool.handler({ view: "fans" }, makeContext());
    expect((fans.data as { items: string[] }).items).toEqual(["alice"]);

    const nfb = await tool.handler({ view: "notFollowingBack" }, makeContext());
    expect((nfb.data as { items: string[] }).items).toEqual(["carol"]);
  });

  test("rejects an invalid view", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await seedSnapshot(deps, "snap-1", ["alice"], []);
    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "list_relationship_view").handler(
      { view: "everyone" },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("Invalid view");
  });

  test("filters by search term", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await seedSnapshot(deps, "snap-1", ["alice", "alex", "bob"], []);
    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "list_relationship_view").handler(
      { view: "followers", searchTerm: "al" },
      makeContext(),
    );
    const items = (result.data as { items: string[] }).items;
    expect(items.sort()).toEqual(["alex", "alice"]);
  });
});

describe("list_enriched_relationship_view", () => {
  /**
   * Seeds an account with ONE snapshot (followers {alice, bob}; following
   * {bob, carol}) and profiles: alice has a cached avatar, bob and carol do
   * not. → mutual: bob, fans: alice, notFollowingBack: carol.
   */
  async function seedEnrichedContext() {
    const deps = makeDeps();
    await seedAccount(deps);
    await deps.profiles.upsertMany([
      {
        ...makeProfile("p-alice", "alice", "Alice"),
        profilePicUrl: "/api/avatars/alice.webp",
        isPrivate: false,
        lastSeenAt: "2026-12-01T00:00:00.000Z",
      },
      makeProfile("p-bob", "bob"),
      makeProfile("p-carol", "carol"),
    ]);
    const snapshot = createRelationshipSnapshot("snap-1", {
      accountId: ACCOUNT_ID,
      source: "browser",
      sourceLabel: "test",
      capturedAt: "2026-12-01T00:00:00.000Z",
      followerCount: 2,
      followingCount: 2,
    });
    await deps.snapshots.create(snapshot);
    await deps.snapshots.insertEntries("snap-1", [
      { snapshotId: "snap-1", profileId: "p-alice", username: "alice", kind: "follower" },
      { snapshotId: "snap-1", profileId: "p-bob", username: "bob", kind: "follower" },
      { snapshotId: "snap-1", profileId: "p-bob", username: "bob", kind: "following" },
      { snapshotId: "snap-1", profileId: "p-carol", username: "carol", kind: "following" },
    ]);
    return deps;
  }

  interface EnrichedRow {
    profileId: string;
    username: string;
    hasProfilePic: boolean;
    isPrivate: boolean | null;
    lastSeenAt: string | null;
    relationship: string;
    movement: { inPreviousSnapshot: boolean; followerChange: string } | null;
  }

  test("returns enriched rows with profile fields, relationship, and movement", async () => {
    const deps = await seedEnrichedContext();
    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "list_enriched_relationship_view").handler(
      { view: "followers" },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    const data = result.data as { items: EnrichedRow[]; total: number; hasMore: boolean };
    expect(data.total).toBe(2);
    expect(data.hasMore).toBe(false);

    const byUsername = new Map(data.items.map((item) => [item.username, item]));
    const alice = byUsername.get("alice")!;
    expect(alice.profileId).toBe("p-alice");
    expect(alice.hasProfilePic).toBe(true);
    expect(alice.isPrivate).toBe(false);
    expect(alice.lastSeenAt).toBe("2026-12-01T00:00:00.000Z");
    expect(alice.relationship).toBe("fan");
    // One snapshot → movement is null (an empty view, never "no movement").
    expect(alice.movement).toBeNull();

    const bob = byUsername.get("bob")!;
    expect(bob.hasProfilePic).toBe(false);
    expect(bob.isPrivate).toBeNull();
    expect(bob.lastSeenAt).toBeNull();
    expect(bob.relationship).toBe("mutual");
  });

  test("hasProfilePic is a boolean — the avatar URL is never returned", async () => {
    const deps = await seedEnrichedContext();
    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "list_enriched_relationship_view").handler(
      { view: "followers" },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    // The local avatar cache URL never reaches the model (design D2).
    expect(JSON.stringify(result)).not.toContain("/api/avatars/alice.webp");
    const data = result.data as { items: EnrichedRow[] };
    const byUsername = new Map(data.items.map((item) => [item.username, item]));
    expect(byUsername.get("alice")!.hasProfilePic).toBe(true);
    expect(byUsername.get("bob")!.hasProfilePic).toBe(false);
  });

  test("movement flags derive from the two most recent snapshots", async () => {
    const deps = await seedEnrichedContext();
    // A second snapshot: carol gains a follow, dave is a brand-new follower
    // (absent from snap-1 entirely).
    await deps.profiles.upsertMany([makeProfile("p-dave", "dave")]);
    const snapshot2 = createRelationshipSnapshot("snap-2", {
      accountId: ACCOUNT_ID,
      source: "browser",
      sourceLabel: "test",
      capturedAt: "2026-12-15T00:00:00.000Z",
      followerCount: 4,
      followingCount: 2,
    });
    await deps.snapshots.create(snapshot2);
    await deps.snapshots.insertEntries("snap-2", [
      { snapshotId: "snap-2", profileId: "p-alice", username: "alice", kind: "follower" },
      { snapshotId: "snap-2", profileId: "p-bob", username: "bob", kind: "follower" },
      { snapshotId: "snap-2", profileId: "p-carol", username: "carol", kind: "follower" },
      { snapshotId: "snap-2", profileId: "p-dave", username: "dave", kind: "follower" },
      { snapshotId: "snap-2", profileId: "p-bob", username: "bob", kind: "following" },
      { snapshotId: "snap-2", profileId: "p-carol", username: "carol", kind: "following" },
    ]);

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "list_enriched_relationship_view").handler(
      { view: "followers" },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    const data = result.data as { items: EnrichedRow[] };
    const byUsername = new Map(data.items.map((item) => [item.username, item]));
    // alice: follower in both snapshots → unchanged, present before.
    expect(byUsername.get("alice")!.movement).toEqual({
      inPreviousSnapshot: true,
      followerChange: "none",
    });
    // carol: following-only in snap-1, follower in snap-2 → gained, present before.
    expect(byUsername.get("carol")!.movement).toEqual({
      inPreviousSnapshot: true,
      followerChange: "gained",
    });
    // dave: absent from snap-1, follower in snap-2 → gained, NOT present before.
    expect(byUsername.get("dave")!.movement).toEqual({
      inPreviousSnapshot: false,
      followerChange: "gained",
    });
  });

  test("is gated by read.relationships", () => {
    const tools = buildReadTools(makeDeps());
    const tool = toolByName(tools, "list_enriched_relationship_view");
    expect(tool.scope).toBe("read.relationships");
    expect(tool.tier).toBe("read");
  });

  test("a denied read.relationships scope returns an explicit refusal", async () => {
    const deps = await seedEnrichedContext();
    const permissionRepo = new MemoryLlmPermissionRepository();
    await permissionRepo.upsert({
      id: "perm-deny",
      surface: null,
      providerId: null,
      scope: "read.relationships",
      granted: false,
    });
    const registry = new ToolRegistry(new LlmPermissionService(permissionRepo));
    for (const tool of buildReadTools(deps)) registry.register(tool);

    const call: LlmToolCall = {
      id: "call_1",
      name: "list_enriched_relationship_view",
      args: { view: "followers" },
    };
    const result = await registry.execute(
      call,
      { surface: ASSISTANT_SURFACE, providerId: null },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("list_enriched_relationship_view");
    expect(result.error).toContain("read.relationships");
  });
});

describe("lookup_profile", () => {
  test("exact username lookup returns the profile", async () => {
    const deps = makeDeps();
    await deps.profiles.upsertMany([makeProfile("p1", "alice", "Alice A")]);
    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "lookup_profile").handler(
      { username: "alice" },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    expect((result.data as { profile: InstagramProfile }).profile.username).toBe("alice");
    expect((result.data as { profile: InstagramProfile }).profile.displayName).toBe("Alice A");
  });

  test("unknown username is a refusal", async () => {
    const deps = makeDeps();
    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "lookup_profile").handler(
      { username: "nobody" },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("No profile found");
  });

  test("search returns a bounded page with total and hasMore", async () => {
    const deps = makeDeps();
    await deps.profiles.upsertMany([
      makeProfile("p1", "alice"),
      makeProfile("p2", "alex"),
      makeProfile("p3", "bob"),
    ]);
    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "lookup_profile").handler(
      { searchTerm: "al", limit: 2 },
      makeContext(),
    );
    const data = result.data as { items: InstagramProfile[]; total: number; hasMore: boolean };
    expect(data.items).toHaveLength(2);
    expect(data.total).toBe(2);
    expect(data.hasMore).toBe(false);
  });

  test("requires a username or a search term", async () => {
    const deps = makeDeps();
    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "lookup_profile").handler({}, makeContext());
    expect(result.ok).toBe(false);
    expect(result.error).toContain("username or a searchTerm");
  });
});

describe("compare_snapshots", () => {
  test("reports gained/lost membership between two snapshots", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    // Older: followers {alice}; newer: followers {alice, carol} → carol gained.
    await seedSnapshot(deps, "snap-old", ["alice"], []);
    await seedSnapshot(deps, "snap-new", ["alice", "carol"], []);

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "compare_snapshots").handler(
      { olderSnapshotId: "snap-old", newerSnapshotId: "snap-new" },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    const data = result.data as {
      followers: { gainedCount: number; lostCount: number; gained: string[] };
    };
    expect(data.followers.gainedCount).toBe(1);
    expect(data.followers.lostCount).toBe(0);
    expect(data.followers.gained).toContain("carol");
  });

  test("requires both snapshot ids", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "compare_snapshots").handler(
      { olderSnapshotId: "snap-old" },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("olderSnapshotId and newerSnapshotId");
  });
});

describe("growth_trends", () => {
  /** Seeds a snapshot with distinct capturedAt + follower entries. */
  async function seedGrowthSnapshot(
    deps: { snapshots: MemorySnapshotRepository },
    snapshotId: string,
    capturedAt: string,
    followers: string[],
  ): Promise<void> {
    const snapshot = createRelationshipSnapshot(snapshotId, {
      accountId: ACCOUNT_ID,
      source: "browser",
      sourceLabel: "test",
      capturedAt,
      followerCount: followers.length,
      followingCount: 0,
    });
    await deps.snapshots.create(snapshot);
    await deps.snapshots.insertEntries(
      snapshotId,
      followers.map((username) => ({
        snapshotId,
        profileId: `f-${username}`,
        username,
        kind: "follower" as const,
      })),
    );
  }

  /** Three snapshots growing 2 → 3 → 4 followers over 20 days (rate 0.1/day). */
  async function seedGrowthSeries(deps: ReturnType<typeof makeDeps>): Promise<void> {
    await seedAccount(deps);
    await seedGrowthSnapshot(deps, "snap-1", "2026-01-01T00:00:00.000Z", ["alice", "bob"]);
    await seedGrowthSnapshot(deps, "snap-2", "2026-01-11T00:00:00.000Z", ["alice", "bob", "carol"]);
    await seedGrowthSnapshot(deps, "snap-3", "2026-01-21T00:00:00.000Z", [
      "alice",
      "bob",
      "carol",
      "dave",
    ]);
  }

  test("returns metrics and a forecast with enough history", async () => {
    const deps = makeDeps();
    await seedGrowthSeries(deps);

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "growth_trends").handler(
      { targetCount: 6 },
      makeContext(),
    );

    expect(result.ok).toBe(true);
    const data = result.data as {
      metrics: {
        netGrowth: number;
        growthRatePerDay: number | null;
        churnLostCount: number;
        span: { snapshotCount: number };
      };
      forecast: { kind: string; projectedDate: string | null; message: string } | null;
      forecastUnavailableReason: string | null;
    };
    // Net growth across the whole series: 4 − 2 = 2 over 20 days.
    expect(data.metrics.netGrowth).toBe(2);
    expect(data.metrics.growthRatePerDay).toBeCloseTo(0.1);
    expect(data.metrics.churnLostCount).toBe(0);
    expect(data.metrics.span.snapshotCount).toBe(3);
    // The forecast is a labeled projection: (6 − 4) / 0.1 per day = 20 days.
    expect(data.forecastUnavailableReason).toBeNull();
    expect(data.forecast!.kind).toBe("projection");
    expect(data.forecast!.projectedDate).toBe("2026-02-10T00:00:00.000Z");
    expect(data.forecast!.message).toContain("not a guarantee");
  });

  test("returns metrics without a forecast when no target is given", async () => {
    const deps = makeDeps();
    await seedGrowthSeries(deps);

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "growth_trends").handler({}, makeContext());

    expect(result.ok).toBe(true);
    const data = result.data as {
      metrics: { netGrowth: number };
      forecast: unknown;
      forecastUnavailableReason: string | null;
    };
    expect(data.metrics.netGrowth).toBe(2);
    expect(data.forecast).toBeNull();
    expect(data.forecastUnavailableReason).toBeNull();
  });

  test("reports not enough history with sparse history — no fabricated rate", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await seedGrowthSnapshot(deps, "snap-1", "2026-01-01T00:00:00.000Z", ["alice"]);

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "growth_trends").handler(
      { targetCount: 10 },
      makeContext(),
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain("Not enough history");
    expect(result.error).toContain("at least 2 snapshots");
    expect(result.data).toBeUndefined();
  });

  test("rejects both a targetDate and a targetCount", async () => {
    const deps = makeDeps();
    await seedGrowthSeries(deps);
    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "growth_trends").handler(
      { targetDate: "2026-02-10T00:00:00.000Z", targetCount: 6 },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("not both");
  });

  test("refuses without an account context", async () => {
    const deps = makeDeps();
    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "growth_trends").handler({}, makeContext(null));
    expect(result.ok).toBe(false);
    expect(result.error).toContain("no account context");
  });

  test("is gated by read.snapshots", () => {
    const tools = buildReadTools(makeDeps());
    const tool = toolByName(tools, "growth_trends");
    expect(tool.scope).toBe("read.snapshots");
    expect(tool.tier).toBe("read");
  });

  test("a denied read.snapshots scope returns an explicit refusal", async () => {
    const deps = makeDeps();
    await seedGrowthSeries(deps);
    const permissionRepo = new MemoryLlmPermissionRepository();
    await permissionRepo.upsert({
      id: "perm-deny",
      surface: null,
      providerId: null,
      scope: "read.snapshots",
      granted: false,
    });
    const registry = new ToolRegistry(new LlmPermissionService(permissionRepo));
    for (const tool of buildReadTools(deps)) registry.register(tool);

    const call: LlmToolCall = { id: "call_1", name: "growth_trends", args: {} };
    const result = await registry.execute(
      call,
      { surface: ASSISTANT_SURFACE, providerId: null },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("growth_trends");
    expect(result.error).toContain("read.snapshots");
  });
});

describe("get_change_digest", () => {
  /**
   * Seeds a snapshot with a distinct capturedAt + follower/following entries.
   * The profile id keys the PERSON (`p-<username>`) consistently across the
   * follower AND following lists — the same id the movement derivation diffs
   * on, so the bridge subsets (unfollow/remove candidates) resolve correctly.
   */
  async function seedDigestSnapshot(
    deps: { snapshots: MemorySnapshotRepository },
    snapshotId: string,
    capturedAt: string,
    followers: string[],
    following: string[],
  ): Promise<void> {
    const snapshot = createRelationshipSnapshot(snapshotId, {
      accountId: ACCOUNT_ID,
      source: "browser",
      sourceLabel: "test",
      capturedAt,
      followerCount: followers.length,
      followingCount: following.length,
    });
    await deps.snapshots.create(snapshot);
    await deps.snapshots.insertEntries(
      snapshotId,
      [
        ...followers.map((username) => ({
          snapshotId,
          profileId: `p-${username}`,
          username,
          kind: "follower" as const,
        })),
        ...following.map((username) => ({
          snapshotId,
          profileId: `p-${username}`,
          username,
          kind: "following" as const,
        })),
      ],
    );
  }

  test("returns the digest with two snapshots", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    // snap1: followers alice/bob; following bob.
    await seedDigestSnapshot(deps, "snap-1", "2026-01-01T00:00:00.000Z", ["alice", "bob"], ["bob"]);
    // snap2: bob unfollowed; carol joined the followers (not followed back).
    await seedDigestSnapshot(deps, "snap-2", "2026-02-01T00:00:00.000Z", ["alice", "carol"], ["bob"]);

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "get_change_digest").handler({}, makeContext());

    expect(result.ok).toBe(true);
    const data = result.data as {
      hasPair: boolean;
      older: { id: string; capturedAt: string } | null;
      newer: { id: string; capturedAt: string } | null;
      followers: { gainedCount: number; lostCount: number; gained: string[]; lost: string[] };
      following: { gainedCount: number; lostCount: number };
      tracked: unknown[];
      actions: Array<{ type: string; label: string; count: number; profileIds: string[] }>;
    };
    expect(data.hasPair).toBe(true);
    expect(data.newer!.id).toBe("snap-2");
    expect(data.older!.id).toBe("snap-1");
    // Followers: carol gained, bob lost.
    expect(data.followers.gained).toEqual(["carol"]);
    expect(data.followers.lost).toEqual(["bob"]);
    // bob is a lost follower still followed → unfollow candidate; carol is a
    // gained follower not followed back → remove candidate.
    const unfollow = data.actions.find((a) => a.type === "UNFOLLOW_ACCOUNT");
    expect(unfollow).toBeDefined();
    expect(unfollow!.profileIds).toEqual(["p-bob"]);
    const remove = data.actions.find((a) => a.type === "REMOVE_FOLLOWER");
    expect(remove).toBeDefined();
    expect(remove!.profileIds).toEqual(["p-carol"]);
  });

  test("returns an empty digest with one snapshot (hasPair false — never 'no changes')", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await seedDigestSnapshot(deps, "snap-1", "2026-01-01T00:00:00.000Z", ["alice"], []);

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "get_change_digest").handler({}, makeContext());

    expect(result.ok).toBe(true);
    const data = result.data as { hasPair: boolean; older: unknown; actions: unknown[] };
    // The honest signal: no pair to diff — NOT an empty pair that reads as
    // "no changes".
    expect(data.hasPair).toBe(false);
    expect(data.older).toBeNull();
    expect(data.actions).toHaveLength(0);
  });

  test("refuses without an account context", async () => {
    const deps = makeDeps();
    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "get_change_digest").handler({}, makeContext(null));
    expect(result.ok).toBe(false);
    expect(result.error).toContain("no account context");
  });

  test("is gated by read.snapshots", () => {
    const tools = buildReadTools(makeDeps());
    const tool = toolByName(tools, "get_change_digest");
    expect(tool.scope).toBe("read.snapshots");
    expect(tool.tier).toBe("read");
  });

  test("a denied read.snapshots scope returns an explicit refusal", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await seedDigestSnapshot(deps, "snap-1", "2026-01-01T00:00:00.000Z", ["alice"], []);
    await seedDigestSnapshot(deps, "snap-2", "2026-02-01T00:00:00.000Z", ["alice", "bob"], []);
    const permissionRepo = new MemoryLlmPermissionRepository();
    await permissionRepo.upsert({
      id: "perm-deny",
      surface: null,
      providerId: null,
      scope: "read.snapshots",
      granted: false,
    });
    const registry = new ToolRegistry(new LlmPermissionService(permissionRepo));
    for (const tool of buildReadTools(deps)) registry.register(tool);

    const call: LlmToolCall = { id: "call_1", name: "get_change_digest", args: {} };
    const result = await registry.execute(
      call,
      { surface: ASSISTANT_SURFACE, providerId: null },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("get_change_digest");
    expect(result.error).toContain("read.snapshots");
  });
});

describe("list_operations", () => {
  test("returns a bounded page of operations with total and hasMore", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    for (let i = 0; i < 3; i++) {
      await deps.operations.create(
        createOperation(`op-${i}`, {
          accountId: ACCOUNT_ID,
          type: "UNFOLLOW_ACCOUNT",
          title: `Unfollow batch ${i}`,
        }),
        [],
      );
    }

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "list_operations").handler(
      { limit: 2 },
      makeContext(),
    );
    const data = result.data as { items: unknown[]; total: number; hasMore: boolean };
    expect(data.items).toHaveLength(2);
    expect(data.total).toBe(3);
    expect(data.hasMore).toBe(true);
  });

  test("filters by status", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    const draft = createOperation("op-draft", {
      accountId: ACCOUNT_ID,
      type: "UNFOLLOW_ACCOUNT",
      title: "Draft",
    });
    await deps.operations.create(draft, []);
    // Update one to completed.
    await deps.operations.updateOperation({ ...draft, status: "completed" });

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "list_operations").handler(
      { status: "completed" },
      makeContext(),
    );
    const data = result.data as { items: Array<{ status: string }>; total: number };
    expect(data.total).toBe(1);
    expect(data.items[0]!.status).toBe("completed");
  });
});

describe("list_privacy_lists", () => {
  test("returns the lists with their member counts", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await deps.privacyLists.create(
      createPrivacyList("pl-1", { accountId: ACCOUNT_ID, name: "Close Friends", kind: "close_friends" }),
    );
    await deps.privacyLists.replaceMembers("pl-1", ["p1", "p2"]);

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "list_privacy_lists").handler({}, makeContext());
    expect(result.ok).toBe(true);
    const data = result.data as { items: Array<{ name: string; memberCount: number }> };
    expect(data.items).toHaveLength(1);
    expect(data.items[0]!.name).toBe("Close Friends");
    expect(data.items[0]!.memberCount).toBe(2);
  });
});

describe("list_tracked_targets", () => {
  test("returns the tracked targets", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await deps.tracking.create(
      createTrackedTarget("t-1", { accountId: ACCOUNT_ID, username: "celebrity", addedFrom: "manual" }),
    );

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "list_tracked_targets").handler({}, makeContext());
    expect(result.ok).toBe(true);
    const data = result.data as { items: Array<{ username: string }> };
    expect(data.items).toHaveLength(1);
    expect(data.items[0]!.username).toBe("celebrity");
  });
});

describe("list_tracked_members", () => {
  /** Seeds a tracked target with one scanned snapshot (2 followers, 1 following). */
  async function seedScannedTarget(
    deps: { tracking: MemoryTrackingRepository },
    username = "celebrity",
  ): Promise<void> {
    await deps.tracking.create(
      createTrackedTarget("t-1", { accountId: ACCOUNT_ID, username, addedFrom: "manual" }),
    );
    await deps.tracking.createSnapshot(
      createTrackedSnapshot("snap-1", {
        targetId: "t-1",
        capturedAt: "2026-12-01T00:00:00.000Z",
        followerCount: 2,
        followingCount: 1,
        followersStatus: "scanned",
        followingStatus: "scanned",
      }),
    );
    await deps.tracking.insertSnapshotEntries("snap-1", [
      { snapshotId: "snap-1", profileId: "p-alice", username: "alice", kind: "follower" },
      { snapshotId: "snap-1", profileId: "p-bob", username: "bob", kind: "follower" },
      { snapshotId: "snap-1", profileId: "p-carol", username: "carol", kind: "following" },
    ]);
  }

  test("lists the captured followers with total and hasMore", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await seedScannedTarget(deps);

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "list_tracked_members").handler(
      { username: "celebrity", kind: "follower" },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    const data = result.data as {
      items: string[];
      total: number;
      hasMore: boolean;
      username: string;
    };
    expect(data.username).toBe("celebrity");
    expect(data.items).toEqual(["alice", "bob"]);
    expect(data.total).toBe(2);
    expect(data.hasMore).toBe(false);
  });

  test("lists the captured following", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await seedScannedTarget(deps);

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "list_tracked_members").handler(
      { username: "celebrity", kind: "following" },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    const data = result.data as { items: string[]; total: number };
    expect(data.items).toEqual(["carol"]);
    expect(data.total).toBe(1);
  });

  test("filters by search term", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await seedScannedTarget(deps);

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "list_tracked_members").handler(
      { username: "celebrity", kind: "follower", searchTerm: "ali" },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    const data = result.data as { items: string[]; total: number };
    expect(data.items).toEqual(["alice"]);
    expect(data.total).toBe(1);
  });

  test("paginates with limit and offset", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await seedScannedTarget(deps);

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "list_tracked_members").handler(
      { username: "celebrity", kind: "follower", limit: 1, offset: 1 },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    const data = result.data as { items: string[]; total: number; hasMore: boolean };
    expect(data.items).toEqual(["bob"]);
    expect(data.total).toBe(2);
    expect(data.hasMore).toBe(false);
  });

  test("refuses an untracked username", async () => {
    const deps = makeDeps();
    await seedAccount(deps);

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "list_tracked_members").handler(
      { username: "nobody", kind: "follower" },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("No tracked target");
  });

  test("refuses when the target has no scan yet", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await deps.tracking.create(
      createTrackedTarget("t-1", {
        accountId: ACCOUNT_ID,
        username: "celebrity",
        addedFrom: "manual",
      }),
    );

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "list_tracked_members").handler(
      { username: "celebrity", kind: "follower" },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("No scan captured yet");
  });

  test("requires a username and a kind", async () => {
    const deps = makeDeps();
    await seedAccount(deps);

    const tools = buildReadTools(deps);
    const noUsername = await toolByName(tools, "list_tracked_members").handler(
      { kind: "follower" },
      makeContext(),
    );
    expect(noUsername.ok).toBe(false);
    expect(noUsername.error).toContain("username");

    const noKind = await toolByName(tools, "list_tracked_members").handler(
      { username: "celebrity" },
      makeContext(),
    );
    expect(noKind.ok).toBe(false);
    expect(noKind.error).toContain("kind");
  });

  test("refuses an invalid kind", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await seedScannedTarget(deps);

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "list_tracked_members").handler(
      { username: "celebrity", kind: "mutual" },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("Invalid kind");
  });

  test("is gated by read.tracking", () => {
    const tools = buildReadTools(makeDeps());
    const tool = toolByName(tools, "list_tracked_members");
    expect(tool.scope).toBe("read.tracking");
    expect(tool.tier).toBe("read");
  });
});

describe("get_tracked_movement", () => {
  /** Seeds a tracked target with two fully-scanned snapshots (the movement pair). */
  async function seedMovementTarget(
    deps: { tracking: MemoryTrackingRepository },
    username = "celebrity",
  ): Promise<void> {
    await deps.tracking.create(
      createTrackedTarget("t-1", { accountId: ACCOUNT_ID, username, addedFrom: "manual" }),
    );
    // Older snapshot (2026-12-29): followers alice, bob; following carol.
    await deps.tracking.createSnapshot(
      createTrackedSnapshot("snap-old", {
        targetId: "t-1",
        capturedAt: "2026-12-29T00:00:00.000Z",
        followerCount: 2,
        followingCount: 1,
        followersStatus: "scanned",
        followingStatus: "scanned",
      }),
    );
    await deps.tracking.insertSnapshotEntries("snap-old", [
      { snapshotId: "snap-old", profileId: "p-alice", username: "alice", kind: "follower" },
      { snapshotId: "snap-old", profileId: "p-bob", username: "bob", kind: "follower" },
      { snapshotId: "snap-old", profileId: "p-carol", username: "carol", kind: "following" },
    ]);
    // Newer snapshot (2026-12-30): followers alice, dave; following carol, eve.
    await deps.tracking.createSnapshot(
      createTrackedSnapshot("snap-new", {
        targetId: "t-1",
        capturedAt: "2026-12-30T00:00:00.000Z",
        followerCount: 2,
        followingCount: 2,
        followersStatus: "scanned",
        followingStatus: "scanned",
      }),
    );
    await deps.tracking.insertSnapshotEntries("snap-new", [
      { snapshotId: "snap-new", profileId: "p-alice", username: "alice", kind: "follower" },
      { snapshotId: "snap-new", profileId: "p-dave", username: "dave", kind: "follower" },
      { snapshotId: "snap-new", profileId: "p-carol", username: "carol", kind: "following" },
      { snapshotId: "snap-new", profileId: "p-eve", username: "eve", kind: "following" },
    ]);
  }

  test("diffs the two most recent snapshots when both lists are scanned", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await seedMovementTarget(deps);

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "get_tracked_movement").handler(
      { username: "celebrity" },
      makeContext(),
    );

    expect(result.ok).toBe(true);
    const data = result.data as {
      username: string;
      older: { capturedAt: string | null };
      newer: { capturedAt: string | null };
      followerDelta: number;
      followingDelta: number;
      followers: { basis: string; gained: string[]; lost: string[]; capturedCount: number };
      following: { basis: string; gained: string[]; lost: string[]; capturedCount: number };
    };
    expect(data.username).toBe("celebrity");
    expect(data.older.capturedAt).toBe("2026-12-29T00:00:00.000Z");
    expect(data.newer.capturedAt).toBe("2026-12-30T00:00:00.000Z");
    // Both lists scanned → definitive movement (basis "complete").
    expect(data.followers.basis).toBe("complete");
    expect(data.followers.gained).toEqual(["dave"]);
    expect(data.followers.lost).toEqual(["bob"]);
    expect(data.followers.capturedCount).toBe(2);
    expect(data.following.basis).toBe("complete");
    expect(data.following.gained).toEqual(["eve"]);
    expect(data.following.lost).toEqual([]);
    expect(data.following.capturedCount).toBe(2);
    // Count deltas (newer − older).
    expect(data.followerDelta).toBe(0);
    expect(data.followingDelta).toBe(1);
  });

  test("reports basis 'none' with empty diffs when both lists are counts-only", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await deps.tracking.create(
      createTrackedTarget("t-1", { accountId: ACCOUNT_ID, username: "walled", addedFrom: "manual" }),
    );
    // Counts-only snapshots (not_scannable) — no member rows on either side.
    await deps.tracking.createSnapshot(
      createTrackedSnapshot("snap-old", {
        targetId: "t-1",
        capturedAt: "2026-12-29T00:00:00.000Z",
        followerCount: 61,
        followingCount: 2318,
        followersStatus: "not_scannable",
        followingStatus: "not_scannable",
      }),
    );
    await deps.tracking.createSnapshot(
      createTrackedSnapshot("snap-new", {
        targetId: "t-1",
        capturedAt: "2026-12-30T00:00:00.000Z",
        followerCount: 63,
        followingCount: 2318,
        followersStatus: "not_scannable",
        followingStatus: "not_scannable",
      }),
    );

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "get_tracked_movement").handler(
      { username: "walled" },
      makeContext(),
    );

    expect(result.ok).toBe(true);
    const data = result.data as {
      followerDelta: number;
      followingDelta: number;
      followers: { basis: string; gained: string[]; lost: string[]; capturedCount: number };
      following: { basis: string; gained: string[]; lost: string[]; capturedCount: number };
    };
    // Basis "none" → empty member diffs; the count deltas carry the signal
    // (an empty diff is never presented as "no movement").
    expect(data.followers.basis).toBe("none");
    expect(data.followers.gained).toEqual([]);
    expect(data.followers.lost).toEqual([]);
    expect(data.followers.capturedCount).toBe(0);
    expect(data.following.basis).toBe("none");
    expect(data.following.gained).toEqual([]);
    expect(data.following.lost).toEqual([]);
    expect(data.followerDelta).toBe(2);
    expect(data.followingDelta).toBe(0);
  });

  test("reports basis 'captured' with empty diffs when a list is partial", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await deps.tracking.create(
      createTrackedTarget("t-1", { accountId: ACCOUNT_ID, username: "partial", addedFrom: "manual" }),
    );
    await deps.tracking.createSnapshot(
      createTrackedSnapshot("snap-old", {
        targetId: "t-1",
        capturedAt: "2026-12-29T00:00:00.000Z",
        followerCount: 2,
        followingCount: 0,
        followersStatus: "scanned",
        followingStatus: "not_scannable",
      }),
    );
    await deps.tracking.insertSnapshotEntries("snap-old", [
      { snapshotId: "snap-old", profileId: "p-alice", username: "alice", kind: "follower" },
      { snapshotId: "snap-old", profileId: "p-bob", username: "bob", kind: "follower" },
    ]);
    await deps.tracking.createSnapshot(
      createTrackedSnapshot("snap-new", {
        targetId: "t-1",
        capturedAt: "2026-12-30T00:00:00.000Z",
        followerCount: 2,
        followingCount: 0,
        followersStatus: "partial",
        followingStatus: "not_scannable",
      }),
    );
    await deps.tracking.insertSnapshotEntries("snap-new", [
      { snapshotId: "snap-new", profileId: "p-alice", username: "alice", kind: "follower" },
      { snapshotId: "snap-new", profileId: "p-dave", username: "dave", kind: "follower" },
    ]);

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "get_tracked_movement").handler(
      { username: "partial" },
      makeContext(),
    );

    expect(result.ok).toBe(true);
    const data = result.data as {
      followers: { basis: string; gained: string[]; lost: string[]; capturedCount: number };
      following: { basis: string; gained: string[]; lost: string[] };
    };
    // At least one partial → basis "captured": NO member diff (two partial
    // captures are arbitrary subsets of the same list), but the captured row
    // count is still reported.
    expect(data.followers.basis).toBe("captured");
    expect(data.followers.gained).toEqual([]);
    expect(data.followers.lost).toEqual([]);
    expect(data.followers.capturedCount).toBe(2);
    // following is not_scannable on both sides → basis "none".
    expect(data.following.basis).toBe("none");
  });

  test("refuses an untracked username", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "get_tracked_movement").handler(
      { username: "nobody" },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("No tracked target");
  });

  test("refuses when the target has fewer than two snapshots", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await deps.tracking.create(
      createTrackedTarget("t-1", { accountId: ACCOUNT_ID, username: "lone", addedFrom: "manual" }),
    );
    await deps.tracking.createSnapshot(
      createTrackedSnapshot("snap-1", {
        targetId: "t-1",
        capturedAt: "2026-12-29T00:00:00.000Z",
        followerCount: 2,
        followingCount: 1,
        followersStatus: "scanned",
        followingStatus: "scanned",
      }),
    );

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "get_tracked_movement").handler(
      { username: "lone" },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("fewer than two scan snapshots");
  });

  test("requires a username", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "get_tracked_movement").handler({}, makeContext());
    expect(result.ok).toBe(false);
    expect(result.error).toContain("Provide the tracked target's username");
  });

  test("is gated by read.tracking", () => {
    const tools = buildReadTools(makeDeps());
    const tool = toolByName(tools, "get_tracked_movement");
    expect(tool.scope).toBe("read.tracking");
    expect(tool.tier).toBe("read");
  });
});

describe("read_dms (sensitive)", () => {
  test("returns a bounded page of messages", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    for (let i = 0; i < 3; i++) {
      await deps.dms.create(
        createDmMessage(`dm-${i}`, {
          accountId: ACCOUNT_ID,
          threadId: "thread-1",
          messageId: `m-${i}`,
          sender: "alice",
          text: `Message ${i}`,
        }),
      );
    }

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "read_dms").handler({ limit: 2 }, makeContext());
    const data = result.data as { items: Array<{ text: string }>; total: number; hasMore: boolean };
    expect(data.items).toHaveLength(2);
    expect(data.total).toBe(3);
    expect(data.hasMore).toBe(true);
    expect(data.items[0]!.text).toBe("Message 0");
  });

  test("filters by thread", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await deps.dms.create(
      createDmMessage("dm-1", {
        accountId: ACCOUNT_ID,
        threadId: "thread-a",
        messageId: "m-1",
        sender: "alice",
        text: "In A",
      }),
    );
    await deps.dms.create(
      createDmMessage("dm-2", {
        accountId: ACCOUNT_ID,
        threadId: "thread-b",
        messageId: "m-2",
        sender: "bob",
        text: "In B",
      }),
    );

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "read_dms").handler(
      { threadId: "thread-a" },
      makeContext(),
    );
    const data = result.data as { items: Array<{ text: string }> };
    expect(data.items).toHaveLength(1);
    expect(data.items[0]!.text).toBe("In A");
  });

  test("does not leak the session-only media temp path", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await deps.dms.create(
      createDmMessage("dm-1", {
        accountId: ACCOUNT_ID,
        threadId: "thread-1",
        messageId: "m-1",
        sender: "alice",
        text: "Look at this",
        mediaType: "image",
        mediaTempPath: "/secret/temp/path.jpg",
      }),
    );
    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "read_dms").handler({}, makeContext());
    expect(JSON.stringify(result)).not.toContain("/secret/temp/path.jpg");
  });
});

describe("list_story_media (sensitive)", () => {
  test("returns a bounded page of items with metadata only", async () => {
    const deps = makeDeps();
    await seedAccount(deps);
    await deps.storyMedia.create(
      createStoryMedia("sm-1", {
        accountId: ACCOUNT_ID,
        runId: "run-1",
        itemId: "item-1",
        author: "alice",
        mediaType: "image",
        takenAt: 1700000000,
        tempPath: "/secret/temp/item-1.jpg",
      }),
    );

    const tools = buildReadTools(deps);
    const result = await toolByName(tools, "list_story_media").handler({}, makeContext());
    expect(result.ok).toBe(true);
    const data = result.data as { items: Array<{ author: string; mediaType: string }> };
    expect(data.items).toHaveLength(1);
    expect(data.items[0]!.author).toBe("alice");
    expect(data.items[0]!.mediaType).toBe("image");
    // The session-only temp path never reaches the model.
    expect(JSON.stringify(result)).not.toContain("/secret/temp/item-1.jpg");
  });
});

describe("tool catalog shape", () => {
  test("every read tool declares a scope, tier, and input schema", () => {
    const tools = buildReadTools(makeDeps());
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(tool.name).toBeTruthy();
      expect(tool.description).toBeTruthy();
      expect(tool.scope).toBeTruthy();
      expect(["read", "sensitive", "action"]).toContain(tool.tier);
      expect(tool.inputSchema).toBeTypeOf("object");
      expect(tool.handler).toBeFunction();
    }
  });

  test("the sensitive tools carry the sensitive tier", () => {
    const tools = buildReadTools(makeDeps());
    const dms = toolByName(tools, "read_dms");
    const story = toolByName(tools, "list_story_media");
    expect(dms.tier).toBe("sensitive");
    expect(dms.scope).toBe("read.dms");
    expect(story.tier).toBe("sensitive");
    expect(story.scope).toBe("read.story_media");
  });
});

describe("tracking tools reach the model (permission gate)", () => {
  test("list_tracked_members, get_tracked_movement, add_tracked_target, and scan_tracked_target are permitted", async () => {
    // Faithful to the live setup: the real catalog over in-memory repos, with
    // the user's override rows (read.story_media / action.browser_session /
    // action.instagram_changes granted). read.tracking + action.scans carry no
    // override rows, so they resolve from DEFAULT_GRANTED_SCOPES — the tracking
    // tools must appear in the schema list handed to the model.
    const permissionRepo = new MemoryLlmPermissionRepository();
    for (const scope of [
      "read.story_media",
      "action.browser_session",
      "action.instagram_changes",
    ] as const) {
      await permissionRepo.upsert({
        id: `perm-${scope}`,
        surface: null,
        providerId: null,
        scope,
        granted: true,
      });
    }
    const registry = new ToolRegistry(new LlmPermissionService(permissionRepo));
    for (const tool of buildReadTools(makeDeps())) registry.register(tool);
    for (const tool of buildActionTools(makeActionDeps())) registry.register(tool);

    const names = (
      await registry.permittedSchemas({ surface: ASSISTANT_SURFACE, providerId: null })
    ).map((s) => s.name);
    expect(names).toContain("list_tracked_members");
    expect(names).toContain("get_tracked_movement");
    expect(names).toContain("add_tracked_target");
    expect(names).toContain("scan_tracked_target");
  });
});

// ---------------------------------------------------------------------------
// Action tools (task 6.6)
// ---------------------------------------------------------------------------

function makeActionDeps(browser: FakeAssistantBrowser = new FakeAssistantBrowser()) {
  return {
    accounts: new MemoryAccountRepository(),
    snapshots: new MemorySnapshotRepository(),
    profiles: new MemoryProfileRepository(),
    operations: new MemoryOperationRepository(),
    tracking: new MemoryTrackingRepository(),
    chat: new MemoryChatRepository(),
    browser,
    uow: new MemoryUnitOfWork(),
    management: null,
  };
}

describe("open_browser_session (action.browser_session)", () => {
  test("launches the session and reports the state", async () => {
    const deps = makeActionDeps();
    await seedAccount(deps);
    const tools = buildActionTools(deps);

    const result = await toolByName(tools, "open_browser_session").handler({}, makeContext());
    expect(result.ok).toBe(true);
    const data = result.data as { phase: string; loggedIn: boolean | null; message: string };
    expect(data.phase).toBe("active");
    expect(data.loggedIn).toBe(true);
    expect(data.message).toContain("logged in");
    expect(deps.browser.launchCalls).toEqual([ACCOUNT_ID]);
  });

  test("reports a not-logged-in session with login guidance", async () => {
    const browser = new FakeAssistantBrowser();
    browser.launchResult = { phase: "starting", message: null, loggedIn: false };
    const deps = makeActionDeps(browser);
    await seedAccount(deps);
    const tools = buildActionTools(deps);

    const result = await toolByName(tools, "open_browser_session").handler({}, makeContext());
    expect(result.ok).toBe(true);
    const data = result.data as { phase: string; loggedIn: boolean | null; message: string };
    expect(data.phase).toBe("starting");
    expect(data.loggedIn).toBe(false);
    expect(data.message).toContain("log in");
  });

  test("refuses without an account context", async () => {
    const deps = makeActionDeps();
    const tools = buildActionTools(deps);
    const result = await toolByName(tools, "open_browser_session").handler({}, makeContext(null));
    expect(result.ok).toBe(false);
    expect(result.error).toContain("no account context");
    expect(deps.browser.launchCalls).toEqual([]);
  });

  test("refuses an unknown account (no orphan session)", async () => {
    const deps = makeActionDeps();
    // No account seeded — launching would create an orphan profile + window.
    const tools = buildActionTools(deps);
    const result = await toolByName(tools, "open_browser_session").handler({}, makeContext());
    expect(result.ok).toBe(false);
    expect(result.error).toContain("No account");
    expect(deps.browser.launchCalls).toEqual([]);
  });

  test("reports a launch failure as a refusal", async () => {
    const browser = new FakeAssistantBrowser();
    browser.launchResult = { phase: "error", message: "runtime unavailable", loggedIn: null };
    const deps = makeActionDeps(browser);
    await seedAccount(deps);
    const tools = buildActionTools(deps);

    const result = await toolByName(tools, "open_browser_session").handler({}, makeContext());
    expect(result.ok).toBe(false);
    expect(result.error).toContain("runtime unavailable");
  });

  test("is gated by action.browser_session", () => {
    const tools = buildActionTools(makeActionDeps());
    const tool = toolByName(tools, "open_browser_session");
    expect(tool.scope).toBe("action.browser_session");
    expect(tool.tier).toBe("action");
  });
});

describe("scan tools (action.scans)", () => {
  test("collect_relationships triggers the collection when the session is active", async () => {
    const deps = makeActionDeps();
    await seedAccount(deps);
    const tools = buildActionTools(deps);

    const result = await toolByName(tools, "collect_relationships").handler({}, makeContext());
    expect(result.ok).toBe(true);
    expect((result.data as { state: string }).state).toBe("done");
    // The collection was triggered for the account.
    expect(deps.browser.collectCalls).toEqual([ACCOUNT_ID]);
    expect(deps.browser.inspectCalls).toEqual([ACCOUNT_ID]);
  });

  test("collect_relationships refuses (and starts nothing) without an active session", async () => {
    const browser = new FakeAssistantBrowser();
    browser.sessionPhase = "closed";
    const deps = makeActionDeps(browser);
    await seedAccount(deps);
    const tools = buildActionTools(deps);

    const result = await toolByName(tools, "collect_relationships").handler({}, makeContext());
    expect(result.ok).toBe(false);
    expect(result.error).toContain("browser session is required");
    // Nothing was started.
    expect(deps.browser.collectCalls).toEqual([]);
  });

  test("scan_story_tray triggers the tray scan when the session is active", async () => {
    const browser = new FakeAssistantBrowser();
    browser.trayResult = {
      hits: [
        {
          username: "alice",
          userId: "u1",
          seen: 0,
          latestReelMedia: null,
          profilePicUrl: null,
          rankedPosition: null,
        },
      ],
      source: "ssr",
      restricted: false,
      message: null,
    };
    const deps = makeActionDeps(browser);
    await seedAccount(deps);
    const tools = buildActionTools(deps);

    const result = await toolByName(tools, "scan_story_tray").handler({}, makeContext());
    expect(result.ok).toBe(true);
    expect((result.data as { hitCount: number }).hitCount).toBe(1);
    expect(deps.browser.trayCalls).toEqual([ACCOUNT_ID]);
  });

  test("scan_tracked_target scans a tracked target and ingests the result", async () => {
    const deps = makeActionDeps();
    await seedAccount(deps);
    await deps.tracking.create(
      createTrackedTarget("t-1", {
        accountId: ACCOUNT_ID,
        username: "celebrity",
        addedFrom: "manual",
      }),
    );
    const tools = buildActionTools(deps);

    const result = await toolByName(tools, "scan_tracked_target").handler(
      { username: "celebrity" },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    const data = result.data as { state: string; fresh: boolean };
    expect(data.state).toBe("done");
    expect(data.fresh).toBe(true);
    // The scan was triggered for the tracked target's username.
    expect(deps.browser.scanCalls).toEqual([{ accountId: ACCOUNT_ID, username: "celebrity" }]);
    // The result was ingested exactly once: a full snapshot with the captured
    // members exists (the fake's scanResult captures 2 + 2).
    const snapshots = await deps.tracking.listSnapshotsByTarget("t-1");
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]!.followerCount).toBe(2);
    expect(snapshots[0]!.followingCount).toBe(2);
  });

  test("scan_tracked_target refuses an untracked username (no scan started)", async () => {
    const deps = makeActionDeps();
    await seedAccount(deps);
    const tools = buildActionTools(deps);

    const result = await toolByName(tools, "scan_tracked_target").handler(
      { username: "nobody" },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("No tracked target");
    expect(deps.browser.scanCalls).toEqual([]);
  });

  test("scan_tracked_target requires a username", async () => {
    const deps = makeActionDeps();
    await seedAccount(deps);
    const tools = buildActionTools(deps);
    const result = await toolByName(tools, "scan_tracked_target").handler({}, makeContext());
    expect(result.ok).toBe(false);
    expect(result.error).toContain("username");
    expect(deps.browser.scanCalls).toEqual([]);
  });
});

describe("add_tracked_target (action.scans)", () => {
  test("adds a new target and reports it created", async () => {
    const deps = makeActionDeps();
    await seedAccount(deps);
    const tools = buildActionTools(deps);

    const result = await toolByName(tools, "add_tracked_target").handler(
      { username: "celebrity" },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    const data = result.data as { username: string; created: boolean; targetId: string };
    expect(data.username).toBe("celebrity");
    expect(data.created).toBe(true);
    expect(data.targetId).toBeTruthy();
    // The target is now tracked.
    const target = await deps.tracking.getByUsername(ACCOUNT_ID, "celebrity");
    expect(target).not.toBeNull();
  });

  test("reports an existing target without creating a second", async () => {
    const deps = makeActionDeps();
    await seedAccount(deps);
    await deps.tracking.create(
      createTrackedTarget("t-1", {
        accountId: ACCOUNT_ID,
        username: "celebrity",
        addedFrom: "manual",
      }),
    );
    const tools = buildActionTools(deps);

    const result = await toolByName(tools, "add_tracked_target").handler(
      { username: "celebrity" },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    const data = result.data as { created: boolean; targetId: string };
    expect(data.created).toBe(false);
    expect(data.targetId).toBe("t-1");
    // Still exactly one target (the duplicate-add rule).
    const targets = await deps.tracking.listByAccount(ACCOUNT_ID);
    expect(targets).toHaveLength(1);
  });

  test("normalizes the username (case-insensitive duplicate, leading @)", async () => {
    const deps = makeActionDeps();
    await seedAccount(deps);
    await deps.tracking.create(
      createTrackedTarget("t-1", {
        accountId: ACCOUNT_ID,
        username: "celebrity",
        addedFrom: "manual",
      }),
    );
    const tools = buildActionTools(deps);

    const result = await toolByName(tools, "add_tracked_target").handler(
      { username: "@Celebrity" },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    const data = result.data as { created: boolean };
    expect(data.created).toBe(false);
  });

  test("requires a username", async () => {
    const deps = makeActionDeps();
    await seedAccount(deps);
    const tools = buildActionTools(deps);
    const result = await toolByName(tools, "add_tracked_target").handler({}, makeContext());
    expect(result.ok).toBe(false);
    expect(result.error).toContain("username");
  });

  test("refuses without an account context", async () => {
    const deps = makeActionDeps();
    const tools = buildActionTools(deps);
    const result = await toolByName(tools, "add_tracked_target").handler(
      { username: "celebrity" },
      makeContext(null),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("no account context");
  });

  test("is gated by action.scans", () => {
    const tools = buildActionTools(makeActionDeps());
    const tool = toolByName(tools, "add_tracked_target");
    expect(tool.scope).toBe("action.scans");
    expect(tool.tier).toBe("action");
  });
});

describe("local delete tools (action.local_deletes, exact id)", () => {
  test("delete_snapshot removes the snapshot by exact id", async () => {
    const deps = makeActionDeps();
    await seedAccount(deps);
    await seedSnapshot(deps, "snap-1", ["alice"], []);
    const tools = buildActionTools(deps);

    const result = await toolByName(tools, "delete_snapshot").handler(
      { snapshotId: "snap-1" },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    expect(await deps.snapshots.getById("snap-1")).toBeNull();
  });

  test("delete_snapshot refuses an unknown or foreign id", async () => {
    const deps = makeActionDeps();
    await seedAccount(deps);
    const tools = buildActionTools(deps);
    const result = await toolByName(tools, "delete_snapshot").handler(
      { snapshotId: "nope" },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("No snapshot");
  });

  test("delete_snapshot requires an exact id", async () => {
    const deps = makeActionDeps();
    await seedAccount(deps);
    const tools = buildActionTools(deps);
    const result = await toolByName(tools, "delete_snapshot").handler({}, makeContext());
    expect(result.ok).toBe(false);
    expect(result.error).toContain("snapshotId");
  });

  test("delete_account removes the account by exact id", async () => {
    const deps = makeActionDeps();
    await seedAccount(deps);
    const tools = buildActionTools(deps);

    const result = await toolByName(tools, "delete_account").handler(
      { accountId: ACCOUNT_ID },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    expect(await deps.accounts.getById(ACCOUNT_ID)).toBeNull();
  });

  test("delete_tracked_target removes the target by exact id", async () => {
    const deps = makeActionDeps();
    await seedAccount(deps);
    await deps.tracking.create(
      createTrackedTarget("t-1", {
        accountId: ACCOUNT_ID,
        username: "celebrity",
        addedFrom: "manual",
      }),
    );
    const tools = buildActionTools(deps);

    const result = await toolByName(tools, "delete_tracked_target").handler(
      { targetId: "t-1" },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    expect(await deps.tracking.getById("t-1")).toBeNull();
  });

  test("delete_conversation removes the conversation by exact id", async () => {
    const deps = makeActionDeps();
    await deps.chat.createConversation({
      id: "conv-1",
      providerId: null,
      accountId: null,
      title: "Test",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const tools = buildActionTools(deps);

    const result = await toolByName(tools, "delete_conversation").handler(
      { conversationId: "conv-1" },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    expect(await deps.chat.getConversation("conv-1")).toBeNull();
  });

  test("a delete without an exact identifier removes nothing", async () => {
    const deps = makeActionDeps();
    await seedAccount(deps);
    await seedSnapshot(deps, "snap-1", ["alice"], []);
    const tools = buildActionTools(deps);

    // No id provided → refused, snapshot survives.
    const result = await toolByName(tools, "delete_snapshot").handler({}, makeContext());
    expect(result.ok).toBe(false);
    expect(await deps.snapshots.getById("snap-1")).not.toBeNull();
  });
});

describe("propose_instagram_change (Tier C, action.instagram_changes)", () => {
  /** Seeds an account + a target profile in the following set of a snapshot. */
  async function seedUnfollowTarget(deps: ReturnType<typeof makeActionDeps>): Promise<void> {
    await seedAccount(deps);
    await deps.profiles.upsertMany([makeProfile("p-target", "target")]);
    const snapshot = createRelationshipSnapshot("snap-1", {
      accountId: ACCOUNT_ID,
      source: "browser",
      sourceLabel: "test",
      capturedAt: "2026-12-01T00:00:00.000Z",
      followerCount: 0,
      followingCount: 1,
    });
    await deps.snapshots.create(snapshot);
    await deps.snapshots.insertEntries("snap-1", [
      { snapshotId: "snap-1", profileId: "p-target", username: "target", kind: "following" },
    ]);
  }

  test("creates a draft operation in awaiting_confirmation with no direct execution", async () => {
    const deps = makeActionDeps();
    await seedUnfollowTarget(deps);
    const tools = buildActionTools(deps);

    const result = await toolByName(tools, "propose_instagram_change").handler(
      { type: "UNFOLLOW_ACCOUNT", profileIds: ["p-target"] },
      makeContext(),
    );
    expect(result.ok).toBe(true);
    const data = result.data as { operationId: string; status: string; message: string };
    expect(data.status).toBe("awaiting_confirmation");
    expect(data.message).toContain("confirm it in the dashboard");

    // The operation is durable and awaiting confirmation — NOT running/completed.
    const operation = await deps.operations.getById(data.operationId);
    expect(operation).not.toBeNull();
    expect(operation!.status).toBe("awaiting_confirmation");
    expect(operation!.type).toBe("UNFOLLOW_ACCOUNT");
    // The item is pending — nothing was executed against Instagram.
    const items = await deps.operations.getItems(data.operationId);
    expect(items).toHaveLength(1);
    expect(items[0]!.status).toBe("pending");
  });

  test("refuses an invalid operation type", async () => {
    const deps = makeActionDeps();
    await seedUnfollowTarget(deps);
    const tools = buildActionTools(deps);
    const result = await toolByName(tools, "propose_instagram_change").handler(
      { type: "DELETE_EVERYTHING" },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("valid operation type");
  });

  test("refuses when no target is selected", async () => {
    const deps = makeActionDeps();
    await seedUnfollowTarget(deps);
    const tools = buildActionTools(deps);
    const result = await toolByName(tools, "propose_instagram_change").handler(
      { type: "UNFOLLOW_ACCOUNT", profileIds: [] },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("No target accounts");
  });

  test("refuses a target outside the expected relationship set", async () => {
    const deps = makeActionDeps();
    await seedUnfollowTarget(deps);
    await deps.profiles.upsertMany([makeProfile("p-stranger", "stranger")]);
    const tools = buildActionTools(deps);
    const result = await toolByName(tools, "propose_instagram_change").handler(
      { type: "UNFOLLOW_ACCOUNT", profileIds: ["p-stranger"] },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("not in the expected relationship set");
  });
});

describe("action catalog shape", () => {
  test("every action tool declares the action tier and a scope", () => {
    const tools = buildActionTools(makeActionDeps());
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(tool.name).toBeTruthy();
      expect(tool.tier).toBe("action");
      expect(tool.scope).toBeTruthy();
      expect(tool.handler).toBeFunction();
    }
  });

  test("the Tier C tool is gated by action.instagram_changes", () => {
    const tools = buildActionTools(makeActionDeps());
    const propose = toolByName(tools, "propose_instagram_change");
    expect(propose.scope).toBe("action.instagram_changes");
  });
});