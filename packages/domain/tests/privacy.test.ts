import { describe, expect, test } from "bun:test";
import { createPrivacyList, renamePrivacyList } from "../src/privacy";

describe("createPrivacyList", () => {
  test("creates a list with defaults", () => {
    const list = createPrivacyList("pl1", {
      accountId: "acc1",
      name: "Work contacts",
      kind: "story_exclusion",
    });
    expect(list.name).toBe("Work contacts");
    expect(list.kind).toBe("story_exclusion");
    expect(list.description).toBeNull();
  });

  test("rejects empty or over-long names", () => {
    expect(() =>
      createPrivacyList("pl1", { accountId: "a", name: "", kind: "story_exclusion" }),
    ).toThrow();
    expect(() =>
      createPrivacyList("pl1", {
        accountId: "a",
        name: "x".repeat(121),
        kind: "story_exclusion",
      }),
    ).toThrow();
  });

  test("keeps a non-empty description, drops blank ones", () => {
    expect(
      createPrivacyList("pl1", {
        accountId: "a",
        name: "n",
        kind: "story_inclusion",
        description: "  close circle  ",
      }).description,
    ).toBe("close circle");
    expect(
      createPrivacyList("pl1", {
        accountId: "a",
        name: "n",
        kind: "story_inclusion",
        description: "   ",
      }).description,
    ).toBeNull();
  });
});

describe("renamePrivacyList", () => {
  const list = createPrivacyList("pl1", {
    accountId: "acc1",
    name: "Old",
    kind: "story_exclusion",
  });

  test("renames", () => {
    const renamed = renamePrivacyList(list, "New name");
    expect(renamed.name).toBe("New name");
    expect(renamed.id).toBe("pl1");
  });

  test("rejects empty names", () => {
    expect(() => renamePrivacyList(list, "   ")).toThrow();
  });
});
