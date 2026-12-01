/**
 * Timestamp handling.
 *
 * Convention: all persistent timestamps are ISO-8601 UTC strings with
 * millisecond precision and a trailing "Z" (e.g. "2026-11-13T10:30:00.000Z").
 * They sort lexicographically in the same order they sort chronologically,
 * which keeps SQLite TEXT columns queryable without conversion.
 */

const ISO_8601_MILLIS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Current time as an ISO-8601 UTC millisecond string. */
export function nowIso(): string {
  return new Date().toISOString();
}

/** Formats a Date as an ISO-8601 UTC millisecond string. */
export function toIso(date: Date): string {
  if (Number.isNaN(date.getTime())) {
    throw new Error("toIso: invalid date");
  }
  return date.toISOString();
}

/** Validates that a string is an ISO-8601 UTC millisecond timestamp. */
export function isValidIso(value: string): boolean {
  if (!ISO_8601_MILLIS.test(value)) return false;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  // The Date constructor silently normalizes impossible calendar dates
  // ("2026-02-30" becomes March 2), so only accept strings that
  // round-trip exactly through serialization.
  return date.toISOString() === value;
}

/** Parses an ISO-8601 timestamp, throwing on invalid input. */
export function fromIso(value: string): Date {
  if (!isValidIso(value)) {
    throw new Error(`Invalid ISO-8601 UTC timestamp: ${value}`);
  }
  return new Date(value);
}

/** Formats an epoch-millisecond number as an ISO-8601 UTC string. */
export function fromEpochMs(millis: number): string {
  return toIso(new Date(millis));
}

/** Parses an ISO-8601 timestamp to epoch milliseconds. */
export function toEpochMs(value: string): number {
  return fromIso(value).getTime();
}
