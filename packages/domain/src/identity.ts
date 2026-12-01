import { err, ok } from "@instaanalyzer/shared";
import type { Result } from "@instaanalyzer/shared";

import { InvalidUsernameError } from "./errors";

/**
 * Normalization of Instagram usernames.
 *
 * Instagram rules (per Meta's account documentation):
 *  - 1 to 30 characters.
 *  - Letters (a-z), digits (0-9), periods (.) and underscores (_).
 *  - Case-insensitive; usernames are compared lowercased.
 *
 * We validate the documented core rules deliberately leniently (length,
 * charset, no leading period, no consecutive periods). Importing a user's
 * own data must not reject a username that Instagram itself granted, so
 * anything beyond the documented rules is accepted rather than dropped.
 *
 * IMPORTANT: usernames are mutable. They are a *display* identity, not a
 * stable key. Use {@link ProfileId} for anything that must survive a rename.
 */

const USERNAME_PATTERN = /^[a-z0-9._]+$/;
const MIN_LENGTH = 1;
const MAX_LENGTH = 30;

/** Lowercases and trims a raw username, stripping a leading "@" if present. */
export function normalizeUsername(input: string): string {
  let value = input.trim().toLowerCase();
  if (value.startsWith("@")) {
    value = value.slice(1);
  }
  return value;
}

/** Validates a *normalized* username against Instagram's rules. */
export function isWellFormedUsername(username: string): boolean {
  if (
    username.length < MIN_LENGTH ||
    username.length > MAX_LENGTH ||
    !USERNAME_PATTERN.test(username)
  ) {
    return false;
  }
  if (username.startsWith(".")) return false;
  if (username.includes("..")) return false;
  return true;
}

/**
 * A normalized Instagram username as a value object.
 * Two instances are equal iff their normalized values are equal.
 */
export class ProfileUsername {
  private constructor(readonly value: string) {}

  /**
   * Parses untrusted input (user input, import files, web pages).
   * Fails (rather than throwing) on invalid usernames.
   */
  static parse(input: string): Result<ProfileUsername, InvalidUsernameError> {
    const normalized = normalizeUsername(input);
    if (isWellFormedUsername(normalized)) {
      return ok(new ProfileUsername(normalized));
    }
    return err(new InvalidUsernameError(input, "does not satisfy Instagram username rules"));
  }

  /**
   * Reconstructs from a value already known to satisfy the invariant
   * (e.g. a row read from the database, which validated on write).
   */
  static fromTrusted(value: string): ProfileUsername {
    return new ProfileUsername(value);
  }

  equals(other: ProfileUsername): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}

/**
 * Stable identity for a profile, independent of username renames.
 *
 * Instagram's data exports include a numeric platform identifier (`pk`).
 * Where one is available we key profiles by it (`ig:<pk>`); otherwise we
 * fall back to the normalized username (`un:<username>`), accepting the
 * rename-duplication risk that fallback implies. The prefix makes the
 * provenance explicit and prevents the two schemes from colliding.
 */
export class ProfileId {
  private constructor(readonly value: string) {}

  /** Builds a stable id from a platform pk when present, else the username. */
  static forExportRecord(pk: string | number | null | undefined, username: string): ProfileId {
    const trimmed = typeof pk === "number" ? String(pk) : pk?.trim();
    if (trimmed && /^\d+$/.test(trimmed) && trimmed.length <= 19) {
      return new ProfileId(`ig:${trimmed}`);
    }
    const parsed = ProfileUsername.parse(username);
    if (parsed.ok) {
      return new ProfileId(`un:${parsed.value.value}`);
    }
    // Last resort: keep the record with the normalized (lowercased) username
    // so the import can proceed; the row is flagged by its provenance.
    return new ProfileId(`un:${normalizeUsername(username)}`);
  }

  /** Reconstructs an id previously validated (database row, domain operation). */
  static fromTrusted(value: string): ProfileId {
    return new ProfileId(value);
  }

  /** True when this id comes from a platform identifier rather than a name. */
  get isStable(): boolean {
    return this.value.startsWith("ig:");
  }

  equals(other: ProfileId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
