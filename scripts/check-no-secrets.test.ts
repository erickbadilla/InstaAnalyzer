/**
 * Unit tests for scripts/check-no-secrets.mjs.
 *
 * This file is on the scanner's own skip list (SELF_PATHS), so the fake
 * secrets below are safe to commit — the scanner never flags its own source
 * or test. Every sample here is deliberately fake.
 */

import { describe, expect, test } from "bun:test";
import {
  ALLOW_MARKER,
  hasImageExtension,
  IMAGE_ALLOWLIST,
  isBlockedImage,
  scanText,
  TEXT_RULES,
} from "./check-no-secrets.mjs";

const ruleIds = (text: string): string[] =>
  scanText(text).map((f) => f.ruleId);

describe("scanText — detection", () => {
  test("PEM private key block", () => {
    expect(ruleIds("-----BEGIN RSA PRIVATE KEY-----\nMIIEfake")).toContain("private-key");
  });

  test("credential-like key with a quoted 16+ char value", () => {
    expect(ruleIds('sessionid = "abc123def456ghi789jkl0"')).toContain(
      "credential-assignment",
    );
    expect(ruleIds('"password": "hunter2hunter2hunter2"')).toContain(
      "credential-assignment",
    );
  });

  test("credential-like key with a bare 20+ char value", () => {
    expect(ruleIds("password=hunter2hunter2hunter2extra")).toContain(
      "credential-bare",
    );
  });

  test("vendor token formats", () => {
    const ghp = "ghp_" + "aB3".repeat(12); // 36 chars after the prefix
    expect(ruleIds(ghp)).toContain("github-token");
    expect(ruleIds("github_pat_" + "X".repeat(30))).toContain("github-pat");
    expect(ruleIds("xoxb-123456789012-abcdef")).toContain("slack-token");
    expect(ruleIds("AKIAIOSFODNN7EXAMPLE")).toContain("aws-access-key");
    expect(ruleIds("AIza" + "a".repeat(35))).toContain("google-api-key");
    expect(ruleIds("sk-ant-" + "a".repeat(30))).toContain("anthropic-key");
  });

  test("Instagram CDN URL with a query string", () => {
    const url =
      "https://scontent.cdninstagram.com/t51.2885-19/s150x150/abc.jpg?efg=AyYBAA";
    expect(ruleIds(url)).toContain("instagram-cdn-url");
  });

  test("embedded base64 image (200+ chars)", () => {
    const big = "A".repeat(250);
    expect(ruleIds(`data:image/png;base64,${big}`)).toContain("embedded-image");
  });
});

describe("scanText — no false positives on real repo material", () => {
  test("short fake tokens in tests pass", () => {
    expect(ruleIds('const r = await request(app, "GET", "/api/health", { token: "wrong-token" });')).toHaveLength(0);
    expect(ruleIds("route.fulfill({ body: JSON.stringify({ token: 'mock-token' }) });")).toHaveLength(0);
  });

  test("the agent's own redaction regex passes", () => {
    expect(
      ruleIds('.replace(/(password|token|cookie|sessionid)[^,.;]{0,80}/gi, "$1 [redacted]")'),
    ).toHaveLength(0);
  });

  test("schema-style declarations pass", () => {
    expect(ruleIds("password: z.string().min(1)")).toHaveLength(0);
    expect(ruleIds("apiKey: string | null")).toHaveLength(0);
  });

  test("the elided sample CDN URL (no query string) passes", () => {
    expect(
      ruleIds('"profile_pic": "https://scontent.cdninstagram.com/t51.2885-19/…/s150x150.jpg"'),
    ).toHaveLength(0);
  });

  test("the base64 placeholder in vendored guides passes", () => {
    expect(ruleIds('"icon_light": "data:image/png;base64,..."')).toHaveLength(0);
  });

  test("prose mentions of credential names pass", () => {
    expect(
      ruleIds("agent messages are length-capped and redacted (`password`/`token`/`cookie`/`sessionid`)"),
    ).toHaveLength(0);
  });
});

describe("scanText — allow marker", () => {
  test("a line carrying the marker is exempt from every rule", () => {
    const line = `sessionid = "abc123def456ghi789jkl0" // ${ALLOW_MARKER}: fake test fixture`;
    expect(ruleIds(line)).toHaveLength(0);
  });

  test("the marker does not exempt other lines", () => {
    const text = `// ${ALLOW_MARKER}\nsessionid = "abc123def456ghi789jkl0"`;
    expect(ruleIds(text)).toContain("credential-assignment");
  });
});

describe("scanText — findings shape", () => {
  test("line numbers are 1-based", () => {
    const findings = scanText('ok line\nsessionid = "abc123def456ghi789jkl0"');
    expect(findings[0]?.line).toBe(2);
  });

  test("every rule is a stateless (non-global) pattern", () => {
    for (const rule of TEXT_RULES) {
      expect(rule.pattern.flags).not.toContain("g");
    }
  });
});

describe("hasImageExtension", () => {
  test("blocks raster image formats, case-insensitively", () => {
    expect(hasImageExtension("docs/screenshot.PNG")).toBe(true);
    expect(hasImageExtension("apps/dashboard/src/logo.jpeg")).toBe(true);
    expect(hasImageExtension("assets/icon.webp")).toBe(true);
  });

  test("leaves text and code paths alone", () => {
    expect(hasImageExtension("scripts/check-no-secrets.mjs")).toBe(false);
    expect(hasImageExtension("docs/architecture/README.md")).toBe(false);
    expect(hasImageExtension("LICENSE")).toBe(false);
    expect(hasImageExtension("noextension")).toBe(false);
  });
});

describe("isBlockedImage — exact-path allowlist (change add-app-icons)", () => {
  const ICON_PATHS = [
    "apps/dashboard/public/icon-96.png",
    "apps/dashboard/public/apple-touch-icon.png",
    "apps/dashboard/public/icon-192.png",
    "apps/dashboard/public/icon-512.png",
    "apps/dashboard/public/icon-maskable-512.png",
  ];

  test("the five generated brand icons are allowlisted", () => {
    for (const path of ICON_PATHS) {
      expect(IMAGE_ALLOWLIST.has(path)).toBe(true);
      expect(isBlockedImage(path)).toBe(false);
    }
  });

  test("an arbitrary image path is not allowlisted", () => {
    expect(IMAGE_ALLOWLIST.has("foo.png")).toBe(false);
    expect(isBlockedImage("foo.png")).toBe(true);
  });

  test("the allowlist is exact-path, not a directory", () => {
    // A near-miss in the same directory (and a case variant) stays blocked.
    expect(isBlockedImage("apps/dashboard/public/icon-97.png")).toBe(true);
    expect(isBlockedImage("apps/dashboard/public/ICON-96.png")).toBe(true);
    expect(isBlockedImage("apps/dashboard/src/icon-96.png")).toBe(true);
  });

  test("non-image paths are never blocked", () => {
    expect(isBlockedImage("apps/dashboard/public/icon.svg")).toBe(false);
    expect(isBlockedImage("docs/README.md")).toBe(false);
  });
});