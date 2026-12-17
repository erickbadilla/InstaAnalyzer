import { describe, expect, test } from "bun:test";

import {
  BUCKET_MARKER,
  RECORD_MARKER,
  classifyGqlRequest,
  parseGqlBody,
} from "../src/browser/story-interception";

/**
 * Unit tests for the story-viewing interception match/abort logic
 * (ADR 0024; task 3.1). The bodies below reproduce the request shapes
 * captured by the Phase 0 probe v9 (2026-12-15/16, feasibility §5.8):
 *
 *  - the view-record mutation: POST /api/graphql, doc_id 26234228992942885
 *    (stable across all probe runs), variables carrying `viewSeenAt`;
 *  - the story-items bucket query: POST /api/graphql, doc_id UNSTABLE
 *    (39989351314045574 → 29740604962242354 → 29794010376906065 across
 *    runs), variables carrying `reel_ids_arr`;
 *  - ~22 other GraphQL POSTs per run, none carrying either marker.
 *
 * The classification is STRUCTURAL (marker in the body), never by doc_id —
 * these tests pin that contract, including the doc_id-independence of the
 * bucket classification.
 */

// The record mutation's variables (header census: reelId, reelMediaId,
// reelMediaOwnerId, reelMediaTakenAt, viewSeenAt), form-urlencoded.
const RECORD_VARS = JSON.stringify({
  reelId: "17895651234567890",
  reelMediaId: "3456789012345678901",
  reelMediaOwnerId: "1234567890",
  reelMediaTakenAt: 1797389400,
  viewSeenAt: 1797389705,
});
const RECORD_BODY = `doc_id=26234228992942885&variables=${encodeURIComponent(RECORD_VARS)}`;

// The bucket query's variables (reel_ids_arr:[uid]) for a given doc_id.
const bucketBody = (docId: string) =>
  `doc_id=${docId}&variables=${encodeURIComponent(JSON.stringify({ reel_ids_arr: ["1234567890"] }))}`;

// An unrelated GraphQL POST (one of the ~22 per run that must pass through).
const OTHER_BODY = `doc_id=28939180542359933&variables=${encodeURIComponent(JSON.stringify({ foo: "bar" }))}`;

describe("classifyGqlRequest", () => {
  test("aborts the view-record mutation (viewSeenAt marker)", () => {
    expect(classifyGqlRequest("POST", RECORD_BODY)).toBe("record");
  });

  test("lets the story-items bucket query through (reel_ids_arr marker)", () => {
    expect(classifyGqlRequest("POST", bucketBody("29794010376906065"))).toBe("bucket");
  });

  test("lets unrelated GraphQL POSTs through", () => {
    expect(classifyGqlRequest("POST", OTHER_BODY)).toBe("other");
  });

  test("classification is doc_id-independent (structural matching)", () => {
    // Probe v9 observed three different bucket doc_ids across runs; a
    // hardcoded doc_id would silently break the capture. Every observed
    // doc_id must classify the same way.
    for (const docId of ["39989351314045574", "29740604962242354", "29794010376906065"]) {
      expect(classifyGqlRequest("POST", bucketBody(docId))).toBe("bucket");
    }
    // The record's doc_id was stable, but the classification must not
    // depend on it either.
    const renamedRecord = RECORD_BODY.replace("26234228992942885", "99999999999999999");
    expect(classifyGqlRequest("POST", renamedRecord)).toBe("record");
  });

  test("never intercepts a non-POST, even one carrying the record marker", () => {
    expect(classifyGqlRequest("GET", RECORD_BODY)).toBe("other");
    expect(classifyGqlRequest("PUT", RECORD_BODY)).toBe("other");
    expect(classifyGqlRequest("DELETE", RECORD_BODY)).toBe("other");
  });

  test("a missing or empty body is never intercepted", () => {
    expect(classifyGqlRequest("POST", null)).toBe("other");
    expect(classifyGqlRequest("POST", undefined)).toBe("other");
    expect(classifyGqlRequest("POST", "")).toBe("other");
  });

  test("the record marker wins when a body carries both markers", () => {
    // Defensive: the record is the one that must be aborted; a body that
    // somehow carries both is treated as the record, never as a bucket.
    const both = `doc_id=26234228992942885&variables=${encodeURIComponent(
      JSON.stringify({ viewSeenAt: 1, reel_ids_arr: ["1"] }),
    )}`;
    expect(classifyGqlRequest("POST", both)).toBe("record");
  });

  test("the markers are the probe-captured variable keys", () => {
    expect(RECORD_MARKER).toBe("viewSeenAt");
    expect(BUCKET_MARKER).toBe("reel_ids_arr");
  });
});

describe("parseGqlBody", () => {
  test("extracts doc_id and decoded variables from the record body", () => {
    const info = parseGqlBody(RECORD_BODY);
    expect(info.doc_id).toBe("26234228992942885");
    expect(info.vars).toContain("viewSeenAt");
    expect(info.vars).toContain("1797389705");
  });

  test("extracts doc_id and decoded variables from the bucket body", () => {
    const info = parseGqlBody(bucketBody("29794010376906065"));
    expect(info.doc_id).toBe("29794010376906065");
    expect(info.vars).toContain("reel_ids_arr");
  });

  test("returns nulls for a missing, empty, or null body", () => {
    expect(parseGqlBody(null)).toEqual({ doc_id: null, vars: null });
    expect(parseGqlBody(undefined)).toEqual({ doc_id: null, vars: null });
    expect(parseGqlBody("")).toEqual({ doc_id: null, vars: null });
  });

  test("returns null doc_id / vars when the fields are absent", () => {
    expect(parseGqlBody("foo=bar")).toEqual({ doc_id: null, vars: null });
    expect(parseGqlBody("doc_id=123")).toEqual({ doc_id: "123", vars: null });
    expect(parseGqlBody("variables=abc")).toEqual({ doc_id: null, vars: "abc" });
  });

  test("truncates variables to 300 chars (no signed URL can ride along)", () => {
    const longVars = "x".repeat(500);
    const body = `doc_id=1&variables=${encodeURIComponent(longVars)}`;
    const info = parseGqlBody(body);
    expect(info.vars).toHaveLength(300);
    expect(info.vars).toBe("x".repeat(300));
  });

  test("survives malformed percent-encoding without throwing", () => {
    // A truncated/invalid escape sequence makes decodeURIComponent throw;
    // the parser must fall back to the raw slice, never crash the handler.
    const body = "doc_id=1&variables=%E0%A4%A";
    const info = parseGqlBody(body);
    expect(info.doc_id).toBe("1");
    expect(info.vars).toBe("%E0%A4%A");
  });

  test("does not confuse doc_id with other form fields", () => {
    // doc_id must anchor on a field boundary (^ or &), not a substring.
    const body = `not_doc_id=999&doc_id=26234228992942885&variables=${encodeURIComponent(RECORD_VARS)}`;
    expect(parseGqlBody(body).doc_id).toBe("26234228992942885");
  });
});