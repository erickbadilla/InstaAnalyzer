import { describe, expect, test } from "bun:test";

import {
  DM_READING_CONSENT_MESSAGE,
  DM_READING_OPT_IN_KEY,
  DmReadingUseCase,
  type BrowserActionStatus,
  type BrowserCollectResult,
  type BrowserCollectStatus,
  type BrowserScanResult,
  type BrowserScanStatus,
  type BrowserSessionPort,
  type BrowserSessionState,
  type DMInboxScanOptions,
  type DMInboxScanResult,
  type DMReadOptions,
  type DMReadResult,
  type StoryTrayScanResult,
  type StoryViewRunResult,
} from "../src/index";
import {
  MemoryAccountRepository,
  MemoryDmMessageRepository,
  MemorySettingsRepository,
  MemoryStoryTempStore,
} from "./fakes";
import { createAccount, createDmMessage } from "@instaanalyzer/domain";
import { generateId } from "@instaanalyzer/shared";

/**
 * DM-reading use-case tests (task 5.1; spec `dm-reading`). The gate, the
 * per-run consent, thread selection, the orchestration (record the captured
 * messages), the challenge hard-stop, and the delete controls are all
 * verified here with in-memory fakes — no browser, no filesystem.
 */

/** Scripted browser: returns one prepared result per thread id. */
class ScriptedDmBrowser implements BrowserSessionPort {
  /** threadId → the result readDMs should return for it. */
  private readonly script = new Map<string, DMReadResult>();
  /** The thread ids readDMs was actually called with, in order. */
  readonly calls: string[] = [];
  /** The inbox scan result scanDMInbox returns (default: empty). */
  inboxResult: DMInboxScanResult = {
    threads: [],
    source: "none",
    restricted: false,
    message: "No threads found.",
  };
  /** The options the last scanDMInbox call received (null before any call). */
  lastScanOptions: DMInboxScanOptions | null = null;

  scriptFor(threadId: string, result: Partial<DMReadResult> = {}): this {
    this.script.set(threadId, {
      threadId,
      opened: true,
      blockApplied: true,
      abortedCount: 1,
      restricted: false,
      messages: [],
      message: null,
      ...result,
    });
    return this;
  }

  async readDMs(_accountId: string, options: DMReadOptions): Promise<DMReadResult> {
    this.calls.push(options.threadId);
    const scripted = this.script.get(options.threadId);
    if (scripted) return scripted;
    // Default: an empty, honest "nothing captured" result.
    return {
      threadId: options.threadId,
      opened: false,
      blockApplied: false,
      abortedCount: 0,
      restricted: false,
      messages: [],
      message: "No messages were available.",
    };
  }

  async scanDMInbox(
    _accountId: string,
    options?: DMInboxScanOptions,
  ): Promise<DMInboxScanResult> {
    this.lastScanOptions = options ?? null;
    return this.inboxResult;
  }

  // The dm-reading use case only calls readDMs + scanDMInbox; the rest of the
  // port is unused here and fails loudly if it ever is.
  async viewStories(): Promise<StoryViewRunResult> {
    throw new Error("not used");
  }
  async scanStoryTray(): Promise<StoryTrayScanResult> {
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
  const dmMessages = new MemoryDmMessageRepository();
  const tempStore = new MemoryStoryTempStore();
  const browser = new ScriptedDmBrowser();
  const useCase = new DmReadingUseCase(accounts, settings, dmMessages, tempStore, browser);
  return { accounts, settings, dmMessages, tempStore, browser, useCase };
}

async function seedAccount(
  accounts: MemoryAccountRepository,
  username = "acct_user",
): Promise<ReturnType<typeof makeAccount>> {
  const account = makeAccount(username);
  await accounts.create(account);
  return account;
}

describe("DmReadingUseCase — opt-in gate (design D7)", () => {
  test("off by default: scan, prepare and execute are refused", async () => {
    const { accounts, useCase } = makeUseCase();
    const account = await seedAccount(accounts);

    await expect(useCase.scanInbox(account.id)).rejects.toMatchObject({
      code: "DM_READING_NOT_ENABLED",
    });
    await expect(
      useCase.prepare({ accountId: account.id, threadIds: ["t1"] }),
    ).rejects.toMatchObject({ code: "DM_READING_NOT_ENABLED" });
    await expect(
      useCase.execute({ accountId: account.id, threadIds: ["t1"], consent: true }),
    ).rejects.toMatchObject({ code: "DM_READING_NOT_ENABLED" });
  });

  test("isOptedIn is false until the setting is explicitly enabled", async () => {
    const { useCase, settings } = makeUseCase();
    expect(await useCase.isOptedIn()).toBe(false);
    await useCase.setOptIn(true);
    expect(await useCase.isOptedIn()).toBe(true);
    expect(await settings.get(DM_READING_OPT_IN_KEY)).toBe("true");
    await useCase.setOptIn(false);
    expect(await useCase.isOptedIn()).toBe(false);
  });

  test("opt-in enables preparation (still needs consent to execute)", async () => {
    const { accounts, useCase } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);

    const prepared = await useCase.prepare({ accountId: account.id, threadIds: ["t1"] });
    expect(prepared.threadIds).toEqual(["t1"]);
    expect(prepared.consentMessage).toBe(DM_READING_CONSENT_MESSAGE);

    // Preparation alone does not execute; consent is still required.
    await expect(
      useCase.execute({ accountId: account.id, threadIds: ["t1"], consent: false }),
    ).rejects.toMatchObject({ code: "DM_READING_CONSENT_REQUIRED" });
  });
});

describe("DmReadingUseCase — per-run consent (spec dm-reading)", () => {
  test("execute without consent is refused", async () => {
    const { accounts, useCase } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);

    await expect(
      useCase.execute({ accountId: account.id, threadIds: ["t1"], consent: false }),
    ).rejects.toMatchObject({ code: "DM_READING_CONSENT_REQUIRED" });
  });

  test("the consent message restates experimental nature + account risk", () => {
    // ADR 0013 disclosure style: experimental, at the user's own risk, the
    // block is best-effort, the account may be restricted/suspended.
    expect(DM_READING_CONSENT_MESSAGE).toMatch(/experimental/i);
    expect(DM_READING_CONSENT_MESSAGE).toMatch(/own risk/i);
    expect(DM_READING_CONSENT_MESSAGE).toMatch(/best effort/i);
    expect(DM_READING_CONSENT_MESSAGE).toMatch(/restrict or suspend/i);
  });
});

describe("DmReadingUseCase — thread selection (spec dm-reading)", () => {
  test("thread ids are trimmed and de-duplicated (order preserved)", async () => {
    const { accounts, useCase } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);

    const prepared = await useCase.prepare({
      accountId: account.id,
      threadIds: [" t1 ", "t2", "t1", "", "  "],
    });
    expect(prepared.threadIds).toEqual(["t1", "t2"]);
  });

  test("no threads selected is refused", async () => {
    const { accounts, useCase } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);

    await expect(
      useCase.prepare({ accountId: account.id, threadIds: [] }),
    ).rejects.toMatchObject({ code: "PRIVACY_SELECTION_INCOMPLETE" });
  });

  test("an unknown account is refused", async () => {
    const { useCase } = makeUseCase();
    await useCase.setOptIn(true);
    await expect(
      useCase.prepare({ accountId: "missing", threadIds: ["t1"] }),
    ).rejects.toMatchObject({ code: "ACCOUNT_NOT_FOUND" });
  });
});

describe("DmReadingUseCase — inbox discovery (spec dm-reading)", () => {
  test("scanInbox returns the agent's thread list (read-only)", async () => {
    const { accounts, useCase, browser } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);
    browser.inboxResult = {
      threads: [
        {
          threadId: "t1",
          participants: ["alice"],
          unread: true,
          preview: "hey",
          lastActivityMs: 1797620000000,
          isGroup: false,
          title: null,
        },
      ],
      source: "graphql-response",
      restricted: false,
      message: null,
    };

    const result = await useCase.scanInbox(account.id);
    expect(result.threads).toHaveLength(1);
    expect(result.threads[0]!.threadId).toBe("t1");
    expect(result.source).toBe("graphql-response");
  });

  test("scanInbox is gated by the opt-in", async () => {
    const { accounts, useCase } = makeUseCase();
    const account = await seedAccount(accounts);
    await expect(useCase.scanInbox(account.id)).rejects.toMatchObject({
      code: "DM_READING_NOT_ENABLED",
    });
  });

  test("scanInbox passes the account's username so the preview excludes the user's own messages", async () => {
    const { accounts, useCase, browser } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts, "acct_user");

    await useCase.scanInbox(account.id);

    // The agent matches the username against each thread's participants to
    // identify the logged-in user's own participant id — the inbox preview is
    // then the OTHER participant's last message (spec dm-reading).
    expect(browser.lastScanOptions?.username).toBe("acct_user");
  });
});

describe("DmReadingUseCase — orchestration (spec dm-reading)", () => {
  test("records each captured message as a dm_messages row", async () => {
    const { accounts, useCase, dmMessages, browser } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);
    browser.scriptFor("t1", {
      opened: true,
      blockApplied: true,
      abortedCount: 1,
      messages: [
        {
          threadId: "t1",
          messageId: "m1",
          sender: "alice",
          text: "hello there",
          timestampMs: 1797620000000,
        },
        {
          threadId: "t1",
          messageId: "m2",
          sender: "me",
          text: "hi yourself",
          timestampMs: null, // the response carried no timestamp
        },
      ],
    });

    const result = await useCase.execute({
      accountId: account.id,
      threadIds: ["t1"],
      consent: true,
    });

    expect(result.results).toHaveLength(1);
    const thread = result.results[0]!;
    expect(thread.threadId).toBe("t1");
    expect(thread.opened).toBe(true);
    expect(thread.blockApplied).toBe(true);
    expect(thread.messages).toHaveLength(2);

    const [first, second] = thread.messages;
    expect(first!.messageId).toBe("m1");
    expect(first!.sender).toBe("alice");
    expect(first!.text).toBe("hello there");
    expect(first!.timestampMs).toBe(1797620000000);
    expect(first!.accountId).toBe(account.id);
    expect(first!.threadId).toBe("t1");
    // The row is persisted in the repository.
    expect(await dmMessages.listByThread(account.id, "t1")).toHaveLength(2);

    expect(second!.messageId).toBe("m2");
    expect(second!.timestampMs).toBeNull();
  });

  test("re-reading a thread updates the existing rows instead of duplicating (design D8, amended 2026-12-19)", async () => {
    const { accounts, useCase, dmMessages, browser } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);
    browser.scriptFor("t1", {
      opened: true,
      blockApplied: true,
      abortedCount: 1,
      messages: [
        {
          threadId: "t1",
          messageId: "m1",
          sender: "alice",
          text: "hello there",
          timestampMs: 1797620000000,
        },
      ],
    });

    await useCase.execute({ accountId: account.id, threadIds: ["t1"], consent: true });
    // Re-read the same thread within the SAME session: the same message id
    // updates the existing row (upsert) — no duplicate.
    await useCase.execute({ accountId: account.id, threadIds: ["t1"], consent: true });

    const rows = await dmMessages.listByThread(account.id, "t1");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.messageId).toBe("m1");
    expect(rows[0]!.text).toBe("hello there");
  });

  test("emoji reactions pass through the agent boundary and persist with the row", async () => {
    const { accounts, useCase, dmMessages, browser } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);
    browser.scriptFor("t1", {
      opened: true,
      blockApplied: true,
      abortedCount: 0,
      messages: [
        {
          threadId: "t1",
          messageId: "m1",
          sender: "alice",
          text: "love this",
          timestampMs: 1797620000000,
          reactions: [
            { emoji: "❤️", senderFbid: "11111" },
            { emoji: "👍", senderFbid: "22222" },
          ],
        },
        {
          // No reactions field (the port makes it optional) → normalized to [].
          threadId: "t1",
          messageId: "m2",
          sender: "me",
          text: "thanks",
          timestampMs: null,
        },
      ],
    });

    const result = await useCase.execute({
      accountId: account.id,
      threadIds: ["t1"],
      consent: true,
    });

    const rows = await dmMessages.listByThread(account.id, "t1");
    const m1 = rows.find((m) => m.messageId === "m1");
    const m2 = rows.find((m) => m.messageId === "m2");
    expect(m1!.reactions).toEqual([
      { emoji: "❤️", senderFbid: "11111" },
      { emoji: "👍", senderFbid: "22222" },
    ]);
    expect(m2!.reactions).toEqual([]);
    expect(result.results[0]!.messages[0]!.reactions).toHaveLength(2);
  });

  test("voice audio metadata crosses the agent boundary and persists with the row", async () => {
    const { accounts, useCase, dmMessages, browser } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);
    browser.scriptFor("t1", {
      opened: true,
      blockApplied: true,
      abortedCount: 0,
      messages: [
        {
          threadId: "t1",
          messageId: "m1",
          sender: "alice",
          text: "",
          timestampMs: 1797620000000,
          // The agent's voice-message shape: mediaType "audio" + the waveform
          // + duration metadata (the signed URL never crosses — only the local
          // temp path does).
          mediaType: "audio",
          mediaTempPath: "/tmp/igpm/story-temp/run-1/m1.m4a",
          audioWaveform: [10, 40, 80, 40, 10],
          audioDurationMs: 7400,
        },
        {
          // No audio fields (the port makes them optional) → normalized to null.
          threadId: "t1",
          messageId: "m2",
          sender: "me",
          text: "plain text",
          timestampMs: null,
        },
      ],
    });

    const result = await useCase.execute({
      accountId: account.id,
      threadIds: ["t1"],
      consent: true,
    });

    const rows = await dmMessages.listByThread(account.id, "t1");
    const m1 = rows.find((m) => m.messageId === "m1");
    const m2 = rows.find((m) => m.messageId === "m2");
    // The recorded row carries the waveform + duration + mediaType "audio".
    expect(m1!.mediaType).toBe("audio");
    expect(m1!.audioWaveform).toEqual([10, 40, 80, 40, 10]);
    expect(m1!.audioDurationMs).toBe(7400);
    expect(m1!.mediaTempPath).toBe("/tmp/igpm/story-temp/run-1/m1.m4a");
    // A text-only message normalizes the optional audio fields to null.
    expect(m2!.audioWaveform).toBeNull();
    expect(m2!.audioDurationMs).toBeNull();
    expect(result.results[0]!.messages[0]!.audioWaveform).toEqual([10, 40, 80, 40, 10]);
  });

  test("the aggregate message is honest: blocked by the agent, NOT externally verified", async () => {
    const { accounts, useCase, browser } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);
    browser.scriptFor("t1", { blockApplied: true, abortedCount: 1 });

    const result = await useCase.execute({
      accountId: account.id,
      threadIds: ["t1"],
      consent: true,
    });

    expect(result.message).toMatch(/blocked by the agent/i);
    expect(result.message).toMatch(/NOT externally verified/i);
    expect(result.message).not.toMatch(/Instagram confirmed/i);
  });

  test("a challenge hard-stops the run: later threads never run", async () => {
    const { accounts, useCase, browser } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);
    browser
      .scriptFor("t1", { opened: true, blockApplied: true })
      .scriptFor("t2", { restricted: true, opened: false, message: "challenge" })
      .scriptFor("t3", { opened: true });

    const result = await useCase.execute({
      accountId: account.id,
      threadIds: ["t1", "t2", "t3"],
      consent: true,
    });

    // Only t1 and t2 ran; t3 was never attempted.
    expect(browser.calls).toEqual(["t1", "t2"]);
    expect(result.stoppedEarly).toBe(true);
    expect(result.results).toHaveLength(2);
    expect(result.results[1]!.restricted).toBe(true);
    expect(result.message).toMatch(/stopped at a challenge/i);
  });

  test("reuses a prepared run's id", async () => {
    const { accounts, useCase } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);

    const prepared = await useCase.prepare({ accountId: account.id, threadIds: ["t1"] });
    const result = await useCase.execute({
      accountId: account.id,
      threadIds: ["t1"],
      consent: true,
      runId: prepared.runId,
    });

    expect(result.runId).toBe(prepared.runId);
  });

  test("an invalid run id is refused", async () => {
    const { accounts, useCase } = makeUseCase();
    await useCase.setOptIn(true);
    const account = await seedAccount(accounts);

    await expect(
      useCase.execute({
        accountId: account.id,
        threadIds: ["t1"],
        consent: true,
        runId: "../../etc/passwd",
      }),
    ).rejects.toThrow();
  });
});

/** Seeds `count` dm_messages rows for one thread. */
async function seedDmMessages(
  dmMessages: MemoryDmMessageRepository,
  accountId: string,
  threadId: string,
  count: number,
): Promise<void> {
  for (let i = 0; i < count; i++) {
    await dmMessages.create(
      createDmMessage(generateId(), {
        accountId,
        threadId,
        messageId: `${threadId}-m${i}`,
        sender: "alice",
        text: `message ${i}`,
        timestampMs: 1797620000000 + i,
      }),
    );
  }
}

describe("DmReadingUseCase — delete captured messages (spec dm-reading)", () => {
  test("deleteCaptured removes ALL of an account's messages", async () => {
    const { accounts, dmMessages, useCase } = makeUseCase();
    const account = await seedAccount(accounts);
    await seedDmMessages(dmMessages, account.id, "t1", 2);
    await seedDmMessages(dmMessages, account.id, "t2", 3);

    const deleted = await useCase.deleteCaptured(account.id);
    expect(deleted).toBe(5);
    expect(await dmMessages.listByAccount(account.id)).toHaveLength(0);
  });

  test("deleteCaptured with a threadId removes only that thread's messages", async () => {
    const { accounts, dmMessages, useCase } = makeUseCase();
    const account = await seedAccount(accounts);
    await seedDmMessages(dmMessages, account.id, "t1", 2);
    await seedDmMessages(dmMessages, account.id, "t2", 3);

    const deleted = await useCase.deleteCaptured(account.id, "t2");
    expect(deleted).toBe(3);
    const remaining = await dmMessages.listByAccount(account.id);
    expect(remaining).toHaveLength(2);
    expect(remaining.every((m) => m.threadId === "t1")).toBe(true);
  });

  test("deleteCaptured does NOT require the viewing opt-in (local-data management)", async () => {
    const { accounts, dmMessages, useCase } = makeUseCase();
    const account = await seedAccount(accounts);
    await seedDmMessages(dmMessages, account.id, "t1", 1);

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

  test("deleteCaptured with no rows is a no-op (0 deleted)", async () => {
    const { accounts, useCase } = makeUseCase();
    const account = await seedAccount(accounts);
    expect(await useCase.deleteCaptured(account.id)).toBe(0);
    expect(await useCase.deleteCaptured(account.id, "t1")).toBe(0);
  });
});