import type {
  ApplyLlmPermissionPresetUseCase,
  AssistantSettingsUseCase,
  BrowserSessionPort,
  CancelOperationUseCase,
  ChatRepository,
  ChatWithAssistantUseCase,
  CheckLlmProviderConnectionUseCase,
  CompareSnapshotsUseCase,
  ConfirmOperationUseCase,
  DeleteAccountUseCase,
  DeleteLlmPermissionUseCase,
  DeleteLlmProviderUseCase,
  DeletePrivacyListUseCase,
  DeleteSnapshotUseCase,
  DmMessageRepository,
  DmReadingUseCase,
  ExecuteOperationUseCase,
  CreateAccountUseCase,
  CreatePrivacyListUseCase,
  GetAccountUseCase,
  GetChangeDigestUseCase,
  GetFollowerMovementUseCase,
  GetLlmPermissionsUseCase,
  GetOperationUseCase,
  GetPrivacyListUseCase,
  GetRelationshipAnalysisUseCase,
  CollectFromBrowserUseCase,
  GetSnapshotUseCase,
  ImportInstagramExportUseCase,
  ListAccountsUseCase,
  ListBlockedAccountsUseCase,
  ListLlmProvidersUseCase,
  ListMovementRowsUseCase,
  ListImportHistoryUseCase,
  ListOperationsUseCase,
  ListPrivacyListsUseCase,
  ListRelationshipViewUseCase,
  ListSnapshotsUseCase,
  LlmProviderRepository,
  PairingUseCase,
  PrepareOperationUseCase,
  PushSubscriptionUseCase,
  RemoteAccessUseCase,
  RelationshipManagementPort,
  ReplacePrivacyListMembersUseCase,
  ReportItemResultsUseCase,
  ResolvePrivacySelectionUseCase,
  ResolveViewSelectionUseCase,
  SaveLlmProviderUseCase,
  SetLlmPermissionUseCase,
  StoryMediaRepository,
  StoryTrayScanUseCase,
  StoryViewingUseCase,
  UpdateAccountUseCase,
  AddTrackedTargetUseCase,
  GetTrackedMovementUseCase,
  GetTrackedSnapshotMembersUseCase,
  GetTrackedTrendUseCase,
  ListTrackedScanAttemptsUseCase,
  ListTrackedSnapshotsUseCase,
  ListTrackedTargetsUseCase,
  RemoveTrackedTargetUseCase,
  ScanTargetUseCase,
  WatchtowerService,
} from "@instaanalyzer/application";
import type { FolderPickerPort, LocalSessionGuard } from "@instaanalyzer/infrastructure";

/**
 * Everything the Elysia application needs, injected explicitly at the
 * composition root (spec §5: explicit DI, no hidden singletons).
 * The CLI wires real adapters; tests wire in-memory fakes or a `:memory:` DB.
 */
export interface AppDependencies {
  readonly guard: LocalSessionGuard;
  /** Application version, reported by /api/health. */
  readonly version: string;
  /** Database schema version, reported by /api/health. */
  readonly schemaVersion: number;

  // Accounts
  readonly createAccount: CreateAccountUseCase;
  readonly listAccounts: ListAccountsUseCase;
  readonly getAccount: GetAccountUseCase;
  readonly updateAccount: UpdateAccountUseCase;
  readonly deleteAccount: DeleteAccountUseCase;

  // Ingest / import history
  readonly importExport: ImportInstagramExportUseCase;
  readonly listImports: ListImportHistoryUseCase;

  // Relationships
  readonly getAnalysis: GetRelationshipAnalysisUseCase;
  readonly listRelationshipView: ListRelationshipViewUseCase;
  readonly compareSnapshots: CompareSnapshotsUseCase;
  readonly getFollowerMovement: GetFollowerMovementUseCase;
  readonly listMovementRows: ListMovementRowsUseCase;
  /**
   * The watchtower change digest (spec `watchtower`): derived on demand from
   * the two most recent snapshots, never stored (ADR 0016). Backs the
   * on-demand digest endpoint the chat widget reads.
   */
  readonly getChangeDigest: GetChangeDigestUseCase;
  /** The blocked-accounts list (the unblock picker's source, ADR 0023). */
  readonly listBlockedAccounts: ListBlockedAccountsUseCase;
  readonly listSnapshots: ListSnapshotsUseCase;
  readonly getSnapshot: GetSnapshotUseCase;
  readonly deleteSnapshot: DeleteSnapshotUseCase;
  readonly resolveViewSelection: ResolveViewSelectionUseCase;

  // Privacy
  readonly listPrivacyLists: ListPrivacyListsUseCase;
  readonly createPrivacyList: CreatePrivacyListUseCase;
  readonly getPrivacyList: GetPrivacyListUseCase;
  readonly replacePrivacyListMembers: ReplacePrivacyListMembersUseCase;
  readonly deletePrivacyList: DeletePrivacyListUseCase;
  readonly resolvePrivacySelection: ResolvePrivacySelectionUseCase;

  // Operations
  readonly prepareOperation: PrepareOperationUseCase;
  readonly confirmOperation: ConfirmOperationUseCase;
  readonly executeOperation: ExecuteOperationUseCase;
  readonly reportItemResults: ReportItemResultsUseCase;
  readonly cancelOperation: CancelOperationUseCase;
  readonly listOperations: ListOperationsUseCase;
  readonly getOperation: GetOperationUseCase;
  /**
   * Capability probe for the UI (spec §15.3): what each operation can and
   * cannot do, and in which mode (`supervised` browser execution,
   * `user_guided`, ...). `null` when no execution adapter exists.
   */
  readonly management: RelationshipManagementPort | null;

  // Browser (Phase 8): the Playwright adapter, or the unavailable stub when
  // the Chromium runtime is missing — same contract either way.
  readonly browser: BrowserSessionPort;
  /** Fast data path: collect the relationship lists from the browser. */
  readonly collectFromBrowser: CollectFromBrowserUseCase;

  // Account tracking (spec `account-tracking`): third-party targets, their
  // visible-browser scans, and the immutable snapshots / attempt log they
  // produce. Tracked data stays strictly separate from own-account data.
  /** Add a target (from own followers/following, or a manual username). */
  readonly addTrackedTarget: AddTrackedTargetUseCase;
  /** Remove a tracked target (its snapshots / entries / attempts cascade). */
  readonly removeTrackedTarget: RemoveTrackedTargetUseCase;
  /** List an account's tracked targets. */
  readonly listTrackedTargets: ListTrackedTargetsUseCase;
  /** Supervise one tracked-target scan (start → poll → ingest once). */
  readonly scanTarget: ScanTargetUseCase;
  /** List a target's scan attempts, newest first (the scan history). */
  readonly listTrackedScanAttempts: ListTrackedScanAttemptsUseCase;
  /** The on-demand movement view (design D2): per-kind diff + count deltas. */
  readonly getTrackedMovement: GetTrackedMovementUseCase;
  /** The count trend: one point per snapshot, oldest → newest. */
  readonly getTrackedTrend: GetTrackedTrendUseCase;
  /** The target's snapshots, newest first (the member-list card's picker). */
  readonly listTrackedSnapshots: ListTrackedSnapshotsUseCase;
  /** One page of a snapshot's captured member list (tabs + search). */
  readonly getTrackedSnapshotMembers: GetTrackedSnapshotMembersUseCase;

  // Story viewing (experimental, ADR 0024; spec `story-viewing`).
  /** Captured story-media metadata (list / save). */
  readonly storyMedia: StoryMediaRepository;
  /**
   * Absolute path of the per-run story temp root (`<dataDir>/story-temp/`).
   * The serve endpoint validates a row's tempPath resolves under it (path
   * traversal rejected); the save endpoint copies out of it.
   */
  readonly storyTempRoot: string;
  /**
   * Absolute path of the avatar cache root (`<dataDir>/avatars/`, design D3).
   * The serve endpoint validates an avatar key resolves under it (path
   * traversal rejected) and serves the cached WebP files.
   */
  readonly avatarsRoot: string;
  /** Opt-in gate + per-run consent + orchestration of the agent run. */
  readonly storyViewing: StoryViewingUseCase;
  /**
   * Read-only story-tray scan (spec `story-tray-scan`): discovers which
   * followings have active stories from the home feed's tray. The result is
   * an ephemeral snapshot held in memory for the session (design D2).
   */
  readonly storyTrayScan: StoryTrayScanUseCase;
  /**
   * Experimental silent DM reading (ADR 0025; spec `dm-reading`): opt-in gate
   * + per-run consent + orchestration of the agent run. Message text is
   * sensitive (design D10) — it travels only to the local DB + the read-only
   * dashboard viewer.
   */
  readonly dmReading: DmReadingUseCase;
  /** Captured DM messages (list / delete). */
  readonly dmMessages: DmMessageRepository;
  /**
   * Native "choose folder" dialog for the save flow (design D8). The server
   * opens the platform dialog so any browser gets a real picker and the saved
   * path is recorded. Tests inject a fake.
   */
  readonly folderPicker: FolderPickerPort;

  // Remote access (spec `remote-access`): device pairing — one-time tokens,
  // durable revocable credentials, paired-device management.
  readonly pairing: PairingUseCase;
  /**
   * Remote-access lifecycle (design D1/D2): enable/disable `tailscale serve`
   * to the loopback port, verify it is serving, persist the state. The
   * listener stays `127.0.0.1` — `tailscaled` does the exposure.
   */
  readonly remoteAccess: RemoteAccessUseCase;
  /**
   * Web Push subscription management (design D6; spec `remote-access` —
   * mobile-pwa delta): VAPID key load-or-generate + the paired-device
   * subscription store. The outbound push sender is a separate concern
   * (task 6.3).
   */
  readonly push: PushSubscriptionUseCase;

  // AI assistant (ADR 0029; specs `ai-providers` / `ai-permissions` /
  // `ai-tools` / `ai-chat`). Provider + permission management, the streaming
  // chat use case, and the conversation store. The API keys live in the
  // credential store (injected into the use cases) — no dep here ever carries
  // a key.
  /** List the configured providers (views never carry a key). */
  readonly listLlmProviders: ListLlmProvidersUseCase;
  /** Create or update a provider (the key, when given, goes to the credential store). */
  readonly saveLlmProvider: SaveLlmProviderUseCase;
  /** Remove a provider (its credential entry goes with it). */
  readonly deleteLlmProvider: DeleteLlmProviderUseCase;
  /** Test a provider's connectivity (reports success or a specific reason). */
  readonly checkLlmProviderConnection: CheckLlmProviderConnectionUseCase;
  /** Set one permission override row (global / surface / provider layer). */
  readonly setLlmPermission: SetLlmPermissionUseCase;
  /** Populate every scope at one layer from a preset. */
  readonly applyLlmPermissionPreset: ApplyLlmPermissionPresetUseCase;
  /** The effective permission map + the raw override rows. */
  readonly getLlmPermissions: GetLlmPermissionsUseCase;
  /** Remove one permission override row. */
  readonly deleteLlmPermission: DeleteLlmPermissionUseCase;
  /** The streaming chat use case (owns the tool loop + the disable flag). */
  readonly chatWithAssistant: ChatWithAssistantUseCase;
  /** The assistant's server-side disable flag (read / write). */
  readonly assistantSettings: AssistantSettingsUseCase;
  /**
   * Conversation + message persistence (the conversation CRUD and the
   * clear-history control). The chat use case owns the streaming turn; this
   * repository is the durable store the module reads and writes around it.
   */
  readonly chatRepository: ChatRepository;
  /**
   * The provider store — the module reads it only to validate a conversation's
   * `providerId` before insert (the FK would otherwise surface a raw
   * constraint violation). Provider reads for the API go through the use
   * cases above, which never expose a key.
   */
  readonly llmProviders: LlmProviderRepository;

  /**
   * The watchtower's proactive surfacing (spec `watchtower`; design D2/D3/D5):
   * computes the digest when new snapshot data exists and records the
   * lightweight surfacing marker. STRICTLY READ-ONLY — the scheduled handler
   * (Bun.cron tick + startup catch-up in `server.ts`) drives it; it never
   * changes an Instagram account.
   */
  readonly watchtower: WatchtowerService;

  /** Absolute path of the built dashboard to serve; omit for API-only use. */
  readonly staticDir?: string;
}
