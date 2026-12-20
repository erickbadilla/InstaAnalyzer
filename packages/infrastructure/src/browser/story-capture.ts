/**
 * Bucket-response capture + auto-download-to-temp for the experimental
 * story-viewing feature (ADR 0024; specs `story-viewing` + `browser-agent`).
 * Pure functions + a server-side downloader — no Playwright — so the parsing
 * and naming logic is unit-testable against the request/response shapes the
 * Phase 0 probe v9 captured (2026-12-15/16, feasibility §5.8).
 *
 * The story-items bucket is a GraphQL query (`xdt_api__v1__feed__reels_media`)
 * whose response carries the story items with SIGNED fbcdn media URLs that
 * EXPIRE. Design D3: download every item to a per-run temp folder IMMEDIATELY
 * at capture time, removing the expiry race; the dashboard Save action then
 * becomes a local copy with no expiry concern.
 *
 * SECURITY: signed media URLs must NEVER reach the dashboard, the repo, or any
 * log (the secret scanner rejects fbcdn/cdninstagram URLs with query strings).
 * {@link extractStoryItems} returns the URLs for the downloader's INTERNAL use
 * only; {@link DownloadedStoryItem} — the shape that crosses the agent boundary
 * — carries metadata + a local temp path, never a URL.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A story item as extracted from the bucket response (URL is INTERNAL only). */
export interface StoryItemCandidate {
  /** The media id (`pk`) — globally unique, the item's identity. */
  readonly pk: string;
  /** The story author's username, when the bucket carried it. */
  readonly author: string | null;
  readonly mediaType: "image" | "video";
  /** Unix seconds the story was taken (the bucket's `taken_at`). */
  readonly takenAt: number | null;
  /**
   * The signed fbcdn media URL. INTERNAL to the download step — it must never
   * be surfaced to the dashboard, the repo, or a log (secret scanner).
   */
  readonly url: string;
}

/**
 * A downloaded story item — the shape that crosses the agent boundary. It
 * carries metadata + a LOCAL temp path, never the signed URL.
 */
export interface DownloadedStoryItem {
  readonly pk: string;
  readonly author: string | null;
  readonly mediaType: "image" | "video";
  readonly takenAt: number | null;
  /** Absolute local path of the downloaded file (safe to expose). */
  readonly tempPath: string;
  readonly bytes: number;
  /** The response content-type the extension was derived from (or null). */
  readonly contentType: string | null;
}

/** A download that failed — reported honestly, never assumed successful. */
export interface FailedStoryItem {
  readonly pk: string;
  readonly author: string | null;
  readonly mediaType: "image" | "video";
  readonly takenAt: number | null;
  /** Non-sensitive reason (the signed URL is NEVER included). */
  readonly error: string;
}

export type StoryDownloadOutcome =
  | ({ readonly ok: true } & DownloadedStoryItem)
  | ({ readonly ok: false } & FailedStoryItem);

/* ------------------------------------------------------------------ */
// Bucket-response parsing
/* ------------------------------------------------------------------ */

/** The bucket query's response root key (probe v9 census). */
const REELS_MEDIA_KEY = "xdt_api__v1__feed__reels_media";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Pick the highest-resolution image candidate's URL (best quality). */
function bestImageUrl(item: Record<string, unknown>): string | null {
  const iv = asRecord(item.image_versions2);
  const candidates = asArray(iv?.candidates);
  let best: string | null = null;
  let bestArea = -1;
  for (const candidate of candidates) {
    const rec = asRecord(candidate);
    const url = typeof rec?.url === "string" ? rec.url : null;
    if (!url) continue;
    const width = typeof rec?.width === "number" ? rec.width : 0;
    const height = typeof rec?.height === "number" ? rec.height : 0;
    const area = width * height;
    if (area > bestArea) {
      bestArea = area;
      best = url;
    }
  }
  // No width/height anywhere: fall back to the first candidate.
  if (best === null) {
    const first = asRecord(candidates[0]);
    best = typeof first?.url === "string" ? first.url : null;
  }
  return best;
}

/** Pick the first video version's URL (probe v9: all versions shared one URL). */
function firstVideoUrl(item: Record<string, unknown>): string | null {
  const versions = asArray(item.video_versions);
  for (const version of versions) {
    const rec = asRecord(version);
    const url = typeof rec?.url === "string" ? rec.url : null;
    if (url) return url;
  }
  return null;
}

/**
 * Determine an item's media type + media URL. `media_type` (1=image, 2=video)
 * is authoritative when present; otherwise infer from which version arrays the
 * item carries. Returns null when the item carries no downloadable media.
 */
function mediaOf(item: Record<string, unknown>): { mediaType: "image" | "video"; url: string } | null {
  const mediaType = item.media_type;
  const videoUrl = firstVideoUrl(item);
  const imageUrl = bestImageUrl(item);
  if (mediaType === 2) {
    // A video item: prefer the video URL; a video story always has one.
    if (videoUrl) return { mediaType: "video", url: videoUrl };
    if (imageUrl) return { mediaType: "image", url: imageUrl };
    return null;
  }
  if (mediaType === 1) {
    if (imageUrl) return { mediaType: "image", url: imageUrl };
    if (videoUrl) return { mediaType: "video", url: videoUrl };
    return null;
  }
  // No media_type: infer from presence (video wins — it is the rarer signal).
  if (videoUrl) return { mediaType: "video", url: videoUrl };
  if (imageUrl) return { mediaType: "image", url: imageUrl };
  return null;
}

function takenNumberOf(item: Record<string, unknown>): number | null {
  return typeof item.taken_at === "number" ? item.taken_at : null;
}

function pkOf(item: Record<string, unknown>): string | null {
  if (typeof item.pk === "string" && item.pk !== "") return item.pk;
  if (typeof item.id === "string" && item.id !== "") return item.id;
  return null;
}

/**
 * Extract the story items from a `reels_media` array (the bucket's reel list).
 * Each reel carries `items[]` and the author at `user.username`. Items without
 * a downloadable media URL are skipped (reported, never assumed). Shared by the
 * GraphQL-bucket path ({@link extractStoryItems}) and the page-document path
 * ({@link extractStoryItemsFromHtml}) — both deliver the same reel shape.
 */
function extractFromReelsMedia(
  reels: readonly unknown[],
  out: StoryItemCandidate[],
  seen: Set<string>,
): void {
  for (const reel of reels) {
    const reelRec = asRecord(reel);
    if (!reelRec) continue;
    const user = asRecord(reelRec.user);
    const author = typeof user?.username === "string" ? user.username : null;
    for (const item of asArray(reelRec.items)) {
      const itemRec = asRecord(item);
      if (!itemRec) continue;
      pushItem(out, seen, itemRec, author);
    }
  }
}

/**
 * Extract the story items from a parsed bucket response. The known shape is
 * `data.<reels_media>.reels_media[].items[]` with the author at
 * `reels_media[].user.username` (probe v9 census). If that shape yields
 * nothing, a conservative recursive search is the safety net (author unknown).
 * Items without a downloadable media URL are skipped (reported, never assumed).
 */
export function extractStoryItems(bucketJson: unknown): StoryItemCandidate[] {
  const root = asRecord(bucketJson);
  const data = asRecord(root?.data);
  const reelsMediaRoot = asRecord(data?.[REELS_MEDIA_KEY]);
  const reels = asArray(reelsMediaRoot?.reels_media);

  const out: StoryItemCandidate[] = [];
  const seen = new Set<string>();
  extractFromReelsMedia(reels, out, seen);

  // Safety net: the known shape yielded nothing — search recursively (the
  // probe's battle-tested fallback). The author is unknown in this path.
  if (out.length === 0 && root) {
    recursiveStoryItems(root, out, seen, 0);
  }
  return out;
}

function pushItem(
  out: StoryItemCandidate[],
  seen: Set<string>,
  item: Record<string, unknown>,
  author: string | null,
): void {
  const pk = pkOf(item);
  if (!pk || seen.has(pk)) return;
  const media = mediaOf(item);
  if (!media) return;
  seen.add(pk);
  out.push({
    pk,
    author,
    mediaType: media.mediaType,
    takenAt: takenNumberOf(item),
    url: media.url,
  });
}

/** Recursive fallback: collect objects that look like a story item (probe v9). */
function recursiveStoryItems(
  value: unknown,
  out: StoryItemCandidate[],
  seen: Set<string>,
  depth: number,
): void {
  if (value === null || typeof value !== "object" || depth > 12) return;
  if (Array.isArray(value)) {
    for (const child of value) recursiveStoryItems(child, out, seen, depth + 1);
    return;
  }
  const rec = value as Record<string, unknown>;
  const looksLikeItem =
    rec.product_type === "story" ||
    (typeof rec.taken_at === "number" && (rec.image_versions2 !== undefined || rec.video_versions !== undefined));
  if (looksLikeItem) {
    pushItem(out, seen, rec, null);
    return;
  }
  for (const child of Object.values(rec)) recursiveStoryItems(child, out, seen, depth + 1);
}

/* ------------------------------------------------------------------ */
// Page-document extraction (the LIVE capture source, census 2026-12-16)
/* ------------------------------------------------------------------ */

/**
 * The live story-items bucket no longer arrives as a capturable `/api/graphql`
 * response — it rides the story-viewer PAGE DOCUMENT's SSR `data-sjs` script
 * blob (probe v10, 2026-12-16). The blob is a ServerJS `require` call; the
 * bucket sits at `…__bbox.result.data.xdt_api__v1__feed__reels_media
 * .reels_media[].items[]` — the SAME reel shape {@link extractStoryItems}
 * parses, just nested inside the `require` payload. This function parses every
 * `data-sjs` blob in the page HTML and extracts the items from the first
 * `reels_media` bucket it finds.
 *
 * The nesting depth varies with the ServerJS module layout, so the search is
 * structural (find an object carrying a `reels_media` array), never a fixed
 * key path. The signed media URLs stay INTERNAL (returned for the downloader
 * only); this function never logs.
 */
export function extractStoryItemsFromHtml(html: string): StoryItemCandidate[] {
  const out: StoryItemCandidate[] = [];
  const seen = new Set<string>();
  for (const blob of dataSjsBlobs(html)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(blob);
    } catch {
      continue; // a malformed blob must not break the run
    }
    findReelsMediaBucket(parsed, out, seen, 0);
  }
  return out;
}

/**
 * Extract the bodies of every `<script … data-sjs …>` tag in an HTML string.
 * The `data-sjs` attribute marks Instagram's ServerJS JSON payloads. The
 * non-greedy body match stops at the first real `</script>`; a literal
 * `</script>` inside the JSON is escaped by Instagram as `<\/script>`, so it
 * never terminates the match early.
 */
function dataSjsBlobs(html: string): string[] {
  const blobs: string[] = [];
  const re = /<script\b[^>]*\bdata-sjs\b[^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    if (m[1]) blobs.push(m[1]);
  }
  return blobs;
}

/**
 * Recursively find the story bucket — an object carrying a `reels_media` array
 * — and extract its items (author from each reel's `user.username`). Depth is
 * capped well above the observed ServerJS nesting (~14) but bounded so a
 * pathological payload cannot hang the run.
 */
function findReelsMediaBucket(
  value: unknown,
  out: StoryItemCandidate[],
  seen: Set<string>,
  depth: number,
): void {
  if (value === null || typeof value !== "object" || depth > 30) return;
  if (Array.isArray(value)) {
    for (const child of value) findReelsMediaBucket(child, out, seen, depth + 1);
    return;
  }
  const rec = value as Record<string, unknown>;
  if (Array.isArray(rec.reels_media)) {
    extractFromReelsMedia(rec.reels_media, out, seen);
    return;
  }
  for (const child of Object.values(rec)) findReelsMediaBucket(child, out, seen, depth + 1);
}

/**
 * A SECRET-FREE structural summary of a captured bucket response — for
 * diagnosing live capture/extraction failures (the fixture cannot reproduce a
 * live structure change). It reports the SHAPE only — key NAMES and counts —
 * never any value that could be a signed URL or credential (secret scanner).
 *
 * Reading it: `captured=false` → the capture missed the bucket. `captured=true`
 * with `hasReelsMediaKey=false` → the response shape changed. `knownShapeItems>0`
 * but `extracted=0` → the items exist but carry no downloadable media / pk.
 */
export interface BucketStructure {
  /** Whether a bucket response was captured at all. */
  captured: boolean;
  /** Keys of the response's `data` object (empty when there is no `data`). */
  dataKeys: string[];
  /** Whether the known bucket root key is present under `data`. */
  hasReelsMediaKey: boolean;
  /** Number of reels in `reels_media[]`. */
  reelsCount: number;
  /** Keys of the first reel (empty when there are no reels). */
  firstReelKeys: string[];
  /** Total items across `reels_media[].items[]` (the known shape). */
  knownShapeItems: number;
  /** Keys of the first known-shape item (empty when there are none). */
  firstItemKeys: string[];
  /** Final extracted item count (what the downloader would receive). */
  extracted: number;
}

export function describeBucket(bucketJson: unknown): BucketStructure {
  const root = asRecord(bucketJson);
  const data = asRecord(root?.data);
  const reelsMediaRoot = asRecord(data?.[REELS_MEDIA_KEY]);
  const reels = asArray(reelsMediaRoot?.reels_media);

  let knownShapeItems = 0;
  for (const reel of reels) {
    knownShapeItems += asArray(asRecord(reel)?.items).length;
  }

  const firstReel = asRecord(reels[0]);
  const firstItem = asRecord(asArray(firstReel?.items)[0]);

  return {
    captured: bucketJson !== null && bucketJson !== undefined,
    dataKeys: data ? Object.keys(data) : [],
    hasReelsMediaKey: reelsMediaRoot !== null,
    reelsCount: reels.length,
    firstReelKeys: firstReel ? Object.keys(firstReel) : [],
    knownShapeItems,
    firstItemKeys: firstItem ? Object.keys(firstItem) : [],
    extracted: extractStoryItems(bucketJson).length,
  };
}

/* ------------------------------------------------------------------ */
// File naming + extension derivation
/* ------------------------------------------------------------------ */

/** Map a content-type MIME to a file extension (never assume jpeg — ADR 0024). */
const CONTENT_TYPE_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/pjpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/heif": "heif",
  "image/heic": "heic",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "video/x-m4v": "m4v",
  "video/mpeg": "mpg",
  // Voice-message audio (DM reading, ADR 0025) — the downloader keeps a
  // playable extension for the audio it fetches server-side.
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/aac": "aac",
  "audio/ogg": "ogg",
  "audio/webm": "webm",
  "audio/wav": "wav",
  "audio/opus": "opus",
};

/**
 * Derive the file extension from the ACTUAL response content-type (ADR 0024
 * addendum: one probe run's story image came back as `image/webp`, not
 * `image/jpeg` — never assume jpeg). Unknown/absent content-types fall back to
 * a media-type default.
 */
export function extensionForContentType(
  contentType: string | null,
  mediaType: "image" | "video" | "audio",
): string {
  if (contentType) {
    const mime = contentType.split(";")[0]!.trim().toLowerCase();
    const mapped = CONTENT_TYPE_EXT[mime];
    if (mapped) return mapped;
    // Unrecognized but well-formed MIME: use its subtype as the extension.
    const subtype = mime.split("/")[1];
    if (subtype && /^[a-z0-9]+$/i.test(subtype)) return subtype;
  }
  if (mediaType === "video") return "mp4";
  if (mediaType === "audio") return "m4a";
  return "jpg";
}

/** Sanitize a username (or any segment) into a safe single path segment. */
export function sanitizeFileNameSegment(segment: string): string {
  const cleaned = segment
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/^[.]+/, "")
    .slice(0, 64);
  return cleaned === "" ? "unknown" : cleaned;
}

/**
 * The deterministic temp file name for an item: `<author>-<mediaType>-<pk>.<ext>`.
 * The author keeps multi-target runs readable; the pk is globally unique, so
 * names never collide within a run.
 */
export function storyFileName(
  item: Pick<StoryItemCandidate, "author" | "mediaType" | "pk">,
  ext: string,
): string {
  const author = item.author ? sanitizeFileNameSegment(item.author) : "unknown";
  return `${author}-${item.mediaType}-${item.pk}.${ext}`;
}

/* ------------------------------------------------------------------ */
// Server-side download to a per-run temp folder
/* ------------------------------------------------------------------ */

export interface DownloadStoryOptions {
  /** Injectable fetch (tests point it at a local server); default: global fetch. */
  readonly fetchImpl?: typeof fetch;
  /** Refuse downloads larger than this (bytes); default 100 MiB. */
  readonly maxBytes?: number;
  /** Per-request timeout (milliseconds); default 30s. */
  readonly timeoutMs?: number;
}

const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Download every story item to `tempDir` (created 0700 if absent), fetching
 * each signed URL SERVER-SIDE (Bun fetch, no browser — feasibility §5.8 proved
 * a server-side fetch of a captured media URL returns 200). The extension is
 * derived from the actual content-type. Failures are reported per item, never
 * thrown — a run with one bad item still delivers the rest, and the bad item
 * is surfaced honestly (spec: no assumed success).
 *
 * The signed URL never appears in any outcome or error (secret scanner).
 */
export async function downloadStoryItems(
  items: readonly StoryItemCandidate[],
  tempDir: string,
  options: DownloadStoryOptions = {},
): Promise<StoryDownloadOutcome[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  mkdirSync(tempDir, { recursive: true, mode: 0o700 });

  const outcomes: StoryDownloadOutcome[] = [];
  for (const item of items) {
    outcomes.push(await downloadOne(item, tempDir, fetchImpl, maxBytes, timeoutMs));
  }
  return outcomes;
}

async function downloadOne(
  item: StoryItemCandidate,
  tempDir: string,
  fetchImpl: typeof fetch,
  maxBytes: number,
  timeoutMs: number,
): Promise<StoryDownloadOutcome> {
  const base = { pk: item.pk, author: item.author, mediaType: item.mediaType, takenAt: item.takenAt };
  const controller = new AbortController();
  // The timeout covers the WHOLE download (fetch + body read). Clearing it as
  // soon as the headers resolve left a stalled body read unbounded — a slow or
  // stalled video could hang the run forever (the broker has no request
  // timeout, so a hung agent never reports back). The abort signal is what
  // bounds the body, so the timer must stay armed until the body is read.
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(item.url, { signal: controller.signal });
    if (!response.ok) {
      return { ok: false, ...base, error: `media fetch returned HTTP ${response.status}` };
    }
    const contentType = response.headers.get("content-type");
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      return { ok: false, ...base, error: `media exceeds the ${maxBytes} byte limit` };
    }
    if (buffer.byteLength === 0) {
      return { ok: false, ...base, error: "media fetch returned an empty body" };
    }
    const ext = extensionForContentType(contentType, item.mediaType);
    const fileName = storyFileName(item, ext);
    const tempPath = join(tempDir, fileName);
    writeFileSync(tempPath, Buffer.from(buffer), { mode: 0o600 });
    return { ok: true, ...base, tempPath, bytes: buffer.byteLength, contentType };
  } catch (error) {
    // The reason is reported WITHOUT the signed URL (secret scanner).
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, ...base, error: redactUrl(reason).slice(0, 200) };
  } finally {
    clearTimeout(timer);
  }
}

/** Strip any URL (and its query) from a message so a signed URL can't leak. */
function redactUrl(message: string): string {
  return message.replace(/https?:\/\/\S+/g, "[url redacted]");
}
