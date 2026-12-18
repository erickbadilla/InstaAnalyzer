import { describe, expect, test } from "bun:test";

import {
  ApplicationError,
  StoryTrayScanUseCase,
  type StoryTrayScanResult,
} from "../src/index";
import {
  FakeStoryTrayBrowser,
  MemoryAccountRepository,
  MemorySnapshotRepository,
} from "./fakes";
import {
  createAccount,
  createRelationshipSnapshot,
  isUnseenStory,
  type StoryTrayHit,
} from "@instaanalyzer/domain";
import { generateId } from "@instaanalyzer/shared";

/**
 * Story-tray-scan use-case tests (task 2.3; spec `story-tray-scan`). The
 * following cross-reference (following hit, non-following hit, no-snapshot
 * prompt), the ephemeral snapshot shape, the re-scan refresh, and the
 * challenge hard-stop are verified with in-memory fakes — no browser, no
 * database.
 */

function makeAccount(username = "acct_user") {
  return createAccount(generateId(), { displayName: "Test", instagramUsername: username });
}

function hit(username: string, overrides: Partial<StoryTrayHit> = {}): StoryTrayHit {
  return {
    username,
    userId: `pk-${username}`,
    seen: 0,
    latestReelMedia: 1000,
    profilePicUrl: null,
    rankedPosition: null,
    ...overrides,
  };
}

function tray(hits: readonly StoryTrayHit[], source: StoryTrayScanResult["source"] = "ssr"): StoryTrayScanResult {
  return { hits, source, restricted: false, message: null };
}

/** Seeds an account + a browser snapshot whose following list is `following`. */
async function seed(
  accounts: MemoryAccountRepository,
  following: readonly { username: string; profileId?: string }[],
) {
  const account = makeAccount();
  await accounts.create(account);
  const snapshots = new MemorySnapshotRepository();
  const snapshot = createRelationshipSnapshot(generateId(), {
    accountId: account.id,
    source: "browser",
    sourceLabel: "test collect",
    followerCount: 0,
    followingCount: following.length,
  });
  await snapshots.create(snapshot);
  await snapshots.insertEntries(
    snapshot.id,
    following.map((person) => ({
      snapshotId: snapshot.id,
      profileId: person.profileId ?? `un:${person.username}`,
      username: person.username,
      kind: "following" as const,
    })),
  );
  return { account, snapshots };
}

function makeUseCase(
  accounts: MemoryAccountRepository,
  snapshots: MemorySnapshotRepository,
  browser = new FakeStoryTrayBrowser(),
) {
  return new StoryTrayScanUseCase(accounts, snapshots, browser);
}

describe("StoryTrayScanUseCase", () => {
  test("keeps following hits and excludes non-following hits", async () => {
    const accounts = new MemoryAccountRepository();
    const { account, snapshots } = await seed(accounts, [
      { username: "alice" },
      { username: "carla" },
    ]);
    const browser = new FakeStoryTrayBrowser().scriptTray(
      tray([hit("alice"), hit("bob"), hit("dave")]),
    );
    const useCase = makeUseCase(accounts, snapshots, browser);

    const outcome = await useCase.scan(account.id);

    expect(outcome.restricted).toBe(false);
    expect(outcome.snapshot?.hits.map((h) => h.username)).toEqual(["alice"]);
    expect(outcome.snapshot?.totalTrayHits).toBe(3);
    expect(outcome.snapshot?.source).toBe("ssr");
    expect(browser.scanCalls).toEqual([account.id]);
  });

  test("matches by stable platform id (export snapshots, renames)", async () => {
    const accounts = new MemoryAccountRepository();
    const { account, snapshots } = await seed(accounts, [
      // The snapshot knows the person by their stable pk under an old
      // username; the tray carries the current username under the same pk.
      { username: "oldname", profileId: "ig:42" },
    ]);
    const browser = new FakeStoryTrayBrowser().scriptTray(
      tray([hit("newname", { userId: "42" }), hit("stranger", { userId: "99" })]),
    );
    const useCase = makeUseCase(accounts, snapshots, browser);

    const outcome = await useCase.scan(account.id);

    expect(outcome.snapshot?.hits.map((h) => h.username)).toEqual(["newname"]);
  });

  test("username matching is case-insensitive", async () => {
    const accounts = new MemoryAccountRepository();
    const { account, snapshots } = await seed(accounts, [{ username: "alice" }]);
    const browser = new FakeStoryTrayBrowser().scriptTray(tray([hit("Alice")]));
    const useCase = makeUseCase(accounts, snapshots, browser);

    const outcome = await useCase.scan(account.id);

    expect(outcome.snapshot?.hits.map((h) => h.username)).toEqual(["Alice"]);
  });

  test("prompts to collect followings when there is no snapshot", async () => {
    const accounts = new MemoryAccountRepository();
    const account = makeAccount();
    await accounts.create(account);
    const browser = new FakeStoryTrayBrowser();
    const useCase = makeUseCase(accounts, new MemorySnapshotRepository(), browser);

    const error = await useCase.scan(account.id).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApplicationError);
    expect((error as ApplicationError).code).toBe("STORY_TRAY_NO_FOLLOWINGS_SNAPSHOT");
    // The browser is never opened — there is nothing to filter without it.
    expect(browser.scanCalls).toEqual([]);
  });

  test("snapshot shape: scan time, source, message, followings-only hits", async () => {
    const accounts = new MemoryAccountRepository();
    const { account, snapshots } = await seed(accounts, [{ username: "alice" }]);
    const browser = new FakeStoryTrayBrowser().scriptTray({
      hits: [hit("alice", { seen: 5, latestReelMedia: 10 }), hit("bob")],
      source: "dom",
      restricted: false,
      message: "tray read from the DOM mirror",
    });
    const useCase = makeUseCase(accounts, snapshots, browser);

    const outcome = await useCase.scan(account.id);
    const snapshot = outcome.snapshot;

    expect(snapshot).not.toBeNull();
    expect(snapshot?.accountId).toBe(account.id);
    expect(Number.isNaN(Date.parse(snapshot?.scannedAt ?? ""))).toBe(false);
    expect(snapshot?.source).toBe("dom");
    expect(snapshot?.message).toBe("tray read from the DOM mirror");
    expect(snapshot?.hits).toHaveLength(1);
    expect(snapshot?.hits[0]?.username).toBe("alice");
    expect(outcome.message).toContain("2 tray users");
    expect(outcome.message).toContain("1 kept");
  });

  test("re-scan replaces the snapshot with the fresh result", async () => {
    const accounts = new MemoryAccountRepository();
    const { account, snapshots } = await seed(accounts, [{ username: "alice" }]);
    const browser = new FakeStoryTrayBrowser();
    const useCase = makeUseCase(accounts, snapshots, browser);

    browser.scriptTray(tray([hit("alice")]));
    await useCase.scan(account.id);
    expect((await useCase.current(account.id))?.hits.map((h) => h.username)).toEqual(["alice"]);

    browser.scriptTray(tray([hit("alice", { seen: 99 })]));
    await useCase.scan(account.id);
    const current = await useCase.current(account.id);
    expect(current?.hits[0]?.seen).toBe(99);
  });

  test("restricted hard-stops the scan and keeps the previous snapshot", async () => {
    const accounts = new MemoryAccountRepository();
    const { account, snapshots } = await seed(accounts, [{ username: "alice" }]);
    const browser = new FakeStoryTrayBrowser();
    const useCase = makeUseCase(accounts, snapshots, browser);

    browser.scriptTray(tray([hit("alice")]));
    await useCase.scan(account.id);

    browser.scriptTray({
      hits: [],
      source: "none",
      restricted: true,
      message: "challenge detected",
    });
    const outcome = await useCase.scan(account.id);

    expect(outcome.restricted).toBe(true);
    expect(outcome.snapshot).toBeNull();
    expect(outcome.message).toContain("challenge");
    // The held snapshot is untouched until a clean scan replaces it.
    expect((await useCase.current(account.id))?.hits.map((h) => h.username)).toEqual(["alice"]);
  });

  test("current() is null before any scan", async () => {
    const accounts = new MemoryAccountRepository();
    const { account, snapshots } = await seed(accounts, []);
    const useCase = makeUseCase(accounts, snapshots);

    expect(await useCase.current(account.id)).toBeNull();
  });

  test("account not found throws", async () => {
    const useCase = makeUseCase(
      new MemoryAccountRepository(),
      new MemorySnapshotRepository(),
    );

    const error = await useCase.scan(generateId()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApplicationError);
    expect((error as ApplicationError).code).toBe("ACCOUNT_NOT_FOUND");
  });

  test("no tray found is held honestly (empty hits, source none)", async () => {
    const accounts = new MemoryAccountRepository();
    const { account, snapshots } = await seed(accounts, [{ username: "alice" }]);
    const useCase = makeUseCase(accounts, snapshots); // unscripted fake: honest empty

    const outcome = await useCase.scan(account.id);

    expect(outcome.snapshot?.source).toBe("none");
    expect(outcome.snapshot?.hits).toEqual([]);
    expect(outcome.snapshot?.totalTrayHits).toBe(0);
    expect(outcome.message).toContain("No tray found");
  });
});

describe("isUnseenStory (census 2026-12-17 seen-state semantics)", () => {
  test("seen=0 is unseen", () => {
    expect(isUnseenStory(hit("a", { seen: 0, latestReelMedia: 100 }))).toBe(true);
  });
  test("seen older than the latest media is unseen (the current story is new)", () => {
    expect(isUnseenStory(hit("a", { seen: 100, latestReelMedia: 200 }))).toBe(true);
  });
  test("seen at or after the latest media is seen", () => {
    expect(isUnseenStory(hit("a", { seen: 200, latestReelMedia: 200 }))).toBe(false);
    expect(isUnseenStory(hit("a", { seen: 300, latestReelMedia: 200 }))).toBe(false);
  });
  test("no latest media falls back to the seen-state alone", () => {
    expect(isUnseenStory(hit("a", { seen: 0, latestReelMedia: null }))).toBe(true);
    expect(isUnseenStory(hit("a", { seen: 100, latestReelMedia: null }))).toBe(false);
  });
});