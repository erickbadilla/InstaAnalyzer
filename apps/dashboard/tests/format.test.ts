import "./setup";
import { describe, test, expect } from "bun:test";

import {
  formatCount,
  formatDateTime,
  initials,
  instagramProfileUrl,
  timeAgo,
  usernameInitials,
} from "../src/lib/format";

describe("formatCount", () => {
  test("formats thousands and millions with one decimal", () => {
    expect(formatCount(999)).toBe("999");
    expect(formatCount(1_234)).toBe("1.2k");
    expect(formatCount(2_000)).toBe("2k");
    expect(formatCount(1_234_567)).toBe("1.2m");
  });
});

describe("initials", () => {
  test("two words → first letters; one word → two chars; blank → ?", () => {
    expect(initials("ada lovelace")).toBe("AL");
    expect(initials("grace")).toBe("GR");
    expect(initials("   ")).toBe("?");
  });
});

test("usernameInitials takes the first two chars", () => {
  expect(usernameInitials("somehandle")).toBe("SO");
  expect(usernameInitials("a")).toBe("A");
});

test("instagramProfileUrl builds the public profile page URL", () => {
  expect(instagramProfileUrl("example.profile")).toBe("https://www.instagram.com/example.profile/");
  expect(instagramProfileUrl("a.b_c-d")).toBe("https://www.instagram.com/a.b_c-d/");
});

test("formatDateTime falls back to the raw iso when unparseable", () => {
  expect(formatDateTime("not-a-date", "en")).toBe("not-a-date");
});

test("timeAgo: just now / singular & plural units", () => {
  const now = Date.now();
  const iso = (offsetMs: number) => new Date(now - offsetMs).toISOString();
  expect(timeAgo(iso(20_000), "en")).toBe("just now");
  expect(timeAgo(iso(60 * 90 * 1000), "en")).toBe("1 hour ago");
  expect(timeAgo(iso(60 * 90 * 1000), "es")).toContain("1 hora");
});
