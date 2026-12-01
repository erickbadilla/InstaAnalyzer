import { describe, expect, test } from "bun:test";
import {
  isWellFormedUsername,
  normalizeUsername,
  ProfileId,
  ProfileUsername,
} from "../src/identity";

function mustParse(input: string): ProfileUsername {
  const result = ProfileUsername.parse(input);
  if (!result.ok) throw new Error(`expected valid username from ${JSON.stringify(input)}`);
  return result.value;
}

describe("normalizeUsername", () => {
  test("lowercases, trims, and strips leading @", () => {
    expect(normalizeUsername("  John_Doe ")).toBe("john_doe");
    expect(normalizeUsername("@John_Doe")).toBe("john_doe");
    expect(normalizeUsername("  @USER.Name ")).toBe("user.name");
  });
});

describe("isWellFormedUsername", () => {
  test("accepts valid usernames", () => {
    expect(isWellFormedUsername("a")).toBe(true);
    expect(isWellFormedUsername("john.doe")).toBe(true);
    expect(isWellFormedUsername("_john")).toBe(true);
    expect(isWellFormedUsername("john_")).toBe(true);
    expect(isWellFormedUsername("john.")).toBe(true); // lenient: not documented as invalid
    expect(isWellFormedUsername("a1.b2_c3")).toBe(true);
    expect(isWellFormedUsername("a".repeat(30))).toBe(true);
  });

  test("rejects invalid usernames", () => {
    expect(isWellFormedUsername("")).toBe(false);
    expect(isWellFormedUsername("a".repeat(31))).toBe(false);
    expect(isWellFormedUsername("user name")).toBe(false);
    expect(isWellFormedUsername("user!name")).toBe(false);
    expect(isWellFormedUsername(".leading-dot")).toBe(false);
    expect(isWellFormedUsername("double..dot")).toBe(false);
    expect(isWellFormedUsername("UPPER")).toBe(false); // must be normalized first
  });
});

describe("ProfileUsername", () => {
  test("parses valid input", () => {
    const result = ProfileUsername.parse("@John.Doe ");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.toString()).toBe("john.doe");
  });

  test("fails (does not throw) on invalid input", () => {
    const result = ProfileUsername.parse("way too long a username");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.input).toBe("way too long a username");
  });

  test("equality is by normalized value", () => {
    const a = mustParse("John_Doe");
    const b = mustParse("john_doe");
    const c = mustParse("other");
    expect(a.equals(b)).toBe(true);
    expect(a.equals(c)).toBe(false);
  });

  test("fromTrusted reconstructs without re-validating", () => {
    expect(ProfileUsername.fromTrusted("john.doe").toString()).toBe("john.doe");
  });
});

describe("ProfileId", () => {
  test("prefers the platform pk when present", () => {
    const id = ProfileId.forExportRecord("123456789", "john.doe");
    expect(id.toString()).toBe("ig:123456789");
    expect(id.isStable).toBe(true);
  });

  test("accepts numeric pks", () => {
    const id = ProfileId.forExportRecord(123456789, "john.doe");
    expect(id.toString()).toBe("ig:123456789");
  });

  test("falls back to the normalized username without a pk", () => {
    const id = ProfileId.forExportRecord(null, "John_Doe");
    expect(id.toString()).toBe("un:john_doe");
    expect(id.isStable).toBe(false);
  });

  test("falls back even when the username is not well-formed (keeps data)", () => {
    const id = ProfileId.forExportRecord(null, "BAD NAME!");
    expect(id.toString()).toBe("un:bad name!");
  });

  test("two records with same pk and different usernames share an id", () => {
    const a = ProfileId.forExportRecord("42", "old_name");
    const b = ProfileId.forExportRecord("42", "new_name");
    expect(a.equals(b)).toBe(true);
  });
});
