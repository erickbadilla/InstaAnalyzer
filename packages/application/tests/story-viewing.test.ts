import { describe, expect, test } from "bun:test";

import {
  STORY_VIEWING_CONSENT_MESSAGE,
  STORY_VIEWING_OPT_IN_KEY,
  StoryViewingUseCase,
  type BrowserActionStatus,
  type BrowserCollectResult,
  type BrowserCollectStatus,
  type BrowserScanResult,
  type BrowserScanStatus,
  type BrowserSessionPort,
  type BrowserSessionState,
  type DMInboxScanResult,
  type DMReadResult,
  type StoryTrayScanResult,
  type StoryViewOptions,
  type StoryViewRunResult,
} from "../src/index";
import {
  MemoryAccountRepository,
  MemorySettingsRepository,
  MemoryStoryMediaRepository,
  MemoryStoryTempStore,
} from "./fakes";
import { createAccount, createStoryMedia } from "@instaanalyzer/domain";
import { generateId } from "@instaanalyzer/shared";

/**
 * Story-viewing use-case tests (task 5.1; spec `story-viewing`). The gate,
 * the per-run consent, target selection, the orchestration (record the
 * downloaded items), and the challenge hard-stop are all verified here with
 * in-memory fakes — no browser, no filesystem.
 */

/** Scripted browser: returns one prepared result per target username. */
class ScriptedStoryBrowser implements BrowserSessionPort {
  /** username → the result viewStories should return for it. */
  private readonly script = new Map<string, StoryViewRunResult>();
  /** The usernames viewStories was actually called with, in order. */
  readonly calls: string[] = [];

  scriptFor(username: string, result: Partial<StoryViewRunResult> = {}): this {
    this.script.set(username, {
      username,
      opened: true,
      blockApplied: true,
      abortedCount: 1,
      restricted: false,
      items: [],
      message: null,
      ...result,
    });
    return this;
  }

  async viewStories(_accountId: string, options: StoryViewOptions): Promise<StoryViewRunResult> {
    this.calls.push(options.username);
    const scripted = this.script.get(options.username);
    if (scripted) return scripted;
    // Default: an empty, honest "nothing captured" result.
    return {
      username: options.username,
      opened: false,
      blockApplied: false,
      abortedCount: 0,
      restricted: false,
      items: [],
      message: "No story was available.",
    };
  }

  // The story-viewing use case only calls viewStories; the rest of the port
  // is unused here and fails loudly if it ever is.
  async scanStoryTray(): Promise<StoryTrayScanResult> {
    throw new Error("not used");
  }
  async scanDMInbox(): Promise<DMInboxScanResult> {
    throw new Error("not used");
  }
  async readDMs(): Promise<DMReadResult> {
    throw new Error("not used");
  }
  async launch(): Promise<BrowserSessionState> {
    throw new Error("not used");
  }
  async close(): Promise<BrowserSessionState> {
    throw new Error("not used");
  }
  async inspect(): Promise<BrowserSessionState> {
    throw new Error("not used");
  }
  async collectRelationships(): Promise<BrowserCollectStatus> {
    throw new Error("not used");
  }
  async collectStatus(): Promise<BrowserCollectStatus> {
    throw new Error("not used");
  }
  async collectResult(): Promise<BrowserCollectResult | null> {
    throw new Error("not used");
  }
  async scanProfile(): Promise<BrowserScanStatus> {
    throw new Error("not used");
  }
  async scanProfileStatus(): Promise<BrowserScanStatus> {
    throw new Error("not used");
  }
  async scanProfileResult(): Promise<BrowserScanResult | null> {
    throw new Error("not used");
  }
  async startActionRun(): Promise<BrowserActionStatus> {
    throw new Error("not used");
  }
  async actionStatus(): Promise<BrowserActionStatus> {
    throw new Error("not used");
  }
  async cancelActionRun(): Promise<BrowserActionStatus> {
    throw new Error("not used");
  }
  async dispose(): Promise<void> {}
}

function makeAccount(username = "acct_user") {
  return createAccount(generateId(), { displayName: "Test", instagramUsername: username });
}

function makeUseCase() {
  const accounts = new MemoryAccountRepository();
  const settings = new MemorySettingsRepository();
  const storyMedia = new MemoryStoryMediaRepository();
  const tempStore = new MemoryStoryTempStore();
  const browser = new ScriptedStoryBrowser();
  const useCase = new StoryViewingUseCase(accounts, settings, storyMedia, tempStore, browser);
  return { accounts, settings, storyMedia, tempStore, browser, useCase };
}

async function seedAccount(
  accounts: MemoryAccountRepository,
  username = "acct_user",
): Promise<ReturnType<typeof makeAccount>> {
  const account = makeAccount(username);
  await accounts.create(account);
  return account;
}

describe("StoryViewingUseCase — opt-in gate (design D7)", () => {
  test("off by default: prepare and execute are refused", async () => {
    const { accounts, useCase } = makeUseCase();
    const account = await seedAccount(accounts);

    await expect(useCase.prepare({ accountId: account.id, usernames: ["a"] })).rejects.toMatchObject({
      code: "STORY_VIEWING_NOT_ENABLED",
    });
    await expect(
      useCase.execute({ accountId: account.id, usernames: ["a"], consent: true }),
    ).rejects.toMatchObject({ code: "STORY_VIEWING_NOT_ENABLED" });
  });

  test("isOptedIn is false until the setting is explicitly enabled", async () => {
    const { useCase, settings } = makeUseCase();
    expect(await useCase.isOptedIn()).toBe(false);
    await useCase.setOptIn(true);
    expect(await useCase.isOptedIn()).toBe(true);
    expect(await settings.get(STORY_VIEWING_OPT_IN_KEY)).toBe("true");
    await useCase.setOptIn(false);
    expect(await useCase.isOptedIn()).toBe(false);
  });

  test("opt-in enables preparation (still needs consent to execute)", async () => {
    const { accounts, useCase } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);

    const prepared = await useCase.prepare({ accountId: account.id, usernames: ["alice"] });
    expect(prepared.targets).toEqual(["alice"]);
    expect(prepared.consentMessage).toBe(STORY_VIEWING_CONSENT_MESSAGE);

    // Preparation alone does not execute; consent is still required.
    await expect(
      useCase.execute({ accountId: account.id, usernames: ["alice"], consent: false }),
    ).rejects.toMatchObject({ code: "STORY_VIEWING_CONSENT_REQUIRED" });
  });
});

describe("StoryViewingUseCase — per-run consent (spec story-viewing)", () => {
  test("execute without consent is refused", async () => {
    const { accounts, useCase } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);

    await expect(
      useCase.execute({ accountId: account.id, usernames: ["alice"], consent: false }),
    ).rejects.toMatchObject({ code: "STORY_VIEWING_CONSENT_REQUIRED" });
  });

  test("the consent message restates experimental nature + account risk", () => {
    // ADR 0013 disclosure style: experimental, at the user's own risk, the
    // block is best-effort, the account may be restricted/suspended.
    expect(STORY_VIEWING_CONSENT_MESSAGE).toMatch(/experimental/i);
    expect(STORY_VIEWING_CONSENT_MESSAGE).toMatch(/own risk/i);
    expect(STORY_VIEWING_CONSENT_MESSAGE).toMatch(/best effort/i);
    expect(STORY_VIEWING_CONSENT_MESSAGE).toMatch(/restrict or suspend/i);
  });
});

describe("StoryViewingUseCase — target selection (spec story-viewing)", () => {
  test("free-text public usernames are accepted (no snapshot required)", async () => {
    const { accounts, useCase } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);

    const prepared = await useCase.prepare({
      accountId: account.id,
      usernames: ["someone.i.do.not.follow"],
    });
    expect(prepared.targets).toEqual(["someone.i.do.not.follow"]);
  });

  test("usernames are normalized and de-duplicated case-insensitively", async () => {
    const { accounts, useCase } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);

    const prepared = await useCase.prepare({
      accountId: account.id,
      usernames: ["@Alice", "alice", "BOB", "bob_"],
    });
    expect(prepared.targets).toEqual(["alice", "bob", "bob_"]);
  });

  test("an invalid username is rejected", async () => {
    const { accounts, useCase } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);

    await expect(
      useCase.prepare({ accountId: account.id, usernames: ["not a valid username!"] }),
    ).rejects.toMatchObject({ code: "INVALID_USERNAME" });
  });

  test("no targets is refused", async () => {
    const { accounts, useCase } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);

    await expect(
      useCase.prepare({ accountId: account.id, usernames: [] }),
    ).rejects.toMatchObject({ code: "PRIVACY_SELECTION_INCOMPLETE" });
  });

  test("an unknown account is refused", async () => {
    const { useCase } = makeUseCase();
    await useCase.setOptIn(true);
    await expect(
      useCase.prepare({ accountId: "missing", usernames: ["alice"] }),
    ).rejects.toMatchObject({ code: "ACCOUNT_NOT_FOUND" });
  });
});

describe("StoryViewingUseCase — orchestration (spec story-viewing)", () => {
  test("records each downloaded item as a story_media row", async () => {
    const { accounts, useCase, storyMedia, browser } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);
    browser.scriptFor("alice", {
      opened: true,
      blockApplied: true,
      abortedCount: 1,
      items: [
        {
          pk: "111",
          author: "alice",
          mediaType: "image",
          takenAt: 1797347823,
          ok: true,
          tempPath: "/story-temp/run/alice-image-111.jpg",
        },
        {
          pk: "222",
          author: null, // bucket carried no author → the target username is the fallback
          mediaType: "video",
          takenAt: null,
          ok: true,
          tempPath: "/story-temp/run/alice-video-222.mp4",
        },
        {
          pk: "333",
          author: "alice",
          mediaType: "image",
          takenAt: null,
          ok: false, // a failed download is NOT recorded
          error: "download failed",
        },
      ],
    });

    const result = await useCase.execute({
      accountId: account.id,
      usernames: ["alice"],
      consent: true,
    });

    expect(result.results).toHaveLength(1);
    const target = result.results[0]!;
    expect(target.opened).toBe(true);
    expect(target.blockApplied).toBe(true);
    expect(target.items).toHaveLength(2); // the failed item is not recorded

    const [image, video] = target.items;
    expect(image!.itemId).toBe("111");
    expect(image!.mediaType).toBe("image");
    expect(image!.takenAt).toBe(1797347823);
    expect(image!.author).toBe("alice");
    expect(image!.accountId).toBe(account.id);
    expect(image!.savedPath).toBeNull();
    // The row is persisted in the repository.
    expect(await storyMedia.getById(image!.id)).toEqual(image!);

    expect(video!.itemId).toBe("222");
    expect(video!.author).toBe("alice"); // fallback to the target username
    expect(video!.takenAt).toBeNull();
  });

  test("the aggregate message is honest: blocked by the agent, NOT externally verified", async () => {
    const { accounts, useCase, browser } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);
    browser.scriptFor("alice", { blockApplied: true, abortedCount: 1 });

    const result = await useCase.execute({
      accountId: account.id,
      usernames: ["alice"],
      consent: true,
    });

    expect(result.message).toMatch(/blocked by the agent/i);
    expect(result.message).toMatch(/NOT externally verified/i);
    expect(result.message).not.toMatch(/Instagram confirmed/i);
  });

  test("a challenge hard-stops the run: later targets never run", async () => {
    const { accounts, useCase, browser } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);
    browser
      .scriptFor("alice", { opened: true, blockApplied: true })
      .scriptFor("bob", { restricted: true, opened: false, message: "challenge" })
      .scriptFor("carol", { opened: true });

    const result = await useCase.execute({
      accountId: account.id,
      usernames: ["alice", "bob", "carol"],
      consent: true,
    });

    // Only alice and bob ran; carol was never attempted.
    expect(browser.calls).toEqual(["alice", "bob"]);
    expect(result.stoppedEarly).toBe(true);
    expect(result.results).toHaveLength(2);
    expect(result.results[1]!.restricted).toBe(true);
    expect(result.message).toMatch(/stopped at a challenge/i);
  });

  test("reuses a prepared run's id and creates its temp dir", async () => {
    const { accounts, useCase, tempStore } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);

    const prepared = await useCase.prepare({ accountId: account.id, usernames: ["alice"] });
    const result = await useCase.execute({
      accountId: account.id,
      usernames: ["alice"],
      consent: true,
      runId: prepared.runId,
    });

    expect(result.runId).toBe(prepared.runId);
    expect(tempStore.ensured).toContain(prepared.runId);
  });

  test("an invalid run id is refused", async () => {
    const { accounts, useCase } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);

    await expect(
      useCase.execute({
        accountId: account.id,
        usernames: ["alice"],
        consent: true,
        runId: "../../etc/passwd",
      }),
    ).rejects.toThrow();
  });
});

/** Seeds `count` story_media rows for one author (image items). */
async function seedStoryMedia(
  storyMedia: MemoryStoryMediaRepository,
  accountId: string,
  author: string | null,
  count: number,
  runId = "run-1",
): Promise<void> {
  for (let i = 0; i < count; i++) {
    const itemId = `${author ?? "unknown"}-${i}`;
    await storyMedia.create(
      createStoryMedia(generateId(), {
        accountId,
        runId,
        itemId,
        author,
        mediaType: "image",
        tempPath: `/data/story-temp/${runId}/${itemId}.jpg`,
      }),
    );
  }
}

describe("StoryViewingUseCase — delete captured stories (spec story-viewing)", () => {
  test("deleteCaptured removes ALL of an account's stories and their temp files", async () => {
    const { accounts, storyMedia, tempStore, useCase } = makeUseCase();
    const account = await seedAccount(accounts);
    await seedStoryMedia(storyMedia, account.id, "alice", 2);
    await seedStoryMedia(storyMedia, account.id, "bob", 3, "run-2");

    const deleted = await useCase.deleteCaptured(account.id);
    expect(deleted).toBe(5);
    expect(await storyMedia.listByAccount(account.id)).toHaveLength(0);
    // Every deleted row's temp path was handed to the store for cleanup.
    expect(tempStore.deletedFiles.flat()).toHaveLength(5);
  });

  test("deleteCaptured with an author removes only that author's stories", async () => {
    const { accounts, storyMedia, useCase } = makeUseCase();
    const account = await seedAccount(accounts);
    await seedStoryMedia(storyMedia, account.id, "alice", 2);
    await seedStoryMedia(storyMedia, account.id, "bob", 3, "run-2");

    const deleted = await useCase.deleteCaptured(account.id, "bob");
    expect(deleted).toBe(3);
    const remaining = await storyMedia.listByAccount(account.id);
    expect(remaining).toHaveLength(2);
    expect(remaining.every((m) => m.author === "alice")).toBe(true);
  });

  test("deleteCaptured does NOT require the viewing opt-in (local-data management)", async () => {
    const { accounts, storyMedia, useCase } = makeUseCase();
    const account = await seedAccount(accounts);
    await seedStoryMedia(storyMedia, account.id, "alice", 1);

    // Opt-in is OFF — deletion still works (it never opens the browser).
    expect(await useCase.isOptedIn()).toBe(false);
    expect(await useCase.deleteCaptured(account.id)).toBe(1);
  });

  test("deleteCaptured for an unknown account is refused", async () => {
    const { useCase } = makeUseCase();
    await expect(useCase.deleteCaptured("missing")).rejects.toMatchObject({
      code: "ACCOUNT_NOT_FOUND",
    });
  });

  test("deleteCaptured with no rows is a no-op (0 deleted, no temp cleanup)", async () => {
    const { accounts, tempStore, useCase } = makeUseCase();
    const account = await seedAccount(accounts);
    expect(await useCase.deleteCaptured(account.id)).toBe(0);
    expect(tempStore.deletedFiles).toHaveLength(0);
  });
});
