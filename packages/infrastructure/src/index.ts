// Infrastructure layer — adapters for ports defined in @instaanalyzer/application.

export {
  createDatabaseContext,
  currentSchemaVersion,
  migrate,
  openDatabase,
  closeDatabase,
  SqliteAccountRepository,
  SqliteImportRecordRepository,
  SqliteOperationRepository,
  SqlitePrivacyListRepository,
  SqliteProfileRepository,
  SqliteSettingsRepository,
  SqliteSnapshotRepository,
  SqliteStoryMediaRepository,
  SqliteUnitOfWork,
} from "./database";
export type { DatabaseContext } from "./database";

export { LocalSessionGuard, sessionCookie } from "./security/local-auth";
export type { LocalAuthConfig } from "./security/local-auth";

export {
  UnavailableBrowserSession,
  type UnavailableBrowserSessionKind,
} from "./browser/unavailable-session";
export { SupervisedBrowserManagement } from "./browser/supervised-management";
export {
  PlaywrightBrowserSession,
  createBrowserSession,
  DEFAULT_START_URL,
  type PlaywrightBrowserSessionOptions,
} from "./browser/playwright-session";
export {
  PlaywrightBroker,
  agentChildEnv,
  type AgentProbe,
  type AgentSessionReport,
  type PlaywrightBrokerOptions,
} from "./browser/playwright-broker";
export {
  resolveAgentPath,
  resolveAgentRuntime,
  extractAgentPayload,
  type AgentRuntime,
} from "./browser/agent-payload";

export { resolveAppDataDir, ensureAppDataLayout, pathExists } from "./filesystem/app-data";
export type { AppDataLayout } from "./filesystem/app-data";
export {
  AVATAR_CDN_HOST_SUFFIXES,
  avatarFileName,
  cacheAvatars,
  isAllowedAvatarUrl,
  type AvatarCacheOptions,
  type AvatarCacheOutcome,
  type AvatarRequest,
} from "./filesystem/avatar-cache";
export { FilesystemStoryTempStore } from "./filesystem/story-temp-store";
export { NativeFolderPicker } from "./filesystem/native-folder-picker";
export type { FolderPickerPort } from "./filesystem/native-folder-picker";

export {
  embeddedAssetDir,
  embeddedAssetPath,
  findEmbeddedAsset,
  isCompiledExecutable,
  isEmbeddedVirtualPath,
} from "./filesystem/embedded-assets";
export type { EmbeddedFile } from "./filesystem/embedded-assets";
