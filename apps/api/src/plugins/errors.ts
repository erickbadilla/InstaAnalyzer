import { Elysia } from "elysia";

import { ApplicationError, type ApplicationErrorCode } from "@instaanalyzer/application";
import { InvalidOperationTransitionError } from "@instaanalyzer/domain";

import { SecurityRejection } from "./security";

/**
 * Consistent, safe error mapping (spec §21).
 *
 * - Application errors map to stable codes + appropriate statuses.
 * - Validation failures surface the failed fields, never raw input dumps.
 * - Unknown errors produce a generic 500: no stack traces, no internal
 *   paths, no credential material ever reaches the client.
 */

interface MappedError {
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

const APPLICATION_ERROR_STATUS: Record<ApplicationErrorCode, number> = {
  ACCOUNT_NOT_FOUND: 404,
  ACCOUNT_IN_USE: 409,
  PROFILE_NOT_FOUND: 404,
  INVALID_USERNAME: 400,
  INVALID_IMPORT_DATA: 400,
  RELATIONSHIP_SNAPSHOT_NOT_FOUND: 404,
  BROWSER_SESSION_UNAVAILABLE: 503,
  BROWSER_NOT_LOGGED_IN: 409,
  BROWSER_RESTRICTED: 409,
  BROWSER_COLLECT_FAILED: 502,
  PRIVACY_SELECTION_INCOMPLETE: 422,
  PRIVACY_LIST_LIMIT_EXCEEDED: 422,
  PRIVACY_LIST_NOT_FOUND: 404,
  OPERATION_NOT_FOUND: 404,
  OPERATION_INTERRUPTED: 409,
  OPERATION_CONFLICT: 409,
  DATABASE_ERROR: 500,
  EXTERNAL_VERIFICATION_UNAVAILABLE: 503,
  STORY_VIEWING_NOT_ENABLED: 409,
  STORY_VIEWING_CONSENT_REQUIRED: 409,
  DM_READING_NOT_ENABLED: 409,
  DM_READING_CONSENT_REQUIRED: 409,
  INVALID_DM_THREAD_ID: 400,
  DM_MESSAGE_NOT_FOUND: 404,
  DM_MESSAGE_PATH_FORBIDDEN: 403,
  STORY_TRAY_NO_FOLLOWINGS_SNAPSHOT: 409,
  STORY_MEDIA_NOT_FOUND: 404,
  STORY_MEDIA_PATH_FORBIDDEN: 403,
  STORY_MEDIA_INVALID_DESTINATION: 400,
  STORY_MEDIA_FOLDER_PICKER_UNAVAILABLE: 503,
  AVATAR_NOT_FOUND: 404,
  AVATAR_PATH_FORBIDDEN: 403,
  PAIRING_TOKEN_INVALID: 400,
  PAIRING_TOKEN_EXPIRED: 410,
  REMOTE_ACCESS_NOT_AVAILABLE: 409,
  REMOTE_ACCESS_SERVE_FAILED: 502,
  PUSH_SUBSCRIPTION_INVALID: 400,
  TRACKED_TARGET_NOT_FOUND: 404,
  TRACKED_SNAPSHOT_NOT_FOUND: 404,
  TRACKED_SCAN_FAILED: 502,
  LLM_PROVIDER_NOT_FOUND: 404,
  LLM_PROVIDER_INVALID: 400,
  LLM_PERMISSION_INVALID: 400,
  CHAT_CONVERSATION_NOT_FOUND: 404,
  CHAT_PROVIDER_REQUIRED: 409,
  CHAT_DISABLED: 409,
};

function mapApplicationError(error: ApplicationError): MappedError {
  return {
    status: APPLICATION_ERROR_STATUS[error.code] ?? 500,
    code: error.code,
    message: error.message,
    ...(Object.keys(error.details).length > 0 ? { details: error.details } : {}),
  };
}

function extractValidationDetails(error: unknown): Record<string, unknown> | undefined {
  if (error && typeof error === "object") {
    const candidate = error as { details?: unknown };
    const details = candidate.details;
    if (Array.isArray(details) && details.length > 0) {
      // TypeBox error objects: keep the human-readable bits only.
      const summary = details
        .map((entry) => {
          if (entry && typeof entry === "object") {
            const e = entry as Record<string, unknown>;
            const message = typeof e.message === "string" ? e.message : "invalid value";
            const path = Array.isArray(e.path) ? e.path : undefined;
            return path && path.length > 0 ? `${path.join(".")}: ${message}` : message;
          }
          return "invalid value";
        })
        .slice(0, 10);
      return { fields: summary };
    }
  }
  return undefined;
}

/**
 * Elysia's `onError` `code` is either a string sentinel (`"VALIDATION"`,
 * `"NOT_FOUND"`, `"PARSE"`, `"UNSAFE"`, `"UNKNOWN"`, …) or a numeric HTTP
 * status for built-in failures like method-not-allowed.
 */
function statusForCode(code: number | string | undefined): number | null {
  if (code === undefined) return null;
  if (typeof code === "number") {
    return code >= 400 && code <= 599 ? code : null;
  }
  switch (code) {
    case "PARSE":
    case "UNSAFE":
      return 400;
    case "VALIDATION":
      return 422;
    case "NOT_FOUND":
      return 404;
    default:
      return null;
  }
}

export function mapError(error: unknown, code?: number | string): MappedError {
  if (error instanceof SecurityRejection) {
    return {
      status: error.status,
      code: error.code,
      message: error.message,
    };
  }
  if (error instanceof ApplicationError) {
    return mapApplicationError(error);
  }
  if (error instanceof InvalidOperationTransitionError) {
    return {
      status: 409,
      code: "OPERATION_CONFLICT",
      message: error.message,
      details: { from: error.from, to: error.to },
    };
  }
  if (code === "VALIDATION") {
    return {
      status: 422,
      code: "VALIDATION_ERROR",
      message: "Request validation failed",
      details: extractValidationDetails(error),
    };
  }
  if (code === "NOT_FOUND") {
    return {
      status: 404,
      code: "NOT_FOUND",
      message: "Resource not found",
    };
  }
  // Elysia's remaining built-in failures: malformed JSON/URL parsing
  // (PARSE/UNSAFE) and numeric codes such as 405 method-not-allowed.
  const status = statusForCode(code);
  if (status !== null) {
    return {
      status,
      code: `HTTP_${status}`,
      message: "Request could not be processed",
    };
  }
  return {
    status: 500,
    code: "INTERNAL_ERROR",
    message: "An unexpected error occurred",
  };
}

/**
 * Registers the error handler. It must be attached to the *root* Elysia
 * instance: Elysia lifecycle hooks are scope-local, so a plugin-scoped
 * `onError` would never see errors thrown by the route modules (or the
 * security plugin's `onRequest`).
 *
 * The return type is *inferred*, not annotated: elysia 1.4.32's generated
 * types carry `in out` (invariant) type parameters across a circular
 * `index.d.ts` ↔ `types.d.ts` import, and re-annotating the result as a
 * bare `Elysia` makes TypeScript compare two unrelated instantiations of
 * the class (TS2719). Inference sidesteps the annotation round-trip.
 */
export function installErrorHandling(app: Elysia) {
  return app.onError(({ error, code, set }) => {
    const mapped = mapError(error, code);
    set.status = mapped.status as 500;
    set.headers["content-type"] = "application/json";
    const body = JSON.stringify({
      error: {
        code: mapped.code,
        message: mapped.message,
        ...(mapped.details ? { details: mapped.details } : {}),
      },
    });
    if (mapped.status >= 500) {
      // Log server-side, including the original error, for local diagnosis.
      console.error(`[igpm] ${mapped.status} ${mapped.code}:`, error);
    }
    return body;
  });
}
