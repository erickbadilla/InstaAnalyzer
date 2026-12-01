/**
 * ULID (Universally Unique Lexicographically Sortable Identifier) generation.
 *
 * 26 characters of Crockford base32: 48 bits of millisecond timestamp followed
 * * by 80 bits of cryptographic randomness. Sortable chronologically when
 * compared as strings, collision-resistant for local use.
 *
 * Uses Web Crypto (`crypto.getRandomValues`) — no Node.js APIs.
 */

const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CROCKFORD_LOOKUP = new Map<string, number>();
for (let i = 0; i < CROCKFORD_ALPHABET.length; i++) {
  CROCKFORD_LOOKUP.set(CROCKFORD_ALPHABET[i]!, i);
}

/** Generates a new ULID for the given timestamp (defaults to now). */
export function generateId(now: number = Date.now()): string {
  if (!Number.isInteger(now) || now < 0) {
    throw new Error("generateId: timestamp must be a non-negative integer of milliseconds");
  }
  const bytes = new Uint8Array(10);
  globalThis.crypto.getRandomValues(bytes);

  // Accumulate the 80 random bits first, then place the timestamp above them.
  // (Shifting the *combined* value per byte would push the timestamp out of
  // the 128-bit value and the encoding window would see pure randomness.)
  let random = 0n;
  for (const byte of bytes) {
    random = (random << 8n) | BigInt(byte);
  }
  const value = (BigInt(now) << 80n) | random;

  let id = "";
  for (let i = 25; i >= 0; i--) {
    id += CROCKFORD_ALPHABET[Number((value >> BigInt(i * 5)) & 31n)];
  }
  return id;
}

/** Validates a 26-character Crockford base32 identifier. */
export function isValidId(value: string): boolean {
  if (value.length !== 26) return false;
  const upper = value.toUpperCase();
  for (const char of upper) {
    if (CROCKFORD_LOOKUP.get(char) === undefined) return false;
  }
  return true;
}

/** Compares two ULIDs chronologically (-1, 0, 1). Relies on stable encoding. */
export function compareIds(a: string, b: string): -1 | 0 | 1 {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Extracts the original millisecond timestamp from a ULID. */
export function timestampOf(id: string): number {
  if (!isValidId(id)) {
    throw new Error(`timestampOf: not a valid identifier: ${id}`);
  }
  let time = 0n;
  for (let i = 0; i < 10; i++) {
    time = (time << 5n) | BigInt(CROCKFORD_LOOKUP.get(id[i]!.toUpperCase()) ?? 0);
  }
  return Number(time);
}
