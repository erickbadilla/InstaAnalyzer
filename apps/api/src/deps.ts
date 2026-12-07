import type {
  BrowserSessionPort,
  CancelOperationUseCase,
  CompareSnapshotsUseCase,
  ConfirmOperationUseCase,
  ExecuteOperationUseCase,
  CreateAccountUseCase,
  CreatePrivacyListUseCase,
  DeleteAccountUseCase,
  DeletePrivacyListUseCase,
  DeleteSnapshotUseCase,
  GetAccountUseCase,
  GetFollowerMovementUseCase,
  GetOperationUseCase,
  GetPrivacyListUseCase,
  GetRelationshipAnalysisUseCase,
  CollectFromBrowserUseCase,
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
  RelationshipManagementPort,
  ReplacePrivacyListMembersUseCase,
  ReportItemResultsUseCase,
  ResolvePrivacySelectionUseCase,
  ResolveViewSelectionUseCase,
  UpdateAccountUseCase,
} from "@instaanalyzer/application";
import type { LocalSessionGuard } from "@instaanalyzer/infrastructure";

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

  /** Absolute path of the built dashboard to serve; omit for API-only use. */
  readonly staticDir?: string;
}
