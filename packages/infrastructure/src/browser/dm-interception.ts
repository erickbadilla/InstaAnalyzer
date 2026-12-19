/**
 * Structural request classification for the experimental DM read-receipt block
 * (ADR 0025; specs `dm-reading` + `browser-agent`). Pure functions — no
 * Playwright, no side effects — so the match/abort logic is unit-testable
 * against the captured request shapes (Phase 0 probe, 2026-12-18).
 *
 * The Direct "Seen" read-receipt is TWO GraphQL mutations fired when a thread
 * with unread messages opens:
 *   - xig_direct_item_seen_mutation_with_slide_messaging_response
 *   - xig_direct_mark_read_id_validation
 * They are matched STRUCTURALLY, never by doc_id: both carry EXACTLY the
 * variable pair {data, metadata} once __relay_internal__* relay flags are
 * stripped — a distinctive signature (no other Direct request in the probe
 * capture uses that pair).
 *
 * GOTCHA (the first probe run's bug): the thread-messages query carries the
 * relay flag __relay_internal__pv__IGDHideSeenWhenReadReceiptsOffGKrelayprovider
 * whose NAME contains "Seen"/"ReadReceipts". Raw-substring markers matched it
 * and aborted the MESSAGES QUERY (48×) instead of the receipt. Relay flags
 * MUST be stripped before matching, and the messages query must never be
 * flagged.
 *
 * This EXTENDS the request-interception carve-out (ADR 0024) to dm-reading. It
 * is scoped strictly to an opted-in, consented `dm-reading` run and authorizes
 * no stealth / fingerprint spoofing / proxy rotation / challenge bypass.
 */

/** Relay feature-flag variables are stripped before matching (probe gotcha). */
export const RELAY_FLAG_PREFIX = "__relay_internal";

/** A GraphQL form body's doc_id + a short, secret-free view of its variables. */
export interface GqlBodyInfo {
  doc_id: string | null;
  vars: string | null;
}

/** What the interception handler does with a request. */
export type GqlDecision = "receipt" | "other";

/**
 * Parse the `variables` object out a GraphQL form body
 * (`application/x-www-form-urlencoded`). Returns null when absent, malformed,
 * or not a plain object. Never throws.
 */
export function parseGqlVariables(body: string | null | undefined): Record<string, unknown> | null {
  if (!body) return null;
  const m = body.match(/(?:^|&)variables=([^&]*)/);
  if (!m) return null;
  try {
    const parsed: unknown = JSON.parse(decodeURIComponent(m[1]!));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Does a GraphQL body carry a Direct read-receipt mutation? Matched
 * STRUCTURALLY on the parsed variable KEY NAMES — never a doc_id, never a
 * raw-body substring. The receipt mutations carry exactly {data, metadata}
 * (after stripping __relay_internal__* flags); the thread-messages query
 * carries {thread_fbid, min_uq_seq_id} + a relay flag and must NOT match.
 */
export function isReceiptBody(body: string | null | undefined): boolean {
  const vars = parseGqlVariables(body);
  if (!vars) return false;
  const realKeys = Object.keys(vars).filter((k) => !k.startsWith(RELAY_FLAG_PREFIX));
  return realKeys.length === 2 && realKeys.includes("data") && realKeys.includes("metadata");
}

/**
 * Classify a request for the interception handler:
 *  - `"receipt"`: a Direct read-receipt mutation → abort it.
 *  - `"other"`:   anything else → let it through.
 * Only POST bodies are classified; a non-POST is `"other"`.
 */
export function classifyGqlRequest(method: string, body: string | null | undefined): GqlDecision {
  if (method !== "POST") return "other";
  return isReceiptBody(body) ? "receipt" : "other";
}

/**
 * Pull doc_id + a short, secret-free view of the variables out a GraphQL
 * form body. Returns `{ doc_id, vars }`, either `null` when absent. `vars` is
 * truncated so it can never carry a credential into a log or a report. (The
 * receipt mutations' variables carry item/message ids — never message text,
 * which lives in the RESPONSE, not the request.)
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