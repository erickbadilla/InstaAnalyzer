import type { AppDependencies } from "@instaanalyzer/api";
import {
  AddTrackedTargetUseCase,
  CancelOperationUseCase,
  CollectFromBrowserUseCase,
  CompareSnapshotsUseCase,
  ConfirmOperationUseCase,
  CreateAccountUseCase,
  CreatePrivacyListUseCase,
  DeleteAccountUseCase,
  DeletePrivacyListUseCase,
  DeleteSnapshotUseCase,
  DmReadingUseCase,
  ExecuteOperationUseCase,
  GetAccountUseCase,
  GetChangeDigestUseCase,
  GetFollowerMovementUseCase,
  GetOperationUseCase,
  GetPrivacyListUseCase,
  GetRelationshipAnalysisUseCase,
  GetSnapshotUseCase,
  GetTrackedMovementUseCase,
  GetTrackedSnapshotMembersUseCase,
  GetTrackedTrendUseCase,
  ImportInstagramExportUseCase,
  ListAccountsUseCase,
  ListBlockedAccountsUseCase,
  ListMovementRowsUseCase,
  ListImportHistoryUseCase,
  ListOperationsUseCase,
  ListPrivacyListsUseCase,
  ListRelationshipViewUseCase,
  ListSnapshotsUseCase,
  ListTrackedScanAttemptsUseCase,
  ListTrackedSnapshotsUseCase,
  ListTrackedTargetsUseCase,
  PairingUseCase,
  PrepareOperationUseCase,
  PushSubscriptionUseCase,
  RemoteAccessUseCase,
  RemoveTrackedTargetUseCase,
  ReplacePrivacyListMembersUseCase,
  ReportItemResultsUseCase,
  ResolvePrivacySelectionUseCase,
  ResolveViewSelectionUseCase,
  ScanTargetUseCase,
  StoryTrayScanUseCase,
  StoryViewingUseCase,
  UpdateAccountUseCase,
  WatchtowerService,
  // AI assistant (ADR 0029): provider + permission management, the streaming
  // chat use case, the permission service, and the tool registry + catalogs.
  AnalyticsSummaryBuilder,
  ApplyLlmPermissionPresetUseCase,
  AssistantSettingsUseCase,
  ChatWithAssistantUseCase,
  CheckLlmProviderConnectionUseCase,
  DeleteLlmPermissionUseCase,
  DeleteLlmProviderUseCase,
  GetLlmPermissionsUseCase,
  ListLlmProvidersUseCase,
  LlmPermissionService,
  SaveLlmProviderUseCase,
  SetLlmPermissionUseCase,
  ToolRegistry,
  buildActionTools,
  buildReadTools,
  type BrowserProfileStore,
  type BrowserSessionPort,
  type RelationshipManagementPort,
} from "@instaanalyzer/application";
import {
  createDatabaseContext,
  createLlmAdapter,
  DEFAULT_VAPID_SUBJECT,
  FilesystemLlmCredentialStore,
  FilesystemStoryTempStore,
  generateVapidKeys,
  LocalSessionGuard,
  NativeFolderPicker,
  SupervisedBrowserManagement,
  TailscaleCliClient,
  UnavailableBrowserSession,
  WebPushNotifier,
  type DatabaseContext,
} from "@instaanalyzer/infrastructure";

export interface CompositionConfig {
  readonly guard: LocalSessionGuard;
  readonly version: string;
  /**
   * The app's loopback port — the `tailscale serve` proxy target when remote
   * access is enabled (design D1). Always a fixed port (never ephemeral), so
   * the serve target is stable across restarts.
   */
  readonly port: number;
  /** Built dashboard directory, when present. */
  readonly staticDir?: string;
  /**
   * Browser session adapter (Phase 8): the real Playwright session, or the
   * unavailable stub when Chromium is missing. Also supplies the
   * profile deletion that `deleteAccount` performs (spec §10.2).
   */
  readonly browser?: BrowserSessionPort & BrowserProfileStore;
  /**
   * Per-run story-media temp root (`<dataDir>/story-temp/`, design D8). The
   * story-viewing use case and the serve/save endpoints use it.
   */
  readonly storyTempDir: string;
  /**
   * Avatar cache root (`<dataDir>/avatars/`, design D3). The serve endpoint
   * resolves avatar keys under it; the browser collect run downloads into it.
   */
  readonly avatarsDir: string;
  /**
   * LLM credential root (`<dataDir>/credentials/`, ADR 0029 design D6). The
   * provider API keys live here as 0600 files, outside ordinary tables.
   */
  readonly credentialsDir: string;
}

/**
 * The composition root (spec §5): the only place that knows both the
 * application ports and the infrastructure adapters.
 */
export function composeAppDeps(db: DatabaseContext, config: CompositionConfig): AppDependencies {
  const browser = config.browser ?? new UnavailableBrowserSession();
  // Supervised browser execution (ADR 0013): the user's own visible session
  // performs account-changing actions under explicit per-run consent. Only
  // when the real adapter is present — the unavailable stub keeps the
  // user-guided workflow (no clicks at all).
  const management: RelationshipManagementPort | null =
    browser instanceof UnavailableBrowserSession ? null : new SupervisedBrowserManagement(browser);
  const reportItemResults = new ReportItemResultsUseCase(db.operations, db.unitOfWork);
  const cancelOperation = new CancelOperationUseCase(db.operations, db.unitOfWork);
  const importExport = new ImportInstagramExportUseCase(
    db.accounts,
    db.profiles,
    db.snapshots,
    db.importRecords,
    db.unitOfWork,
  );
  // Story viewing (experimental, ADR 0024): the per-run temp store + the
  // opt-in / consent / orchestration use case. The temp root comes from the
  // app data layout (`<dataDir>/story-temp/`).
  const storyTempStore = new FilesystemStoryTempStore(config.storyTempDir);
  const storyViewing = new StoryViewingUseCase(
    db.accounts,
    db.settings,
    db.storyMedia,
    storyTempStore,
    browser,
  );
  // Story-tray scan (spec `story-tray-scan`): read-only discovery of which
  // followings have active stories; the ephemeral snapshot lives in the use
  // case's in-memory hold (design D2 — no DB table).
  const storyTrayScan = new StoryTrayScanUseCase(db.accounts, db.snapshots, browser);
  // Silent DM reading (experimental, ADR 0025): the opt-in / consent /
  // orchestration use case. Message text is sensitive (design D10) — it
  // travels only to the local DB + the read-only dashboard viewer. The xma
  // preview thumbnails are downloaded into the SAME per-run temp store as
  // story media (session-only; purged at startup).
  const dmReading = new DmReadingUseCase(
    db.accounts,
    db.settings,
    db.dmMessages,
    storyTempStore,
    browser,
  );
  // AI assistant (ADR 0029): provider + permission management, the streaming
  // chat use case, and the tool registry. The API keys live in the credential
  // store (`<dataDir>/credentials/`, 0600 files outside ordinary tables) — the
  // use cases read them only to authenticate a request; no read ever returns
  // a key (design D6).
  const llmCredentials = new FilesystemLlmCredentialStore(config.credentialsDir);
  const llmPermissionService = new LlmPermissionService(db.llmPermissions);
  // The tool registry: the read + sensitive + action catalogs, permission-gated
  // at the point of execution (design D4). The same catalog backs the future
  // MCP server surface, so the two cannot drift.
  const toolRegistry = new ToolRegistry(llmPermissionService);
  for (const tool of buildReadTools({
    accounts: db.accounts,
    snapshots: db.snapshots,
    profiles: db.profiles,
    operations: db.operations,
    privacyLists: db.privacyLists,
    tracking: db.tracking,
    dms: db.dmMessages,
    storyMedia: db.storyMedia,
  })) {
    toolRegistry.register(tool);
  }
  for (const tool of buildActionTools({
    accounts: db.accounts,
    snapshots: db.snapshots,
    profiles: db.profiles,
    operations: db.operations,
    tracking: db.tracking,
    chat: db.chat,
    browser,
    uow: db.unitOfWork,
    management,
  })) {
    toolRegistry.register(tool);
  }
  const chatWithAssistant = new ChatWithAssistantUseCase(
    db.chat,
    db.llmProviders,
    llmCredentials,
    createLlmAdapter,
    new AnalyticsSummaryBuilder(db.accounts, db.snapshots),
    db.settings,
    toolRegistry,
  );
  // Watchtower (spec `watchtower`): the change digest is derived on demand
  // (ADR 0016; never stored) and surfaced proactively by the scheduled handler
  // (Bun.cron tick + startup catch-up in server.ts). The service is strictly
  // read-only — it only reads local data and writes the lightweight surfacing
  // marker; it never changes an Instagram account (design D5).
  const getChangeDigest = new GetChangeDigestUseCase(
    db.accounts,
    db.snapshots,
    db.profiles,
    db.tracking,
  );
  const watchtower = new WatchtowerService(
    db.accounts,
    db.snapshots,
    db.settings,
    getChangeDigest,
  );
  return {
    guard: config.guard,
    version: config.version,
    schemaVersion: db.schemaVersion(),
    createAccount: new CreateAccountUseCase(db.accounts),
    listAccounts: new ListAccountsUseCase(db.accounts),
    getAccount: new GetAccountUseCase(db.accounts),
    updateAccount: new UpdateAccountUseCase(db.accounts),
    deleteAccount: new DeleteAccountUseCase(
      db.accounts,
      db.snapshots,
      db.operations,
      db.privacyLists,
      browser,
    ),
    importExport,
    listImports: new ListImportHistoryUseCase(db.accounts, db.importRecords),
    getAnalysis: new GetRelationshipAnalysisUseCase(db.accounts, db.snapshots),
    listRelationshipView: new ListRelationshipViewUseCase(db.accounts, db.snapshots, db.profiles),
    compareSnapshots: new CompareSnapshotsUseCase(db.accounts, db.snapshots, db.profiles),
    getFollowerMovement: new GetFollowerMovementUseCase(db.accounts, db.snapshots, db.profiles),
    listMovementRows: new ListMovementRowsUseCase(db.accounts, db.snapshots, db.profiles),
    getChangeDigest,
    listBlockedAccounts: new ListBlockedAccountsUseCase(db.accounts, db.snapshots, db.profiles),
    listSnapshots: new ListSnapshotsUseCase(db.accounts, db.snapshots),
    getSnapshot: new GetSnapshotUseCase(db.accounts, db.snapshots),
    deleteSnapshot: new DeleteSnapshotUseCase(db.accounts, db.snapshots),
    resolveViewSelection: new ResolveViewSelectionUseCase(db.accounts, db.snapshots),
    listPrivacyLists: new ListPrivacyListsUseCase(db.accounts, db.privacyLists),
    createPrivacyList: new CreatePrivacyListUseCase(
      db.accounts,
      db.profiles,
      db.privacyLists,
      db.unitOfWork,
    ),
    getPrivacyList: new GetPrivacyListUseCase(db.accounts, db.profiles, db.privacyLists),
    replacePrivacyListMembers: new ReplacePrivacyListMembersUseCase(
      db.accounts,
      db.profiles,
      db.privacyLists,
      db.unitOfWork,
    ),
    deletePrivacyList: new DeletePrivacyListUseCase(db.accounts, db.privacyLists),
    resolvePrivacySelection: new ResolvePrivacySelectionUseCase(
      db.accounts,
      db.snapshots,
      db.profiles,
      db.privacyLists,
    ),
    prepareOperation: new PrepareOperationUseCase(
      db.accounts,
      db.snapshots,
      db.profiles,
      db.operations,
      db.unitOfWork,
      management,
    ),
    confirmOperation: new ConfirmOperationUseCase(db.operations, db.unitOfWork, management),
    executeOperation: new ExecuteOperationUseCase(
      db.profiles,
      db.operations,
      db.unitOfWork,
      browser,
      reportItemResults,
      cancelOperation,
      // Lifecycle push sender (design D6; task 6.3): operation terminal-state
      // and challenge-detected events are pushed to subscribed devices via the
      // OS push service. Best-effort — a push failure never breaks a run.
      new WebPushNotifier(db.pushSubscriptions, db.settings, DEFAULT_VAPID_SUBJECT),
    ),
    reportItemResults,
    cancelOperation,
    management,
    listOperations: new ListOperationsUseCase(db.accounts, db.operations),
    getOperation: new GetOperationUseCase(db.operations, db.profiles),
    browser,
    collectFromBrowser: new CollectFromBrowserUseCase(db.accounts, importExport, browser),
    // Account tracking (spec `account-tracking`): target management + the
    // scan supervisor. The scan reuses the same visible browser session and
    // the avatar cache (`config.avatarsDir`) that collect uses.
    addTrackedTarget: new AddTrackedTargetUseCase(db.accounts, db.tracking),
    removeTrackedTarget: new RemoveTrackedTargetUseCase(db.accounts, db.tracking),
    listTrackedTargets: new ListTrackedTargetsUseCase(db.accounts, db.tracking),
    scanTarget: new ScanTargetUseCase(
      db.accounts,
      db.tracking,
      db.profiles,
      browser,
      db.unitOfWork,
    ),
    listTrackedScanAttempts: new ListTrackedScanAttemptsUseCase(db.accounts, db.tracking),
    // Movement + trend (design D2): the on-demand diff reuses the domain's
    // snapshot-diff machinery; counts-only snapshots degrade to count deltas.
    getTrackedMovement: new GetTrackedMovementUseCase(db.accounts, db.tracking, db.profiles),
    getTrackedTrend: new GetTrackedTrendUseCase(db.accounts, db.tracking),
    // Captured member lists: the snapshot picker + the paged/searchable member
    // list (the detail view's tabs). Enriched with the identity store's avatar.
    listTrackedSnapshots: new ListTrackedSnapshotsUseCase(db.accounts, db.tracking),
    getTrackedSnapshotMembers: new GetTrackedSnapshotMembersUseCase(
      db.accounts,
      db.tracking,
      db.profiles,
    ),
    storyMedia: db.storyMedia,
    storyTempRoot: config.storyTempDir,
    avatarsRoot: config.avatarsDir,
    storyViewing,
    storyTrayScan,
    dmReading,
    dmMessages: db.dmMessages,
    folderPicker: new NativeFolderPicker(),
    // Remote access (spec `remote-access`): device pairing over the tailnet.
    pairing: new PairingUseCase(db.pairedDevices),
    // Remote-access lifecycle (design D1/D2): `tailscale serve` proxies the
    // tailnet HTTPS endpoint to the loopback port; the app's listener stays
    // 127.0.0.1. Off by default; enabling is an explicit user action.
    remoteAccess: new RemoteAccessUseCase(new TailscaleCliClient(), db.settings, config.port),
    // Web Push (design D6): VAPID key load-or-generate (the key factory is
    // injectable — the application layer stays free of `web-push`) + the
    // paired-device subscription store.
    push: new PushSubscriptionUseCase(db.settings, db.pushSubscriptions, generateVapidKeys),
    // AI assistant (ADR 0029): provider + permission management, the streaming
    // chat use case, the disable-flag settings, and the conversation store.
    listLlmProviders: new ListLlmProvidersUseCase(db.llmProviders),
    saveLlmProvider: new SaveLlmProviderUseCase(db.llmProviders, llmCredentials),
    deleteLlmProvider: new DeleteLlmProviderUseCase(db.llmProviders, llmCredentials),
    checkLlmProviderConnection: new CheckLlmProviderConnectionUseCase(
      db.llmProviders,
      llmCredentials,
      createLlmAdapter,
    ),
    setLlmPermission: new SetLlmPermissionUseCase(db.llmPermissions, db.llmProviders),
    applyLlmPermissionPreset: new ApplyLlmPermissionPresetUseCase(
      db.llmPermissions,
      db.llmProviders,
    ),
    getLlmPermissions: new GetLlmPermissionsUseCase(llmPermissionService),
    deleteLlmPermission: new DeleteLlmPermissionUseCase(db.llmPermissions),
    chatWithAssistant,
    assistantSettings: new AssistantSettingsUseCase(db.settings),
    chatRepository: db.chat,
    llmProviders: db.llmProviders,
    watchtower,
    staticDir: config.staticDir,
  };
}

export { createDatabaseContext };
