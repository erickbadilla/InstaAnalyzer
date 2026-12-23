#!/usr/bin/env bun
/**
 * check-no-secrets — repository hygiene gate.
 *
 * Why: this repo's workflow touches real account material (live-DOM probes,
 * browser sessions, snapshots of real follower lists). The runtime side is
 * guarded by the app's security invariants (never enter passwords, redact
 * agent messages, 0700/0600 data files — see docs/security/review.md). This
 * script guards the *commit* side: it refuses to let credentials, signed
 * Instagram CDN URLs, embedded base64 images, or any image file into the
 * repository (images: except the exact-path allowlist of generated brand
 * icons — IMAGE_ALLOWLIST, docs/security/review.md §13).
 *
 * Usage:
 *   bun scripts/check-no-secrets.mjs            # scan every tracked file (CI)
 *   bun scripts/check-no-secrets.mjs --staged   # scan only staged files (pre-commit hook)
 *
 * Escape hatch: a line containing `secret-scan: allow` is skipped — use it
 * for a reviewed, provably-fake value that a rule would otherwise flag.
 *
 * Limits (deliberate): this scans the current tree, NOT git history — a
 * secret committed months ago is not caught here. Run a history scanner
 * (e.g. gitleaks) once if history is ever suspected. Detection is
 * pattern-based: it catches the known leak shapes of this project and the
 * common vendor token formats, not arbitrary entropy.
 */

import { readFileSync, statSync } from "node:fs";

/** Max file size considered for the text scan (bytes). */
const MAX_TEXT_BYTES = 10 * 1024 * 1024;

/** Marker that exempts a line from every text rule. */
export const ALLOW_MARKER = "secret-scan: allow";

/**
 * Files the scanner never flags: this script and its test contain the rule
 * patterns and deliberate fake samples as source material.
 */
const SELF_PATHS = new Set([
  "scripts/check-no-secrets.mjs",
  "scripts/check-no-secrets.test.ts",
]);

/**
 * Image files are never committed (the "no images in the repo" policy: an
 * image can contain personal information that no text rule can see). Matched
 * by extension, case-insensitively, before any content is read.
 */
export const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "tif",
  "tiff",
  "ico",
  "avif",
  "heic",
]);

/**
 * Exact-path exception to the no-image-files policy: the dashboard's generated
 * brand icons (change `add-app-icons`), rasterized from the in-repo text SVGs
 * (`icon.svg` / `icon-full.svg`) by `scripts/gen-icons.mjs` — they contain
 * only the brand mark, no personal information. Documented in
 * docs/security/review.md §13. Exact paths, not a directory: the narrowest
 * possible exception.
 */
export const IMAGE_ALLOWLIST = new Set([
  "apps/dashboard/public/icon-96.png",
  "apps/dashboard/public/apple-touch-icon.png",
  "apps/dashboard/public/icon-192.png",
  "apps/dashboard/public/icon-512.png",
  "apps/dashboard/public/icon-maskable-512.png",
]);

/**
 * True when a path is a blocked image file: an image extension AND not on the
 * exact-path allowlist. Pure: no git, no filesystem — unit-testable.
 */
export function isBlockedImage(path) {
  return hasImageExtension(path) && !IMAGE_ALLOWLIST.has(path);
}

/**
 * Text rules, applied line by line. Patterns carry no `g` flag on purpose —
 * `.test()` must stay stateless across lines.
 *
 * False-positive notes (verified against this tree, 2026-12-07):
 *  - credential-assignment/bare require a VALUE (quoted ≥16 chars, or bare
 *    ≥20 chars); short fakes like `token: "wrong-token"` in tests pass.
 *  - instagram-cdn-url requires a query string; the elided sample URL in
 *    docs/feasibility/instagram-capabilities.md has none.
 *  - embedded-image requires ≥200 base64 chars; the `base64,...` placeholder
 *    in the vendored skill guides passes.
 */
export const TEXT_RULES = [
  {
    id: "private-key",
    description: "PEM private key block",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  },
  {
    id: "credential-assignment",
    description:
      "credential-like key assigned a quoted value (16+ chars) — a pasted session, password, or API key",
    pattern:
      /["']?(sessionid|session_id|password|passwd|pwd|api[_-]?key|access[_-]?token|auth[_-]?token|secret)["']?\s*[:=]\s*["'][^"'\s]{16,}["']/i,
  },
  {
    id: "credential-bare",
    description:
      "credential-like key assigned a bare value (20+ chars) — e.g. a sessionid in a pasted URL or curl example",
    pattern:
      /\b(sessionid|session_id|password|passwd|pwd|api[_-]?key|access[_-]?token|auth[_-]?token|secret)\s*=\s*[A-Za-z0-9_-]{20,}\b/i,
  },
  {
    id: "github-token",
    description: "GitHub token (ghp_/gho_/ghu_/ghs_/ghr_)",
    pattern: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/,
  },
  {
    id: "github-pat",
    description: "GitHub fine-grained personal access token",
    pattern: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/,
  },
  {
    id: "slack-token",
    description: "Slack token (xoxb/xoxp/xoxa/xoxs/xoxr)",
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  },
  {
    id: "aws-access-key",
    description: "AWS access key id",
    pattern: /\bAKIA[0-9A-Z]{16}\b/,
  },
  {
    id: "google-api-key",
    description: "Google API key",
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/,
  },
  {
    id: "anthropic-key",
    description: "Anthropic API key",
    pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/,
  },
  {
    id: "openai-key",
    description: "OpenAI-style API key",
    pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/,
  },
  {
    id: "instagram-cdn-url",
    description:
      "Instagram CDN URL with a query string — signed profile-photo URLs can carry session material",
    pattern:
      /https?:\/\/[^\s"')]*(?:cdninstagram\.com|fbcdn\.net)[^\s"')]*\?[^\s"')]+/i,
  },
  {
    id: "embedded-image",
    description:
      "base64 image embedded in text (200+ chars) — may be a screenshot containing personal information",
    pattern: /data:image\/[a-z+]+;base64,[A-Za-z0-9+/]{200,}={0,2}/i,
  },
];

/**
 * Scan one file's decoded text. Returns findings with 1-based line numbers.
 * Pure: no git, no filesystem — unit-testable.
 */
export function scanText(text) {
  const findings = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes(ALLOW_MARKER)) continue;
    for (const rule of TEXT_RULES) {
      if (rule.pattern.test(line)) {
        findings.push({ line: i + 1, ruleId: rule.id, description: rule.description });
      }
    }
  }
  return findings;
}

/** True when the path's extension is a blocked image format (case-insensitive). */
export function hasImageExtension(path) {
  const dot = path.lastIndexOf(".");
  if (dot === -1) return false;
  return IMAGE_EXTENSIONS.has(path.slice(dot + 1).toLowerCase());
}

/** A file is "binary" (skip the text scan) when a NUL byte appears in its first 8 KiB. */
function isBinary(buffer) {
  const head = buffer.subarray(0, 8192);
  return head.includes(0);
}

/** List files git would commit: staged-for-commit, or all tracked. Null when not a repo. */
function listFiles(staged) {
  const args = staged
    ? ["git", "diff", "--cached", "--name-only", "--diff-filter=ACM", "-z"]
    : ["git", "ls-files", "-z"];
  const res = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe" });
  if (res.exitCode !== 0) return null;
  return res.stdout.toString().split("\0").filter((p) => p !== "");
}

function main() {
  const staged = process.argv.includes("--staged");
  const files = listFiles(staged);
  if (files === null) {
    console.log("check-no-secrets: not a git repository — nothing to scan.");
    return 0;
  }

  /** @type {{file: string, line: number, ruleId: string, description: string}[]} */
  const findings = [];
  let scanned = 0;
  let skippedLarge = 0;

  for (const rel of files) {
    if (SELF_PATHS.has(rel)) continue;

    if (isBlockedImage(rel)) {
      findings.push({
        file: rel,
        line: 0,
        ruleId: "image-file",
        description: "image files must never be committed (may contain personal information)",
      });
      continue;
    }

    let bytes;
    try {
      if (statSync(rel).size > MAX_TEXT_BYTES) {
        skippedLarge++;
        continue;
      }
      bytes = readFileSync(rel);
    } catch {
      continue; // unreadable (deleted between listing and read, permissions) — skip, don't fail the gate
    }
    if (isBinary(bytes)) continue; // binary, not an image: text rules cannot apply
    scanned++;

    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    for (const f of scanText(text)) {
      findings.push({ file: rel, ...f });
    }
  }

  if (findings.length > 0) {
    console.error(
      `check-no-secrets: ${findings.length} finding(s) — refusing to ${staged ? "commit" : "pass"}:`,
    );
    for (const f of findings) {
      const where = f.line > 0 ? `${f.file}:${f.line}` : f.file;
      console.error(`  ${where} [${f.ruleId}] ${f.description}`);
    }
    console.error(
      `\nRemove the sensitive material, or — for a reviewed provably-fake value — mark the line with \`${ALLOW_MARKER}\`.`,
    );
    if (skippedLarge > 0) {
      console.error(`(${skippedLarge} file(s) over ${MAX_TEXT_BYTES / 1024 / 1024} MiB were not text-scanned.)`);
    }
    return 1;
  }

  console.log(`check-no-secrets: clean — ${scanned} file(s) scanned${staged ? " (staged)" : ""}.`);
  return 0;
}

if (import.meta.main) {
  process.exit(main());
}