/**
 * Typed application errors (spec §21).
 *
 * These carry a stable machine-readable code so the HTTP adapter can map
 * them to consistent responses without inspecting messages. No HTTP
 * concerns (status codes, headers) live here — that mapping belongs to the
 * Elysia error plugin.
 */

export type ApplicationErrorCode =
  | "ACCOUNT_NOT_FOUND"
  | "ACCOUNT_IN_USE"
  | "PROFILE_NOT_FOUND"
  | "INVALID_USERNAME"
  | "INVALID_IMPORT_DATA"
  | "RELATIONSHIP_SNAPSHOT_NOT_FOUND"
  | "BROWSER_SESSION_UNAVAILABLE"
  | "BROWSER_NOT_LOGGED_IN"
  | "BROWSER_RESTRICTED"
  | "BROWSER_COLLECT_FAILED"
  | "PRIVACY_SELECTION_INCOMPLETE"
  | "PRIVACY_LIST_LIMIT_EXCEEDED"
  | "PRIVACY_LIST_NOT_FOUND"
  | "OPERATION_NOT_FOUND"
  | "OPERATION_INTERRUPTED"
  | "OPERATION_CONFLICT"
  | "DATABASE_ERROR"
  | "EXTERNAL_VERIFICATION_UNAVAILABLE"
  | "STORY_VIEWING_NOT_ENABLED"
  | "STORY_VIEWING_CONSENT_REQUIRED"
  | "DM_READING_NOT_ENABLED"
  | "DM_READING_CONSENT_REQUIRED"
  | "INVALID_DM_THREAD_ID"
  | "DM_MESSAGE_NOT_FOUND"
  | "DM_MESSAGE_PATH_FORBIDDEN"
  | "STORY_TRAY_NO_FOLLOWINGS_SNAPSHOT"
  | "STORY_MEDIA_NOT_FOUND"
  | "STORY_MEDIA_PATH_FORBIDDEN"
  | "STORY_MEDIA_INVALID_DESTINATION"
  | "STORY_MEDIA_FOLDER_PICKER_UNAVAILABLE"
  | "AVATAR_NOT_FOUND"
  | "AVATAR_PATH_FORBIDDEN"
  | "PAIRING_TOKEN_INVALID"
  | "PAIRING_TOKEN_EXPIRED"
  | "REMOTE_ACCESS_NOT_AVAILABLE"
  | "REMOTE_ACCESS_SERVE_FAILED"
  | "PUSH_SUBSCRIPTION_INVALID"
  | "TRACKED_TARGET_NOT_FOUND"
  | "TRACKED_SNAPSHOT_NOT_FOUND"
  | "TRACKED_SCAN_FAILED"
  | "LLM_PROVIDER_NOT_FOUND"
  | "LLM_PROVIDER_INVALID"
  | "LLM_PERMISSION_INVALID"
  | "CHAT_CONVERSATION_NOT_FOUND"
  | "CHAT_PROVIDER_REQUIRED"
  | "CHAT_DISABLED";

export class ApplicationError extends Error {
  constructor(
    readonly code: ApplicationErrorCode,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = new.target.name;
  }

  static accountNotFound(id: string): ApplicationError {
    return new ApplicationError("ACCOUNT_NOT_FOUND", `Account not found: ${id}`, { id });
  }

  static accountInUse(id: string, blockers: Record<string, number>): ApplicationError {
    return new ApplicationError(
      "ACCOUNT_IN_USE",
      "Account has related data and cannot be deleted without force",
      { id, blockers },
    );
  }

  static profileNotFound(id: string): ApplicationError {
    return new ApplicationError("PROFILE_NOT_FOUND", `Profile not found: ${id}`, { id });
  }

  static invalidUsername(input: string, reason: string): ApplicationError {
    return new ApplicationError("INVALID_USERNAME", `Invalid Instagram username: ${reason}`, {
      input: input.slice(0, 64),
      reason,
    });
  }

  static invalidImportData(reason: string, details: Record<string, unknown> = {}): ApplicationError {
    return new ApplicationError(
      "INVALID_IMPORT_DATA",
      `Invalid import data: ${reason}`,
      details,
    );
  }

  static snapshotNotFound(id: string): ApplicationError {
    return new ApplicationError(
      "RELATIONSHIP_SNAPSHOT_NOT_FOUND",
      `Relationship snapshot not found: ${id}`,
      { id },
    );
  }

  static listLimitExceeded(kind: string, limit: number, actual: number): ApplicationError {
    return new ApplicationError(
      "PRIVACY_LIST_LIMIT_EXCEEDED",
      `This kind of list is limited to ${limit} members; ${actual} were given. ` +
        `Remove ${actual - limit} — the limit is a platform bound, not silently truncated.`,
      { kind, limit, actual },
    );
  }

  static privacyListNotFound(id: string): ApplicationError {
    return new ApplicationError("PRIVACY_LIST_NOT_FOUND", `Privacy list not found: ${id}`, { id });
  }

  static operationNotFound(id: string): ApplicationError {
    return new ApplicationError("OPERATION_NOT_FOUND", `Operation not found: ${id}`, { id });
  }

  static operationConflict(
    message: string,
    details: Record<string, unknown> = {},
  ): ApplicationError {
    return new ApplicationError("OPERATION_CONFLICT", message, details);
  }

  static database(message: string, details: Record<string, unknown> = {}): ApplicationError {
    return new ApplicationError("DATABASE_ERROR", message, details);
  }

  static browserNotLoggedIn(message: string): ApplicationError {
    return new ApplicationError("BROWSER_NOT_LOGGED_IN", message);
  }

  static browserRestricted(message: string): ApplicationError {
    return new ApplicationError("BROWSER_RESTRICTED", message);
  }

  static browserCollectFailed(message: string): ApplicationError {
    return new ApplicationError("BROWSER_COLLECT_FAILED", message);
  }

  static storyViewingNotEnabled(): ApplicationError {
    return new ApplicationError(
      "STORY_VIEWING_NOT_ENABLED",
      "Silent story viewing is experimental and disabled by default. Enable the opt-in setting first.",
    );
  }

  static storyViewingConsentRequired(): ApplicationError {
    return new ApplicationError(
      "STORY_VIEWING_CONSENT_REQUIRED",
      "A story-viewing run requires explicit per-run consent restating the experimental nature and account risk.",
    );
  }

  static dmReadingNotEnabled(): ApplicationError {
    return new ApplicationError(
      "DM_READING_NOT_ENABLED",
      "Silent DM reading is experimental and disabled by default. Enable the opt-in setting first.",
    );
  }

  static dmReadingConsentRequired(): ApplicationError {
    return new ApplicationError(
      "DM_READING_CONSENT_REQUIRED",
      "A DM-reading run requires explicit per-run consent restating the experimental nature and account risk.",
    );
  }

  static invalidDmThreadId(input: string, reason: string): ApplicationError {
    return new ApplicationError("INVALID_DM_THREAD_ID", `Invalid DM thread id: ${reason}`, {
      input: input.slice(0, 64),
    });
  }

  static dmMessageNotFound(id: string): ApplicationError {
    return new ApplicationError("DM_MESSAGE_NOT_FOUND", `DM message not found: ${id}`, { id });
  }

  static dmMessagePathForbidden(id: string): ApplicationError {
    return new ApplicationError(
      "DM_MESSAGE_PATH_FORBIDDEN",
      "The DM message media path is not accessible (it does not resolve under the story temp root)",
      { id },
    );
  }

  static storyTrayNoFollowingsSnapshot(accountId: string): ApplicationError {
    return new ApplicationError(
      "STORY_TRAY_NO_FOLLOWINGS_SNAPSHOT",
      "Collect your followings first — the story-tray scan keeps only people you follow, " +
        "and it cannot filter without a followings snapshot.",
      { accountId },
    );
  }

  static storyMediaNotFound(id: string): ApplicationError {
    return new ApplicationError("STORY_MEDIA_NOT_FOUND", `Story media not found: ${id}`, { id });
  }

  static storyMediaPathForbidden(id: string): ApplicationError {
    return new ApplicationError(
      "STORY_MEDIA_PATH_FORBIDDEN",
      "The story media path is not accessible (it does not resolve under the story temp root)",
      { id },
    );
  }

  static storyMediaInvalidDestination(reason: string): ApplicationError {
    return new ApplicationError(
      "STORY_MEDIA_INVALID_DESTINATION",
      `Invalid save destination: ${reason}`,
      { reason },
    );
  }

  static storyMediaFolderPickerUnavailable(reason: string): ApplicationError {
    return new ApplicationError(
      "STORY_MEDIA_FOLDER_PICKER_UNAVAILABLE",
      `The native folder picker is unavailable: ${reason}`,
      { reason },
    );
  }

  static avatarNotFound(key: string): ApplicationError {
    return new ApplicationError("AVATAR_NOT_FOUND", `Avatar not cached: ${key}`, { key });
  }

  static avatarPathForbidden(key: string): ApplicationError {
    return new ApplicationError(
      "AVATAR_PATH_FORBIDDEN",
      "The avatar key is not accessible (it does not resolve under the avatar cache root)",
      { key },
    );
  }

  static pairingTokenInvalid(): ApplicationError {
    return new ApplicationError(
      "PAIRING_TOKEN_INVALID",
      "The pairing token is invalid or has already been used. Generate a new one on the host.",
    );
  }

  static pairingTokenExpired(): ApplicationError {
    return new ApplicationError(
      "PAIRING_TOKEN_EXPIRED",
      "The pairing token has expired. Generate a new one on the host.",
    );
  }

  static remoteAccessNotAvailable(message: string | null): ApplicationError {
    return new ApplicationError(
      "REMOTE_ACCESS_NOT_AVAILABLE",
      message ?? "Tailscale is not connected; remote access needs a connected tailnet.",
    );
  }

  static remoteAccessServeFailed(message: string | null): ApplicationError {
    return new ApplicationError(
      "REMOTE_ACCESS_SERVE_FAILED",
      message ?? "tailscale serve failed.",
    );
  }

  static pushSubscriptionInvalid(reason: string): ApplicationError {
    return new ApplicationError(
      "PUSH_SUBSCRIPTION_INVALID",
      `Invalid push subscription: ${reason}`,
      { reason },
    );
  }

  static trackedTargetNotFound(id: string): ApplicationError {
    return new ApplicationError(
      "TRACKED_TARGET_NOT_FOUND",
      `Tracked target not found: ${id}`,
      { id },
    );
  }

  static trackedSnapshotNotFound(id: string): ApplicationError {
    return new ApplicationError(
      "TRACKED_SNAPSHOT_NOT_FOUND",
      `Tracked snapshot not found: ${id}`,
      { id },
    );
  }

  static trackedScanFailed(message: string): ApplicationError {
    return new ApplicationError("TRACKED_SCAN_FAILED", message);
  }

  static llmProviderNotFound(id: string): ApplicationError {
    return new ApplicationError("LLM_PROVIDER_NOT_FOUND", `LLM provider not found: ${id}`, { id });
  }

  static llmProviderInvalid(reason: string): ApplicationError {
    return new ApplicationError("LLM_PROVIDER_INVALID", `Invalid LLM provider: ${reason}`, {
      reason,
    });
  }

  static llmPermissionInvalid(reason: string): ApplicationError {
    return new ApplicationError("LLM_PERMISSION_INVALID", `Invalid LLM permission: ${reason}`, {
      reason,
    });
  }

  static chatConversationNotFound(id: string): ApplicationError {
    return new ApplicationError(
      "CHAT_CONVERSATION_NOT_FOUND",
      `Chat conversation not found: ${id}`,
      { id },
    );
  }

  static chatProviderRequired(): ApplicationError {
    return new ApplicationError(
      "CHAT_PROVIDER_REQUIRED",
      "Select an LLM provider for this conversation before chatting.",
    );
  }

  static chatDisabled(): ApplicationError {
    return new ApplicationError(
      "CHAT_DISABLED",
      "The AI assistant is disabled. Enable it in Settings first.",
    );
  }
}
