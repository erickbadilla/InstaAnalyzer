import type { AppDependencies } from "@instaanalyzer/api";
import {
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
  GetFollowerMovementUseCase,
  GetOperationUseCase,
  GetPrivacyListUseCase,
  GetRelationshipAnalysisUseCase,
  GetSnapshotUseCase,
  ImportInstagramExportUseCase,
  ListAccountsUseCase,
  ListBlockedAccountsUseCase,
  ListMovementRowsUseCase,
  ListImportHistoryUseCase,
  ListOperationsUseCase,
  ListPrivacyListsUseCase,
  ListRelationshipViewUseCase,
  ListSnapshotsUseCase,
  PrepareOperationUseCase,
  ReplacePrivacyListMembersUseCase,
  ReportItemResultsUseCase,
  ResolvePrivacySelectionUseCase,
  ResolveViewSelectionUseCase,
  StoryTrayScanUseCase,
  StoryViewingUseCase,
  UpdateAccountUseCase,
  type BrowserProfileStore,
  type BrowserSessionPort,
  type RelationshipManagementPort,
} from "@instaanalyzer/application";
import {
  createDatabaseContext,
  FilesystemStoryTempStore,
  LocalSessionGuard,
  NativeFolderPicker,
  SupervisedBrowserManagement,
  UnavailableBrowserSession,
  type DatabaseContext,
} from "@instaanalyzer/infrastructure";

export interface CompositionConfig {
  readonly guard: LocalSessionGuard;
  readonly version: string;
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
    ),
    reportItemResults,
    cancelOperation,
    management,
    listOperations: new ListOperationsUseCase(db.accounts, db.operations),
    getOperation: new GetOperationUseCase(db.operations, db.profiles),
    browser,
    collectFromBrowser: new CollectFromBrowserUseCase(db.accounts, importExport, browser),
    storyMedia: db.storyMedia,
    storyTempRoot: config.storyTempDir,
    avatarsRoot: config.avatarsDir,
    storyViewing,
    storyTrayScan,
    dmReading,
    dmMessages: db.dmMessages,
    folderPicker: new NativeFolderPicker(),
    staticDir: config.staticDir,
  };
}

export { createDatabaseContext };
