import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { LlmCredentialStore } from "@instaanalyzer/application";

/**
 * LLM credential store (ADR 0029 design D6; spec `ai-providers`).
 *
 * API keys live OUTSIDE ordinary SQLite tables: one file per credential ref
 * under `<appData>/credentials/` (0700 dir, 0600 files — the same discipline
 * as the database file and the avatar cache). The provider record carries
 * only the opaque `credentialRef`; no read ever returns a key.
 */

/**
 * Credential refs are app-generated opaque identifiers. The pattern is a
 * path-traversal guard: a ref can never escape the credentials directory
 * (no separators, no dot-segments).
 */
const CREDENTIAL_REF_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export class FilesystemLlmCredentialStore implements LlmCredentialStore {
  constructor(private readonly dir: string) {}

  private pathFor(ref: string): string {
    if (!CREDENTIAL_REF_PATTERN.test(ref)) {
      throw new Error("Invalid LLM credential reference");
    }
    return join(this.dir, ref);
  }

  async store(ref: string, apiKey: string): Promise<void> {
    const path = this.pathFor(ref);
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    // Write to a temp file, then rename: the key never appears at the final
    // path with default permissions, and a concurrent reader sees either the
    // old or the new value, never a partial write.
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, apiKey, { mode: 0o600 });
    try {
      await rename(tmp, path);
    } catch (error) {
      await unlink(tmp).catch(() => undefined);
      throw error;
    }
  }

  async read(ref: string): Promise<string | null> {
    try {
      return await readFile(this.pathFor(ref), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async delete(ref: string): Promise<void> {
    try {
      await unlink(this.pathFor(ref));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }
}

/**
 * Redacts LLM credential material from error messages before they reach logs
 * or API responses (design D6). Extends the browser-session precedent
 * (`password|token|cookie|sessionid`) with the LLM-specific shapes:
 *
 * - Gemini-style `?key=...` query parameters (the key rides the URL);
 * - labeled assignments: `api_key: ...`, `x-api-key: ...`,
 *   `x-goog-api-key: ...`, `authorization: Bearer ...`;
 * - the shared `password|token|cookie|sessionid` shapes.
 *
 * A bare key with no label cannot be caught by pattern — the adapters never
 * put one in a message (the key travels only in request headers / the Gemini
 * query param, and the URL itself is redacted here).
 */
export function redactLlmSecrets(message: string): string {
  return message
    // Gemini-style URL query param: ?key=AIza... or &key=...
    .replace(/([?&]key=)[^&\s,;"']+/gi, "$1[redacted]")
    // Bearer tokens (the value may contain no comma/quote; spaces are the
    // scheme separator, so the token itself is the next non-space run).
    .replace(/\b(bearer\s+)[^\s,;"']+/gi, "$1[redacted]")
    // Vendor key shapes echoed by endpoints (the same list the repo's secret
    // scanner uses): OpenAI-style `sk-...` (incl. Anthropic `sk-ant-...`)
    // and Google `AIza...`. Endpoints like OpenAI echo the offending key in
    // their 401 body — a labeled rule cannot catch that shape.
    .replace(/\bsk-[A-Za-z0-9_-]{20,}\b/g, "sk-[redacted]")
    .replace(/\bAIza[0-9A-Za-z_-]{35}\b/g, "AIza[redacted]")
    // Labeled assignments (header or message text), value up to a delimiter.
    .replace(
      /(api[_-]?key|x-api-key|x-goog-api-key|authorization|password|token|cookie|sessionid)(["']?\s*[:=]\s*)[^,;\s"']{1,160}/gi,
      "$1$2[redacted]",
    )
    .slice(0, 300);
}
