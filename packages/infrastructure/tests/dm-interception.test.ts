import { describe, expect, test } from "bun:test";

import {
  RELAY_FLAG_PREFIX,
  classifyGqlRequest,
  isReceiptBody,
  parseGqlBody,
  parseGqlVariables,
} from "../src/browser/dm-interception";

/**
 * Unit tests for the DM read-receipt interception match/abort logic
 * (ADR 0025; task 3.2). The bodies below reproduce the request shapes
 * captured by the Phase 0 probe (2026-12-18, feasibility §5.9):
 *
 *  - the two read-receipt mutations, both carrying EXACTLY {data, metadata}
 *    (after relay-flag stripping):
 *      - xig_direct_item_seen_mutation_with_slide_messaging_response
 *        (data = {item_id, message_id})
 *      - xig_direct_mark_read_id_validation (data = {message_id,
 *        message_timestamp_ms})
 *  - the thread-messages query (get_slide_thread_nullable), carrying
 *    {thread_fbid, min_uq_seq_id} + the relay flag
 *    __relay_internal__pv__IGDHideSeenWhenReadReceiptsOffGKrelayprovider —
 *    whose NAME contains "Seen"/"ReadReceipts". This MUST NOT match (the
 *    first probe run's bug: raw-substring markers aborted it 48×).
 *
 * The classification is STRUCTURAL (variable key names), never by doc_id —
 * these tests pin that contract, including the doc_id-independence and the
 * relay-flag stripping.
 */

const enc = (vars: unknown) => `variables=${encodeURIComponent(JSON.stringify(vars))}`;

// Receipt mutation 1: xig_direct_item_seen_mutation_with_slide_messaging_response
// (data = {item_id, message_id}, metadata). doc_id 27399783383056109.
const RECEIPT_1_BODY = `doc_id=27399783383056109&${enc({
  data: { item_id: "12345678901234567_123", message_id: "123" },
  metadata: {},
})}`;

// Receipt mutation 2: xig_direct_mark_read_id_validation
// (data = {message_id, message_timestamp_ms}, metadata). doc_id 35211594988486314.
const RECEIPT_2_BODY = `doc_id=35211594988486314&${enc({
  data: { message_id: "123", message_timestamp_ms: "1797620000000" },
  metadata: {},
})}`;

// The thread-messages query (get_slide_thread_nullable) — the capture source
// that MUST pass through. Carries the "Seen"/"ReadReceipts" relay flag.
const MESSAGES_QUERY_BODY = `doc_id=29373939912287140&${enc({
  thread_fbid: "12345678901234567",
  min_uq_seq_id: "0",
  __relay_internal__pv__IGDHideSeenWhenReadReceiptsOffGKrelayprovider: true,
})}`;

// An unrelated GraphQL POST (one of the ~100 per run that must pass through).
const OTHER_BODY = `doc_id=28939180542359933&${enc({ foo: "bar" })}`;

describe("classifyGqlRequest", () => {
  test("aborts receipt mutation 1 (item_seen, data={item_id,message_id})", () => {
    expect(classifyGqlRequest("POST", RECEIPT_1_BODY)).toBe("receipt");
  });

  test("aborts receipt mutation 2 (mark_read_id_validation)", () => {
    expect(classifyGqlRequest("POST", RECEIPT_2_BODY)).toBe("receipt");
  });

  test("NEVER aborts the thread-messages query (the first run's bug)", () => {
    // The messages query carries the IGDHideSeenWhenReadReceiptsOff relay flag
    // whose NAME contains "Seen"/"ReadReceipts" — a raw-substring marker would
    // match it. Structural matching must let it through (it is the capture
    // source).
    expect(classifyGqlRequest("POST", MESSAGES_QUERY_BODY)).toBe("other");
  });

  test("lets unrelated GraphQL POSTs through", () => {
    expect(classifyGqlRequest("POST", OTHER_BODY)).toBe("other");
  });

  test("classification is doc_id-independent (structural matching)", () => {
    // A hardcoded doc_id would silently break the block. Every doc_id must
    // classify the same way.
    const renamed1 = RECEIPT_1_BODY.replace("27399783383056109", "99999999999999999");
    const renamed2 = RECEIPT_2_BODY.replace("35211594988486314", "11111111111111111");
    expect(classifyGqlRequest("POST", renamed1)).toBe("receipt");
    expect(classifyGqlRequest("POST", renamed2)).toBe("receipt");
    // The messages query's doc_id must not matter either.
    const renamedMq = MESSAGES_QUERY_BODY.replace("29373939912287140", "22222222222222222");
    expect(classifyGqlRequest("POST", renamedMq)).toBe("other");
  });

  test("never intercepts a non-POST, even one carrying the receipt shape", () => {
    expect(classifyGqlRequest("GET", RECEIPT_1_BODY)).toBe("other");
    expect(classifyGqlRequest("PUT", RECEIPT_1_BODY)).toBe("other");
    expect(classifyGqlRequest("DELETE", RECEIPT_1_BODY)).toBe("other");
  });

  test("a missing or empty body is never intercepted", () => {
    expect(classifyGqlRequest("POST", null)).toBe("other");
    expect(classifyGqlRequest("POST", undefined)).toBe("other");
    expect(classifyGqlRequest("POST", "")).toBe("other");
  });
});

describe("isReceiptBody", () => {
  test("matches the {data, metadata} pair", () => {
    expect(isReceiptBody(RECEIPT_1_BODY)).toBe(true);
    expect(isReceiptBody(RECEIPT_2_BODY)).toBe(true);
  });

  test("strips relay flags before matching (a receipt + a relay flag still matches)", () => {
    const withFlag = `doc_id=1&${enc({
      data: { item_id: "x", message_id: "y" },
      metadata: {},
      __relay_internal__pv__SomeFlagrelayprovider: true,
    })}`;
    expect(isReceiptBody(withFlag)).toBe(true);
  });

  test("does NOT match the messages query (relay flag stripped → 2 non-data/metadata keys)", () => {
    expect(isReceiptBody(MESSAGES_QUERY_BODY)).toBe(false);
  });

  test("does NOT match a data-only or metadata-only body", () => {
    expect(isReceiptBody(enc({ data: { x: 1 } }))).toBe(false);
    expect(isReceiptBody(enc({ metadata: {} }))).toBe(false);
  });

  test("does NOT match a body with extra keys beyond data+metadata", () => {
    // The validated signature is EXACTLY {data, metadata} — an extra key means
    // it is not one of the two receipt mutations.
    expect(isReceiptBody(enc({ data: { x: 1 }, metadata: {}, extra: true }))).toBe(false);
  });

  test("a malformed variables field is never a receipt", () => {
    expect(isReceiptBody("doc_id=1&variables=%E0%A4%A")).toBe(false);
    expect(isReceiptBody("doc_id=1&variables=notjson")).toBe(false);
    expect(isReceiptBody("doc_id=1")).toBe(false);
  });
});

describe("parseGqlVariables", () => {
  test("parses the variables object", () => {
    const vars = parseGqlVariables(RECEIPT_1_BODY);
    expect(vars).not.toBeNull();
    expect(vars && "data" in vars && "metadata" in vars).toBe(true);
  });

  test("returns null for a missing, malformed, or non-object variables field", () => {
    expect(parseGqlVariables(null)).toBeNull();
    expect(parseGqlVariables("")).toBeNull();
    expect(parseGqlVariables("doc_id=1")).toBeNull();
    expect(parseGqlVariables("doc_id=1&variables=%E0%A4%A")).toBeNull();
    expect(parseGqlVariables(`doc_id=1&${enc([1, 2, 3])}`)).toBeNull(); // array
  });
});

describe("parseGqlBody", () => {
  test("extracts doc_id and decoded variables from a receipt body", () => {
    const info = parseGqlBody(RECEIPT_1_BODY);
    expect(info.doc_id).toBe("27399783383056109");
    expect(info.vars).toContain("item_id");
    expect(info.vars).toContain("message_id");
  });

  test("returns nulls for a missing, empty, or null body", () => {
    expect(parseGqlBody(null)).toEqual({ doc_id: null, vars: null });
    expect(parseGqlBody(undefined)).toEqual({ doc_id: null, vars: null });
    expect(parseGqlBody("")).toEqual({ doc_id: null, vars: null });
  });

  test("truncates variables to 300 chars", () => {
    const longVars = "x".repeat(500);
    const info = parseGqlBody(`doc_id=1&variables=${encodeURIComponent(longVars)}`);
    expect(info.vars).toHaveLength(300);
  });

  test("survives malformed percent-encoding without throwing", () => {
    const info = parseGqlBody("doc_id=1&variables=%E0%A4%A");
    expect(info.doc_id).toBe("1");
    expect(info.vars).toBe("%E0%A4%A");
  });

  test("does not confuse doc_id with other form fields", () => {
    const body = `not_doc_id=999&doc_id=27399783383056109&${enc({ data: {}, metadata: {} })}`;
    expect(parseGqlBody(body).doc_id).toBe("27399783383056109");
  });
});

describe("RELAY_FLAG_PREFIX", () => {
  test("is the relay-flag marker the probe gotcha turns on", () => {
    expect(RELAY_FLAG_PREFIX).toBe("__relay_internal");
  });
});