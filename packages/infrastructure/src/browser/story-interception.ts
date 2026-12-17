/**
 * Structural request classification for the experimental story-viewing block
 * (ADR 0024; specs `story-viewing` + `browser-agent`). Pure functions — no
 * Playwright, no side effects — so the match/abort logic is unit-testable
 * against the captured request shapes (Phase 0 probe v9, 2026-12-15/16).
 *
 * The view-receipt is a player-driven GraphQL mutation; the story-items bucket
 * is a separate GraphQL query. Both are POSTs to `/api/graphql`. They are
 * matched STRUCTURALLY, never by doc_id: probe v9 proved the bucket query's
 * doc_id is UNSTABLE across runs (`39989351314045574` → `29740604962242354` →
 * `29794010376906065`), so a hardcoded doc_id would silently break the
 * capture. The record mutation's doc_id (`26234228992942885`) was stable
 * across all runs, but structural matching is the robust pattern for both.
 *
 * This is the FIRST request-interception behavior in the agent. It is scoped
 * strictly to an opted-in, consented `story-viewing` run and authorizes no
 * stealth / fingerprint spoofing / proxy rotation / challenge bypass.
 */

/** The record mutation's variables carry this key (probe v9). */
export const RECORD_MARKER = "viewSeenAt";
/** The bucket query's variables carry this key (probe v9). */
export const BUCKET_MARKER = "reel_ids_arr";

/** A GraphQL form body's doc_id + a short, secret-free view of its variables. */
export interface GqlBodyInfo {
  doc_id: string | null;
  vars: string | null;
}

/** What the interception handler does with a request. */
export type GqlDecision = "record" | "bucket" | "other";

/**
 * Classify a request for the interception handler:
 *  - `"record"`: the view-record mutation → abort it.
 *  - `"bucket"`: the story-items bucket query → let it through (captured).
 *  - `"other"`:  anything else → let it through.
 * Only POST bodies are classified; a non-POST is `"other"`.
 */
export function classifyGqlRequest(method: string, body: string | null | undefined): GqlDecision {
  if (method !== "POST") return "other";
  const b = body ?? "";
  if (b.includes(RECORD_MARKER)) return "record";
  if (b.includes(BUCKET_MARKER)) return "bucket";
  return "other";
}

/**
 * Pull doc_id + a short, secret-free view of the variables out a GraphQL
 * form body (`application/x-www-form-urlencoded`). Returns `{ doc_id, vars }`,
 * either `null` when absent. `vars` is truncated so it can never carry a
 * signed URL or credential into a log or a report.
 */
export function parseGqlBody(body: string | null | undefined): GqlBodyInfo {
  if (!body) return { doc_id: null, vars: null };
  const docMatch = body.match(/(?:^|&)doc_id=([^&]*)/);
  const doc = docMatch?.[1] ?? null;
  let vars: string | null = null;
  const varsMatch = body.match(/(?:^|&)variables=([^&]*)/);
  if (varsMatch?.[1]) {
    try {
      vars = decodeURIComponent(varsMatch[1]).slice(0, 300);
    } catch {
      vars = varsMatch[1].slice(0, 300);
    }
  }
  return { doc_id: doc, vars };
}
