import { describe, expect, test } from "bun:test";
import { createAccount, updateAccount } from "../src/account";

describe("createAccount", () => {
  test("creates an account with defaults", () => {
    const account = createAccount("acc1", {
      displayName: "My Instagram",
      instagramUsername: "@john.doe",
    });
    expect(account.displayName).toBe("My Instagram");
    expect(account.instagramUsername).toBe("@john.doe");
    expect(account.isPrivate).toBeNull();
  });

  test("rejects empty display names", () => {
    expect(() => createAccount("acc1", { displayName: "   " })).toThrow();
  });

  test("rejects over-long display names", () => {
    expect(() => createAccount("acc1", { displayName: "x".repeat(65) })).toThrow();
  });
});

describe("updateAccount", () => {
  const base = createAccount("acc1", { displayName: "My Instagram" });

  test("updates only the provided fields", () => {
    const updated = updateAccount(base, { isPrivate: true });
    expect(updated.isPrivate).toBe(true);
    expect(updated.instagramUsername).toBeNull();
    expect(updated.displayName).toBe("My Instagram");
    expect(updated.id).toBe("acc1");
    expect(updated.createdAt).toBe(base.createdAt);
  });

  test("explicit null clears isPrivate (unknown again)", () => {
    const privateAccount = updateAccount(base, { isPrivate: true });
    const cleared = updateAccount(privateAccount, { isPrivate: null });
    expect(cleared.isPrivate).toBeNull();
  });

  test("trims display names", () => {
    expect(updateAccount(base, { displayName: "  New  " }).displayName).toBe("New");
  });
});
