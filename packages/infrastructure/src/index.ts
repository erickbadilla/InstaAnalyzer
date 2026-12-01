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
  SqliteUnitOfWork,
} from "./database";
export type { DatabaseContext } from "./database";

export { LocalSessionGuard, sessionCookie } from "./security/local-auth";
export type { LocalAuthConfig } from "./security/local-auth";

export { UnavailableBrowserSession } from "./browser/unavailable-session";
export { SupervisedBrowserManagement } from "./browser/supervised-management";
export {
  PlaywrightBrowserSession,
  createBrowserSession,
  DEFAULT_START_URL,
  type PlaywrightBrowserSessionOptions,
} from "./browser/playwright-session";
export {
  PlaywrightBroker,
  defaultAgentPath,
  type AgentProbe,
  type AgentSessionReport,
  type PlaywrightBrokerOptions,
} from "./browser/playwright-broker";

export { resolveAppDataDir, ensureAppDataLayout, pathExists } from "./filesystem/app-data";
export type { AppDataLayout } from "./filesystem/app-data";
