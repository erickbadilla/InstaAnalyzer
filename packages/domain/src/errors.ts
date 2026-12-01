/**
 * Base class for domain errors. Domain errors represent violations of
 * business invariants (invalid usernames, malformed identities, impossible
 * operations). They carry no framework, transport, or persistence concerns.
 */
export abstract class DomainError extends Error {
  constructor(
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class InvalidUsernameError extends DomainError {
  constructor(
    readonly input: string,
    reason: string,
  ) {
    super(`Invalid Instagram username "${truncate(input)}": ${reason}`, {
      input: truncate(input),
      reason,
    });
  }
}

function truncate(value: string): string {
  return value.length > 64 ? `${value.slice(0, 61)}...` : value;
}
