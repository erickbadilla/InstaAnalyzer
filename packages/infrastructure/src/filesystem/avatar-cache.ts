/**
 * Avatar cache for the collect run (spec `data-collection`: profile pictures
 * captured at collect time; design D2–D5). The agent reads each list row's
 * avatar URL (a signed fbcdn `src` that EXPIRES) and downloads it HERE,
 * server-side, before the job reports `done` — the signed URL never crosses
 * the JSON-RPC boundary and is never persisted.
 *
 * Pipeline per picture: fetch (CDN-allowlisted, size-capped, timeout-bounded)
 * → `Bun.Image` resize (144px, never enlarged) → WebP q80 → default-
 * placeholder check (`default-avatar.ts`, design D2) → `<avatarsDir>/
 * <username>.webp` (0600). Instagram's gray default silhouette is NOT a
 * profile picture, so it is never written (the account gets no cache key).
 * Mirrors `story-capture.ts`: per-item failures are reported, never thrown —
 * a run with one bad avatar still delivers the rest.
 *
 * SECURITY: the signed avatar URL is INTERNAL — it never appears in an
 * outcome, a log, or the database (the secret scanner rejects fbcdn/cdninstagram
 * URLs with query strings). Outcomes carry the LOCAL cache key only.
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { isDefaultAvatarWebp } from "./default-avatar";

/**
 * Instagram CDN host suffixes an avatar URL may point at (SSRF guard, design
 * D5): the page is untrusted input, so without this a row could aim the
 * downloader at an internal address. The observed blocked-page host
 * (`instagram.ffon1-1.fna.fbcdn.net`) matches `.fbcdn.net`.
 */
export const AVATAR_CDN_HOST_SUFFIXES = [
  "fbcdn.net",
  "cdninstagram.com",
  "lookaside.instagram.com",
] as const;

/** Refuse downloads larger than this (bytes) — avatars are tiny (design D4). */
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
/** Short per-request timeout (milliseconds) — a stalled avatar must not hang the run. */
const DEFAULT_TIMEOUT_MS = 10_000;
/** Bounded parallelism so a 10k-follower run stays polite to the CDN (design D4). */
const DEFAULT_CONCURRENCY = 8;
/** Resize target: covers the ~32–44px display at 2× retina (design D2). */
const DEFAULT_SIZE_PX = 144;
const DEFAULT_QUALITY = 80;
/** Decompression-bomb guard for `Bun.Image` (avatars are far below this). */
const MAX_PIXELS = 40_000_000;

/** One avatar to cache: the username (the cache key) + its signed source URL. */
export interface AvatarRequest {
  readonly username: string;
  /**
   * The signed CDN avatar URL. INTERNAL to the download step — it must never
   * be surfaced to the dashboard, the repo, or a log (secret scanner).
   */
  readonly url: string;
}

/**
 * One avatar's cache outcome — the shape that crosses the agent boundary.
 * `key` is the LOCAL cache file name (e.g. `user.one.webp`), never a URL;
 * `error` is a non-sensitive reason (the signed URL is never included).
 */
export interface AvatarCacheOutcome {
  readonly username: string;
  /** The local cache key when the avatar is cached; `null` otherwise. */
  readonly key: string | null;
  /** Non-sensitive failure reason; `null` on success. */
  readonly error: string | null;
}

export interface AvatarCacheOptions {
  /** Injectable fetch (tests point it at a local server); default: global fetch. */
  readonly fetchImpl?: typeof fetch;
  /** Refuse downloads larger than this (bytes); default 2 MiB. */
  readonly maxBytes?: number;
  /** Per-request timeout (milliseconds); default 10s. */
  readonly timeoutMs?: number;
  /** Parallel downloads; default 8. */
  readonly concurrency?: number;
  /**
   * Host suffixes an avatar URL may point at; default {@link AVATAR_CDN_HOST_SUFFIXES}.
   * Tests point it at the fixture server's host.
   */
  readonly allowedHostSuffixes?: readonly string[];
  /**
   * Permit `http:` fetches (the hermetic fixture server is plain http).
   * Production omits this — only `https:` CDN URLs are fetched.
   */
  readonly allowInsecureHttp?: boolean;
  /** Resize target in pixels; default 144. */
  readonly sizePx?: number;
  /** WebP quality; default 80. */
  readonly quality?: number;
}

/**
 * True when `url` is a fetchable avatar source: `https:` only (or `http:` when
 * `allowInsecureHttp`), with a host on the allowlist (exact or subdomain).
 */
export function isAllowedAvatarUrl(
  url: string,
  options: Pick<AvatarCacheOptions, "allowedHostSuffixes" | "allowInsecureHttp"> = {},
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const secure = parsed.protocol === "https:";
  const insecure = options.allowInsecureHttp === true && parsed.protocol === "http:";
  if (!secure && !insecure) return false;
  const host = parsed.hostname.toLowerCase();
  if (host === "") return false;
  const suffixes = options.allowedHostSuffixes ?? AVATAR_CDN_HOST_SUFFIXES;
  return suffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/**
 * The cache file name for a username: `<sanitized>.webp`. The agent's readers
 * only emit `^[a-zA-Z0-9._]{1,30}$` usernames, so this is a no-op in practice —
 * the sanitization is defense for a direct caller.
 */
export function avatarFileName(username: string): string {
  const cleaned = username
    .trim()
    .replace(/[^a-zA-Z0-9._]/g, "_")
    .replace(/^[.]+/, "")
    .slice(0, 30);
  return `${cleaned === "" ? "unknown" : cleaned}.webp`;
}

/**
 * Cache every requested avatar into `avatarsDir` (created 0700 if absent).
 *
 * Dedupe: a username whose file already exists is skipped (re-collects stay
 * fast — only new users download). Concurrency is capped; each item is
 * fetched, resized, and WebP-encoded independently, and a failure is reported
 * per item, never thrown (a run with one bad avatar still delivers the rest).
 *
 * The signed URL never appears in any outcome or error (secret scanner).
 */
export async function cacheAvatars(
  requests: readonly AvatarRequest[],
  avatarsDir: string,
  options: AvatarCacheOptions = {},
): Promise<AvatarCacheOutcome[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const sizePx = options.sizePx ?? DEFAULT_SIZE_PX;
  const quality = options.quality ?? DEFAULT_QUALITY;

  mkdirSync(avatarsDir, { recursive: true, mode: 0o700 });

  // Dedupe by username (first occurrence wins): the same person can appear in
  // followers AND following, and must only be downloaded once.
  const byUsername = new Map<string, AvatarRequest>();
  for (const request of requests) {
    if (!byUsername.has(request.username)) byUsername.set(request.username, request);
  }
  const unique = [...byUsername.values()];

  const outcomes: AvatarCacheOutcome[] = new Array(unique.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next;
      if (index >= unique.length) return;
      next += 1;
      const request = unique[index];
      if (request === undefined) continue;
      outcomes[index] = await cacheOne(request, avatarsDir, {
        fetchImpl,
        maxBytes,
        timeoutMs,
        sizePx,
        quality,
        allowedHostSuffixes: options.allowedHostSuffixes,
        allowInsecureHttp: options.allowInsecureHttp,
      });
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, unique.length) }, () => worker()),
  );
  return outcomes;
}

interface CacheOneOptions {
  readonly fetchImpl: typeof fetch;
  readonly maxBytes: number;
  readonly timeoutMs: number;
  readonly sizePx: number;
  readonly quality: number;
  readonly allowedHostSuffixes?: readonly string[];
  readonly allowInsecureHttp?: boolean;
}

/**
 * `Bun.Image` is typed in @types/bun 1.5.0+; this minimal structural type
 * predates that and pins the exact chain this module uses (Bun ≥1.3.14; the
 * repo runs 1.5.0).
 */
interface BunImageInstance {
  resize(
    width: number,
    height: number,
    opts?: { fit?: string; withoutEnlargement?: boolean },
  ): BunImageInstance;
  webp(opts?: { quality?: number }): BunImageInstance;
  bytes(): Promise<Uint8Array>;
}

function bunImage(data: Uint8Array, opts: { maxPixels?: number }): BunImageInstance {
  const Ctor = (Bun as { Image?: new (data: Uint8Array, opts?: { maxPixels?: number }) => BunImageInstance }).Image;
  if (Ctor === undefined) {
    throw new Error("Bun.Image is unavailable — this Bun version is too old (need ≥1.3.14)");
  }
  return new Ctor(data, opts);
}

async function cacheOne(
  request: AvatarRequest,
  avatarsDir: string,
  options: CacheOneOptions,
): Promise<AvatarCacheOutcome> {
  const fileName = avatarFileName(request.username);
  const target = join(avatarsDir, fileName);

  // Dedupe: an existing file is already cached — skip the fetch entirely.
  if (existsSync(target)) {
    return { username: request.username, key: fileName, error: null };
  }

  // SSRF guard: only CDN-allowlisted URLs are fetched (design D5).
  if (!isAllowedAvatarUrl(request.url, options)) {
    return { username: request.username, key: null, error: "avatar URL is not on the CDN allowlist" };
  }

  const controller = new AbortController();
  // The timeout covers the WHOLE download (fetch + body read) — clearing it at
  // the headers would leave a stalled body unbounded (the story-capture lesson).
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const response = await options.fetchImpl(request.url, { signal: controller.signal });
    if (!response.ok) {
      return {
        username: request.username,
        key: null,
        error: `avatar fetch returned HTTP ${response.status}`,
      };
    }
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > options.maxBytes) {
      return {
        username: request.username,
        key: null,
        error: `avatar exceeds the ${options.maxBytes} byte limit`,
      };
    }
    if (buffer.byteLength === 0) {
      return { username: request.username, key: null, error: "avatar fetch returned an empty body" };
    }
    const webp = await bunImage(new Uint8Array(buffer), { maxPixels: MAX_PIXELS })
      .resize(options.sizePx, options.sizePx, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: options.quality })
      .bytes();
    // Default-placeholder detection (design D2): Instagram's gray silhouette
    // is not a profile picture, so it is never cached — the account ends up
    // with no `avatarKey` (and thus no `profilePicUrl`). A decode failure is
    // treated as "not a default" (conservative: the file is cached).
    if (await isDefaultAvatarWebp(webp)) {
      return { username: request.username, key: null, error: null };
    }
    writeFileSync(target, webp, { mode: 0o600 });
    return { username: request.username, key: fileName, error: null };
  } catch (error) {
    // The reason is reported WITHOUT the signed URL (secret scanner).
    const reason = error instanceof Error ? error.message : String(error);
    return { username: request.username, key: null, error: redactUrl(reason).slice(0, 200) };
  } finally {
    clearTimeout(timer);
  }
}

/** Strip any URL (and its query) from a message so a signed URL can't leak. */
function redactUrl(message: string): string {
  return message.replace(/https?:\/\/\S+/g, "[url redacted]");
}