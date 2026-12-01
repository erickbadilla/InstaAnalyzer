import { describe, expect, test } from "bun:test";
import { fromIso, isValidIso, nowIso, toIso } from "../src/time";

describe("ISO-8601 UTC timestamp helpers", () => {
  test("nowIso produces a millisecond UTC string", () => {
    const value = nowIso();
    expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(isValidIso(value)).toBe(true);
  });

  test("toIso round-trips", () => {
    const date = new Date("2026-11-13T10:30:00.123Z");
    const iso = toIso(date);
    expect(iso).toBe("2026-11-13T10:30:00.123Z");
    expect(fromIso(iso).getTime()).toBe(date.getTime());
  });

  test("rejects non-UTC or non-millisecond formats", () => {
    expect(isValidIso("2026-11-13T10:30:00Z")).toBe(false);
    expect(isValidIso("2026-11-13 10:30:00.123Z")).toBe(false);
    expect(isValidIso("2026-11-13T10:30:00.123+02:00")).toBe(false);
    expect(isValidIso("not-a-date")).toBe(false);
    // Matches the shape but is not a real calendar date
    expect(isValidIso("2026-02-30T00:00:00.000Z")).toBe(false);
  });

  test("fromIso throws on invalid input", () => {
    expect(() => fromIso("garbage")).toThrow();
  });
});
