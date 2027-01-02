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
  SqlitePushSubscriptionRepository,
  SqliteSettingsRepository,
  SqliteSnapshotRepository,
  SqliteStoryMediaRepository,
  SqliteUnitOfWork,
} from "./database";
export type { DatabaseContext } from "./database";

export {
  LocalSessionGuard,
  sessionCookie,
  DEVICE_CREDENTIAL_HEADER,
} from "./security/local-auth";
export type { LocalAuthConfig, DeviceCredentialVerifier } from "./security/local-auth";
export {
  FilesystemLlmCredentialStore,
  redactLlmSecrets,
} from "./security/llm-credentials";

export {
  createLlmAdapter,
  AnthropicLlmAdapter,
  GeminiLlmAdapter,
  OpenAiCompatibleLlmAdapter,
} from "./llm/factory";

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
export {
  DEFAULT_AVATAR_MAX_MEAN_SATURATION,
  DEFAULT_AVATAR_MAX_UNIQUE_COLORS,
  computeAvatarStats,
  isDefaultAvatarStats,
  isDefaultAvatarWebp,
  type AvatarImageStats,
} from "./filesystem/default-avatar";
export {
  cleanupDefaultAvatars,
  type AvatarCleanupResult,
} from "./filesystem/avatar-cleanup";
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

export {
  TailscaleCliClient,
  knownInstallPaths,
  type TailscaleClientOptions,
  type TailscaleCommandResult,
  type TailscaleCommandRunner,
} from "./tailscale/client";

export { generateVapidKeys } from "./push/vapid";
export {
  WebPushNotifier,
  createWebPushTransport,
  DEFAULT_VAPID_SUBJECT,
} from "./push/notifier";
export type {
  WebPushSubscription,
  WebPushSendOptions,
  WebPushTransport,
} from "./push/notifier";
