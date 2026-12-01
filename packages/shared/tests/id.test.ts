import { describe, expect, test } from "bun:test";
import { compareIds, generateId, isValidId, timestampOf } from "../src/id";

describe("generateId (ULID)", () => {
  test("generates 26-character Crockford base32 identifiers", () => {
    const id = generateId();
    expect(id.length).toBe(26);
    expect(id).toMatch(/^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{26}$/);
  });

  test("is unique across rapid successive calls", () => {
    const ids = new Set(Array.from({ length: 10_000 }, () => generateId()));
    expect(ids.size).toBe(10_000);
  });

  test("encodes the timestamp it was created with", () => {
    const now = Date.now();
    const id = generateId(now);
    expect(timestampOf(id)).toBe(now);
  });

  test("sorts chronologically", () => {
    const a = generateId(1_000_000);
    const b = generateId(1_000_001);
    expect(compareIds(a, b)).toBe(-1);
    expect(compareIds(b, a)).toBe(1);
    expect(compareIds(a, a)).toBe(0);
  });

  test("rejects invalid timestamps", () => {
    expect(() => generateId(-1)).toThrow();
    expect(() => generateId(1.5)).toThrow();
  });
});

describe("isValidId", () => {
  test("accepts valid ids (case-insensitive)", () => {
    const id = generateId();
    expect(isValidId(id)).toBe(true);
    expect(isValidId(id.toLowerCase())).toBe(true);
  });

  test("rejects invalid ids", () => {
    expect(isValidId("")).toBe(false);
    expect(isValidId("short")).toBe(false);
    expect(isValidId(generateId().slice(0, 25))).toBe(false);
    // 'I', 'L', 'O', 'U' are not in the Crockford alphabet
    expect(isValidId("I".repeat(26))).toBe(false);
    expect(isValidId("L".repeat(26))).toBe(false);
    expect(isValidId("O".repeat(26))).toBe(false);
    expect(isValidId("U".repeat(26))).toBe(false);
  });

  test("timestampOf rejects invalid ids", () => {
    expect(() => timestampOf("not-a-ulid")).toThrow();
  });
});
