import type { Database } from "bun:sqlite";

import type {
  AccountRepository,
  ChatRepository,
  DmMessageRepository,
  ImportRecordRepository,
  LlmPermissionRepository,
  LlmProviderRepository,
  OperationRepository,
  PairedDeviceRepository,
  PrivacyListRepository,
  ProfileRepository,
  PushSubscriptionRepository,
  SettingsRepository,
  SnapshotRepository,
  StoryMediaRepository,
  TrackingRepository,
  UnitOfWork,
} from "@instaanalyzer/application";

import { closeDatabase, openDatabase } from "./database";
import { currentSchemaVersion, migrate } from "./migrations";
import { SqliteAccountRepository } from "./account-repo";
import { SqliteChatRepository } from "./chat-repo";
import { SqliteDmMessageRepository } from "./dm-message-repo";
import { SqliteImportRecordRepository } from "./import-record-repo";
import { SqliteLlmPermissionRepository } from "./llm-permission-repo";
import { SqliteLlmProviderRepository } from "./llm-provider-repo";
import { SqliteOperationRepository } from "./operation-repo";
import { SqlitePairedDeviceRepository } from "./paired-device-repo";
import { SqlitePrivacyListRepository } from "./privacy-list-repo";
import { SqliteProfileRepository } from "./profile-repo";
import { SqlitePushSubscriptionRepository } from "./push-subscription-repo";
import { SqliteSettingsRepository } from "./settings-repo";
import { SqliteSnapshotRepository } from "./snapshot-repo";
import { SqliteStoryMediaRepository } from "./story-media-repo";
import { SqliteTrackingRepository } from "./tracking-repo";
import { SqliteUnitOfWork } from "./unit-of-work";

export interface DatabaseContext {
  readonly db: Database;
  readonly unitOfWork: UnitOfWork;
  readonly accounts: AccountRepository;
  readonly profiles: ProfileRepository;
  readonly snapshots: SnapshotRepository;
  readonly privacyLists: PrivacyListRepository;
  readonly operations: OperationRepository;
  readonly importRecords: ImportRecordRepository;
  readonly settings: SettingsRepository;
  readonly storyMedia: StoryMediaRepository;
  readonly dmMessages: DmMessageRepository;
  /** Paired device credentials for remote access (design D3). */
  readonly pairedDevices: PairedDeviceRepository;
  /** Web Push subscriptions for paired devices (design D6). */
  readonly pushSubscriptions: PushSubscriptionRepository;
  /** Tracked third-party targets, snapshots, and scan attempts (spec `account-tracking`). */
  readonly tracking: TrackingRepository;
  /** Configured LLM endpoints (non-secret config; keys live in the credential store, ADR 0029). */
  readonly llmProviders: LlmProviderRepository;
  /** LLM permission override rows (design D3 — provider > surface > global). */
  readonly llmPermissions: LlmPermissionRepository;
  /** Assistant conversations and messages (design D9). */
  readonly chat: ChatRepository;
  /** Applies all pending migrations; idempotent. */
  migrate(): { applied: number };
  schemaVersion(): number;
  close(): void;
}

/**
 * Opens the application database at `path` and returns a context with all
 * repository implementations wired to it. This is the only place that
 * knows about bun:sqlite — everything upstream depends on ports only.
 */
export function createDatabaseContext(path: string): DatabaseContext {
  const db = openDatabase(path);
  migrate(db);
  return {
    db,
    unitOfWork: new SqliteUnitOfWork(db),
    accounts: new SqliteAccountRepository(db),
    profiles: new SqliteProfileRepository(db),
    snapshots: new SqliteSnapshotRepository(db),
    privacyLists: new SqlitePrivacyListRepository(db),
    operations: new SqliteOperationRepository(db),
    importRecords: new SqliteImportRecordRepository(db),
    settings: new SqliteSettingsRepository(db),
    storyMedia: new SqliteStoryMediaRepository(db),
    dmMessages: new SqliteDmMessageRepository(db),
    pairedDevices: new SqlitePairedDeviceRepository(db),
    pushSubscriptions: new SqlitePushSubscriptionRepository(db),
    tracking: new SqliteTrackingRepository(db),
    llmProviders: new SqliteLlmProviderRepository(db),
    llmPermissions: new SqliteLlmPermissionRepository(db),
    chat: new SqliteChatRepository(db),
    migrate: () => migrate(db),
    schemaVersion: () => currentSchemaVersion(db),
    close: () => closeDatabase(db),
  };
}

export { openDatabase, closeDatabase, migrate, currentSchemaVersion };
export { SqliteAccountRepository } from "./account-repo";
export { SqliteChatRepository } from "./chat-repo";
export { SqliteDmMessageRepository } from "./dm-message-repo";
export { SqliteImportRecordRepository } from "./import-record-repo";
export { SqliteLlmPermissionRepository } from "./llm-permission-repo";
export { SqliteLlmProviderRepository } from "./llm-provider-repo";
export { SqliteOperationRepository } from "./operation-repo";
export { SqlitePairedDeviceRepository } from "./paired-device-repo";
export { SqlitePrivacyListRepository } from "./privacy-list-repo";
export { SqliteProfileRepository } from "./profile-repo";
export { SqlitePushSubscriptionRepository } from "./push-subscription-repo";
export { SqliteSettingsRepository } from "./settings-repo";
export { SqliteSnapshotRepository } from "./snapshot-repo";
export { SqliteStoryMediaRepository } from "./story-media-repo";
export { SqliteTrackingRepository } from "./tracking-repo";
export { SqliteUnitOfWork } from "./unit-of-work";
