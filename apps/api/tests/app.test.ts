import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "bun:test";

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
  watchtowerSurfacedKey,
  // AI assistant (ADR 0029): the use cases + registry the API module needs.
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
  type ChatStreamEvent,
  type DMInboxScanOptions,
  type DMInboxScanResult,
  type DMReadOptions,
  type DMReadResult,
  type LlmPort,
  type LlmRequest,
  type LlmStreamEvent,
  type StoryTrayScanResult,
  type StoryViewItemResult,
  type StoryViewOptions,
  type StoryViewRunResult,
  type TailscaleClient,
  type TailscaleServeResult,
  type TailscaleState,
  type TailscaleStatus,
} from "@instaanalyzer/application";
import { createDmMessage, createStoryMedia } from "@instaanalyzer/domain";
import { generateId } from "@instaanalyzer/shared";

import { createApp, type App, type AppDependencies } from "@instaanalyzer/api";
import { createWatchtowerCronHandler, runWatchtowerSweep } from "@instaanalyzer/api";
import {
  createDatabaseContext,
  DEVICE_CREDENTIAL_HEADER,
  FilesystemLlmCredentialStore,
  FilesystemStoryTempStore,
  LocalSessionGuard,
  SupervisedBrowserManagement,
  UnavailableBrowserSession,
  type FolderPickerPort,
} from "@instaanalyzer/infrastructure";
// The SSE stream helper is an internal module (not part of the package's public
// surface) — the keepalive regression test reaches it directly.
import { createChatEventStream } from "../src/modules/llm";

// ---------------------------------------------------------------------------
// Fixtures and helpers
// ---------------------------------------------------------------------------

const TOKEN = "test-token-123";
const BASE = "http://127.0.0.1:4321";
/** A tailnet hostname for the remote-access security tests (design D7). */
const TAILNET_HOST = "my-host.tailnet-name.ts.net";

/**
 * A configurable fake Tailscale client for the remote-access lifecycle tests
 * (design D2). Simulates the CLI without a real Tailscale: the detected state
 * and the serve results are injectable, so tests drive the enable/disable
 * branches hermetically.
 */
class FakeTailscale implements TailscaleClient {
  state: TailscaleState = "not_installed";
  hostname: string | null = null;
  /** Whether the serve actions succeed (default: yes). */
  serveOk = true;
  /** The ports `enableServe` was called with, in order. */
  readonly enabledPorts: number[] = [];

  async detect(): Promise<TailscaleStatus> {
    const connected = this.state === "connected";
    return {
      state: this.state,
      hostname: connected ? this.hostname : null,
      addresses: connected ? ["100.64.0.1"] : [],
      message: connected ? null : `Tailscale is ${this.state}.`,
    };
  }
  async enableServe(port: number): Promise<TailscaleServeResult> {
    this.enabledPorts.push(port);
    return this.serveOk ? { ok: true, message: null } : { ok: false, message: "serve failed" };
  }
  async verifyServe(): Promise<TailscaleServeResult> {
    return this.serveOk ? { ok: true, message: null } : { ok: false, message: "not serving" };
  }
  async resetServe(): Promise<TailscaleServeResult> {
    return { ok: true, message: null };
  }
}

/**
 * A scriptable fake LLM port for the assistant API tests (design D1/D7). Each
 * entry in `completions` is one completion's event list; the port yields them
 * in order, one completion per `stream()` call (the tool loop in the use case
 * drives the iterations). Tests push the events they want the model to emit.
 */
class ScriptedLlmPort implements LlmPort {
  /** One entry per completion; each is the list of events that completion yields. */
  completions: LlmStreamEvent[][] = [];
  /** The requests received, in order (for assertions). */
  readonly requests: LlmRequest[] = [];
  private index = 0;

  async *stream(req: LlmRequest): AsyncGenerator<LlmStreamEvent> {
    this.requests.push(req);
    const events = this.completions[this.index] ?? [];
    this.index++;
    for (const event of events) yield event;
  }
}

/** Standard people; profile ids are `ig:<pk>` (the pk-stable identity). */
const PEOPLE = {
  me: { pk: "1", username: "me" },
  a: { pk: "2", username: "alice" },
  b: { pk: "3", username: "bob" },
  c: { pk: "4", username: "carol" },
  d: { pk: "5", username: "dave" },
  e: { pk: "6", username: "erin" },
} as const;

/** A person record with the minimal fields the ingest path needs. */
const person = ({ pk, username }: { pk: string; username: string }) => ({
  pk,
  username,
  fullName: null,
  profilePicUrl: null,
  isPrivate: null,
});

/** The initial snapshot data used across most scenarios. */
const FIRST_EXPORT = {
  followers: [person(PEOPLE.a), person(PEOPLE.b), person(PEOPLE.c)],
  following: [person(PEOPLE.b), person(PEOPLE.d)],
  closeFriends: [],
  blocked: [],
  self: person(PEOPLE.me),
  exportedAt: null,
};

/**
 * A second snapshot (erin joins the followers) — the watchtower tests seed a
 * pair so the change digest has something to diff.
 */
const SECOND_EXPORT = {
  followers: [person(PEOPLE.a), person(PEOPLE.b), person(PEOPLE.c), person(PEOPLE.e)],
  following: [person(PEOPLE.b), person(PEOPLE.d)],
  closeFriends: [],
  blocked: [],
  self: person(PEOPLE.me),
  exportedAt: null,
};

/**
 * The deps behind each created app, so tests can drive a use case directly
 * (the ingest path) instead of an HTTP round trip.
 */
const testDeps = new WeakMap<App, AppDependencies>();

async function makeApp(overrides: Partial<AppDependencies> = {}) {
  const db = createDatabaseContext(":memory:");
  // A fake Tailscale client for the remote-access lifecycle (design D2):
  // hermetic — tests configure its state to drive enable/disable branches.
  const tailscale = new FakeTailscale();
  // Resolve the browser first so `collectFromBrowser` sees the same adapter
  // a test injects via `overrides.browser`.
  const browser = overrides.browser ?? new UnavailableBrowserSession();
  // Mirrors the CLI composition root: the supervised executor only exists
  // when a real browser adapter does; the stub (and its scripted test fakes,
  // which subclass it) keeps the user-guided workflow.
  const management =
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
  // Story viewing (experimental, ADR 0024): a real temp root + the use case.
  const storyTempRoot = await mkdtemp(join(tmpdir(), "igpm-story-temp-"));
  // Avatar cache root (design D3): a real directory the serve endpoint reads.
  const avatarsRoot = await mkdtemp(join(tmpdir(), "igpm-avatars-"));
  // The per-run temp store — shared by story viewing AND DM reading (the xma
  // preview thumbnails land in the same session-only temp root).
  const storyTempStore = new FilesystemStoryTempStore(storyTempRoot);
  const storyViewing = new StoryViewingUseCase(
    db.accounts,
    db.settings,
    db.storyMedia,
    storyTempStore,
    browser,
  );
  // Story-tray scan (spec `story-tray-scan`): the ephemeral snapshot lives in
  // the use case's in-memory hold (design D2 — no DB table).
  const storyTrayScan = new StoryTrayScanUseCase(db.accounts, db.snapshots, browser);
  // Silent DM reading (experimental, ADR 0025): opt-in / consent /
  // orchestration. The xma preview thumbnails share the story temp store
  // (session-only; purged at startup).
  const dmReading = new DmReadingUseCase(
    db.accounts,
    db.settings,
    db.dmMessages,
    storyTempStore,
    browser,
  );
  // AI assistant (ADR 0029): a real credential store in a temp dir + a
  // scriptable LLM port (tests push the events the model emits). The tool
  // registry carries the real read + action catalogs over the `:memory:` DB.
  const credentialsRoot = await mkdtemp(join(tmpdir(), "igpm-llm-credentials-"));
  const llmCredentials = new FilesystemLlmCredentialStore(credentialsRoot);
  const llmPermissionService = new LlmPermissionService(db.llmPermissions);
  const llmPort = new ScriptedLlmPort();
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
    () => llmPort,
    new AnalyticsSummaryBuilder(db.accounts, db.snapshots),
    db.settings,
    toolRegistry,
  );
  const deps: AppDependencies = {
    guard: new LocalSessionGuard({ port: 4321, protocol: "http" }, TOKEN),
    version: "0.0.0-test",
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
    ),
    importExport,
    listImports: new ListImportHistoryUseCase(db.accounts, db.importRecords),
    getAnalysis: new GetRelationshipAnalysisUseCase(db.accounts, db.snapshots),
    listRelationshipView: new ListRelationshipViewUseCase(db.accounts, db.snapshots, db.profiles),
    listBlockedAccounts: new ListBlockedAccountsUseCase(db.accounts, db.snapshots, db.profiles),
    compareSnapshots: new CompareSnapshotsUseCase(db.accounts, db.snapshots, db.profiles),
    getFollowerMovement: new GetFollowerMovementUseCase(db.accounts, db.snapshots, db.profiles),
    listMovementRows: new ListMovementRowsUseCase(db.accounts, db.snapshots, db.profiles),
    getChangeDigest: new GetChangeDigestUseCase(
      db.accounts,
      db.snapshots,
      db.profiles,
      db.tracking,
    ),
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
    // Account tracking (spec `account-tracking`): target management + scan.
    addTrackedTarget: new AddTrackedTargetUseCase(db.accounts, db.tracking),
    removeTrackedTarget: new RemoveTrackedTargetUseCase(db.accounts, db.tracking),
    listTrackedTargets: new ListTrackedTargetsUseCase(db.accounts, db.tracking),
    scanTarget: new ScanTargetUseCase(db.accounts, db.tracking, db.profiles, browser, db.unitOfWork),
    listTrackedScanAttempts: new ListTrackedScanAttemptsUseCase(db.accounts, db.tracking),
    getTrackedMovement: new GetTrackedMovementUseCase(db.accounts, db.tracking, db.profiles),
    getTrackedTrend: new GetTrackedTrendUseCase(db.accounts, db.tracking),
    listTrackedSnapshots: new ListTrackedSnapshotsUseCase(db.accounts, db.tracking),
    getTrackedSnapshotMembers: new GetTrackedSnapshotMembersUseCase(
      db.accounts,
      db.tracking,
      db.profiles,
    ),
    storyMedia: db.storyMedia,
    storyTempRoot,
    avatarsRoot,
    storyViewing,
    storyTrayScan,
    dmReading,
    dmMessages: db.dmMessages,
    folderPicker: new FakeFolderPicker({ path: "/picked/folder" }),
    // Remote access (spec `remote-access`): device pairing.
    pairing: new PairingUseCase(db.pairedDevices),
    // Remote-access lifecycle (design D1/D2): a fake Tailscale client so the
    // enable/disable branches are hermetic (no real Tailscale in tests).
    remoteAccess: new RemoteAccessUseCase(tailscale, db.settings, 4321),
    // Web Push (design D6): a deterministic fake key generator (hermetic —
    // no real VAPID key generation in tests).
    push: new PushSubscriptionUseCase(
      db.settings,
      db.pushSubscriptions,
      () => ({ publicKey: "test-vapid-public-key", privateKey: "test-vapid-private-key" }),
    ),
    // AI assistant (ADR 0029): provider + permission management, the streaming
    // chat use case (scriptable LLM port), the disable-flag settings, and the
    // conversation store.
    listLlmProviders: new ListLlmProvidersUseCase(db.llmProviders),
    saveLlmProvider: new SaveLlmProviderUseCase(db.llmProviders, llmCredentials),
    deleteLlmProvider: new DeleteLlmProviderUseCase(db.llmProviders, llmCredentials),
    checkLlmProviderConnection: new CheckLlmProviderConnectionUseCase(
      db.llmProviders,
      llmCredentials,
      () => llmPort,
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
    watchtower: new WatchtowerService(
      db.accounts,
      db.snapshots,
      db.settings,
      new GetChangeDigestUseCase(db.accounts, db.snapshots, db.profiles, db.tracking),
    ),
    ...overrides,
  };
  const app = createApp(deps);
  testDeps.set(app, deps);
  // `db` is returned so route tests can seed fixtures (e.g. tracked snapshots
  // for the movement/trend routes) directly into the in-memory database.
  // `llmPort` is the scriptable LLM adapter the assistant tests drive.
  return { app, deps, tailscale, db, llmPort, credentialsRoot };
}

interface RequestOpts {
  token?: "yes" | "no" | string;
  origin?: string;
  host?: string;
  json?: unknown;
  headers?: Record<string, string>;
}

async function request(
  app: App,
  method: string,
  path: string,
  opts: RequestOpts = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...opts.headers };
  const token = opts.token === "no" ? null : (opts.token ?? TOKEN);
  if (token) headers["x-igpm-session"] = token;
  if (opts.origin !== undefined) headers["origin"] = opts.origin;
  if (opts.host !== undefined) headers["host"] = opts.host;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.json);
  }
  return app.handle(new Request(`${BASE}${path}`, { method, headers, body }));
}

/**
 * Permissive JSON shape for the test helpers. `response.json()` is untyped,
 * and these helpers read both object and array envelopes with nested fields
 * and `.map()` calls, so a single `Record<string, any>` (rather than a
 * `no-explicit-any`-banned inline `any`) keeps every call site compiling.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- justified: untyped `response.json()`
type LooseJson = Record<string, any>;

async function readJson(response: Response): Promise<LooseJson> {
  return (await response.json()) as LooseJson;
}

async function createAccountFixture(app: App, displayName = "Personal") {
  const response = await request(app, "POST", "/api/accounts", {
    json: { displayName },
  });
  expect(response.status).toBe(201);
  const account = await readJson(response);
  return account as { id: string };
}

/** Account + the standard first snapshot (3 followers, 2 following). */
async function accountWithSnapshot(app: App) {
  const deps = testDeps.get(app)!;
  const account = await createAccountFixture(app);
  const result = await deps.importExport.execute({
    accountId: account.id,
    sourceFileName: "instagram_data.zip",
    export: FIRST_EXPORT,
  });
  return { account: account as { id: string }, snapshot: result.snapshot as { id: string } };
}

function errorOf(body: LooseJson) {
  return body.error as { code: string; message: string; details?: LooseJson };
}

/**
 * Scripted folder picker for the API tests: returns a configured path (or
 * `null` for cancel, or throws for "dialog unavailable"). Records the prompts
 * it was called with.
 */
class FakeFolderPicker implements FolderPickerPort {
  /** The prompts pickFolder was called with, in order. */
  readonly calls: string[] = [];
  private readonly result: string | null;
  private readonly failure: string | null;

  constructor(options: { path?: string | null; failWith?: string } = {}) {
    this.result = options.path ?? null;
    this.failure = options.failWith ?? null;
  }

  async pickFolder(prompt: string): Promise<string | null> {
    this.calls.push(prompt);
    if (this.failure !== null) throw new Error(this.failure);
    return this.result;
  }
}

// ---------------------------------------------------------------------------
// Story viewing (experimental, ADR 0024; spec `story-viewing`)
// ---------------------------------------------------------------------------

/** One scripted story item the fake browser "downloads". */
interface ScriptedItem {
  pk: string;
  mediaType: "image" | "video";
  author?: string | null;
  takenAt?: number | null;
  /** Defaults to true; false scripts a failed download (no tempPath). */
  ok?: boolean;
}

/**
 * Scripted story session for the API integration tests: extends the
 * unavailable stub (so `makeApp` keeps the user-guided management path) and
 * overrides `viewStories` with scripted results. Scripted items are
 * materialized as REAL files in the run's temp folder at call time, so the
 * recorded `story_media` rows point at bytes the serve/save endpoints can
 * actually read.
 */
class ScriptedStorySession extends UnavailableBrowserSession {
  private readonly script = new Map<string, StoryViewRunResult>();
  /** The usernames viewStories was actually called with, in order. */
  readonly calls: string[] = [];

  scriptFor(
    username: string,
    result: { items?: ScriptedItem[] } & Omit<Partial<StoryViewRunResult>, "items">,
  ): this {
    const { items, ...rest } = result;
    const scriptedItems: StoryViewItemResult[] = (items ?? []).map((spec) => ({
      pk: spec.pk,
      author: spec.author ?? null,
      mediaType: spec.mediaType,
      takenAt: spec.takenAt ?? null,
      ok: spec.ok ?? true,
      // Placeholder — replaced with the real path in viewStories.
      tempPath: `pending:${spec.pk}`,
    }));
    this.script.set(username, {
      username,
      opened: true,
      blockApplied: true,
      abortedCount: 1,
      restricted: false,
      items: scriptedItems,
      message: null,
      ...rest,
    });
    return this;
  }

  async viewStories(accountId: string, options: StoryViewOptions): Promise<StoryViewRunResult> {
    void accountId;
    this.calls.push(options.username);
    const scripted = this.script.get(options.username);
    if (!scripted) return super.viewStories(accountId, options);
    const items: StoryViewItemResult[] = scripted.items.map((item) => {
      if (!item.ok) return { ...item, error: "download failed" };
      const ext = item.mediaType === "video" ? "mp4" : "jpg";
      const tempPath = join(options.tempDir, `${item.pk}.${ext}`);
      // Real bytes on disk — the serve/save endpoints read them back.
      void Bun.write(tempPath, `story-bytes-${item.pk}`);
      return { ...item, tempPath, bytes: `story-bytes-${item.pk}`.length };
    });
    return { ...scripted, items };
  }
}

// ---------------------------------------------------------------------------
// Security
// ---------------------------------------------------------------------------

describe("API security", () => {
  test("rejects /api requests without a session token", async () => {
    const { app } = await makeApp();
    const response = await request(app, "GET", "/api/health", { token: "no" });
    expect(response.status).toBe(401);
    const body = await readJson(response);
    expect(errorOf(body).code).toBe("UNAUTHORIZED");
  });

  test("rejects a wrong token", async () => {
    const { app } = await makeApp();
    const response = await request(app, "GET", "/api/health", { token: "wrong-token" });
    expect(response.status).toBe(401);
  });

  test("accepts the token from the query string", async () => {
    const { app } = await makeApp();
    const response = await request(app, "GET", `/api/health?token=${TOKEN}`, {
      token: "no",
    });
    expect(response.status).toBe(200);
  });

  test("accepts the token from the session cookie", async () => {
    const { app } = await makeApp();
    const response = await request(app, "GET", "/api/health", {
      token: "no",
      headers: { cookie: `igpm_session=${TOKEN}` },
    });
    expect(response.status).toBe(200);
  });

  test("rejects a non-loopback Host header (DNS-rebinding defense)", async () => {
    const { app } = await makeApp();
    const response = await request(app, "GET", "/api/health", { host: "evil.com" });
    expect(response.status).toBe(403);
    const body = await readJson(response);
    expect(errorOf(body).code).toBe("FORBIDDEN_HOST");
  });

  test("rejects a cross-origin mutation", async () => {
    const { app } = await makeApp();
    const response = await request(app, "POST", "/api/accounts", {
      origin: "http://evil.example",
      json: { displayName: "Hax" },
    });
    expect(response.status).toBe(403);
    const body = await readJson(response);
    expect(errorOf(body).code).toBe("FORBIDDEN_ORIGIN");
  });

  test("allows a same-origin mutation", async () => {
    const { app } = await makeApp();
    const response = await request(app, "POST", "/api/accounts", {
      origin: BASE,
      json: { displayName: "Personal" },
    });
    expect(response.status).toBe(201);
  });

  test("rejects a mutation from a different loopback port (not same-origin)", async () => {
    const { app } = await makeApp();
    const response = await request(app, "POST", "/api/accounts", {
      origin: "http://127.0.0.1:80", // e.g. another local dev server
      json: { displayName: "Hax" },
    });
    expect(response.status).toBe(403);
    const body = await readJson(response);
    expect(errorOf(body).code).toBe("FORBIDDEN_ORIGIN");
  });

  test("allows a non-browser mutation (no Origin header)", async () => {
    const { app } = await makeApp();
    const response = await request(app, "POST", "/api/accounts", {
      json: { displayName: "Personal" },
    });
    expect(response.status).toBe(201);
  });

  test("answers a CORS preflight from a loopback origin", async () => {
    const { app } = await makeApp();
    const response = await request(app, "OPTIONS", "/api/accounts", {
      origin: BASE,
      headers: { "access-control-request-method": "POST" },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(BASE);
  });

  test("health reports version and schema version", async () => {
    const { app } = await makeApp();
    const response = await request(app, "GET", "/api/health");
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.status).toBe("ok");
    expect(body.version).toBe("0.0.0-test");
    // 17 migrations: base schema, story operation types, close friends (ADR 0015),
    // post-audience removal (ADR 0022), block/unblock (ADR 0023), story media (ADR 0024),
    // DM messages (ADR 0025), DM message media (ADR 0025), DM tap-through link (ADR 0025),
    // DM emoji reactions (ADR 0025), DM voice audio (ADR 0025), paired devices +
    // push subscriptions (remote access, spec `remote-access`), account tracking
    // (spec `account-tracking`), tracked snapshot partial status (spec `account-tracking`),
    // LLM assistant tables (ADR 0029, spec `ai-chat`), and the browser-session
    // permission scope (ADR 0029 amendment).
    expect(body.schemaVersion).toBe(17);
    expect(typeof body.time).toBe("string");
  });

  test("error envelopes carry a code and never a stack", async () => {
    const { app } = await makeApp();
    const response = await request(app, "GET", "/api/accounts/definitely-not-there");
    const body = await readJson(response);
    expect(response.status).toBe(404);
    expect(errorOf(body).code).toBe("ACCOUNT_NOT_FOUND");
    expect(typeof errorOf(body).message).toBe("string");
    expect("stack" in body).toBe(false);
    expect("cause" in body.error).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// API security: remote access (spec `remote-access`; design D7). The app's
// listener stays 127.0.0.1; the tailnet hostname is allowlisted and a paired
// device credential is an additional authorization. Loopback behavior is
// unchanged when remote access is off.
// ---------------------------------------------------------------------------

describe("API security: remote access", () => {
  /** Enables remote access on the guard and wires the device verifier. */
  async function enableRemoteAccess(app: App, deps: AppDependencies) {
    deps.guard.setRemoteHostnames([TAILNET_HOST]);
    deps.guard.setDeviceVerifier((cred) => deps.pairing.verifyDevice(cred));
  }

  /** Pairs a device through the app and returns its credential. */
  async function pairDevice(app: App): Promise<{ deviceId: string; credential: string }> {
    const session = await request(app, "POST", "/api/pairing/session", {
      json: { label: "Phone" },
    });
    const { token } = await readJson(session);
    // Claim is exempt from the token gate (the phone has no session token).
    const claim = await request(app, "POST", "/api/pairing/claim", {
      token: "no",
      json: { token },
    });
    expect(claim.status).toBe(200);
    const { device, credential } = await readJson(claim);
    return { deviceId: device.id, credential };
  }

  test("a tailnet Host + https origin is accepted when remote access is on", async () => {
    const { app, deps } = await makeApp();
    await enableRemoteAccess(app, deps);
    const response = await request(app, "POST", "/api/accounts", {
      host: TAILNET_HOST,
      origin: `https://${TAILNET_HOST}`,
      json: { displayName: "Remote" },
    });
    // Not 403: the tailnet host/origin passed validation; the token authorizes.
    expect(response.status).toBe(201);
  });

  test("a tailnet Host is rejected when remote access is off", async () => {
    const { app } = await makeApp();
    // No setRemoteHostnames → remote access off → the tailnet host is not
    // allowlisted (DNS-rebinding defense intact).
    const response = await request(app, "POST", "/api/accounts", {
      host: TAILNET_HOST,
      origin: `https://${TAILNET_HOST}`,
      json: { displayName: "Remote" },
    });
    expect(response.status).toBe(403);
    expect(errorOf(await readJson(response)).code).toBe("FORBIDDEN_HOST");
  });

  test("a device credential authorizes a mutation without the session token", async () => {
    const { app, deps } = await makeApp();
    await enableRemoteAccess(app, deps);
    const { credential } = await pairDevice(app);

    const response = await request(app, "POST", "/api/accounts", {
      token: "no",
      headers: { [DEVICE_CREDENTIAL_HEADER]: credential },
      json: { displayName: "Remote" },
    });
    expect(response.status).toBe(201);
    // The session cookie is NEVER leaked to a device-authorized request — the
    // device must not receive the host's startup token.
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  test("a revoked device credential is refused", async () => {
    const { app, deps } = await makeApp();
    await enableRemoteAccess(app, deps);
    const { deviceId, credential } = await pairDevice(app);

    // Revoke the device (with a session token).
    const revoke = await request(app, "DELETE", `/api/paired-devices/${deviceId}`);
    expect(revoke.status).toBe(200);

    // The revoked credential is now refused (the verifier returns null).
    const response = await request(app, "POST", "/api/accounts", {
      token: "no",
      headers: { [DEVICE_CREDENTIAL_HEADER]: credential },
      json: { displayName: "Remote" },
    });
    expect(response.status).toBe(401);
  });

  test("a device credential is refused when remote access is off", async () => {
    const { app, deps } = await makeApp();
    // Wire the verifier, but do NOT enable remote access (no allowlisted host):
    // defense in depth — a stale verifier can never authorize a device.
    deps.guard.setDeviceVerifier((cred) => deps.pairing.verifyDevice(cred));

    const response = await request(app, "POST", "/api/accounts", {
      token: "no",
      headers: { [DEVICE_CREDENTIAL_HEADER]: "any-credential" },
      json: { displayName: "Remote" },
    });
    expect(response.status).toBe(401);
  });

  test("the pairing-claim route is exempt from the token gate", async () => {
    const { app } = await makeApp();
    const session = await request(app, "POST", "/api/pairing/session", {
      json: { label: "Phone" },
    });
    const { token } = await readJson(session);

    // Claim WITHOUT a session token (the phone has none) → the pairing token
    // authorizes, not the session token. Not 401.
    const claim = await request(app, "POST", "/api/pairing/claim", {
      token: "no",
      json: { token },
    });
    expect(claim.status).toBe(200);
    // The session cookie is not leaked to the claim response either.
    expect(claim.headers.get("set-cookie")).toBeNull();
  });

  test("loopback behavior is unchanged when remote access is off", async () => {
    const { app } = await makeApp();
    // Loopback + token still works.
    const ok = await request(app, "GET", "/api/health");
    expect(ok.status).toBe(200);
    // Loopback without a token is still refused.
    const noToken = await request(app, "GET", "/api/health", { token: "no" });
    expect(noToken.status).toBe(401);
    // A non-loopback Host is still refused.
    const badHost = await request(app, "GET", "/api/health", { host: "evil.com" });
    expect(badHost.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

describe("accounts", () => {
  test("create, list, get, update, delete lifecycle", async () => {
    const { app } = await makeApp();

    const created = await readJson(
      await request(app, "POST", "/api/accounts", {
        json: { displayName: "Personal" },
      }),
    );
    expect(created.id).toBeTruthy();
    expect(created.instagramUsername).toBe(null);

    const list = await readJson(await request(app, "GET", "/api/accounts"));
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(created.id);

    const fetched = await readJson(await request(app, "GET", `/api/accounts/${created.id}`));
    expect(fetched.displayName).toBe("Personal");

    const updated = await readJson(
      await request(app, "PATCH", `/api/accounts/${created.id}`, {
        json: { instagramUsername: "me", isPrivate: true },
      }),
    );
    expect(updated.instagramUsername).toBe("me");
    expect(updated.isPrivate).toBe(true);

    const deleted = await request(app, "DELETE", `/api/accounts/${created.id}`);
    expect(deleted.status).toBe(204);

    const gone = await request(app, "GET", `/api/accounts/${created.id}`);
    expect(gone.status).toBe(404);
  });

  test("rejects an invalid instagram username with 400", async () => {
    const { app } = await makeApp();
    const response = await request(app, "POST", "/api/accounts", {
      json: { displayName: "Personal", instagramUsername: "bad name here" },
    });
    expect(response.status).toBe(400);
    const body = await readJson(response);
    expect(errorOf(body).code).toBe("INVALID_USERNAME");
  });

  test("blocks deletion while data exists, allows force", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);

    const blocked = await request(app, "DELETE", `/api/accounts/${account.id}`);
    expect(blocked.status).toBe(409);
    const body = await readJson(blocked);
    expect(errorOf(body).code).toBe("ACCOUNT_IN_USE");
    // Blocker counts are nested under `details.blockers` (with the account
    // `id` alongside), matching the dashboard's ACCOUNT_IN_USE handling.
    expect(errorOf(body).details?.blockers?.snapshots).toBe(1);

    const forced = await request(app, "DELETE", `/api/accounts/${account.id}?force=true`);
    expect(forced.status).toBe(204);
  });
});

// ---------------------------------------------------------------------------
// Import history
// ---------------------------------------------------------------------------

describe("import history", () => {
  test("lists import history", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const history = await readJson(
      await request(app, "GET", `/api/imports?accountId=${account.id}`),
    );
    expect(history).toHaveLength(1);
    expect(history[0].validCount).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// Relationships
// ---------------------------------------------------------------------------

describe("relationships", () => {
  test("analysis returns set-based counts", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const body = await readJson(
      await request(app, "GET", `/api/relationships/analysis?accountId=${account.id}`),
    );
    expect(body.counts).toEqual({
      followers: 3,
      following: 2,
      mutual: 1,
      notFollowingBack: 1,
      fans: 2,
    });
  });

  test("lists a derived view with rows enriched from profiles", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const body = await readJson(
      await request(app, "GET", `/api/relationships/notFollowingBack?accountId=${account.id}`),
    );
    expect(body.total).toBe(1);
    expect(body.rows[0].username).toBe("dave");
    expect(body.rows[0].relationship).toBe("not-following-back");
  });

  test("searches a view case-insensitively", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const hit = await readJson(
      await request(
        app,
        "GET",
        `/api/relationships/followers?accountId=${account.id}&searchTerm=cAR`,
      ),
    );
    expect(hit.total).toBe(1);
    expect(hit.rows[0].username).toBe("carol");

    const miss = await readJson(
      await request(
        app,
        "GET",
        `/api/relationships/followers?accountId=${account.id}&searchTerm=nobody`,
      ),
    );
    expect(miss.total).toBe(0);
  });

  test("paginates a view", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const page1 = await readJson(
      await request(
        app,
        "GET",
        `/api/relationships/followers?accountId=${account.id}&pageSize=2&page=1`,
      ),
    );
    expect(page1.total).toBe(3);
    expect(page1.rows).toHaveLength(2);
    const page2 = await readJson(
      await request(
        app,
        "GET",
        `/api/relationships/followers?accountId=${account.id}&pageSize=2&page=2`,
      ),
    );
    expect(page2.rows).toHaveLength(1);
  });

  test("resolves a full selection server-side", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const body = await readJson(
      await request(app, "POST", "/api/relationships/selection", {
        json: { accountId: account.id, view: "notFollowingBack" },
      }),
    );
    expect(body.total).toBe(1);
    expect(body.profileIds).toEqual(["ig:5"]);
  });

  test("404s for an unknown account", async () => {
    const { app } = await makeApp();
    const response = await request(
      app,
      "GET",
      "/api/relationships/analysis?accountId=does-not-exist",
    );
    expect(response.status).toBe(404);
  });

  test("lists snapshots newest-first and compares two of them", async () => {
    const { app, deps } = await makeApp();
    const { account, snapshot: s1 } = await accountWithSnapshot(app);

    // Second snapshot: erin gains a follow-back, dave is no longer followed.
    const second = await deps.importExport.execute({
      accountId: account.id,
      sourceFileName: "instagram_data_2.zip",
      export: {
        ...FIRST_EXPORT,
        followers: [person(PEOPLE.a), person(PEOPLE.b), person(PEOPLE.c), person(PEOPLE.e)],
        following: [person(PEOPLE.b)],
      },
    });

    const list = await readJson(
      await request(app, "GET", `/api/snapshots?accountId=${account.id}`),
    );
    expect(list).toHaveLength(2);
    expect(list[0].id).toBe(second.snapshot.id);

    const compare = await readJson(
      await request(app, "POST", "/api/snapshots/compare", {
        json: {
          accountId: account.id,
          olderSnapshotId: s1.id,
          newerSnapshotId: second.snapshot.id,
        },
      }),
    );
    // Per kind: erin (ig:6) is a follower gain; dave (ig:5) — followed but
    // never a follower — is a following loss, never follower movement.
    expect(
      compare.followers.gained.map((g: { profileId: string }) => g.profileId),
    ).toEqual(["ig:6"]);
    expect(compare.followers.lost).toHaveLength(0);
    expect(compare.following.gained).toHaveLength(0);
    expect(
      compare.following.lost.map((l: { profileId: string }) => l.profileId),
    ).toEqual(["ig:5"]);
    expect(compare.followers.unchangedCount).toBe(3);
    expect(compare.following.unchangedCount).toBe(1);
  });

  test("deletes a snapshot", async () => {
    const { app } = await makeApp();
    const { account, snapshot } = await accountWithSnapshot(app);
    const response = await request(
      app,
      "DELETE",
      `/api/snapshots/${snapshot.id}?accountId=${account.id}`,
    );
    expect(response.status).toBe(204);
    const list = await readJson(
      await request(app, "GET", `/api/snapshots?accountId=${account.id}`),
    );
    expect(list).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

describe("operations", () => {
  test("prepare → confirm → results lifecycle with the local (no-executor) mode", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);

    const prepared = await readJson(
      await request(app, "POST", "/api/operations", {
        json: {
          accountId: account.id,
          type: "UNFOLLOW_ACCOUNT",
          profileIds: ["ig:5"],
        },
      }),
    );
    expect(prepared.status).toBe("ready");
    expect(prepared.title).toBe("Unfollow 1 account");

    const confirmed = await readJson(
      await request(app, "POST", `/api/operations/${prepared.id}/confirm`, {
        json: { decision: "confirmed" },
      }),
    );
    // No executor adapter → the user performs the action in the browser.
    expect(confirmed.status).toBe("awaiting_user_action");

    const reported = await readJson(
      await request(app, "POST", `/api/operations/${prepared.id}/results`, {
        json: { results: [{ profileId: "ig:5", outcome: "succeeded" }] },
      }),
    );
    expect(reported.status).toBe("completed");
    // The user says it worked; nothing verified it externally.
    expect(reported.verificationStatus).toBe("user_confirmed");
  });

  test("verified results escalate to externally_verified", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const prepared = await readJson(
      await request(app, "POST", "/api/operations", {
        json: {
          accountId: account.id,
          type: "UNFOLLOW_ACCOUNT",
          profileIds: ["ig:5"],
        },
      }),
    );
    await request(app, "POST", `/api/operations/${prepared.id}/confirm`, {
      json: { decision: "confirmed" },
    });
    const reported = await readJson(
      await request(app, "POST", `/api/operations/${prepared.id}/results`, {
        json: { results: [{ profileId: "ig:5", outcome: "succeeded", verified: true }] },
      }),
    );
    expect(reported.verificationStatus).toBe("externally_verified");
  });

  test("prepare refuses profiles outside the expected relationship set", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const response = await request(app, "POST", "/api/operations", {
      json: {
        accountId: account.id,
        type: "UNFOLLOW_ACCOUNT",
        profileIds: ["ig:2"], // alice is a fan, not in the following set
      },
    });
    expect(response.status).toBe(422);
    const body = await readJson(response);
    expect(errorOf(body).code).toBe("PRIVACY_SELECTION_INCOMPLETE");
  });

  test("prepare refuses unknown profiles with 404", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const response = await request(app, "POST", "/api/operations", {
      json: {
        accountId: account.id,
        type: "UNFOLLOW_ACCOUNT",
        profileIds: ["ig:999"],
      },
    });
    expect(response.status).toBe(404);
    const body = await readJson(response);
    expect(errorOf(body).code).toBe("PROFILE_NOT_FOUND");
  });

  test("prepare refuses an empty selection", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const response = await request(app, "POST", "/api/operations", {
      json: { accountId: account.id, type: "UNFOLLOW_ACCOUNT", profileIds: [] },
    });
    expect(response.status).toBe(422);
  });

  test("cancel moves the operation to cancelled", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const prepared = await readJson(
      await request(app, "POST", "/api/operations", {
        json: {
          accountId: account.id,
          type: "REMOVE_FOLLOWER",
          profileIds: ["ig:2", "ig:3"],
        },
      }),
    );
    const body = await readJson(
      await request(app, "POST", `/api/operations/${prepared.id}/cancel`, { json: {} }),
    );
    expect(body.status).toBe("cancelled");
  });

  test("a mismatched active account is rejected", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const other = await createAccountFixture(app, "Other");
    const prepared = await readJson(
      await request(app, "POST", "/api/operations", {
        json: {
          accountId: account.id,
          type: "UNFOLLOW_ACCOUNT",
          profileIds: ["ig:5"],
        },
      }),
    );
    const response = await request(app, "POST", `/api/operations/${prepared.id}/confirm`, {
      json: { decision: "confirmed", activeAccountId: other.id },
    });
    expect(response.status).toBe(409);
    const body = await readJson(response);
    expect(errorOf(body).code).toBe("OPERATION_CONFLICT");
  });

  test("results cannot be reported for a non-running operation", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const prepared = await readJson(
      await request(app, "POST", "/api/operations", {
        json: {
          accountId: account.id,
          type: "UNFOLLOW_ACCOUNT",
          profileIds: ["ig:5"],
        },
      }),
    );
    const response = await request(app, "POST", `/api/operations/${prepared.id}/results`, {
      json: { results: [{ profileId: "ig:5", outcome: "succeeded" }] },
    });
    expect(response.status).toBe(409);
  });

  test("lists operations and returns enriched details", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const prepared = await readJson(
      await request(app, "POST", "/api/operations", {
        json: {
          accountId: account.id,
          type: "UNFOLLOW_ACCOUNT",
          profileIds: ["ig:5"],
        },
      }),
    );

    const list = await readJson(
      await request(app, "GET", `/api/operations?accountId=${account.id}`),
    );
    expect(list.total).toBe(1);
    expect(list.operations[0].id).toBe(prepared.id);

    const detail = await readJson(await request(app, "GET", `/api/operations/${prepared.id}`));
    expect(detail.items[0].username).toBe("dave");
    expect(detail.items[0].status).toBe("pending");
  });

  test("prepare a close friends apply records the consent preview (ADR 0015)", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const prepared = await readJson(
      await request(app, "POST", "/api/operations", {
        json: {
          accountId: account.id,
          type: "APPLY_CLOSE_FRIENDS_SELECTION",
          profileIds: ["ig:3", "ig:5"],
        },
      }),
    );
    expect(prepared.status).toBe("ready");
    expect(prepared.title).toBe("Apply Close Friends list (2 people)");

    const detail = await readJson(await request(app, "GET", `/api/operations/${prepared.id}`));
    const preview = detail.operation.payload.closeFriends as
      | { preview: { kept: string[]; added: string[]; removed: string[]; currentKnown: boolean } }
      | undefined;
    expect(preview).toBeDefined();
    // The fixture export has no Close Friends section: the current list is
    // unknown, so the consent says the run reconciles the live page.
    expect(preview!.preview.currentKnown).toBe(false);
    expect(preview!.preview.added).toEqual(["bob", "dave"]);
    expect(preview!.preview.kept).toEqual([]);
    expect(preview!.preview.removed).toEqual([]);
  });

  test("prepare accepts an empty close friends selection (it clears the platform list)", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const prepared = await readJson(
      await request(app, "POST", "/api/operations", {
        json: {
          accountId: account.id,
          type: "APPLY_CLOSE_FRIENDS_SELECTION",
          profileIds: [],
        },
      }),
    );
    expect(prepared.status).toBe("ready");
    expect(prepared.title).toBe("Apply Close Friends list (clear the list)");
    const detail = await readJson(await request(app, "GET", `/api/operations/${prepared.id}`));
    expect(detail.items).toHaveLength(0);
  });

  test("prepare refuses a close friends pick outside the following set", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const response = await request(app, "POST", "/api/operations", {
      json: {
        accountId: account.id,
        type: "APPLY_CLOSE_FRIENDS_SELECTION",
        profileIds: ["ig:2"], // alice is a fan — the CF page cannot render her
      },
    });
    expect(response.status).toBe(422);
    expect(errorOf(await readJson(response)).code).toBe("PRIVACY_SELECTION_INCOMPLETE");
  });

  // --- BLOCK_ACCOUNT free-text usernames (ADR 0023) ---------------------

  test("prepare a block with free-text usernames resolves and provisions profiles", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const response = await request(app, "POST", "/api/operations", {
      json: {
        accountId: account.id,
        type: "BLOCK_ACCOUNT",
        profileIds: [],
        // "alice" resolves to the existing row; "stranger_new" is in NO
        // snapshot — free-text targets skip the relationship guard, the
        // prepare provisions the derived profile.
        usernames: ["alice", "stranger_new"],
        title: "Block the rascals",
      },
    });
    expect(response.status).toBe(201);
    const prepared = await readJson(response);
    expect(prepared.status).toBe("ready");
    expect(prepared.type).toBe("BLOCK_ACCOUNT");
    expect(prepared.title).toBe("Block the rascals");
    const detail = await readJson(await request(app, "GET", `/api/operations/${prepared.id}`));
    expect(detail.items).toHaveLength(2);
    expect(detail.items.map((i: LooseJson) => i.profileId).sort()).toEqual([
      "ig:2",
      "un:stranger_new",
    ]);
  });

  test("prepare refuses a block with an invalid username", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const response = await request(app, "POST", "/api/operations", {
      json: {
        accountId: account.id,
        type: "BLOCK_ACCOUNT",
        profileIds: [],
        usernames: ["bad name!"],
      },
    });
    expect(response.status).toBe(400);
    expect(errorOf(await readJson(response)).code).toBe("INVALID_USERNAME");
  });

  test("prepare refuses usernames on any operation type other than BLOCK_ACCOUNT", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const response = await request(app, "POST", "/api/operations", {
      json: {
        accountId: account.id,
        type: "UNFOLLOW_ACCOUNT",
        profileIds: ["ig:5"],
        usernames: ["stranger_new"],
      },
    });
    expect(response.status).toBe(409);
    expect(errorOf(await readJson(response)).code).toBe("OPERATION_CONFLICT");
  });

  test("prepare refuses an empty block (usernames count as targets)", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const response = await request(app, "POST", "/api/operations", {
      json: {
        accountId: account.id,
        type: "BLOCK_ACCOUNT",
        profileIds: [],
      },
    });
    expect(response.status).toBe(422);
    expect(errorOf(await readJson(response)).code).toBe("PRIVACY_SELECTION_INCOMPLETE");
  });
});

// ---------------------------------------------------------------------------
// Blocked list (ADR 0023)
// ---------------------------------------------------------------------------

describe("blocked list", () => {
  /** An account whose LATEST snapshot carries the blocked channel. */
  async function accountWithBlocked(app: App) {
    const deps = testDeps.get(app)!;
    const { account } = await accountWithSnapshot(app);
    await deps.importExport.execute({
      accountId: account.id,
      sourceFileName: "blocked-capture.zip",
      export: {
        followers: [person(PEOPLE.a)],
        following: [person(PEOPLE.b)],
        closeFriends: [],
        blocked: [person(PEOPLE.d), person(PEOPLE.e)],
        self: null,
        exportedAt: null,
      },
    });
    return account;
  }

  test("lists the latest snapshot's blocked entries with profile enrichment", async () => {
    const { app } = await makeApp();
    const account = await accountWithBlocked(app);
    const response = await request(app, "GET", `/api/blocked/list?accountId=${account.id}`);
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.total).toBe(2);
    // The relationship-direction entries of the same snapshot never surface.
    expect(body.rows.map((r: LooseJson) => r.username)).toEqual(["dave", "erin"]);
    expect(body.rows[0].profileId).toBe("ig:5");
    expect(body.rows[0].usernameAtCapture).toBe("dave");
    expect(body.snapshot.id).toBeTruthy();
  });

  test("the search filter is a case-insensitive substring match", async () => {
    const { app } = await makeApp();
    const account = await accountWithBlocked(app);
    const response = await request(
      app,
      "GET",
      `/api/blocked/list?accountId=${account.id}&searchTerm=DAV`,
    );
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.total).toBe(1);
    expect(body.rows[0].username).toBe("dave");
  });

  test("an account without a blocked capture lists an empty page, not an error", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app); // FIRST_EXPORT: blocked []
    const response = await request(app, "GET", `/api/blocked/list?accountId=${account.id}`);
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.total).toBe(0);
    expect(body.rows).toEqual([]);
  });

  test("filter bounds are validated at the schema boundary", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const tooBig = await request(
      app,
      "GET",
      `/api/blocked/list?accountId=${account.id}&pageSize=500`,
    );
    expect(tooBig.status).toBe(422);
    const zeroPage = await request(
      app,
      "GET",
      `/api/blocked/list?accountId=${account.id}&page=0`,
    );
    expect(zeroPage.status).toBe(422);
  });

  test("404s for an unknown account and for an account without snapshots", async () => {
    const { app } = await makeApp();
    const ghost = await request(app, "GET", "/api/blocked/list?accountId=ghost");
    expect(ghost.status).toBe(404);
    expect(errorOf(await readJson(ghost)).code).toBe("ACCOUNT_NOT_FOUND");

    const bare = await createAccountFixture(app, "No data");
    const noSnapshots = await request(
      app,
      "GET",
      `/api/blocked/list?accountId=${bare.id}`,
    );
    expect(noSnapshots.status).toBe(404);
    expect(errorOf(await readJson(noSnapshots)).code).toBe("RELATIONSHIP_SNAPSHOT_NOT_FOUND");
  });
});

// ---------------------------------------------------------------------------
// Privacy
// ---------------------------------------------------------------------------

describe("privacy", () => {
  test("resolves an all-followers selection against the latest snapshot", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const body = await readJson(
      await request(app, "POST", "/api/privacy/selection", {
        json: { accountId: account.id, source: { kind: "all_followers" } },
      }),
    );
    expect(body.total).toBe(3);
    expect(body.profileIds.sort()).toEqual(["ig:2", "ig:3", "ig:4"]);
    expect(body.sourceLabel).toContain("all followers");
  });

  test("resolves an all-following selection against the latest snapshot", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const body = await readJson(
      await request(app, "POST", "/api/privacy/selection", {
        json: { accountId: account.id, source: { kind: "all_following" } },
      }),
    );
    // FIRST_EXPORT follows bob + dave.
    expect(body.total).toBe(2);
    expect(body.profileIds.sort()).toEqual(["ig:3", "ig:5"]);
    expect(body.sourceLabel).toContain("all following");
  });

  test("resolves the current Close Friends from the latest snapshot (seed source, ADR 0015)", async () => {
    const { app, deps } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    // A second snapshot whose data set carries a Close Friends people page.
    await deps.importExport.execute({
      accountId: account.id,
      sourceFileName: "instagram_data_2.zip",
      export: { ...FIRST_EXPORT, closeFriends: [person(PEOPLE.b)] },
    });
    const body = await readJson(
      await request(app, "POST", "/api/privacy/selection", {
        json: { accountId: account.id, source: { kind: "close_friends" } },
      }),
    );
    // The latest snapshot's close_friend entries: bob only.
    expect(body.total).toBe(1);
    expect(body.profileIds).toEqual(["ig:3"]);
    expect(body.sourceLabel).toContain("current Close Friends");
  });

  test("resolves an explicit profile selection", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const body = await readJson(
      await request(app, "POST", "/api/privacy/selection", {
        json: {
          accountId: account.id,
          source: { kind: "profiles", profileIds: ["ig:2", "ig:3"] },
        },
      }),
    );
    expect(body.total).toBe(2);
  });

  test("privacy_list source without an id is rejected", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const response = await request(app, "POST", "/api/privacy/selection", {
      json: { accountId: account.id, source: { kind: "privacy_list" } },
    });
    expect(response.status).toBe(422);
    const body = await readJson(response);
    expect(errorOf(body).code).toBe("PRIVACY_SELECTION_INCOMPLETE");
  });

  test("saved groups: create, list, read, replace members, delete", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);

    const created = await readJson(
      await request(app, "POST", "/api/privacy/lists", {
        json: {
          accountId: account.id,
          name: "Close friends",
          kind: "story_exclusion",
          profileIds: ["ig:2"],
        },
      }),
    );
    expect(created.name).toBe("Close friends");

    const list = await readJson(
      await request(app, "GET", `/api/privacy/lists?accountId=${account.id}`),
    );
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(created.id);

    const detail = await readJson(
      await request(app, "GET", `/api/privacy/lists/${created.id}?accountId=${account.id}`),
    );
    expect(detail.members.map((m: { username: string }) => m.username)).toEqual(["alice"]);

    await request(app, "PUT", `/api/privacy/lists/${created.id}/members`, {
      json: { accountId: account.id, profileIds: ["ig:3", "ig:4"] },
    });
    const afterReplace = await readJson(
      await request(app, "GET", `/api/privacy/lists/${created.id}?accountId=${account.id}`),
    );
    expect(afterReplace.members).toHaveLength(2);

    // Selection from the group now resolves its members.
    const selection = await readJson(
      await request(app, "POST", "/api/privacy/selection", {
        json: {
          accountId: account.id,
          source: { kind: "privacy_list", privacyListId: created.id },
        },
      }),
    );
    expect(selection.total).toBe(2);

    const deleted = await request(
      app,
      "DELETE",
      `/api/privacy/lists/${created.id}?accountId=${account.id}`,
    );
    expect(deleted.status).toBe(204);
    const gone = await request(
      app,
      "GET",
      `/api/privacy/lists/${created.id}?accountId=${account.id}`,
    );
    expect(gone.status).toBe(404);
  });

  test("creates a close_friends list and refuses one over the platform cap (ADR 0015)", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);

    const created = await readJson(
      await request(app, "POST", "/api/privacy/lists", {
        json: {
          accountId: account.id,
          name: "Inner circle",
          kind: "close_friends",
          profileIds: ["ig:3", "ig:5"],
        },
      }),
    );
    expect(created.kind).toBe("close_friends");

    // The platform's 5,000 cap is refused with 422 and both numbers; the
    // check fires before the profile lookup, so the ids need not exist.
    const over = await request(app, "POST", "/api/privacy/lists", {
      json: {
        accountId: account.id,
        name: "Too big",
        kind: "close_friends",
        profileIds: Array.from({ length: 5_001 }, (_, i) => `ig:9${i}`),
      },
    });
    expect(over.status).toBe(422);
    expect(errorOf(await readJson(over)).code).toBe("PRIVACY_LIST_LIMIT_EXCEEDED");
  });
});

// ---------------------------------------------------------------------------
// Browser
// ---------------------------------------------------------------------------

describe("browser sessions", () => {
  test("state reports the closed phase with a clear message", async () => {
    const { app } = await makeApp();
    const account = await createAccountFixture(app);
    const body = await readJson(
      await request(app, "GET", `/api/browser/state?accountId=${account.id}`),
    );
    expect(body.phase).toBe("closed");
    expect(typeof body.message).toBe("string");
    // No open session → no login state (distinct from "not logged in").
    expect(body.loggedIn).toBeNull();
  });

  test("launch is unavailable in this build (503, stable code)", async () => {
    const { app } = await makeApp();
    const account = await createAccountFixture(app);
    const response = await request(app, "POST", "/api/browser/start", {
      json: { accountId: account.id },
    });
    expect(response.status).toBe(503);
    const body = await readJson(response);
    expect(errorOf(body).code).toBe("BROWSER_SESSION_UNAVAILABLE");
  });

  test("launch refuses to create a session for an unknown account", async () => {
    const { app } = await makeApp();
    const response = await request(app, "POST", "/api/browser/start", {
      json: { accountId: "not-an-account-id" },
    });
    expect(response.status).toBe(404);
    const body = await readJson(response);
    expect(errorOf(body).code).toBe("ACCOUNT_NOT_FOUND");
  });
});

// ---------------------------------------------------------------------------
// Browser collection (fast data path)
// ---------------------------------------------------------------------------

/** A scripted collection: runs once, then completes with a small result. */
class ScriptedCollectBrowser extends UnavailableBrowserSession {
  constructor(
    private readonly terminalState: "done" | "not_logged_in" | "restricted" | "error" = "done",
  ) {
    super();
  }

  async collectRelationships(): Promise<import("@instaanalyzer/application").BrowserCollectStatus> {
    return {
      state: this.terminalState,
      message: this.terminalState === "done" ? null : "scripted",
      fresh: true,
      startedAt: "2026-11-16T00:00:00.000Z",
      jobId: 7,
      followers: 1,
      following: 1,
      blocked: 0,
      followersTotal: 1,
      followingTotal: 1,
    };
  }

  async collectStatus(): Promise<import("@instaanalyzer/application").BrowserCollectStatus> {
    return {
      state: this.terminalState,
      message: this.terminalState === "done" ? null : "scripted",
      fresh: true,
      startedAt: "2026-11-16T00:00:00.000Z",
      jobId: 7,
      followers: 1,
      following: 1,
      blocked: 0,
      followersTotal: 1,
      followingTotal: 1,
    };
  }

  async collectResult(): Promise<import("@instaanalyzer/application").BrowserCollectResult | null> {
    if (this.terminalState !== "done") return null;
    return {
      jobId: 7,
      self: null,
      followers: {
        count: 1,
        people: [{ username: "alice", displayName: null, following: true, avatarKey: null }],
      },
      following: {
        count: 1,
        people: [{ username: "bob", displayName: null, following: false, avatarKey: null }],
      },
      blocked: { count: 0, people: [] },
      followersTotal: 1,
      followingTotal: 1,
      capturedAt: "2026-11-16T00:00:00.000Z",
    };
  }
}

describe("browser collection", () => {
  test("a completed collection returns the new snapshot and import record", async () => {
    const { app } = await makeApp({ browser: new ScriptedCollectBrowser("done") });
    const account = await createAccountFixture(app);
    const response = await request(app, "POST", "/api/browser/collect", {
      json: { accountId: account.id },
    });
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.fresh).toBe(true);
    expect(body.snapshot.source).toBe("browser");
    expect(body.snapshot.followerCount).toBe(1);
    expect(body.snapshot.followingCount).toBe(1);
    expect(body.import.sourceFormat).toBe("browser_session");
  });

  test("a not-logged-in collection is a 409 with an actionable code", async () => {
    const { app } = await makeApp({ browser: new ScriptedCollectBrowser("not_logged_in") });
    const account = await createAccountFixture(app);
    const response = await request(app, "POST", "/api/browser/collect", {
      json: { accountId: account.id },
    });
    expect(response.status).toBe(409);
    expect(errorOf(await readJson(response)).code).toBe("BROWSER_NOT_LOGGED_IN");
  });

  test("a restricted collection is a 409", async () => {
    const { app } = await makeApp({ browser: new ScriptedCollectBrowser("restricted") });
    const account = await createAccountFixture(app);
    const response = await request(app, "POST", "/api/browser/collect", {
      json: { accountId: account.id },
    });
    expect(response.status).toBe(409);
    expect(errorOf(await readJson(response)).code).toBe("BROWSER_RESTRICTED");
  });

  test("status is a lightweight 200 relay", async () => {
    const { app } = await makeApp({ browser: new ScriptedCollectBrowser("done") });
    const account = await createAccountFixture(app);
    const response = await request(app, "GET", `/api/browser/collect?accountId=${account.id}`);
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.state).toBe("done");
    expect(body.jobId).toBe(7);
  });

  test("unknown account → 404 on both routes", async () => {
    const { app } = await makeApp();
    const get = await request(app, "GET", "/api/browser/collect?accountId=nope");
    expect(get.status).toBe(404);
    const post = await request(app, "POST", "/api/browser/collect", {
      json: { accountId: "nope" },
    });
    expect(post.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Account tracking (spec `account-tracking`): targets, scans, attempt log
// ---------------------------------------------------------------------------

/**
 * A scripted tracked-target scan for the tracking routes. Mirrors the agent's
 * job table: `scanProfile` starts the run (running), `scanProfileStatus`
 * reports the configured terminal state, and `scanProfileResult` returns the
 * configured result. Extending the unavailable stub keeps the rest of the app
 * in its honest "not in this build" behavior.
 */
class ScriptedScanBrowser extends UnavailableBrowserSession {
  constructor(
    private readonly terminalStatus: import("@instaanalyzer/application").BrowserScanStatus = {
      state: "done",
      message: null,
      fresh: true,
      startedAt: "2026-12-23T00:00:00.000Z",
      jobId: 1,
      username: "target",
      isPrivate: false,
      followersTotal: 1,
      followingTotal: 1,
      followers: 1,
      following: 1,
      reason: null,
      restrictedKind: null,
    },
    private readonly result: import("@instaanalyzer/application").BrowserScanResult | null = null,
  ) {
    super();
  }

  async scanProfile(): Promise<import("@instaanalyzer/application").BrowserScanStatus> {
    // Mirrors ScriptedCollectBrowser: the scripted agent reports the terminal
    // state directly (the real agent starts a background job and the use case
    // polls it — that polling path is covered by the use-case tests). This
    // keeps the API tests fast (no 2.5s poll-interval sleep).
    return this.terminalStatus;
  }

  async scanProfileStatus(): Promise<import("@instaanalyzer/application").BrowserScanStatus> {
    return this.terminalStatus;
  }

  async scanProfileResult(): Promise<import("@instaanalyzer/application").BrowserScanResult | null> {
    return this.result;
  }
}

/** A full-success scan result: both lists captured to their header totals. */
const FULL_SCAN_RESULT: import("@instaanalyzer/application").BrowserScanResult = {
  jobId: 1,
  username: "target",
  isPrivate: false,
  followersTotal: 1,
  followingTotal: 1,
  followers: {
    count: 1,
    people: [{ username: "alice", displayName: null, following: true, avatarKey: null }],
  },
  following: {
    count: 1,
    people: [{ username: "bob", displayName: null, following: false, avatarKey: null }],
  },
  followersCaptured: true,
  followingCaptured: true,
  reason: null,
  restrictedKind: null,
  capturedAt: "2026-12-23T00:00:00.000Z",
};

describe("tracking API", () => {
  test("lists an account's targets (empty, then populated)", async () => {
    const { app } = await makeApp();
    const account = await createAccountFixture(app);

    const empty = await request(app, "GET", `/api/tracking/targets?accountId=${account.id}`);
    expect(empty.status).toBe(200);
    expect(await readJson(empty)).toEqual([]);

    await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "competitor", addedFrom: "manual" },
    });
    const list = await request(app, "GET", `/api/tracking/targets?accountId=${account.id}`);
    expect(list.status).toBe(200);
    const body = await readJson(list);
    expect(body).toHaveLength(1);
    expect(body[0].target.username).toBe("competitor");
    expect(body[0].target.addedFrom).toBe("manual");
    expect(body[0].target.isPrivate).toBeNull();
    // Never scanned → no snapshot, no attempt.
    expect(body[0].latestSnapshot).toBeNull();
    expect(body[0].latestAttempt).toBeNull();
  });

  test("adds a target: 201 when created, 200 when the duplicate is reported", async () => {
    const { app } = await makeApp();
    const account = await createAccountFixture(app);

    const created = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "competitor", addedFrom: "manual" },
    });
    expect(created.status).toBe(201);
    const createdBody = await readJson(created);
    expect(createdBody.created).toBe(true);
    expect(createdBody.target.username).toBe("competitor");

    // Same username (different case + @ prefix) → the existing one, 200.
    const duplicate = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "@Competitor", addedFrom: "own_follower" },
    });
    expect(duplicate.status).toBe(200);
    const duplicateBody = await readJson(duplicate);
    expect(duplicateBody.created).toBe(false);
    expect(duplicateBody.target.id).toBe(createdBody.target.id);
  });

  test("an invalid username is a 400 INVALID_USERNAME", async () => {
    const { app } = await makeApp();
    const account = await createAccountFixture(app);
    const response = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "not a username!", addedFrom: "manual" },
    });
    expect(response.status).toBe(400);
    expect(errorOf(await readJson(response)).code).toBe("INVALID_USERNAME");
  });

  test("an unknown account is a 404 on add", async () => {
    const { app } = await makeApp();
    const response = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: "nope", username: "x", addedFrom: "manual" },
    });
    expect(response.status).toBe(404);
    expect(errorOf(await readJson(response)).code).toBe("ACCOUNT_NOT_FOUND");
  });

  test("removes a target (204), and another account's target is 404", async () => {
    const { app } = await makeApp();
    const account = await createAccountFixture(app);
    const other = await createAccountFixture(app, "Other");

    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "competitor", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    // acc2 cannot remove acc1's target (isolation) — reported as not found.
    const crossAccount = await request(
      app,
      "DELETE",
      `/api/tracking/targets/${targetId}?accountId=${other.id}`,
    );
    expect(crossAccount.status).toBe(404);
    expect(errorOf(await readJson(crossAccount)).code).toBe("TRACKED_TARGET_NOT_FOUND");

    // The owner removes it.
    const removed = await request(
      app,
      "DELETE",
      `/api/tracking/targets/${targetId}?accountId=${account.id}`,
    );
    expect(removed.status).toBe(204);
    const list = await request(app, "GET", `/api/tracking/targets?accountId=${account.id}`);
    expect(await readJson(list)).toHaveLength(0);
  });

  test("a full scan stores a snapshot + a success attempt", async () => {
    const { app } = await makeApp({
      browser: new ScriptedScanBrowser(undefined, FULL_SCAN_RESULT),
    });
    const account = await createAccountFixture(app);
    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "target", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    const response = await request(app, "POST", `/api/tracking/targets/${targetId}/scan`, {
      json: { accountId: account.id },
    });
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.fresh).toBe(true);
    expect(body.snapshot).not.toBeNull();
    expect(body.snapshot.followerCount).toBe(1);
    expect(body.snapshot.followersStatus).toBe("scanned");
    expect(body.attempt.outcome).toBe("success");
    expect(body.attempt.reason).toBeNull();
  });

  test("a private scan stores a counts-only snapshot (partial, private_account)", async () => {
    const { app } = await makeApp({
      browser: new ScriptedScanBrowser(
        {
          state: "done",
          message: null,
          fresh: true,
          startedAt: "2026-12-23T00:00:00.000Z",
          jobId: 1,
          username: "target",
          isPrivate: true,
          followersTotal: 5,
          followingTotal: 10,
          followers: null,
          following: null,
          reason: "private_account",
          restrictedKind: null,
        },
        {
          ...FULL_SCAN_RESULT,
          isPrivate: true,
          followersTotal: 5,
          followingTotal: 10,
          followers: null,
          following: null,
          followersCaptured: false,
          followingCaptured: false,
          reason: "private_account",
        },
      ),
    });
    const account = await createAccountFixture(app);
    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "target", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    const response = await request(app, "POST", `/api/tracking/targets/${targetId}/scan`, {
      json: { accountId: account.id },
    });
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.snapshot.followersStatus).toBe("not_scannable");
    expect(body.snapshot.followerCount).toBe(5);
    expect(body.attempt.outcome).toBe("partial");
    expect(body.attempt.reason).toBe("private_account");
  });

  test("a capped scan stores a partial snapshot (the platform hard cap)", async () => {
    const { app } = await makeApp({
      browser: new ScriptedScanBrowser(
        {
          state: "done",
          message: null,
          fresh: true,
          startedAt: "2026-12-23T00:00:00.000Z",
          jobId: 1,
          username: "target",
          isPrivate: false,
          followersTotal: 1,
          followingTotal: 3,
          followers: 1,
          following: 2,
          reason: "incomplete",
          restrictedKind: null,
        },
        {
          ...FULL_SCAN_RESULT,
          // The following list is short of its header total (the platform's
          // lazy-load hard cap): 2 of 3 rows were read.
          followingTotal: 3,
          following: {
            count: 2,
            people: [
              { username: "bob", displayName: null, following: false, avatarKey: null },
              { username: "carol", displayName: null, following: false, avatarKey: null },
            ],
          },
          followingCaptured: false,
          reason: "incomplete",
        },
      ),
    });
    const account = await createAccountFixture(app);
    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "target", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    const response = await request(app, "POST", `/api/tracking/targets/${targetId}/scan`, {
      json: { accountId: account.id },
    });
    expect(response.status).toBe(200);
    const body = await readJson(response);
    // The complete list is scanned; the capped list is partial (its rows kept,
    // never presented as complete).
    expect(body.snapshot.followersStatus).toBe("scanned");
    expect(body.snapshot.followingStatus).toBe("partial");
    expect(body.snapshot.followingCount).toBe(3);
    expect(body.attempt.outcome).toBe("partial");
    expect(body.attempt.reason).toBe("incomplete");
  });

  test("a not-logged-in scan is a 409 with an actionable code", async () => {
    const { app } = await makeApp({
      browser: new ScriptedScanBrowser({
        state: "not_logged_in",
        message: "Log in first",
        fresh: false,
        startedAt: null,
        jobId: null,
        username: null,
        isPrivate: null,
        followersTotal: null,
        followingTotal: null,
        followers: null,
        following: null,
        reason: null,
        restrictedKind: null,
      }),
    });
    const account = await createAccountFixture(app);
    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "target", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    const response = await request(app, "POST", `/api/tracking/targets/${targetId}/scan`, {
      json: { accountId: account.id },
    });
    expect(response.status).toBe(409);
    expect(errorOf(await readJson(response)).code).toBe("BROWSER_NOT_LOGGED_IN");
  });

  test("scanning another account's target is a 404 (isolation)", async () => {
    const { app } = await makeApp();
    const account = await createAccountFixture(app);
    const other = await createAccountFixture(app, "Other");
    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "target", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    const response = await request(app, "POST", `/api/tracking/targets/${targetId}/scan`, {
      json: { accountId: other.id },
    });
    expect(response.status).toBe(404);
    expect(errorOf(await readJson(response)).code).toBe("TRACKED_TARGET_NOT_FOUND");
  });

  test("scan status is a lightweight 200 relay", async () => {
    const { app } = await makeApp({
      browser: new ScriptedScanBrowser({
        state: "done",
        message: null,
        fresh: true,
        startedAt: "2026-12-23T00:00:00.000Z",
        jobId: 1,
        username: "target",
        isPrivate: false,
        followersTotal: 3,
        followingTotal: 4,
        followers: 3,
        following: 4,
        reason: null,
        restrictedKind: null,
      }),
    });
    const account = await createAccountFixture(app);
    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "target", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    const response = await request(
      app,
      "GET",
      `/api/tracking/targets/${targetId}/scan?accountId=${account.id}`,
    );
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.state).toBe("done");
    expect(body.followersTotal).toBe(3);
  });

  test("lists a target's scan attempts, newest first", async () => {
    const { app } = await makeApp({
      browser: new ScriptedScanBrowser(undefined, FULL_SCAN_RESULT),
    });
    const account = await createAccountFixture(app);
    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "target", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    // Two scans → two attempts.
    await request(app, "POST", `/api/tracking/targets/${targetId}/scan`, {
      json: { accountId: account.id, force: true },
    });
    await request(app, "POST", `/api/tracking/targets/${targetId}/scan`, {
      json: { accountId: account.id, force: true },
    });

    const response = await request(
      app,
      "GET",
      `/api/tracking/targets/${targetId}/attempts?accountId=${account.id}`,
    );
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body).toHaveLength(2);
    expect(body[0].outcome).toBe("success");
  });

  test("another account's attempts are 404 (isolation)", async () => {
    const { app } = await makeApp();
    const account = await createAccountFixture(app);
    const other = await createAccountFixture(app, "Other");
    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "target", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    const response = await request(
      app,
      "GET",
      `/api/tracking/targets/${targetId}/attempts?accountId=${other.id}`,
    );
    expect(response.status).toBe(404);
    expect(errorOf(await readJson(response)).code).toBe("TRACKED_TARGET_NOT_FOUND");
  });

  test("movement reports the full-list gained/lost shape", async () => {
    const { app, db } = await makeApp();
    const account = await createAccountFixture(app);
    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "target", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    // Two full snapshots: snap1 (older) followers alice+bob; snap2 (newer)
    // alice+dave — bob left, dave joined. The entries' profile_id FKs into
    // instagram_profiles, so the members are seeded there first (as the scan
    // ingest does).
    await db.profiles.upsertMany([
      {
        id: "un:alice",
        username: "alice",
        displayName: null,
        profilePicUrl: null,
        isPrivate: null,
        lastSeenAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "un:bob",
        username: "bob",
        displayName: null,
        profilePicUrl: null,
        isPrivate: null,
        lastSeenAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "un:dave",
        username: "dave",
        displayName: "Dave",
        profilePicUrl: "/api/avatars/dave.webp",
        isPrivate: null,
        lastSeenAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    await db.tracking.createSnapshot({
      id: "snap1",
      targetId,
      capturedAt: "2026-01-01T00:00:00.000Z",
      followerCount: 2,
      followingCount: 0,
      followersStatus: "scanned",
      followingStatus: "scanned",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await db.tracking.insertSnapshotEntries("snap1", [
      { snapshotId: "snap1", profileId: "un:alice", username: "alice", kind: "follower" },
      { snapshotId: "snap1", profileId: "un:bob", username: "bob", kind: "follower" },
    ]);
    await db.tracking.createSnapshot({
      id: "snap2",
      targetId,
      capturedAt: "2026-02-01T00:00:00.000Z",
      followerCount: 2,
      followingCount: 0,
      followersStatus: "scanned",
      followingStatus: "scanned",
      createdAt: "2026-02-01T00:00:00.000Z",
    });
    await db.tracking.insertSnapshotEntries("snap2", [
      { snapshotId: "snap2", profileId: "un:alice", username: "alice", kind: "follower" },
      { snapshotId: "snap2", profileId: "un:dave", username: "dave", kind: "follower" },
    ]);

    const response = await request(
      app,
      "GET",
      `/api/tracking/targets/${targetId}/movement?accountId=${account.id}`,
    );
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.hasPair).toBe(true);
    // Both lists scanned → the diff is definitive movement (basis "complete").
    expect(body.followers.basis).toBe("complete");
    expect(body.followers.gained.map((r: LooseJson) => r.username)).toEqual(["dave"]);
    expect(body.followers.lost.map((r: LooseJson) => r.username)).toEqual(["bob"]);
    // The newer snapshot's captured row count (2 followers).
    expect(body.followers.capturedCount).toBe(2);
    // The gained row carries the identity store's avatar reference + display name.
    const dave = body.followers.gained.find((r: LooseJson) => r.username === "dave");
    expect(dave.profilePicUrl).toBe("/api/avatars/dave.webp");
    expect(dave.displayName).toBe("Dave");
    expect(body.followerDelta).toBe(0);
    expect(body.followingDelta).toBe(0);
  });

  test("movement reports the coverage-only shape for partial lists", async () => {
    const { app, db } = await makeApp();
    const account = await createAccountFixture(app);
    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "target", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    // Two snapshots with a PARTIAL following list (the platform hard cap):
    // the rows are stored, but two partial captures are arbitrary subsets, so
    // the endpoint reports basis "captured" with EMPTY gained/lost (no member
    // diff) + the newer snapshot's captured count. The entries' profile_id FKs
    // into instagram_profiles, so the members are seeded there first (as the
    // scan ingest does).
    await db.profiles.upsertMany([
      {
        id: "un:alice",
        username: "alice",
        displayName: null,
        profilePicUrl: null,
        isPrivate: null,
        lastSeenAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "un:bob",
        username: "bob",
        displayName: null,
        profilePicUrl: null,
        isPrivate: null,
        lastSeenAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "un:carol",
        username: "carol",
        displayName: null,
        profilePicUrl: null,
        isPrivate: null,
        lastSeenAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "un:eve",
        username: "eve",
        displayName: null,
        profilePicUrl: null,
        isPrivate: null,
        lastSeenAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    await db.tracking.createSnapshot({
      id: "snap1",
      targetId,
      capturedAt: "2026-01-01T00:00:00.000Z",
      followerCount: 2,
      followingCount: 1600,
      followersStatus: "scanned",
      followingStatus: "partial",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await db.tracking.insertSnapshotEntries("snap1", [
      { snapshotId: "snap1", profileId: "un:alice", username: "alice", kind: "follower" },
      { snapshotId: "snap1", profileId: "un:bob", username: "bob", kind: "follower" },
      { snapshotId: "snap1", profileId: "un:carol", username: "carol", kind: "following" },
    ]);
    await db.tracking.createSnapshot({
      id: "snap2",
      targetId,
      capturedAt: "2026-02-01T00:00:00.000Z",
      followerCount: 2,
      followingCount: 1400,
      followersStatus: "scanned",
      followingStatus: "scanned",
      createdAt: "2026-02-01T00:00:00.000Z",
    });
    await db.tracking.insertSnapshotEntries("snap2", [
      { snapshotId: "snap2", profileId: "un:alice", username: "alice", kind: "follower" },
      { snapshotId: "snap2", profileId: "un:bob", username: "bob", kind: "follower" },
      { snapshotId: "snap2", profileId: "un:eve", username: "eve", kind: "following" },
    ]);

    const response = await request(
      app,
      "GET",
      `/api/tracking/targets/${targetId}/movement?accountId=${account.id}`,
    );
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.hasPair).toBe(true);
    // The followers list is scanned in both → definitive; the following list
    // is partial in the older snapshot → basis "captured" with NO member diff
    // (eve/carol are NOT reported — two partial captures are arbitrary
    // subsets, so a diff would be false movement).
    expect(body.followers.basis).toBe("complete");
    expect(body.following.basis).toBe("captured");
    expect(body.following.gained).toHaveLength(0);
    expect(body.following.lost).toHaveLength(0);
    // The newer snapshot's captured row count (1 following row).
    expect(body.following.capturedCount).toBe(1);
    expect(body.followerDelta).toBe(0);
    expect(body.followingDelta).toBe(-200);
  });

  test("movement reports the counts-only shape (deltas + not-scannable)", async () => {
    const { app, db } = await makeApp();
    const account = await createAccountFixture(app);
    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "target", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    // Two counts-only snapshots (the lists were walled — private target).
    await db.tracking.createSnapshot({
      id: "snap1",
      targetId,
      capturedAt: "2026-01-01T00:00:00.000Z",
      followerCount: 100,
      followingCount: 50,
      followersStatus: "not_scannable",
      followingStatus: "not_scannable",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await db.tracking.createSnapshot({
      id: "snap2",
      targetId,
      capturedAt: "2026-02-01T00:00:00.000Z",
      followerCount: 120,
      followingCount: 50,
      followersStatus: "not_scannable",
      followingStatus: "not_scannable",
      createdAt: "2026-02-01T00:00:00.000Z",
    });

    const response = await request(
      app,
      "GET",
      `/api/tracking/targets/${targetId}/movement?accountId=${account.id}`,
    );
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.hasPair).toBe(true);
    // The member lists are NOT presented (empty + the not-scannable basis)...
    expect(body.followers.basis).toBe("none");
    expect(body.following.basis).toBe("none");
    expect(body.followers.capturedCount).toBe(0);
    expect(body.following.capturedCount).toBe(0);
    expect(body.followers.gained).toHaveLength(0);
    expect(body.followers.lost).toHaveLength(0);
    // ...the count deltas carry the signal instead.
    expect(body.followerDelta).toBe(20);
    expect(body.followingDelta).toBe(0);
  });

  test("trend returns one point per snapshot, oldest → newest", async () => {
    const { app, db } = await makeApp();
    const account = await createAccountFixture(app);
    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "target", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    await db.tracking.createSnapshot({
      id: "snap1",
      targetId,
      capturedAt: "2026-01-01T00:00:00.000Z",
      followerCount: 10,
      followingCount: 5,
      followersStatus: "scanned",
      followingStatus: "scanned",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await db.tracking.createSnapshot({
      id: "snap2",
      targetId,
      capturedAt: "2026-02-01T00:00:00.000Z",
      followerCount: 12,
      followingCount: 6,
      followersStatus: "scanned",
      followingStatus: "scanned",
      createdAt: "2026-02-01T00:00:00.000Z",
    });

    const response = await request(
      app,
      "GET",
      `/api/tracking/targets/${targetId}/trend?accountId=${account.id}`,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as LooseJson[];
    expect(body).toHaveLength(2);
    // Oldest → newest (the chart's plotting order).
    expect(body.map((p) => p.snapshotId)).toEqual(["snap1", "snap2"]);
    expect(body[1]!.followerCount).toBe(12);
    expect(body[1]!.followingCount).toBe(6);
  });

  test("another account's movement/trend is 404 (isolation)", async () => {
    const { app } = await makeApp();
    const account = await createAccountFixture(app);
    const other = await createAccountFixture(app, "Other");
    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "target", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    const movement = await request(
      app,
      "GET",
      `/api/tracking/targets/${targetId}/movement?accountId=${other.id}`,
    );
    expect(movement.status).toBe(404);
    expect(errorOf(await readJson(movement)).code).toBe("TRACKED_TARGET_NOT_FOUND");

    const trend = await request(
      app,
      "GET",
      `/api/tracking/targets/${targetId}/trend?accountId=${other.id}`,
    );
    expect(trend.status).toBe(404);
    expect(errorOf(await readJson(trend)).code).toBe("TRACKED_TARGET_NOT_FOUND");
  });

  test("snapshots lists a target's snapshots, newest first", async () => {
    const { app, db } = await makeApp();
    const account = await createAccountFixture(app);
    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "target", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    await db.tracking.createSnapshot({
      id: "snap1",
      targetId,
      capturedAt: "2026-01-01T00:00:00.000Z",
      followerCount: 10,
      followingCount: 5,
      followersStatus: "scanned",
      followingStatus: "scanned",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await db.tracking.createSnapshot({
      id: "snap2",
      targetId,
      capturedAt: "2026-02-01T00:00:00.000Z",
      followerCount: 12,
      followingCount: 6,
      followersStatus: "scanned",
      followingStatus: "scanned",
      createdAt: "2026-02-01T00:00:00.000Z",
    });

    const response = await request(
      app,
      "GET",
      `/api/tracking/targets/${targetId}/snapshots?accountId=${account.id}`,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as LooseJson[];
    expect(body).toHaveLength(2);
    // Newest first (the picker's default is the latest).
    expect(body.map((s) => s.id)).toEqual(["snap2", "snap1"]);
  });

  test("members pages a snapshot's captured list, enriched with the identity store", async () => {
    const { app, db } = await makeApp();
    const account = await createAccountFixture(app);
    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "target", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    // The entries' profile_id FKs into instagram_profiles — seed the members
    // there first (as the scan ingest does).
    await db.profiles.upsertMany([
      {
        id: "un:alice",
        username: "alice",
        displayName: "Alice",
        profilePicUrl: "/api/avatars/alice.webp",
        isPrivate: null,
        lastSeenAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "un:bob",
        username: "bob",
        displayName: null,
        profilePicUrl: null,
        isPrivate: null,
        lastSeenAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    await db.tracking.createSnapshot({
      id: "snap1",
      targetId,
      capturedAt: "2026-01-01T00:00:00.000Z",
      followerCount: 2,
      followingCount: 0,
      followersStatus: "scanned",
      followingStatus: "scanned",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await db.tracking.insertSnapshotEntries("snap1", [
      { snapshotId: "snap1", profileId: "un:alice", username: "alice", kind: "follower" },
      { snapshotId: "snap1", profileId: "un:bob", username: "bob", kind: "follower" },
    ]);

    const response = await request(
      app,
      "GET",
      `/api/tracking/targets/${targetId}/snapshots/snap1/members?accountId=${account.id}&kind=follower&page=1&pageSize=25`,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as LooseJson;
    expect(body.total).toBe(2);
    expect(body.rows.map((r: LooseJson) => r.username)).toEqual(["alice", "bob"]);
    expect(body.snapshot.id).toBe("snap1");
    // The enriched row carries the identity store's avatar reference + display name.
    const alice = body.rows.find((r: LooseJson) => r.username === "alice");
    expect(alice.profilePicUrl).toBe("/api/avatars/alice.webp");
    expect(alice.displayName).toBe("Alice");
  });

  test("members search filters the list", async () => {
    const { app, db } = await makeApp();
    const account = await createAccountFixture(app);
    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "target", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    await db.profiles.upsertMany([
      {
        id: "un:alice",
        username: "alice",
        displayName: null,
        profilePicUrl: null,
        isPrivate: null,
        lastSeenAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "un:bob",
        username: "bob",
        displayName: null,
        profilePicUrl: null,
        isPrivate: null,
        lastSeenAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    await db.tracking.createSnapshot({
      id: "snap1",
      targetId,
      capturedAt: "2026-01-01T00:00:00.000Z",
      followerCount: 2,
      followingCount: 0,
      followersStatus: "scanned",
      followingStatus: "scanned",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await db.tracking.insertSnapshotEntries("snap1", [
      { snapshotId: "snap1", profileId: "un:alice", username: "alice", kind: "follower" },
      { snapshotId: "snap1", profileId: "un:bob", username: "bob", kind: "follower" },
    ]);

    const response = await request(
      app,
      "GET",
      `/api/tracking/targets/${targetId}/snapshots/snap1/members?accountId=${account.id}&kind=follower&searchTerm=ali`,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as LooseJson;
    expect(body.total).toBe(1);
    expect(body.rows.map((r: LooseJson) => r.username)).toEqual(["alice"]);
  });

  test("another account's snapshots/members is 404 (isolation)", async () => {
    const { app } = await makeApp();
    const account = await createAccountFixture(app);
    const other = await createAccountFixture(app, "Other");
    const added = await request(app, "POST", "/api/tracking/targets", {
      json: { accountId: account.id, username: "target", addedFrom: "manual" },
    });
    const targetId = (await readJson(added)).target.id as string;

    const snapshots = await request(
      app,
      "GET",
      `/api/tracking/targets/${targetId}/snapshots?accountId=${other.id}`,
    );
    expect(snapshots.status).toBe(404);
    expect(errorOf(await readJson(snapshots)).code).toBe("TRACKED_TARGET_NOT_FOUND");

    const members = await request(
      app,
      "GET",
      `/api/tracking/targets/${targetId}/snapshots/snap1/members?accountId=${other.id}&kind=follower`,
    );
    expect(members.status).toBe(404);
    expect(errorOf(await readJson(members)).code).toBe("TRACKED_TARGET_NOT_FOUND");
  });
});

// ---------------------------------------------------------------------------
// Supervised actions (ADR 0013): execute routes + capability reporting
// ---------------------------------------------------------------------------

/**
 * A scripted supervised action run for the execute routes. It mirrors the
 * agent's job table the way the application-level fake does: `startActionRun`
 * records the items and flips to `running` (a repeat call while a run is in
 * flight reports the existing run — one job per account); tests then push
 * results and set the terminal state, and `actionStatus`/`cancelActionRun`
 * report it. Extending the unavailable stub keeps the rest of the app (launch,
 * collect) in its honest "not in this build" behavior.
 */
class ScriptedActionBrowser extends UnavailableBrowserSession {
  sessionActive = true;
  hasJob = false;
  items: import("@instaanalyzer/application").BrowserActionItem[] = [];
  results: import("@instaanalyzer/application").BrowserActionStatus["results"] = [];
  runState: import("@instaanalyzer/application").BrowserActionState = "idle";
  // Named `runMessage` (not `message`): the base stub already owns a
  // `message` accessor for its unavailability reason.
  runMessage: string | null = null;
  runId = 0;
  statusCalls = 0;
  cancelCalls = 0;

  private status(): import("@instaanalyzer/application").BrowserActionStatus {
    if (!this.hasJob) {
      return {
        state: "idle",
        message: null,
        startedAt: null,
        runId: null,
        total: null,
        finished: null,
        results: [],
      };
    }
    return {
      state: this.runState,
      message: this.runMessage,
      startedAt: "2026-11-16T00:00:00.000Z",
      runId: this.runId,
      total: this.items.length > 0 ? this.items.length : null,
      finished: this.results.length > 0 ? this.results.length : null,
      results: [...this.results],
    };
  }

  async startActionRun(
    _accountId: string,
    items: readonly import("@instaanalyzer/application").BrowserActionItem[],
  ): Promise<import("@instaanalyzer/application").BrowserActionStatus> {
    void _accountId;
    if (!this.sessionActive) {
      return {
        state: "error",
        message: "No browser session is running for this account.",
        startedAt: null,
        runId: null,
        total: null,
        finished: null,
        results: [],
      };
    }
    // The real agent keeps one job per account: a repeat call while a run is
    // in flight reports the existing run instead of starting a second one.
    if (this.hasJob && this.runState === "running") return this.status();
    this.hasJob = true;
    this.items = [...items];
    this.runId += 1;
    this.runState = "running";
    this.runMessage = null;
    this.results = [];
    return this.status();
  }

  async actionStatus(_accountId: string): Promise<import("@instaanalyzer/application").BrowserActionStatus> {
    void _accountId;
    this.statusCalls += 1;
    return this.status();
  }

  async cancelActionRun(
    _accountId: string,
  ): Promise<import("@instaanalyzer/application").BrowserActionStatus> {
    void _accountId;
    this.cancelCalls += 1;
    if (this.runState === "running") {
      this.runState = "cancelled";
      this.runMessage = "Stopped: the user cancelled the run.";
    }
    return this.status();
  }
}

describe("operations: supervised execution", () => {
  test("execute starts the run; a finished run settles the operation; repeat polls are stable", async () => {
    const browser = new ScriptedActionBrowser();
    const { app } = await makeApp({ browser });
    const { account } = await accountWithSnapshot(app);
    const prepared = await readJson(
      await request(app, "POST", "/api/operations", {
        json: { accountId: account.id, type: "UNFOLLOW_ACCOUNT", profileIds: ["ig:5"] },
      }),
    );

    const started = await request(app, "POST", `/api/operations/${prepared.id}/execute`, {
      json: { activeAccountId: account.id },
    });
    expect(started.status).toBe(200);
    const startBody = await readJson(started);
    expect(startBody.operation.status).toBe("running");
    expect(startBody.run.state).toBe("running");
    expect(startBody.run.total).toBe(1);
    // The run navigates to real usernames resolved from the stored profiles.
    expect(browser.items).toEqual([{ profileId: "ig:5", username: "dave", action: "unfollow" }]);

    // The run finishes with a read-back-verified success.
    browser.results = [
      {
        profileId: "ig:5",
        username: "dave",
        outcome: "succeeded",
        verified: true,
        stateBefore: "following",
        stateAfter: "not_following",
        message: null,
      },
    ];
    browser.runState = "done";

    const settled = await readJson(
      await request(app, "GET", `/api/operations/${prepared.id}/execute`),
    );
    expect(settled.operation.status).toBe("completed");
    expect(settled.run.state).toBe("done");

    // A repeat poll reads the settled state and no longer relays the run.
    const again = await readJson(
      await request(app, "GET", `/api/operations/${prepared.id}/execute`),
    );
    expect(again.operation.status).toBe("completed");
    expect(again.run).toBeNull();
  });

  test("a supervised inclusion run maps to includeStory and settles from read-backs", async () => {
    const browser = new ScriptedActionBrowser();
    const { app } = await makeApp({ browser });
    const { account } = await accountWithSnapshot(app);
    const prepared = await readJson(
      await request(app, "POST", "/api/operations", {
        json: {
          accountId: account.id,
          type: "SHOW_STORY_TO_SELECTION",
          profileIds: ["ig:3", "ig:5"],
        },
      }),
    );

    const started = await request(app, "POST", `/api/operations/${prepared.id}/execute`, {
      json: { activeAccountId: account.id },
    });
    expect(started.status).toBe(200);
    const startBody = await readJson(started);
    expect(startBody.operation.status).toBe("running");
    // The run's items are the whitelist entries: every member, each an
    // includeStory (the agent reconciles the whole hidden list around them).
    expect(browser.items).toEqual([
      { profileId: "ig:3", username: "bob", action: "includeStory" },
      { profileId: "ig:5", username: "dave", action: "includeStory" },
    ]);

    // The pass un-hides both members; the read-backs verify each.
    browser.results = [
      {
        profileId: "ig:3",
        username: "bob",
        outcome: "succeeded",
        verified: true,
        stateBefore: "hidden",
        stateAfter: "visible",
        message: null,
      },
      {
        profileId: "ig:5",
        username: "dave",
        outcome: "succeeded",
        verified: true,
        stateBefore: "hidden",
        stateAfter: "visible",
        message: null,
      },
    ];
    browser.runState = "done";

    const settled = await readJson(
      await request(app, "GET", `/api/operations/${prepared.id}/execute`),
    );
    expect(settled.operation.status).toBe("completed");
    expect(settled.run.state).toBe("done");
  });

  test("a supervised close friends run reconciles the whole list and settles from read-backs", async () => {
    const browser = new ScriptedActionBrowser();
    const { app } = await makeApp({ browser });
    const { account } = await accountWithSnapshot(app);
    const prepared = await readJson(
      await request(app, "POST", "/api/operations", {
        json: {
          accountId: account.id,
          type: "APPLY_CLOSE_FRIENDS_SELECTION",
          profileIds: ["ig:3", "ig:5"],
        },
      }),
    );

    const started = await request(app, "POST", `/api/operations/${prepared.id}/execute`, {
      json: { activeAccountId: account.id },
    });
    expect(started.status).toBe(200);
    const startBody = await readJson(started);
    expect(startBody.operation.status).toBe("running");
    // Each member travels to the agent as a closeFriends entry; the agent's
    // pass is what reconciles the whole page around them (ADR 0015).
    expect(browser.items).toEqual([
      { profileId: "ig:3", username: "bob", action: "closeFriends" },
      { profileId: "ig:5", username: "dave", action: "closeFriends" },
    ]);

    // The read-backs confirm both checkboxes flipped into the list.
    browser.results = [
      {
        profileId: "ig:3",
        username: "bob",
        outcome: "succeeded",
        verified: true,
        stateBefore: "not_in_list",
        stateAfter: "in_list",
        message: null,
      },
      {
        profileId: "ig:5",
        username: "dave",
        outcome: "succeeded",
        verified: true,
        stateBefore: "not_in_list",
        stateAfter: "in_list",
        message: null,
      },
    ];
    browser.runState = "done";

    const settled = await readJson(
      await request(app, "GET", `/api/operations/${prepared.id}/execute`),
    );
    expect(settled.operation.status).toBe("completed");
    expect(settled.run.state).toBe("done");
  });

  test("a challenge stops the run and pauses the operation for review", async () => {
    const browser = new ScriptedActionBrowser();
    const { app } = await makeApp({ browser });
    const { account } = await accountWithSnapshot(app);
    const prepared = await readJson(
      await request(app, "POST", "/api/operations", {
        json: { accountId: account.id, type: "UNFOLLOW_ACCOUNT", profileIds: ["ig:3", "ig:5"] },
      }),
    );
    await request(app, "POST", `/api/operations/${prepared.id}/execute`, {
      json: { activeAccountId: account.id },
    });

    // The first action verified, then Instagram challenged the session.
    browser.results = [
      {
        profileId: "ig:3",
        username: "bob",
        outcome: "succeeded",
        verified: true,
        stateBefore: "following",
        stateAfter: "not_following",
        message: null,
      },
      {
        profileId: "ig:5",
        username: "dave",
        outcome: "restricted",
        verified: false,
        stateBefore: null,
        stateAfter: null,
        message: "Instagram showed a security challenge.",
      },
    ];
    browser.runState = "restricted";
    browser.runMessage =
      "Instagram showed a security challenge or restriction screen; the run stopped.";

    const body = await readJson(
      await request(app, "GET", `/api/operations/${prepared.id}/execute`),
    );
    expect(body.operation.status).toBe("paused");
    expect(body.run.state).toBe("restricted");
    expect(body.run.message ?? "").toMatch(/security challenge/i);
  });

  test("stop cancels the run and the operation, keeping verified work", async () => {
    const browser = new ScriptedActionBrowser();
    const { app } = await makeApp({ browser });
    const { account } = await accountWithSnapshot(app);
    const prepared = await readJson(
      await request(app, "POST", "/api/operations", {
        json: { accountId: account.id, type: "UNFOLLOW_ACCOUNT", profileIds: ["ig:3", "ig:5"] },
      }),
    );
    await request(app, "POST", `/api/operations/${prepared.id}/execute`, {
      json: { activeAccountId: account.id },
    });
    // The first action completed before the user hit stop.
    browser.results = [
      {
        profileId: "ig:3",
        username: "bob",
        outcome: "succeeded",
        verified: true,
        stateBefore: "following",
        stateAfter: "not_following",
        message: null,
      },
    ];

    const response = await request(app, "POST", `/api/operations/${prepared.id}/execute/cancel`, {
      json: { activeAccountId: account.id },
    });
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.operation.status).toBe("cancelled");
    expect(browser.cancelCalls).toBe(1);
  });

  test("a terminal operation refuses execution with 409", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const prepared = await readJson(
      await request(app, "POST", "/api/operations", {
        json: { accountId: account.id, type: "UNFOLLOW_ACCOUNT", profileIds: ["ig:5"] },
      }),
    );
    await request(app, "POST", `/api/operations/${prepared.id}/cancel`, { json: {} });
    const response = await request(app, "POST", `/api/operations/${prepared.id}/execute`, {
      json: {},
    });
    expect(response.status).toBe(409);
    expect(errorOf(await readJson(response)).code).toBe("OPERATION_CONFLICT");
  });

  test("a mismatched active account is rejected with 409", async () => {
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const other = await createAccountFixture(app, "Other");
    const prepared = await readJson(
      await request(app, "POST", "/api/operations", {
        json: { accountId: account.id, type: "UNFOLLOW_ACCOUNT", profileIds: ["ig:5"] },
      }),
    );
    const response = await request(app, "POST", `/api/operations/${prepared.id}/execute`, {
      json: { activeAccountId: other.id },
    });
    expect(response.status).toBe(409);
    expect(errorOf(await readJson(response)).code).toBe("OPERATION_CONFLICT");
  });

  test("the removed post-audience type is refused at the schema boundary", async () => {
    // PREPARE_POST_AUDIENCE was removed (Instagram has no per-person control
    // for existing posts/Reels): every remaining type is supervised, and the
    // removed type fails request validation instead of reaching a use case.
    const { app } = await makeApp();
    const { account } = await accountWithSnapshot(app);
    const response = await request(app, "POST", "/api/operations", {
      json: {
        accountId: account.id,
        type: "PREPARE_POST_AUDIENCE",
        profileIds: ["ig:5"],
      },
    });
    expect(response.status).toBe(422);
    expect(errorOf(await readJson(response)).code).toBe("VALIDATION_ERROR");
  });

  test("an unknown operation 404s on both execute routes", async () => {
    const { app } = await makeApp();
    const post = await request(app, "POST", "/api/operations/nope/execute", { json: {} });
    expect(post.status).toBe(404);
    expect(errorOf(await readJson(post)).code).toBe("OPERATION_NOT_FOUND");
    const get = await request(app, "GET", "/api/operations/nope/execute");
    expect(get.status).toBe(404);
  });

  test("without a session, execute reports an actionable error state, not an HTTP error", async () => {
    const browser = new ScriptedActionBrowser();
    browser.sessionActive = false;
    const { app } = await makeApp({ browser });
    const { account } = await accountWithSnapshot(app);
    const prepared = await readJson(
      await request(app, "POST", "/api/operations", {
        json: { accountId: account.id, type: "UNFOLLOW_ACCOUNT", profileIds: ["ig:5"] },
      }),
    );
    const response = await request(app, "POST", `/api/operations/${prepared.id}/execute`, {
      json: { activeAccountId: account.id },
    });
    // The dashboard renders the message as a recoverable state; it is not a
    // server failure. A run that never started settles the operation to
    // `paused` (not a stranded `running`) so `execute` can be retried.
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.operation.status).toBe("paused");
    expect(body.run.state).toBe("error");
    expect(body.run.message ?? "").toMatch(/no browser session/i);
  });

  test("confirming under a supervised executor still waits for the explicit execute step", async () => {
    const browser = new ScriptedActionBrowser();
    const { app } = await makeApp({
      browser,
      management: new SupervisedBrowserManagement(browser),
    });
    const { account } = await accountWithSnapshot(app);
    const prepared = await readJson(
      await request(app, "POST", "/api/operations", {
        json: { accountId: account.id, type: "UNFOLLOW_ACCOUNT", profileIds: ["ig:5"] },
      }),
    );
    const confirmed = await readJson(
      await request(app, "POST", `/api/operations/${prepared.id}/confirm`, {
        json: { decision: "confirmed", activeAccountId: account.id },
      }),
    );
    // A supervised run only starts on the explicit "execute" action —
    // confirming the preparation never clicks on the user's behalf.
    expect(confirmed.status).toBe("awaiting_user_action");
  });
});

describe("browser capabilities", () => {
  test("reports the user-guided fallback when no execution adapter exists", async () => {
    const { app } = await makeApp();
    const body = await readJson(await request(app, "GET", "/api/browser/capabilities"));
    expect(body.unfollow.supported).toBe(false);
    expect(body.unfollow.mode).toBe("user_guided");
    expect(body.removeFollower.supported).toBe(false);
    expect(body.removeFollower.mode).toBe("user_guided");
    expect(body.hideStoryFromSelection.supported).toBe(false);
    expect(body.hideStoryFromSelection.mode).toBe("user_guided");
    expect(body.showStoryToSelection.supported).toBe(false);
    expect(body.showStoryToSelection.mode).toBe("user_guided");
    // Block/unblock ride the same capability surface (ADR 0023).
    expect(body.blockAccount.mode).toBe("user_guided");
    expect(body.unblockAccount.mode).toBe("user_guided");
  });

  test("reports supervised execution when a browser adapter exists", async () => {
    const browser = new ScriptedActionBrowser();
    const { app } = await makeApp({
      browser,
      management: new SupervisedBrowserManagement(browser),
    });
    const body = await readJson(await request(app, "GET", "/api/browser/capabilities"));
    expect(body.unfollow.supported).toBe(true);
    expect(body.unfollow.mode).toBe("supervised");
    expect(body.removeFollower.supported).toBe(true);
    expect(body.removeFollower.mode).toBe("supervised");
    expect(body.hideStoryFromSelection.supported).toBe(true);
    expect(body.hideStoryFromSelection.mode).toBe("supervised");
    // Inclusion runs on the same "Hide story from" page as hiding (as its
    // complement), so it rides the same supervised capability.
    expect(body.showStoryToSelection.supported).toBe(true);
    expect(body.showStoryToSelection.mode).toBe("supervised");
    // Block/unblock are supervised per-item runs on the ADR 0013 pattern;
    // the block descriptor must carry the both-ways consent disclosure.
    expect(body.blockAccount.supported).toBe(true);
    expect(body.blockAccount.mode).toBe("supervised");
    expect(body.blockAccount.description).toMatch(/BOTH WAYS/i);
    expect(body.unblockAccount.supported).toBe(true);
    expect(body.unblockAccount.mode).toBe("supervised");
  });
});

// ---------------------------------------------------------------------------
// Static dashboard serving
// ---------------------------------------------------------------------------

describe("static dashboard serving", () => {
  test("serves index.html with a session cookie for /", async () => {
    const dir = await mkdtemp(join(tmpdir(), "igpm-dash-"));
    try {
      await Bun.write(join(dir, "index.html"), "<!doctype html><title>IGPM</title>");
      const { app } = await makeApp({ staticDir: dir });

      const response = await request(app, "GET", "/");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(response.headers.get("set-cookie")?.startsWith("igpm_session=")).toBe(true);
      expect(await response.text()).toContain("IGPM");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("falls back to the app shell for client-side routes and caches assets", async () => {
    const dir = await mkdtemp(join(tmpdir(), "igpm-dash-"));
    try {
      await Bun.write(join(dir, "index.html"), "<!doctype html>shell");
      await mkdir(join(dir, "assets"), { recursive: true });
      await Bun.write(join(dir, "assets", "index-abc123.js"), "console.log('hi')");
      const { app } = await makeApp({ staticDir: dir });

      const spa = await request(app, "GET", "/accounts");
      expect(spa.status).toBe(200);
      expect(await spa.text()).toContain("shell");

      const asset = await request(app, "GET", "/assets/index-abc123.js");
      expect(asset.status).toBe(200);
      expect(asset.headers.get("cache-control")).toContain("immutable");

      const missing = await request(app, "GET", "/nope.png");
      expect(missing.status).toBe(404);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("serves the PWA manifest with its media type (spec remote-access)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "igpm-dash-"));
    try {
      await Bun.write(
        join(dir, "manifest.webmanifest"),
        '{"name":"InstaAnalyzer","display":"standalone"}',
      );
      const { app } = await makeApp({ staticDir: dir });

      const response = await request(app, "GET", "/manifest.webmanifest");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("application/manifest+json");
      expect(await response.text()).toContain("InstaAnalyzer");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("rejects path traversal (encoded traversal segments)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "igpm-dash-"));
    try {
      await Bun.write(join(dir, "index.html"), "shell");
      const { app } = await makeApp({ staticDir: dir });
      // Encoded slashes keep the `..` segments out of the URL parser's
      // dot-segment normalization, so they reach the server and must be
      // rejected by the static handler's decode + resolve check.
      const traversal = await request(app, "GET", "/..%2f..%2fsecret.txt");
      expect(traversal.status).toBe(403);
      // Plain `%2e` dot segments are normalized away by the WHATWG URL spec
      // during `Request` construction (the server never sees them), so this
      // vector safely degrades to a 404 for a missing file.
      const normalized = await request(app, "GET", "/%2e%2e/%2e%2e/secret.txt");
      expect(normalized.status).toBe(404);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("without a static build, / reports the dashboard unavailable", async () => {
    const { app } = await makeApp();
    const response = await request(app, "GET", "/");
    expect(response.status).toBe(404);
    const body = await readJson(response);
    expect(errorOf(body).code).toBe("DASHBOARD_UNAVAILABLE");
  });

  test("unknown API routes return the JSON 404 envelope", async () => {
    const { app } = await makeApp();
    const response = await request(app, "GET", "/api/nope");
    expect(response.status).toBe(404);
    const body = await readJson(response);
    expect(errorOf(body).code).toBe("NOT_FOUND");
  });
});

// ---------------------------------------------------------------------------
// Story viewing (experimental, ADR 0024; spec `story-viewing`)
// ---------------------------------------------------------------------------

describe("Story viewing API", () => {
  test("opt-in is off by default and prepare is refused while off", async () => {
    const { app } = await makeApp();
    const account = await createAccountFixture(app);

    const optIn = await request(app, "GET", "/api/story-viewing/opt-in");
    expect(optIn.status).toBe(200);
    expect((await readJson(optIn)).enabled).toBe(false);

    const prepare = await request(app, "POST", "/api/story-viewing/prepare", {
      json: { accountId: account.id, usernames: ["alice"] },
    });
    expect(prepare.status).toBe(409);
    expect(errorOf(await readJson(prepare)).code).toBe("STORY_VIEWING_NOT_ENABLED");
  });

  test("opt-in can be enabled; prepare returns the run descriptor + consent text", async () => {
    const { app, deps } = await makeApp();
    const account = await createAccountFixture(app);

    const enable = await request(app, "POST", "/api/story-viewing/opt-in", {
      json: { enabled: true },
    });
    expect(enable.status).toBe(200);
    expect((await readJson(enable)).enabled).toBe(true);
    expect(await deps.storyViewing.isOptedIn()).toBe(true);

    const prepare = await request(app, "POST", "/api/story-viewing/prepare", {
      json: { accountId: account.id, usernames: ["alice", "ALICE", "bob"] },
    });
    expect(prepare.status).toBe(200);
    const body = await readJson(prepare);
    expect(body.runId).toBeTruthy();
    // Targets are normalized + de-duplicated (case-insensitive).
    expect(body.targets).toEqual(["alice", "bob"]);
    expect(body.tempDir).toBe(join(deps.storyTempRoot, body.runId));
    // The consent text is the single-source disclosure (ADR 0013 style).
    expect(body.consentMessage).toContain("Experimental");
    expect(body.consentMessage).toContain("own risk");
    // Prepare validates but does NOT create the temp folder (execute does).
    await expect(stat(body.tempDir)).rejects.toThrow();
  });

  test("execute requires explicit per-run consent", async () => {
    const { app } = await makeApp();
    const account = await createAccountFixture(app);
    await request(app, "POST", "/api/story-viewing/opt-in", { json: { enabled: true } });

    const execute = await request(app, "POST", "/api/story-viewing/execute", {
      json: { accountId: account.id, usernames: ["alice"], consent: false },
    });
    expect(execute.status).toBe(409);
    expect(errorOf(await readJson(execute)).code).toBe("STORY_VIEWING_CONSENT_REQUIRED");
  });

  test("execute drives the agent, records items, and serves them back", async () => {
    const browser = new ScriptedStorySession();
    browser.scriptFor("alice", {
      items: [
        { pk: "101", mediaType: "image", author: "alice" },
        { pk: "102", mediaType: "video", author: "alice", takenAt: 1733900000 },
        { pk: "103", mediaType: "image", ok: false }, // failed download — not recorded
      ],
    });
    const { app, deps } = await makeApp({ browser });
    const account = await createAccountFixture(app);
    await request(app, "POST", "/api/story-viewing/opt-in", { json: { enabled: true } });

    const execute = await request(app, "POST", "/api/story-viewing/execute", {
      json: { accountId: account.id, usernames: ["alice"], consent: true },
    });
    expect(execute.status).toBe(200);
    const body = await readJson(execute);
    expect(body.runId).toBeTruthy();
    expect(body.stoppedEarly).toBe(false);
    const result = body.results[0] as LooseJson;
    expect(result.username).toBe("alice");
    expect(result.opened).toBe(true);
    expect(result.blockApplied).toBe(true);
    // The block is reported as applied by the agent — never externally verified.
    expect(body.message).toContain("blocked by the agent");
    expect(body.message).toContain("NOT externally verified");
    // Only the two successful downloads are recorded.
    expect(result.items).toHaveLength(2);
    expect((result.items as LooseJson[]).map((i) => i.itemId)).toEqual(["101", "102"]);

    // The run folder exists now (execute created it).
    const runDir = join(deps.storyTempRoot, body.runId as string);
    const dirStat = await stat(runDir);
    expect(dirStat.isDirectory()).toBe(true);

    // List by run: capture order.
    const list = await request(
      app,
      "GET",
      `/api/story-media?accountId=${account.id}&runId=${body.runId}`,
    );
    expect(list.status).toBe(200);
    const items = (await readJson(list)).items as LooseJson[];
    expect(items.map((i) => i.itemId)).toEqual(["101", "102"]);
    // Without runId the account list returns the same items — newest first
    // (same-millisecond captures tie-break by rowid DESC, reversing capture
    // order; the viewer's swipe set uses the run list above).
    const listAll = await request(app, "GET", `/api/story-media?accountId=${account.id}`);
    expect(((await readJson(listAll)).items as LooseJson[]).map((i) => i.itemId)).toEqual([
      "102",
      "101",
    ]);

    // Serve the temp file back — real bytes, image content type.
    const file = await request(app, "GET", `/api/story-media/${items[0]!.id}/file`);
    expect(file.status).toBe(200);
    expect(await file.text()).toBe("story-bytes-101");
    expect(file.headers.get("content-type")).toContain("image");
  });

  test("execute hard-stops at a challenge and never continues", async () => {
    const browser = new ScriptedStorySession();
    browser.scriptFor("alice", { restricted: true, message: "challenge" });
    browser.scriptFor("bob", { items: [{ pk: "201", mediaType: "image" }] });
    const { app } = await makeApp({ browser });
    const account = await createAccountFixture(app);
    await request(app, "POST", "/api/story-viewing/opt-in", { json: { enabled: true } });

    const execute = await request(app, "POST", "/api/story-viewing/execute", {
      json: { accountId: account.id, usernames: ["alice", "bob"], consent: true },
    });
    expect(execute.status).toBe(200);
    const body = await readJson(execute);
    expect(body.stoppedEarly).toBe(true);
    expect(body.results).toHaveLength(1);
    expect((body.results[0] as LooseJson).restricted).toBe(true);
    // bob was never attempted — the loop hard-stopped at the challenge.
    expect(browser.calls).toEqual(["alice"]);
  });

  test("serve rejects a tempPath escaping the temp root (path traversal)", async () => {
    const { app, deps } = await makeApp();
    const account = await createAccountFixture(app);
    const escaping = createStoryMedia(generateId(), {
      accountId: account.id,
      runId: generateId(),
      itemId: "301",
      mediaType: "image",
      tempPath: join(deps.storyTempRoot, "..", "outside.jpg"),
    });
    await deps.storyMedia.create(escaping);

    const file = await request(app, "GET", `/api/story-media/${escaping.id}/file`);
    expect(file.status).toBe(403);
    expect(errorOf(await readJson(file)).code).toBe("STORY_MEDIA_PATH_FORBIDDEN");

    // Save is rejected the same way.
    const save = await request(app, "POST", `/api/story-media/${escaping.id}/save`, {
      json: { destinationFolder: tmpdir() },
    });
    expect(save.status).toBe(403);
    expect(errorOf(await readJson(save)).code).toBe("STORY_MEDIA_PATH_FORBIDDEN");
  });

  test("serve returns 404 when the temp file is gone (cleaned)", async () => {
    const { app, deps } = await makeApp();
    const account = await createAccountFixture(app);
    const media = createStoryMedia(generateId(), {
      accountId: account.id,
      runId: generateId(),
      itemId: "401",
      mediaType: "image",
      tempPath: join(deps.storyTempRoot, "gone.jpg"), // never written
    });
    await deps.storyMedia.create(media);

    const file = await request(app, "GET", `/api/story-media/${media.id}/file`);
    expect(file.status).toBe(404);
    expect(errorOf(await readJson(file)).code).toBe("STORY_MEDIA_NOT_FOUND");
  });

  test("save copies the item to the destination folder (never moves)", async () => {
    const { app, deps } = await makeApp();
    const account = await createAccountFixture(app);
    const runId = generateId();
    const tempPath = join(deps.storyTempRoot, runId, "501.jpg");
    await mkdir(join(deps.storyTempRoot, runId), { recursive: true });
    await Bun.write(tempPath, "story-bytes-501");
    const media = createStoryMedia(generateId(), {
      accountId: account.id,
      runId,
      itemId: "501",
      mediaType: "image",
      tempPath,
    });
    await deps.storyMedia.create(media);

    const destination = await mkdtemp(join(tmpdir(), "igpm-save-"));
    try {
      const save = await request(app, "POST", `/api/story-media/${media.id}/save`, {
        json: { destinationFolder: destination },
      });
      expect(save.status).toBe(200);
      const saved = await readJson(save);
      expect(saved.id).toBe(media.id);
      expect(saved.savedPath).toBe(join(destination, "501.jpg"));

      // The copy exists with the same bytes...
      expect(await Bun.file(join(destination, "501.jpg")).text()).toBe("story-bytes-501");
      // ...and the temp file stays (Save is a copy, never a move — design D8).
      expect(await Bun.file(tempPath).exists()).toBe(true);

      // The row records the saved path.
      const updated = await deps.storyMedia.getById(media.id);
      expect(updated?.savedPath).toBe(join(destination, "501.jpg"));
    } finally {
      await rm(destination, { recursive: true, force: true });
    }
  });

  test("save rejects invalid destinations", async () => {
    const { app, deps } = await makeApp();
    const account = await createAccountFixture(app);
    const runId = generateId();
    const tempPath = join(deps.storyTempRoot, runId, "601.jpg");
    await mkdir(join(deps.storyTempRoot, runId), { recursive: true });
    await Bun.write(tempPath, "story-bytes-601");
    const media = createStoryMedia(generateId(), {
      accountId: account.id,
      runId,
      itemId: "601",
      mediaType: "image",
      tempPath,
    });
    await deps.storyMedia.create(media);

    // Raw concatenation keeps the `..` segment (join would normalize it away).
    const cases = [
      "   ",
      `${tmpdir()}/../igpm-evil`,
      "relative/folder",
      join(tmpdir(), "igpm-does-not-exist-xyz"),
    ];
    for (const destinationFolder of cases) {
      const save = await request(app, "POST", `/api/story-media/${media.id}/save`, {
        json: { destinationFolder },
      });
      expect(save.status).toBe(400);
      expect(errorOf(await readJson(save)).code).toBe("STORY_MEDIA_INVALID_DESTINATION");
    }
  });

  test("pick-folder returns the path the native dialog chose", async () => {
    const picker = new FakeFolderPicker({ path: "/Users/me/Downloads" });
    const { app } = await makeApp({ folderPicker: picker });

    const res = await request(app, "POST", "/api/story-media/pick-folder");
    expect(res.status).toBe(200);
    expect(await readJson(res)).toEqual({ path: "/Users/me/Downloads" });
    // The dialog was given a prompt (single source of truth on the server).
    expect(picker.calls).toHaveLength(1);
    expect(picker.calls[0]).toContain("folder");
  });

  test("pick-folder returns null when the user cancels the dialog", async () => {
    const { app } = await makeApp({ folderPicker: new FakeFolderPicker({ path: null }) });

    const res = await request(app, "POST", "/api/story-media/pick-folder");
    expect(res.status).toBe(200);
    expect(await readJson(res)).toEqual({ path: null });
  });

  test("pick-folder returns 503 when the dialog tool is unavailable", async () => {
    const { app } = await makeApp({
      folderPicker: new FakeFolderPicker({ failWith: "zenity not installed" }),
    });

    const res = await request(app, "POST", "/api/story-media/pick-folder");
    expect(res.status).toBe(503);
    const error = errorOf(await readJson(res));
    expect(error.code).toBe("STORY_MEDIA_FOLDER_PICKER_UNAVAILABLE");
    expect(error.message).toContain("zenity not installed");
  });

  test("delete removes ALL of an account's captured stories and their temp files", async () => {
    const { app, deps } = await makeApp();
    const account = await createAccountFixture(app);
    const runId = generateId();
    const dir = join(deps.storyTempRoot, runId);
    await mkdir(dir, { recursive: true });
    const alicePath = join(dir, "alice-1.jpg");
    const bobPath = join(dir, "bob-1.jpg");
    await Bun.write(alicePath, "story-bytes-alice");
    await Bun.write(bobPath, "story-bytes-bob");
    await deps.storyMedia.create(
      createStoryMedia(generateId(), {
        accountId: account.id,
        runId,
        itemId: "alice-1",
        author: "alice",
        mediaType: "image",
        tempPath: alicePath,
      }),
    );
    await deps.storyMedia.create(
      createStoryMedia(generateId(), {
        accountId: account.id,
        runId,
        itemId: "bob-1",
        author: "bob",
        mediaType: "image",
        tempPath: bobPath,
      }),
    );

    // No `author` → delete everything for the account.
    const del = await request(app, "DELETE", `/api/story-media?accountId=${account.id}`);
    expect(del.status).toBe(200);
    expect((await readJson(del)).deleted).toBe(2);

    // Rows are gone.
    const list = await request(app, "GET", `/api/story-media?accountId=${account.id}`);
    expect((await readJson(list)).items as LooseJson[]).toHaveLength(0);
    // Temp files are removed.
    expect(await Bun.file(alicePath).exists()).toBe(false);
    expect(await Bun.file(bobPath).exists()).toBe(false);
  });

  test("delete with an author removes only that author's stories", async () => {
    const { app, deps } = await makeApp();
    const account = await createAccountFixture(app);
    const runId = generateId();
    const dir = join(deps.storyTempRoot, runId);
    await mkdir(dir, { recursive: true });
    const alicePath = join(dir, "alice-1.jpg");
    const bobPath = join(dir, "bob-1.jpg");
    await Bun.write(alicePath, "story-bytes-alice");
    await Bun.write(bobPath, "story-bytes-bob");
    await deps.storyMedia.create(
      createStoryMedia(generateId(), {
        accountId: account.id,
        runId,
        itemId: "alice-1",
        author: "alice",
        mediaType: "image",
        tempPath: alicePath,
      }),
    );
    await deps.storyMedia.create(
      createStoryMedia(generateId(), {
        accountId: account.id,
        runId,
        itemId: "bob-1",
        author: "bob",
        mediaType: "image",
        tempPath: bobPath,
      }),
    );

    const del = await request(app, "DELETE", `/api/story-media?accountId=${account.id}&author=bob`);
    expect(del.status).toBe(200);
    expect((await readJson(del)).deleted).toBe(1);

    // Only bob's row is gone; alice remains.
    const list = await request(app, "GET", `/api/story-media?accountId=${account.id}`);
    const items = (await readJson(list)).items as LooseJson[];
    expect(items.map((i) => i.itemId)).toEqual(["alice-1"]);
    // bob's temp file is removed, alice's stays.
    expect(await Bun.file(bobPath).exists()).toBe(false);
    expect(await Bun.file(alicePath).exists()).toBe(true);
  });

  test("delete for an unknown account is refused", async () => {
    const { app } = await makeApp();
    const del = await request(app, "DELETE", `/api/story-media?accountId=missing`);
    expect(del.status).toBe(404);
    expect(errorOf(await readJson(del)).code).toBe("ACCOUNT_NOT_FOUND");
  });
});

// ---------------------------------------------------------------------------
// Story tray scan (spec `story-tray-scan`)
// ---------------------------------------------------------------------------

/**
 * Scripted tray session for the API integration tests: extends the
 * unavailable stub and overrides `scanStoryTray` with a scripted result.
 * The script is reassignable so one session can serve a clean scan followed
 * by a challenged one (the hard-stop scenario).
 */
class ScriptedTraySession extends UnavailableBrowserSession {
  private result: StoryTrayScanResult | null = null;
  /** The account ids scanStoryTray was actually called with, in order. */
  readonly calls: string[] = [];

  scriptWith(result: StoryTrayScanResult): this {
    this.result = result;
    return this;
  }

  async scanStoryTray(accountId: string): Promise<StoryTrayScanResult> {
    this.calls.push(accountId);
    if (!this.result) return super.scanStoryTray(accountId);
    return this.result;
  }
}

/** A tray hit with the given overrides (defaults: unseen, no media id). */
function trayHit(
  username: string,
  userId: string,
  overrides: Partial<StoryTrayScanResult["hits"][number]> = {},
): StoryTrayScanResult["hits"][number] {
  return {
    username,
    userId,
    seen: 0,
    latestReelMedia: null,
    profilePicUrl: null,
    rankedPosition: null,
    ...overrides,
  };
}

describe("avatars API", () => {
  test("401 without a session token", async () => {
    const { app } = await makeApp();
    const res = await request(app, "GET", "/api/avatars/user.one.webp", { token: "no" });
    expect(res.status).toBe(401);
  });

  test("403 on a traversal key (a path escape is rejected)", async () => {
    const { app } = await makeApp();
    // An encoded separator decodes to `..` segments — the charset guard
    // rejects the key before the filesystem is touched (api-security).
    const res = await request(
      app,
      "GET",
      `/api/avatars/${encodeURIComponent("../../outside.webp")}`,
    );
    expect(res.status).toBe(403);
    expect(errorOf(await readJson(res)).code).toBe("AVATAR_PATH_FORBIDDEN");
  });

  test("404 for a key that is not cached", async () => {
    const { app } = await makeApp();
    const res = await request(app, "GET", "/api/avatars/nobody.webp");
    expect(res.status).toBe(404);
    expect(errorOf(await readJson(res)).code).toBe("AVATAR_NOT_FOUND");
  });

  test("200 + image/webp for a cached avatar", async () => {
    const { app, deps } = await makeApp();
    // The collect run's output shape: a WebP file under the avatar root.
    await Bun.write(join(deps.avatarsRoot, "user.one.webp"), "RIFFxxxxWEBPavatar-bytes");
    const res = await request(app, "GET", "/api/avatars/user.one.webp");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/webp");
  });
});

describe("Story tray scan API", () => {
  test("scan returns the cross-referenced snapshot (only followings kept)", async () => {
    // FIRST_EXPORT follows bob (ig:3) + dave (ig:5); alice/carol are fans and
    // erin is a follower — none of them are followed, so the cross-reference
    // keeps only bob and dave.
    const browser = new ScriptedTraySession().scriptWith({
      hits: [
        trayHit("alice", "2", { seen: 0, latestReelMedia: 1797537084, rankedPosition: 0 }),
        trayHit("bob", "3", { seen: 0, latestReelMedia: 1797532412, rankedPosition: 1 }),
        trayHit("carol", "4", { seen: 1797515117, latestReelMedia: 1797500000, rankedPosition: 2 }),
        trayHit("dave", "5", { seen: 0, latestReelMedia: 1797537084, rankedPosition: 3 }),
        trayHit("erin", "", { rankedPosition: 4 }),
      ],
      source: "ssr",
      restricted: false,
      message: null,
    });
    const { app } = await makeApp({ browser });
    const { account } = await accountWithSnapshot(app);

    const response = await request(app, "POST", "/api/story-tray/scan", {
      json: { accountId: account.id },
    });
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.accountId).toBe(account.id);
    expect(body.restricted).toBe(false);
    expect(body.snapshot.source).toBe("ssr");
    expect(body.snapshot.totalTrayHits).toBe(5);
    expect(body.snapshot.hits.map((h: LooseJson) => h.username)).toEqual(["bob", "dave"]);
    // The honest aggregate message reports what the filter kept.
    expect(body.message).toContain("5 tray users");
    expect(body.message).toContain("2 kept");
    expect(browser.calls).toEqual([account.id]);
  });

  test("a hit with no user id is kept by the username join", async () => {
    // Browser collects key people by `un:<username>` (no platform key): the
    // username join must keep a followed user even when the tray hit carries
    // no pk (the DOM mirror's shape).
    const browser = new ScriptedTraySession().scriptWith({
      hits: [trayHit("BOB", "")],
      source: "dom",
      restricted: false,
      message: null,
    });
    const { app } = await makeApp({ browser });
    const { account } = await accountWithSnapshot(app);

    const response = await request(app, "POST", "/api/story-tray/scan", {
      json: { accountId: account.id },
    });
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.snapshot.source).toBe("dom");
    expect(body.snapshot.hits.map((h: LooseJson) => h.username)).toEqual(["BOB"]);
  });

  test("GET re-fetches the held snapshot; null before any scan", async () => {
    const browser = new ScriptedTraySession().scriptWith({
      hits: [trayHit("bob", "3")],
      source: "ssr",
      restricted: false,
      message: null,
    });
    const { app } = await makeApp({ browser });
    const { account } = await accountWithSnapshot(app);

    // Before any scan: null (never scanned).
    const before = await request(app, "GET", `/api/story-tray?accountId=${account.id}`);
    expect(before.status).toBe(200);
    expect((await readJson(before)).snapshot).toBeNull();

    await request(app, "POST", "/api/story-tray/scan", { json: { accountId: account.id } });

    // After the scan: the held snapshot (same object the POST returned).
    const after = await request(app, "GET", `/api/story-tray?accountId=${account.id}`);
    expect(after.status).toBe(200);
    const body = await readJson(after);
    expect(body.snapshot.accountId).toBe(account.id);
    expect(body.snapshot.hits.map((h: LooseJson) => h.username)).toEqual(["bob"]);
    expect(typeof body.snapshot.scannedAt).toBe("string");
  });

  test("a challenge hard-stops the scan and leaves the held snapshot untouched", async () => {
    const browser = new ScriptedTraySession().scriptWith({
      hits: [trayHit("bob", "3")],
      source: "ssr",
      restricted: false,
      message: null,
    });
    const { app } = await makeApp({ browser });
    const { account } = await accountWithSnapshot(app);

    await request(app, "POST", "/api/story-tray/scan", { json: { accountId: account.id } });

    // The next scan is challenged: the outcome reports the hard-stop, the
    // held snapshot stays as-is until a clean scan replaces it (never retried).
    browser.scriptWith({
      hits: [],
      source: "none",
      restricted: true,
      message: "Instagram showed a security challenge or restriction screen.",
    });
    const challenged = await request(app, "POST", "/api/story-tray/scan", {
      json: { accountId: account.id },
    });
    expect(challenged.status).toBe(200);
    const body = await readJson(challenged);
    expect(body.restricted).toBe(true);
    expect(body.snapshot).toBeNull();
    expect(body.message).toMatch(/challenge or restriction/i);

    // The clean snapshot from before the challenge is still held.
    const held = await request(app, "GET", `/api/story-tray?accountId=${account.id}`);
    const heldBody = await readJson(held);
    expect(heldBody.snapshot.hits.map((h: LooseJson) => h.username)).toEqual(["bob"]);
  });

  test("409 when there is no followings snapshot to cross-reference", async () => {
    const { app } = await makeApp();
    const account = await createAccountFixture(app);

    const response = await request(app, "POST", "/api/story-tray/scan", {
      json: { accountId: account.id },
    });
    expect(response.status).toBe(409);
    const body = await readJson(response);
    expect(errorOf(body).code).toBe("STORY_TRAY_NO_FOLLOWINGS_SNAPSHOT");
    expect(errorOf(body).message).toMatch(/collect your followings/i);
  });

  test("404s for an unknown account on both routes", async () => {
    const { app } = await makeApp();
    const post = await request(app, "POST", "/api/story-tray/scan", {
      json: { accountId: "ghost" },
    });
    expect(post.status).toBe(404);
    expect(errorOf(await readJson(post)).code).toBe("ACCOUNT_NOT_FOUND");

    const get = await request(app, "GET", "/api/story-tray?accountId=ghost");
    expect(get.status).toBe(200); // GET is a pure re-fetch: null, not an error
    expect((await readJson(get)).snapshot).toBeNull();
  });

  test("token-gated: 401 without a session token", async () => {
    const { app } = await makeApp();
    const post = await request(app, "POST", "/api/story-tray/scan", {
      token: "no",
      json: { accountId: "x" },
    });
    expect(post.status).toBe(401);
    const get = await request(app, "GET", "/api/story-tray?accountId=x", { token: "no" });
    expect(get.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// Silent DM reading (experimental, ADR 0025; spec `dm-reading`)
// ---------------------------------------------------------------------------

/**
 * Scripted DM session for the API integration tests: extends the unavailable
 * stub and overrides `readDMs` + `scanDMInbox` with scripted results. Message
 * text is synthetic (design D10 governs REAL content only).
 */
class ScriptedDmSession extends UnavailableBrowserSession {
  private readonly script = new Map<string, DMReadResult>();
  /** The thread ids readDMs was actually called with, in order. */
  readonly calls: string[] = [];
  /** The inbox scan result scanDMInbox returns (null → the stub's empty one). */
  private inboxResult: DMInboxScanResult | null = null;

  scriptFor(threadId: string, result: Partial<DMReadResult> = {}): this {
    this.script.set(threadId, {
      threadId,
      opened: true,
      blockApplied: true,
      abortedCount: 1,
      restricted: false,
      messages: [],
      message: null,
      ...result,
    });
    return this;
  }

  scriptInbox(result: DMInboxScanResult): this {
    this.inboxResult = result;
    return this;
  }

  async readDMs(accountId: string, options: DMReadOptions): Promise<DMReadResult> {
    void accountId;
    this.calls.push(options.threadId);
    const scripted = this.script.get(options.threadId);
    if (!scripted) return super.readDMs(accountId, options);
    return scripted;
  }

  async scanDMInbox(accountId: string, options: DMInboxScanOptions = {}): Promise<DMInboxScanResult> {
    void accountId;
    void options;
    if (!this.inboxResult) return super.scanDMInbox(accountId);
    return this.inboxResult;
  }
}

describe("DM reading API", () => {
  test("opt-in is off by default; inbox-scan, prepare and execute are refused", async () => {
    const { app } = await makeApp();
    const account = await createAccountFixture(app);

    const optIn = await request(app, "GET", "/api/dm-reading/opt-in");
    expect(optIn.status).toBe(200);
    expect((await readJson(optIn)).enabled).toBe(false);

    const scan = await request(app, "POST", "/api/dm-reading/inbox-scan", {
      json: { accountId: account.id },
    });
    expect(scan.status).toBe(409);
    expect(errorOf(await readJson(scan)).code).toBe("DM_READING_NOT_ENABLED");

    const prepare = await request(app, "POST", "/api/dm-reading/prepare", {
      json: { accountId: account.id, threadIds: ["t1"] },
    });
    expect(prepare.status).toBe(409);
    expect(errorOf(await readJson(prepare)).code).toBe("DM_READING_NOT_ENABLED");

    const execute = await request(app, "POST", "/api/dm-reading/execute", {
      json: { accountId: account.id, threadIds: ["t1"], consent: true },
    });
    expect(execute.status).toBe(409);
    expect(errorOf(await readJson(execute)).code).toBe("DM_READING_NOT_ENABLED");
  });

  test("opt-in can be enabled; prepare returns the run descriptor + consent text", async () => {
    const { app, deps } = await makeApp();
    const account = await createAccountFixture(app);

    const enable = await request(app, "POST", "/api/dm-reading/opt-in", {
      json: { enabled: true },
    });
    expect(enable.status).toBe(200);
    expect((await readJson(enable)).enabled).toBe(true);
    expect(await deps.dmReading.isOptedIn()).toBe(true);

    const prepare = await request(app, "POST", "/api/dm-reading/prepare", {
      json: { accountId: account.id, threadIds: ["t1", "t1", " t2 "] },
    });
    expect(prepare.status).toBe(200);
    const body = await readJson(prepare);
    expect(body.runId).toBeTruthy();
    // Thread ids are trimmed + de-duplicated (order preserved).
    expect(body.threadIds).toEqual(["t1", "t2"]);
    // The consent text is the single-source disclosure (ADR 0013 style).
    expect(body.consentMessage).toContain("Experimental");
    expect(body.consentMessage).toContain("own risk");
  });

  test("inbox-scan returns the read-only thread list", async () => {
    const browser = new ScriptedDmSession().scriptInbox({
      threads: [
        {
          threadId: "t1",
          participants: ["alice"],
          unread: true,
          preview: "hey there",
          lastActivityMs: 1797620000000,
          isGroup: false,
          title: null,
        },
        {
          threadId: "t2",
          participants: ["bob", "carol"],
          unread: false,
          preview: "",
          lastActivityMs: null,
          isGroup: true,
          title: "Weekend plans",
        },
      ],
      source: "graphql-response",
      restricted: false,
      message: null,
    });
    const { app } = await makeApp({ browser });
    const account = await createAccountFixture(app);
    await request(app, "POST", "/api/dm-reading/opt-in", { json: { enabled: true } });

    const scan = await request(app, "POST", "/api/dm-reading/inbox-scan", {
      json: { accountId: account.id },
    });
    expect(scan.status).toBe(200);
    const body = await readJson(scan);
    expect(body.source).toBe("graphql-response");
    expect(body.threads).toHaveLength(2);
    expect(body.threads[0].threadId).toBe("t1");
    expect(body.threads[0].participants).toEqual(["alice"]);
    expect(body.threads[1].isGroup).toBe(true);
  });

  test("execute requires explicit per-run consent", async () => {
    const { app } = await makeApp();
    const account = await createAccountFixture(app);
    await request(app, "POST", "/api/dm-reading/opt-in", { json: { enabled: true } });

    const execute = await request(app, "POST", "/api/dm-reading/execute", {
      json: { accountId: account.id, threadIds: ["t1"], consent: false },
    });
    expect(execute.status).toBe(409);
    expect(errorOf(await readJson(execute)).code).toBe("DM_READING_CONSENT_REQUIRED");
  });

  test("execute drives the agent, records messages, and lists them back", async () => {
    const browser = new ScriptedDmSession().scriptFor("t1", {
      messages: [
        { threadId: "t1", messageId: "m1", sender: "alice", text: "hello there", timestampMs: 1797620000000 },
        { threadId: "t1", messageId: "m2", sender: "me", text: "hi yourself", timestampMs: 1797620001000 },
      ],
    });
    const { app } = await makeApp({ browser });
    const account = await createAccountFixture(app);
    await request(app, "POST", "/api/dm-reading/opt-in", { json: { enabled: true } });

    const execute = await request(app, "POST", "/api/dm-reading/execute", {
      json: { accountId: account.id, threadIds: ["t1"], consent: true },
    });
    expect(execute.status).toBe(200);
    const body = await readJson(execute);
    expect(body.runId).toBeTruthy();
    expect(body.stoppedEarly).toBe(false);
    const result = body.results[0] as LooseJson;
    expect(result.threadId).toBe("t1");
    expect(result.opened).toBe(true);
    expect(result.blockApplied).toBe(true);
    // The block is reported as applied by the agent — never externally verified.
    expect(body.message).toContain("blocked by the agent");
    expect(body.message).toContain("NOT externally verified");
    expect(result.messages).toHaveLength(2);
    expect((result.messages as LooseJson[]).map((m) => m.messageId)).toEqual(["m1", "m2"]);

    // List by account: the captured messages in reading order (oldest first).
    const list = await request(app, "GET", `/api/dm-messages?accountId=${account.id}`);
    expect(list.status).toBe(200);
    const items = (await readJson(list)).items as LooseJson[];
    expect(items.map((m) => m.messageId)).toEqual(["m1", "m2"]);
    expect(items[0]!.text).toBe("hello there");
    expect(items[0]!.sender).toBe("alice");
    expect(items[1]!.timestampMs).toBe(1797620001000);

    // List by thread: only that thread's messages.
    const byThread = await request(
      app,
      "GET",
      `/api/dm-messages?accountId=${account.id}&threadId=t1`,
    );
    expect(((await readJson(byThread)).items as LooseJson[])).toHaveLength(2);
  });

  test("execute hard-stops at a challenge and never continues", async () => {
    const browser = new ScriptedDmSession()
      .scriptFor("t1", { restricted: true, opened: false, message: "challenge" })
      .scriptFor("t2", {
        messages: [{ threadId: "t2", messageId: "m9", sender: "bob", text: "later", timestampMs: null }],
      });
    const { app } = await makeApp({ browser });
    const account = await createAccountFixture(app);
    await request(app, "POST", "/api/dm-reading/opt-in", { json: { enabled: true } });

    const execute = await request(app, "POST", "/api/dm-reading/execute", {
      json: { accountId: account.id, threadIds: ["t1", "t2"], consent: true },
    });
    expect(execute.status).toBe(200);
    const body = await readJson(execute);
    // Only t1 ran; t2 was never attempted.
    expect(browser.calls).toEqual(["t1"]);
    expect(body.stoppedEarly).toBe(true);
    expect(body.results).toHaveLength(1);
    expect(body.results[0].restricted).toBe(true);
    expect(body.message).toMatch(/stopped at a challenge/i);
  });

  test("delete removes one thread's messages and is NOT gated by the opt-in", async () => {
    const browser = new ScriptedDmSession()
      .scriptFor("t1", {
        messages: [
          { threadId: "t1", messageId: "m1", sender: "alice", text: "a", timestampMs: 1 },
          { threadId: "t1", messageId: "m2", sender: "me", text: "b", timestampMs: 2 },
        ],
      })
      .scriptFor("t2", {
        messages: [{ threadId: "t2", messageId: "m3", sender: "bob", text: "c", timestampMs: 3 }],
      });
    const { app } = await makeApp({ browser });
    const account = await createAccountFixture(app);
    await request(app, "POST", "/api/dm-reading/opt-in", { json: { enabled: true } });
    await request(app, "POST", "/api/dm-reading/execute", {
      json: { accountId: account.id, threadIds: ["t1", "t2"], consent: true },
    });

    // Turn the opt-in OFF — deletion must still work (local-data management).
    await request(app, "POST", "/api/dm-reading/opt-in", { json: { enabled: false } });

    const del = await request(
      app,
      "DELETE",
      `/api/dm-messages?accountId=${account.id}&threadId=t1`,
    );
    expect(del.status).toBe(200);
    expect((await readJson(del)).deleted).toBe(2);

    // Only t2's messages remain.
    const list = await request(app, "GET", `/api/dm-messages?accountId=${account.id}`);
    const items = (await readJson(list)).items as LooseJson[];
    expect(items.map((m) => m.messageId)).toEqual(["m3"]);
  });

  test("delete without a threadId removes ALL of the account's messages", async () => {
    const browser = new ScriptedDmSession().scriptFor("t1", {
      messages: [{ threadId: "t1", messageId: "m1", sender: "alice", text: "a", timestampMs: 1 }],
    });
    const { app } = await makeApp({ browser });
    const account = await createAccountFixture(app);
    await request(app, "POST", "/api/dm-reading/opt-in", { json: { enabled: true } });
    await request(app, "POST", "/api/dm-reading/execute", {
      json: { accountId: account.id, threadIds: ["t1"], consent: true },
    });

    const del = await request(app, "DELETE", `/api/dm-messages?accountId=${account.id}`);
    expect(del.status).toBe(200);
    expect((await readJson(del)).deleted).toBe(1);

    const list = await request(app, "GET", `/api/dm-messages?accountId=${account.id}`);
    expect((await readJson(list)).items).toHaveLength(0);
  });

  test("delete rejects a path-traversal threadId", async () => {
    const { app } = await makeApp();
    const account = await createAccountFixture(app);

    // An encoded traversal segment decodes to `..` — the guard rejects it
    // before any deletion (api-security). DM text has no temp files, but the
    // thread id is an opaque identifier and a traversal segment is never valid.
    const del = await request(
      app,
      "DELETE",
      `/api/dm-messages?accountId=${account.id}&threadId=${encodeURIComponent("../../etc/passwd")}`,
    );
    expect(del.status).toBe(400);
    expect(errorOf(await readJson(del)).code).toBe("INVALID_DM_THREAD_ID");
  });

  test("delete for an unknown account is refused", async () => {
    const { app } = await makeApp();
    const del = await request(app, "DELETE", `/api/dm-messages?accountId=missing`);
    expect(del.status).toBe(404);
    expect(errorOf(await readJson(del)).code).toBe("ACCOUNT_NOT_FOUND");
  });

  test("serve returns the message's preview thumbnail (real bytes)", async () => {
    const { app, deps } = await makeApp();
    const account = await createAccountFixture(app);
    // A message whose xma preview thumbnail was downloaded to the temp root.
    const runId = generateId();
    const tempPath = join(deps.storyTempRoot, runId, "m1.jpg");
    await Bun.write(tempPath, "dm-preview-bytes");
    const message = createDmMessage(generateId(), {
      accountId: account.id,
      threadId: "t1",
      messageId: "m1",
      sender: "alice",
      text: "",
      timestampMs: null,
      mediaType: "image",
      mediaTempPath: tempPath,
      mediaTitle: "A",
    });
    await deps.dmMessages.create(message);

    const file = await request(app, "GET", `/api/dm-messages/${message.id}/file`);
    expect(file.status).toBe(200);
    expect(await file.text()).toBe("dm-preview-bytes");
    expect(file.headers.get("content-type")).toContain("image");
  });

  test("the list endpoint returns the voice audio fields (waveform + duration)", async () => {
    const { app, deps } = await makeApp();
    const account = await createAccountFixture(app);
    // A voice message: mediaType "audio" + the waveform/duration metadata.
    const message = createDmMessage(generateId(), {
      accountId: account.id,
      threadId: "t1",
      messageId: "m-audio",
      sender: "alice",
      text: "",
      timestampMs: 1797620000000,
      mediaType: "audio",
      mediaTempPath: join(deps.storyTempRoot, generateId(), "m-audio.m4a"),
      audioWaveform: [10, 40, 80, 40, 10],
      audioDurationMs: 7400,
    });
    await deps.dmMessages.create(message);
    // A text-only message: the audio fields are null (never fabricated).
    const textOnly = createDmMessage(generateId(), {
      accountId: account.id,
      threadId: "t1",
      messageId: "m-text",
      sender: "me",
      text: "plain text",
      timestampMs: 1797620001000,
    });
    await deps.dmMessages.create(textOnly);

    const list = await request(app, "GET", `/api/dm-messages?accountId=${account.id}`);
    expect(list.status).toBe(200);
    const items = (await readJson(list)).items as LooseJson[];
    const audio = items.find((m) => m.messageId === "m-audio");
    const text = items.find((m) => m.messageId === "m-text");
    expect(audio!.mediaType).toBe("audio");
    expect(audio!.audioWaveform).toEqual([10, 40, 80, 40, 10]);
    expect(audio!.audioDurationMs).toBe(7400);
    expect(text!.audioWaveform).toBeNull();
    expect(text!.audioDurationMs).toBeNull();
  });

  test("serve returns the voice audio file with an audio content-type", async () => {
    const { app, deps } = await makeApp();
    const account = await createAccountFixture(app);
    // The voice audio the agent downloaded server-side (the row carries the
    // LOCAL temp path only). The endpoint is unchanged — it serves the temp
    // file; the .m4a extension derives an audio content-type.
    const runId = generateId();
    const tempPath = join(deps.storyTempRoot, runId, "m-voice.m4a");
    await Bun.write(tempPath, "dm-voice-bytes");
    const message = createDmMessage(generateId(), {
      accountId: account.id,
      threadId: "t1",
      messageId: "m-voice",
      sender: "alice",
      text: "",
      timestampMs: null,
      mediaType: "audio",
      mediaTempPath: tempPath,
      audioWaveform: [10, 40, 80],
      audioDurationMs: 7400,
    });
    await deps.dmMessages.create(message);

    const file = await request(app, "GET", `/api/dm-messages/${message.id}/file`);
    expect(file.status).toBe(200);
    expect(await file.text()).toBe("dm-voice-bytes");
    expect(file.headers.get("content-type")).toContain("audio");
  });

  test("serve rejects a mediaTempPath escaping the temp root (path traversal)", async () => {
    const { app, deps } = await makeApp();
    const account = await createAccountFixture(app);
    const escaping = createDmMessage(generateId(), {
      accountId: account.id,
      threadId: "t1",
      messageId: "m2",
      sender: "alice",
      text: "",
      timestampMs: null,
      mediaType: "image",
      mediaTempPath: join(deps.storyTempRoot, "..", "outside.jpg"),
      mediaTitle: null,
    });
    await deps.dmMessages.create(escaping);

    const file = await request(app, "GET", `/api/dm-messages/${escaping.id}/file`);
    expect(file.status).toBe(403);
    expect(errorOf(await readJson(file)).code).toBe("DM_MESSAGE_PATH_FORBIDDEN");
  });

  test("serve returns 404 when the temp file is gone (cleaned at startup)", async () => {
    const { app, deps } = await makeApp();
    const account = await createAccountFixture(app);
    // Session-only media: the temp file is purged at startup, so the row's
    // path points at a file that no longer exists — an honest 404 (the viewer
    // degrades to a placeholder).
    const message = createDmMessage(generateId(), {
      accountId: account.id,
      threadId: "t1",
      messageId: "m3",
      sender: "alice",
      text: "",
      timestampMs: null,
      mediaType: "image",
      mediaTempPath: join(deps.storyTempRoot, "gone.jpg"), // never written
      mediaTitle: null,
    });
    await deps.dmMessages.create(message);

    const file = await request(app, "GET", `/api/dm-messages/${message.id}/file`);
    expect(file.status).toBe(404);
    expect(errorOf(await readJson(file)).code).toBe("DM_MESSAGE_NOT_FOUND");
  });

  test("serve returns 404 for a text message (no media)", async () => {
    const { app, deps } = await makeApp();
    const account = await createAccountFixture(app);
    const message = createDmMessage(generateId(), {
      accountId: account.id,
      threadId: "t1",
      messageId: "m4",
      sender: "alice",
      text: "hello",
      timestampMs: null,
      mediaType: null,
      mediaTempPath: null,
      mediaTitle: null,
    });
    await deps.dmMessages.create(message);

    const file = await request(app, "GET", `/api/dm-messages/${message.id}/file`);
    expect(file.status).toBe(404);
    expect(errorOf(await readJson(file)).code).toBe("DM_MESSAGE_NOT_FOUND");
  });

  test("token-gated: 401 without a session token", async () => {
    const { app } = await makeApp();
    const scan = await request(app, "POST", "/api/dm-reading/inbox-scan", {
      token: "no",
      json: { accountId: "x" },
    });
    expect(scan.status).toBe(401);
    const list = await request(app, "GET", "/api/dm-messages?accountId=x", { token: "no" });
    expect(list.status).toBe(401);
    const del = await request(app, "DELETE", "/api/dm-messages?accountId=x", { token: "no" });
    expect(del.status).toBe(401);
    const file = await request(app, "GET", "/api/dm-messages/x/file", { token: "no" });
    expect(file.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// Remote access (spec `remote-access`; design D3/D4/D5)
// ---------------------------------------------------------------------------

describe("remote access pairing", () => {
  test("session → claim → list → revoke happy path", async () => {
    const { app } = await makeApp();

    // The host dashboard generates a one-time pairing session.
    const session = await request(app, "POST", "/api/pairing/session", {
      json: { label: "iPhone" },
    });
    expect(session.status).toBe(200);
    const sessionBody = await readJson(session);
    // The token is the short human-typeable code (design D5): Crockford
    // base32, no I/L/O/U.
    expect(sessionBody.token).toMatch(/^[0-9A-HJKMNPQRSTVWXYZ]{10}$/);
    expect(sessionBody.expiresAt).toBeTruthy();

    // The device exchanges the token for a durable credential.
    const claim = await request(app, "POST", "/api/pairing/claim", {
      json: { token: sessionBody.token },
    });
    expect(claim.status).toBe(200);
    const claimBody = await readJson(claim);
    expect(claimBody.device.label).toBe("iPhone");
    expect(claimBody.credential).toBeTruthy();
    expect(claimBody.device.revokedAt).toBeNull();

    // The device is listed; the credential never leaks through the list.
    const list = await request(app, "GET", "/api/paired-devices");
    expect(list.status).toBe(200);
    const listBody = await readJson(list);
    expect(listBody.devices).toHaveLength(1);
    expect(listBody.devices[0].label).toBe("iPhone");
    expect(listBody.devices[0]).not.toHaveProperty("credential");
    expect(listBody.devices[0]).not.toHaveProperty("credentialHash");

    // Revoke the device's credential.
    const revoke = await request(app, "DELETE", `/api/paired-devices/${claimBody.device.id}`);
    expect(revoke.status).toBe(200);
    expect((await readJson(revoke)).revoked).toBe(true);

    // A second revoke is a no-op (idempotent).
    const revokeAgain = await request(app, "DELETE", `/api/paired-devices/${claimBody.device.id}`);
    expect(revokeAgain.status).toBe(200);
    expect((await readJson(revokeAgain)).revoked).toBe(false);

    // The revoked device is still listed, with revokedAt set.
    const listAfter = await request(app, "GET", "/api/paired-devices");
    const after = await readJson(listAfter);
    expect(after.devices[0].revokedAt).toBeTruthy();
  });

  test("claim rejects an unknown token (400)", async () => {
    const { app } = await makeApp();
    const response = await request(app, "POST", "/api/pairing/claim", {
      json: { token: "NOPE000000" },
    });
    expect(response.status).toBe(400);
    expect(errorOf(await readJson(response)).code).toBe("PAIRING_TOKEN_INVALID");
  });

  test("a token is single-use: a second claim is rejected (400)", async () => {
    const { app } = await makeApp();
    const session = await request(app, "POST", "/api/pairing/session", {
      json: { label: "iPhone" },
    });
    const { token } = await readJson(session);

    const first = await request(app, "POST", "/api/pairing/claim", { json: { token } });
    expect(first.status).toBe(200);

    const second = await request(app, "POST", "/api/pairing/claim", { json: { token } });
    expect(second.status).toBe(400);
    expect(errorOf(await readJson(second)).code).toBe("PAIRING_TOKEN_INVALID");

    // Only ONE device was minted from the one token.
    const list = await request(app, "GET", "/api/paired-devices");
    expect((await readJson(list)).devices).toHaveLength(1);
  });

  test("claim rejects an expired token (410)", async () => {
    // A fake clock past the TTL; the claim fails before the repo is touched,
    // so a throwaway in-memory repo is enough. The app's pairing dep is
    // overridden so the session lives in the same use case the route uses.
    const repo = createDatabaseContext(":memory:").pairedDevices;
    let now = 1_000_000;
    const pairing = new PairingUseCase(repo, { ttlMs: 1000, now: () => now });
    const session = pairing.createSession("iPhone");
    now += 2000; // advance past the TTL
    const { app } = await makeApp({ pairing });

    const response = await request(app, "POST", "/api/pairing/claim", {
      json: { token: session.token },
    });
    expect(response.status).toBe(410);
    expect(errorOf(await readJson(response)).code).toBe("PAIRING_TOKEN_EXPIRED");
  });

  test("claim is rate-limited per client (429 after the budget)", async () => {
    const { app } = await makeApp();
    // 10 attempts fit the window; even invalid tokens consume the budget.
    for (let i = 0; i < 10; i++) {
      const response = await request(app, "POST", "/api/pairing/claim", {
        json: { token: "NOPE000000" },
      });
      expect(response.status).toBe(400);
    }
    const limited = await request(app, "POST", "/api/pairing/claim", {
      json: { token: "NOPE000000" },
    });
    expect(limited.status).toBe(429);
    expect(errorOf(await readJson(limited)).code).toBe("RATE_LIMITED");
  });

  test("session requires a non-empty label (422)", async () => {
    const { app } = await makeApp();
    const response = await request(app, "POST", "/api/pairing/session", { json: { label: "" } });
    expect(response.status).toBe(422);
    expect(errorOf(await readJson(response)).code).toBe("VALIDATION_ERROR");
  });

  test("claim requires a token (422)", async () => {
    const { app } = await makeApp();
    const response = await request(app, "POST", "/api/pairing/claim", { json: {} });
    expect(response.status).toBe(422);
    expect(errorOf(await readJson(response)).code).toBe("VALIDATION_ERROR");
  });

  test("token-gated: 401 without a session token (claim is exempt)", async () => {
    const { app } = await makeApp();
    const session = await request(app, "POST", "/api/pairing/session", {
      token: "no",
      json: { label: "iPhone" },
    });
    expect(session.status).toBe(401);
    // The claim route is exempt from the token gate (design D4): it reaches
    // the route and rejects the invalid token with 400, not 401.
    const claim = await request(app, "POST", "/api/pairing/claim", {
      token: "no",
      json: { token: "NOPE000000" },
    });
    expect(claim.status).toBe(400);
    expect(errorOf(await readJson(claim)).code).toBe("PAIRING_TOKEN_INVALID");
    const list = await request(app, "GET", "/api/paired-devices", { token: "no" });
    expect(list.status).toBe(401);
    const revoke = await request(app, "DELETE", "/api/paired-devices/x", { token: "no" });
    expect(revoke.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// Web Push (spec `remote-access` — mobile-pwa delta; design D6). The VAPID
// public key is served to the PWA; subscriptions belong to paired devices (the
// route resolves the device from the x-igpm-device credential). The outbound
// sender is task 6.3 — these tests cover the subscription store + the key.
// ---------------------------------------------------------------------------

describe("web push subscriptions", () => {
  /** Enables remote access on the guard and wires the device verifier. */
  async function enableRemoteAccess(deps: AppDependencies) {
    deps.guard.setRemoteHostnames([TAILNET_HOST]);
    deps.guard.setDeviceVerifier((cred) => deps.pairing.verifyDevice(cred));
  }

  /** Pairs a device through the app and returns its credential. */
  async function pairDevice(app: App): Promise<{ deviceId: string; credential: string }> {
    const session = await request(app, "POST", "/api/pairing/session", {
      json: { label: "Phone" },
    });
    const { token } = await readJson(session);
    const claim = await request(app, "POST", "/api/pairing/claim", {
      token: "no",
      json: { token },
    });
    expect(claim.status).toBe(200);
    const { device, credential } = await readJson(claim);
    return { deviceId: device.id, credential };
  }

  const SUBSCRIPTION = {
    endpoint: "https://push.example.com/abc",
    keys: { p256dh: "p256dh-key", auth: "auth-key" },
  };

  test("GET /api/push/vapid-public-key serves the public key (token-gated)", async () => {
    const { app } = await makeApp();
    const response = await request(app, "GET", "/api/push/vapid-public-key");
    expect(response.status).toBe(200);
    // The fake key generator's public key (the private key never leaves).
    expect((await readJson(response)).publicKey).toBe("test-vapid-public-key");

    // Token-gated: no session token → 401.
    const noToken = await request(app, "GET", "/api/push/vapid-public-key", { token: "no" });
    expect(noToken.status).toBe(401);
  });

  test("a paired device subscribes (device credential, no session token)", async () => {
    const { app, deps } = await makeApp();
    await enableRemoteAccess(deps);
    const { credential } = await pairDevice(app);

    const response = await request(app, "POST", "/api/push/subscribe", {
      token: "no",
      headers: { [DEVICE_CREDENTIAL_HEADER]: credential },
      json: SUBSCRIPTION,
    });
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.id).toBeTruthy();
    // The encryption keys are never echoed back.
    expect(body).not.toHaveProperty("keys");

    // The subscription is stored for the device.
    const subs = await deps.push.listActiveSubscriptions();
    expect(subs).toHaveLength(1);
    expect(subs[0]!.endpoint).toBe(SUBSCRIPTION.endpoint);
    expect(subs[0]!.p256dh).toBe("p256dh-key");
  });

  test("subscribe without a device credential is refused (401)", async () => {
    const { app } = await makeApp();
    // A session-token-only request (the host dashboard) has no device to
    // associate — the route refuses (the host is not a paired device).
    const response = await request(app, "POST", "/api/push/subscribe", {
      json: SUBSCRIPTION,
    });
    expect(response.status).toBe(401);
    expect(errorOf(await readJson(response)).code).toBe("UNAUTHORIZED");
  });

  test("subscribe rejects a non-https endpoint (400)", async () => {
    const { app, deps } = await makeApp();
    await enableRemoteAccess(deps);
    const { credential } = await pairDevice(app);

    const response = await request(app, "POST", "/api/push/subscribe", {
      token: "no",
      headers: { [DEVICE_CREDENTIAL_HEADER]: credential },
      json: { ...SUBSCRIPTION, endpoint: "http://push.example.com/abc" },
    });
    expect(response.status).toBe(400);
    expect(errorOf(await readJson(response)).code).toBe("PUSH_SUBSCRIPTION_INVALID");
  });

  test("a paired device unsubscribes (device credential)", async () => {
    const { app, deps } = await makeApp();
    await enableRemoteAccess(deps);
    const { credential } = await pairDevice(app);

    await request(app, "POST", "/api/push/subscribe", {
      token: "no",
      headers: { [DEVICE_CREDENTIAL_HEADER]: credential },
      json: SUBSCRIPTION,
    });

    const response = await request(app, "DELETE", "/api/push/subscribe", {
      token: "no",
      headers: { [DEVICE_CREDENTIAL_HEADER]: credential },
      json: { endpoint: SUBSCRIPTION.endpoint },
    });
    expect(response.status).toBe(200);
    expect((await readJson(response)).removed).toBe(true);

    // The subscription is gone.
    const subs = await deps.push.listActiveSubscriptions();
    expect(subs).toHaveLength(0);
  });

  test("subscribe requires a body (422)", async () => {
    const { app } = await makeApp();
    const response = await request(app, "POST", "/api/push/subscribe", { json: {} });
    expect(response.status).toBe(422);
    expect(errorOf(await readJson(response)).code).toBe("VALIDATION_ERROR");
  });
});

// ---------------------------------------------------------------------------
// Remote access lifecycle (spec `remote-access`; design D1/D2/D7). The app's
// listener stays 127.0.0.1 — `tailscale serve` does the exposure. Enabling
// syncs the security guard (tailnet hostname + device verifier); disabling
// clears it. Off by default.
// ---------------------------------------------------------------------------

describe("remote access lifecycle", () => {
  test("status reports the default state: off, Tailscale not installed", async () => {
    const { app } = await makeApp();
    const response = await request(app, "GET", "/api/remote-access/status");
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.enabled).toBe(false);
    expect(body.serving).toBe(false);
    expect(body.tailscale.state).toBe("not_installed");
    expect(body.hostname).toBeNull();
  });

  test("enable refuses when Tailscale is not connected (409, no serve attempted)", async () => {
    const { app, tailscale } = await makeApp();
    tailscale.state = "not_running";
    const response = await request(app, "POST", "/api/remote-access/enable");
    expect(response.status).toBe(409);
    expect(errorOf(await readJson(response)).code).toBe("REMOTE_ACCESS_NOT_AVAILABLE");
    // No serve was attempted, and the state stays off.
    expect(tailscale.enabledPorts).toEqual([]);
    const status = await request(app, "GET", "/api/remote-access/status");
    expect((await readJson(status)).enabled).toBe(false);
  });

  test("enable serves the loopback port, verifies, and syncs the guard", async () => {
    const { app, tailscale } = await makeApp();
    tailscale.state = "connected";
    tailscale.hostname = TAILNET_HOST;

    const response = await request(app, "POST", "/api/remote-access/enable");
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.enabled).toBe(true);
    expect(body.serving).toBe(true);
    expect(body.hostname).toBe(TAILNET_HOST);
    // The serve target is the app's loopback port (design D1).
    expect(tailscale.enabledPorts).toEqual([4321]);

    // The guard is synced (design D7): the tailnet host + https origin are
    // now accepted (the app's listener is still 127.0.0.1).
    const remote = await request(app, "POST", "/api/accounts", {
      host: TAILNET_HOST,
      origin: `https://${TAILNET_HOST}`,
      json: { displayName: "Remote" },
    });
    expect(remote.status).toBe(201);
  });

  test("enable surfaces a serve failure honestly (502, no false success)", async () => {
    const { app, tailscale } = await makeApp();
    tailscale.state = "connected";
    tailscale.hostname = TAILNET_HOST;
    tailscale.serveOk = false;

    const response = await request(app, "POST", "/api/remote-access/enable");
    expect(response.status).toBe(502);
    expect(errorOf(await readJson(response)).code).toBe("REMOTE_ACCESS_SERVE_FAILED");
    // The state stays off (verify failed → no false success).
    const status = await request(app, "GET", "/api/remote-access/status");
    expect((await readJson(status)).enabled).toBe(false);
  });

  test("disable resets serve and clears the guard's remote branches", async () => {
    const { app, tailscale } = await makeApp();
    tailscale.state = "connected";
    tailscale.hostname = TAILNET_HOST;
    await request(app, "POST", "/api/remote-access/enable");

    const response = await request(app, "POST", "/api/remote-access/disable");
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.enabled).toBe(false);
    expect(body.serving).toBe(false);

    // The guard is cleared: the tailnet host is rejected again (loopback-only).
    const remote = await request(app, "POST", "/api/accounts", {
      host: TAILNET_HOST,
      origin: `https://${TAILNET_HOST}`,
      json: { displayName: "Remote" },
    });
    expect(remote.status).toBe(403);
  });

  test("status detects serve drift (a manual reset shows as not serving)", async () => {
    const { app, tailscale } = await makeApp();
    tailscale.state = "connected";
    tailscale.hostname = TAILNET_HOST;
    await request(app, "POST", "/api/remote-access/enable");

    // The user manually resets serve outside the app: verifyServe now fails,
    // so the status is honest (enabled but not serving).
    tailscale.serveOk = false;
    const status = await request(app, "GET", "/api/remote-access/status");
    const body = await readJson(status);
    expect(body.enabled).toBe(true);
    expect(body.serving).toBe(false);
  });

  test("lifecycle routes are token-gated", async () => {
    const { app } = await makeApp();
    const status = await request(app, "GET", "/api/remote-access/status", { token: "no" });
    expect(status.status).toBe(401);
    const enable = await request(app, "POST", "/api/remote-access/enable", { token: "no" });
    expect(enable.status).toBe(401);
    const disable = await request(app, "POST", "/api/remote-access/disable", { token: "no" });
    expect(disable.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// AI assistant API (ADR 0029; specs `ai-providers` / `ai-permissions` /
// `ai-tools` / `ai-chat`) — provider CRUD (keys never echoed), permissions,
// the SSE chat stream, denied-tool refusal, and the disable flag.
// ---------------------------------------------------------------------------

describe("AI assistant API — providers", () => {
  test("creates a provider and never echoes the key", async () => {
    const { app } = await makeApp();
    const response = await request(app, "POST", "/api/llm/providers", {
      json: {
        name: "Local Ollama",
        baseUrl: "http://localhost:11434",
        protocol: "openai-compatible",
        model: "llama3",
        apiKey: "test-key",
      },
    });
    expect(response.status).toBe(200);
    const provider = await readJson(response);
    expect(provider.name).toBe("Local Ollama");
    expect(provider.protocol).toBe("openai-compatible");
    expect(provider.keyConfigured).toBe(true);
    // The key is NEVER in the response (spec `ai-providers`: key never echoed).
    expect(provider.apiKey).toBeUndefined();
    expect(JSON.stringify(provider)).not.toContain("test-key");
  });

  test("rejects a provider with a malformed base URL", async () => {
    const { app } = await makeApp();
    const response = await request(app, "POST", "/api/llm/providers", {
      json: { name: "Bad", baseUrl: "not-a-url", protocol: "openai-compatible", model: "llama3" },
    });
    expect(response.status).toBe(400);
    const body = await readJson(response);
    expect(body.error.code).toBe("LLM_PROVIDER_INVALID");
  });

  test("lists, updates, and deletes providers", async () => {
    const { app } = await makeApp();
    const created = await readJson(
      await request(app, "POST", "/api/llm/providers", {
        json: {
          name: "P",
          baseUrl: "http://localhost:11434",
          protocol: "gemini",
          model: "gemini-pro",
        },
      }),
    );
    const list = await readJson(await request(app, "GET", "/api/llm/providers"));
    expect(list.items).toHaveLength(1);
    expect(list.items[0].id).toBe(created.id);

    const updated = await readJson(
      await request(app, "PUT", `/api/llm/providers/${created.id}`, {
        json: {
          name: "P2",
          baseUrl: "http://localhost:11434",
          protocol: "gemini",
          model: "gemini-flash",
        },
      }),
    );
    expect(updated.name).toBe("P2");
    expect(updated.model).toBe("gemini-flash");

    const deleted = await readJson(
      await request(app, "DELETE", `/api/llm/providers/${created.id}`),
    );
    expect(deleted.deleted).toBe(true);
    const listAfter = await readJson(await request(app, "GET", "/api/llm/providers"));
    expect(listAfter.items).toHaveLength(0);
  });

  test("a keyless provider reports keyConfigured false", async () => {
    const { app } = await makeApp();
    const provider = await readJson(
      await request(app, "POST", "/api/llm/providers", {
        json: {
          name: "Keyless",
          baseUrl: "http://localhost:11434",
          protocol: "openai-compatible",
          model: "llama3",
        },
      }),
    );
    expect(provider.keyConfigured).toBe(false);
  });

  test("connection check reports success and a specific failure", async () => {
    const { app, llmPort } = await makeApp();
    const created = await readJson(
      await request(app, "POST", "/api/llm/providers", {
        json: {
          name: "P",
          baseUrl: "http://localhost:11434",
          protocol: "openai-compatible",
          model: "llama3",
        },
      }),
    );
    // Two checks: the first completion succeeds, the second fails. The scripted
    // port serves one completion per stream() call, in order.
    llmPort.completions = [
      [{ type: "done", usage: null, error: null }],
      [{ type: "done", usage: null, error: "connection refused" }],
    ];
    const ok = await readJson(
      await request(app, "POST", `/api/llm/providers/${created.id}/check`),
    );
    expect(ok.ok).toBe(true);
    expect(ok.reason).toBeNull();
    const fail = await readJson(
      await request(app, "POST", `/api/llm/providers/${created.id}/check`),
    );
    expect(fail.ok).toBe(false);
    expect(fail.reason).toContain("connection refused");
  });

  test("provider routes are token-gated", async () => {
    const { app } = await makeApp();
    const response = await request(app, "GET", "/api/llm/providers", { token: "no" });
    expect(response.status).toBe(401);
  });
});

describe("AI assistant API — permissions", () => {
  test("reads the effective permissions (conservative fresh-install defaults)", async () => {
    const { app } = await makeApp();
    const view = await readJson(await request(app, "GET", "/api/llm/permissions"));
    // Read data + scans granted; sensitive reads, local deletes, and
    // Instagram-change proposals denied (spec `ai-permissions`).
    expect(view.effective["read.analytics"]).toBe(true);
    expect(view.effective["read.relationships"]).toBe(true);
    expect(view.effective["action.scans"]).toBe(true);
    expect(view.effective["read.dms"]).toBe(false);
    expect(view.effective["read.story_media"]).toBe(false);
    expect(view.effective["action.local_deletes"]).toBe(false);
    expect(view.effective["action.instagram_changes"]).toBe(false);
    expect(view.rows).toEqual([]);
  });

  test("sets a granular override that changes the effective grant", async () => {
    const { app } = await makeApp();
    const row = await readJson(
      await request(app, "POST", "/api/llm/permissions", {
        json: { scope: "read.dms", granted: true },
      }),
    );
    expect(row.scope).toBe("read.dms");
    expect(row.granted).toBe(true);
    expect(row.surface).toBeNull();
    expect(row.providerId).toBeNull();
    const view = await readJson(await request(app, "GET", "/api/llm/permissions"));
    expect(view.effective["read.dms"]).toBe(true);
  });

  test("applies a preset that populates every scope at the layer", async () => {
    const { app } = await makeApp();
    const applied = await readJson(
      await request(app, "POST", "/api/llm/permissions/preset", {
        json: { preset: "read_only" },
      }),
    );
    expect(applied.applied).toBe(true);
    const view = await readJson(await request(app, "GET", "/api/llm/permissions"));
    // read_only grants the read scopes, denies sensitive reads + actions.
    expect(view.effective["read.analytics"]).toBe(true);
    expect(view.effective["read.dms"]).toBe(false);
    expect(view.effective["action.scans"]).toBe(false);
    // Every scope in the catalog got a row at the global layer.
    expect(view.rows.length).toBeGreaterThan(0);
  });

  test("refuses a permission row that sets both surface and providerId", async () => {
    const { app } = await makeApp();
    const response = await request(app, "POST", "/api/llm/permissions", {
      json: { surface: "assistant", providerId: "some-provider", scope: "read.dms", granted: true },
    });
    expect(response.status).toBe(400);
    const body = await readJson(response);
    expect(body.error.code).toBe("LLM_PERMISSION_INVALID");
  });
});

describe("AI assistant API — settings (disable flag)", () => {
  test("reads the opt-out default (enabled) and writes the flag", async () => {
    const { app } = await makeApp();
    const initial = await readJson(await request(app, "GET", "/api/llm/settings"));
    expect(initial.enabled).toBe(true);
    const off = await readJson(
      await request(app, "PUT", "/api/llm/settings", { json: { enabled: false } }),
    );
    expect(off.enabled).toBe(false);
    const after = await readJson(await request(app, "GET", "/api/llm/settings"));
    expect(after.enabled).toBe(false);
  });
});

/** Parses an SSE body into its event objects. */
function parseSse(text: string): Array<Record<string, unknown>> {
  return text
    .split("\n\n")
    .filter((chunk) => chunk.startsWith("data: "))
    .map((chunk) => JSON.parse(chunk.slice("data: ".length)) as Record<string, unknown>);
}

describe("AI assistant API — chat", () => {
  /** Creates a provider + conversation and returns their ids. */
  async function makeConversation(app: App) {
    const provider = await readJson(
      await request(app, "POST", "/api/llm/providers", {
        json: {
          name: "P",
          baseUrl: "http://localhost:11434",
          protocol: "openai-compatible",
          model: "llama3",
        },
      }),
    );
    const conversation = await readJson(
      await request(app, "POST", "/api/llm/chat/conversations", {
        json: { providerId: provider.id },
      }),
    );
    return { providerId: provider.id as string, conversationId: conversation.id as string };
  }

  test("streams a chat response incrementally over SSE", async () => {
    const { app, llmPort } = await makeApp();
    const { conversationId } = await makeConversation(app);
    // Two text deltas, then done — the deltas must arrive as separate events.
    llmPort.completions = [
      [
        { type: "text-delta", text: "Hello" },
        { type: "text-delta", text: " there" },
        { type: "done", usage: null, error: null },
      ],
    ];
    const response = await request(
      app,
      "POST",
      `/api/llm/chat/conversations/${conversationId}/messages`,
      { json: { message: "Hi" } },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const events = parseSse(await response.text());
    expect(events).toEqual([
      { type: "text-delta", text: "Hello" },
      { type: "text-delta", text: " there" },
      { type: "done", usage: null, error: null },
    ]);
    // The turn is persisted: the user message + the assembled assistant text.
    const detail = await readJson(
      await request(app, "GET", `/api/llm/chat/conversations/${conversationId}`),
    );
    const roles = detail.messages.map((m: { role: string }) => m.role);
    expect(roles).toContain("user");
    const assistant = detail.messages.find(
      (m: { role: string }) => m.role === "assistant",
    );
    expect(assistant.content).toBe("Hello there");
  });

  test("refuses chat when the assistant is disabled (server-side flag)", async () => {
    const { app, llmPort } = await makeApp();
    const { conversationId } = await makeConversation(app);
    await request(app, "PUT", "/api/llm/settings", { json: { enabled: false } });
    llmPort.completions = [[{ type: "done", usage: null, error: null }]];
    const response = await request(
      app,
      "POST",
      `/api/llm/chat/conversations/${conversationId}/messages`,
      { json: { message: "Hi" } },
    );
    expect(response.status).toBe(409);
    const body = await readJson(response);
    expect(body.error.code).toBe("CHAT_DISABLED");
    // No completion was requested — the refusal happens before the LLM call.
    expect(llmPort.requests).toHaveLength(0);
  });

  test("refuses chat with no provider selected", async () => {
    const { app, db, llmPort } = await makeApp();
    // The API's create route requires a real provider, so build the
    // provider-less conversation directly through the repository (the chat use
    // case is the enforcement point: it refuses a null providerId).
    await db.chat.createConversation({
      id: "conv-noprovider",
      providerId: null,
      accountId: null,
      title: "No provider",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    llmPort.completions = [[{ type: "done", usage: null, error: null }]];
    const response = await request(
      app,
      "POST",
      "/api/llm/chat/conversations/conv-noprovider/messages",
      { json: { message: "Hi" } },
    );
    expect(response.status).toBe(409);
    const body = await readJson(response);
    expect(body.error.code).toBe("CHAT_PROVIDER_REQUIRED");
    expect(llmPort.requests).toHaveLength(0);
  });

  test("a denied tool call is refused at execution (server-side enforcement)", async () => {
    const { app, llmPort } = await makeApp();
    const { conversationId } = await makeConversation(app);
    // The model calls a DENIED tool (read_dms — read.dms is not granted by
    // default), then produces a final answer. The registry refuses the call at
    // the point of execution (the model's tool list is a hint, never the gate).
    llmPort.completions = [
      [
        { type: "tool-call", call: { id: "call-1", name: "read_dms", args: {} } },
        { type: "done", usage: null, error: null },
      ],
      [
        { type: "text-delta", text: "I can't read your DMs." },
        { type: "done", usage: null, error: null },
      ],
    ];
    const response = await request(
      app,
      "POST",
      `/api/llm/chat/conversations/${conversationId}/messages`,
      { json: { message: "Read my DMs" } },
    );
    expect(response.status).toBe(200);
    const events = parseSse(await response.text());
    // The tool-call event is forwarded, then the final text, then done.
    expect(events[0]).toEqual({ type: "tool-call", name: "read_dms" });
    // The persisted tool message carries the explicit refusal.
    const detail = await readJson(
      await request(app, "GET", `/api/llm/chat/conversations/${conversationId}`),
    );
    const toolMessage = detail.messages.find((m: { role: string }) => m.role === "tool");
    expect(toolMessage).toBeDefined();
    expect(toolMessage.content).toContain("Permission denied");
    expect(toolMessage.content).toContain("read.dms");
  });

  test("reports a clear error when the endpoint is unreachable", async () => {
    const { app, llmPort } = await makeApp();
    const { conversationId } = await makeConversation(app);
    // The adapter yields a done event with an error (unreachable endpoint).
    llmPort.completions = [
      [{ type: "done", usage: null, error: "fetch failed: endpoint unreachable" }],
    ];
    const response = await request(
      app,
      "POST",
      `/api/llm/chat/conversations/${conversationId}/messages`,
      { json: { message: "Hi" } },
    );
    expect(response.status).toBe(200);
    const events = parseSse(await response.text());
    const done = events.find((e) => e.type === "done");
    expect(done).toBeDefined();
    expect(done!.error).toContain("endpoint unreachable");
  });

  test("refuses a conversation with an unknown provider", async () => {
    const { app } = await makeApp();
    const response = await request(app, "POST", "/api/llm/chat/conversations", {
      json: { providerId: "no-such-provider" },
    });
    expect(response.status).toBe(404);
    const body = await readJson(response);
    expect(body.error.code).toBe("LLM_PROVIDER_NOT_FOUND");
  });

  test("clears the conversation history", async () => {
    const { app } = await makeApp();
    await makeConversation(app);
    await makeConversation(app); // a second conversation
    const result = await readJson(await request(app, "DELETE", "/api/llm/chat/history"));
    expect(result.deleted).toBe(2);
    const list = await readJson(await request(app, "GET", "/api/llm/chat/conversations"));
    expect(list.items).toHaveLength(0);
  });

  test("deletes a single conversation", async () => {
    const { app } = await makeApp();
    const { conversationId } = await makeConversation(app);
    const deleted = await readJson(
      await request(app, "DELETE", `/api/llm/chat/conversations/${conversationId}`),
    );
    expect(deleted.deleted).toBe(true);
    const missing = await request(app, "GET", `/api/llm/chat/conversations/${conversationId}`);
    expect(missing.status).toBe(404);
  });
});

describe("assistant SSE stream — keepalive", () => {
  test("emits a heartbeat comment while the generator is quiet", async () => {
    // A generator that yields one event, pauses longer than the heartbeat
    // interval, then finishes — the stream must emit a `: ping` comment while
    // it waits, so a quiet stream (the model thinking, a tool running) never
    // looks idle to the connection.
    async function* slowGenerator(): AsyncGenerator<ChatStreamEvent> {
      yield { type: "text-delta", text: "Hello" };
      await new Promise((resolve) => setTimeout(resolve, 120));
      yield { type: "done", usage: null, error: null };
    }
    const generator = slowGenerator();
    const first = await generator.next();
    const stream = createChatEventStream(first, generator, 20); // 20ms heartbeat
    const text = await new Response(stream).text();
    // The keepalive comment is present (the generator paused well over 20ms)…
    expect(text).toContain(": ping\n\n");
    // …and the events still parse cleanly (the comment is transparent).
    expect(parseSse(text)).toEqual([
      { type: "text-delta", text: "Hello" },
      { type: "done", usage: null, error: null },
    ]);
  });

  test("a fast stream carries no heartbeat and parses cleanly", async () => {
    // A generator that finishes before the heartbeat interval: no comment is
    // emitted, and the interval is cleared (no lingering timer).
    async function* fastGenerator(): AsyncGenerator<ChatStreamEvent> {
      yield { type: "text-delta", text: "Hi" };
      yield { type: "done", usage: null, error: null };
    }
    const generator = fastGenerator();
    const first = await generator.next();
    const stream = createChatEventStream(first, generator, 50);
    const text = await new Response(stream).text();
    expect(text).not.toContain(": ping");
    expect(parseSse(text)).toEqual([
      { type: "text-delta", text: "Hi" },
      { type: "done", usage: null, error: null },
    ]);
  });
});

describe("AI assistant — end-to-end integration", () => {
  test("a chat turn calls a read tool and a Tier C proposal lands in awaiting_confirmation", async () => {
    const { app, llmPort } = await makeApp();
    const { account } = await accountWithSnapshot(app);

    // Configure a fake provider and grant the Instagram-change scope (the
    // proposal tool is denied by default — the grant is the only gate).
    const provider = await readJson(
      await request(app, "POST", "/api/llm/providers", {
        json: {
          name: "Integration",
          baseUrl: "http://localhost:11434",
          protocol: "openai-compatible",
          model: "llama3",
        },
      }),
    );
    await request(app, "POST", "/api/llm/permissions", {
      json: { scope: "action.instagram_changes", granted: true },
    });
    const conversation = await readJson(
      await request(app, "POST", "/api/llm/chat/conversations", {
        json: { providerId: provider.id, accountId: account.id },
      }),
    );

    // Three completions: (1) the read tool, (2) the Tier C proposal, (3) the
    // final answer. The tool loop drives one completion per iteration.
    llmPort.completions = [
      [
        { type: "tool-call", call: { id: "call-1", name: "get_analytics", args: {} } },
        { type: "done", usage: null, error: null },
      ],
      [
        {
          type: "tool-call",
          call: {
            id: "call-2",
            name: "propose_instagram_change",
            args: { type: "UNFOLLOW_ACCOUNT", profileIds: ["ig:5"] },
          },
        },
        { type: "done", usage: null, error: null },
      ],
      [
        { type: "text-delta", text: "Done — the unfollow draft awaits your confirmation." },
        { type: "done", usage: null, error: null },
      ],
    ];

    const response = await request(
      app,
      "POST",
      `/api/llm/chat/conversations/${conversation.id}/messages`,
      { json: { message: "Summarize my account and propose unfollowing dave" } },
    );
    expect(response.status).toBe(200);
    const events = parseSse(await response.text());
    // Both tool calls are forwarded, then the final text, then done.
    expect(events[0]).toEqual({ type: "tool-call", name: "get_analytics" });
    expect(events[1]).toEqual({ type: "tool-call", name: "propose_instagram_change" });
    expect(events[2]).toEqual({
      type: "text-delta",
      text: "Done — the unfollow draft awaits your confirmation.",
    });
    expect(events[3]).toEqual({ type: "done", usage: null, error: null });

    // The persisted messages: user, assistant (tool call), tool (analytics),
    // assistant (tool call), tool (proposal), assistant (final text).
    const detail = await readJson(
      await request(app, "GET", `/api/llm/chat/conversations/${conversation.id}`),
    );
    const toolMessages = detail.messages.filter(
      (m: { role: string }) => m.role === "tool",
    );
    expect(toolMessages).toHaveLength(2);
    // The read tool result carries the snapshot counts.
    const analytics = JSON.parse(toolMessages[0].content) as {
      ok: boolean;
      data?: { followerCount?: number; followingCount?: number };
    };
    expect(analytics.ok).toBe(true);
    expect(analytics.data?.followerCount).toBe(3);
    expect(analytics.data?.followingCount).toBe(2);
    // The proposal tool result carries the operation id + awaiting status.
    const proposal = JSON.parse(toolMessages[1].content) as {
      ok: boolean;
      data?: { operationId?: string; status?: string };
    };
    expect(proposal.ok).toBe(true);
    expect(proposal.data?.status).toBe("awaiting_confirmation");
    expect(proposal.data?.operationId).toBeTruthy();

    // The Tier C proposal landed in awaiting_confirmation — the assistant has
    // NO execution path of its own (design D5): the user confirms the draft in
    // the dashboard and the existing supervised run performs it.
    const operation = await readJson(
      await request(app, "GET", `/api/operations/${proposal.data!.operationId}`),
    );
    expect(operation.operation.status).toBe("awaiting_confirmation");
    expect(operation.operation.type).toBe("UNFOLLOW_ACCOUNT");
    expect(operation.total).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Watchtower (spec `watchtower`; ADR 0030) — the scheduled surfacing wiring
// ---------------------------------------------------------------------------

/**
 * A browser adapter that records every method call. The watchtower cron
 * handler must NEVER touch it (design D5: the scheduled handler is strictly
 * read-only). A Proxy over the unavailable stub keeps the full port contract
 * (and `instanceof UnavailableBrowserSession`, so `makeApp` leaves `management`
 * null) while recording any call the handler makes.
 */
function makeRecordingBrowser(): { browser: UnavailableBrowserSession; calls: string[] } {
  const calls: string[] = [];
  const base = new UnavailableBrowserSession();
  const handler: ProxyHandler<UnavailableBrowserSession> = {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value === "function") {
        const fn = value as (...args: unknown[]) => unknown;
        return (...args: unknown[]) => {
          calls.push(String(prop));
          return fn.apply(target, args);
        };
      }
      return value;
    },
  };
  return { browser: new Proxy(base, handler), calls };
}

/** Seeds an account with a snapshot pair (a "missed window" of new data). */
async function seedWatchtowerPair(deps: AppDependencies) {
  const account = await deps.createAccount.execute({ displayName: "Watchtower" });
  await deps.importExport.execute({
    accountId: account.id,
    sourceFileName: "first.zip",
    export: FIRST_EXPORT,
  });
  await deps.importExport.execute({
    accountId: account.id,
    sourceFileName: "second.zip",
    export: SECOND_EXPORT,
  });
  return account;
}

describe("watchtower cron (spec `watchtower`)", () => {
  test("the scheduled handler is read-only — it never touches the browser", async () => {
    // Design D5 / task 2.1: the cron handler computes/surfaces the digest from
    // local data only. Even with a recording browser in the dependency graph,
    // the handler must make zero Instagram-changing calls.
    const { browser, calls } = makeRecordingBrowser();
    const { deps, db } = await makeApp({ browser });
    const account = await seedWatchtowerPair(deps);

    const handler = createWatchtowerCronHandler(deps);
    await handler();

    // The handler did its read-only job: the digest was surfaced (the marker
    // advanced to the latest snapshot)…
    expect(await db.settings.get(watchtowerSurfacedKey(account.id))).toBeTruthy();
    // …and the browser was never touched (no Instagram change).
    expect(calls).toHaveLength(0);
  });

  test("the startup catch-up surfaces a digest for a missed window", async () => {
    // Design D3 / task 2.2: a schedule window missed while the app was closed
    // is covered on startup — the sweep surfaces the new digest.
    const { deps, db } = await makeApp();
    const account = await seedWatchtowerPair(deps);
    // No marker yet: the app was not running when the window was missed.
    expect(await db.settings.get(watchtowerSurfacedKey(account.id))).toBeNull();

    const result = await runWatchtowerSweep(deps.watchtower);

    expect(result.surfaced).toBe(1);
    expect(result.failures).toHaveLength(0);
    expect(await db.settings.get(watchtowerSurfacedKey(account.id))).toBeTruthy();
  });

  test("the surfacing marker suppresses a duplicate surfacing", async () => {
    // Design D2 / task 2.3: the same digest is not re-surfaced on every tick.
    const { deps } = await makeApp();
    await seedWatchtowerPair(deps);

    const first = await runWatchtowerSweep(deps.watchtower);
    expect(first.surfaced).toBe(1);

    // Same latest snapshot → already surfaced → the second sweep is a no-op.
    const second = await runWatchtowerSweep(deps.watchtower);
    expect(second.surfaced).toBe(0);
  });
});

describe("watchtower digest endpoint (spec `watchtower`)", () => {
  test("GET /api/watchtower/digest returns the digest derived from the two most recent snapshots", async () => {
    const { app, deps } = await makeApp();
    const account = await seedWatchtowerPair(deps);

    const response = await request(app, "GET", `/api/watchtower/digest?accountId=${account.id}`);
    expect(response.status).toBe(200);
    const digest = await readJson(response);

    // A pair exists (FIRST → SECOND) and the digest diffs them.
    expect(digest.hasPair).toBe(true);
    expect(digest.newer.id).toBeTruthy();
    expect(digest.older.id).toBeTruthy();
    expect(digest.newer.id).not.toBe(digest.older.id);
    // erin (ig:6) joined the followers in SECOND_EXPORT and is not followed
    // back → the digest suggests a REMOVE_FOLLOWER action for her (propose-only).
    expect(digest.followers.gained.map((g: LooseJson) => g.profileId)).toEqual(["ig:6"]);
    const remove = digest.actions.find((a: LooseJson) => a.type === "REMOVE_FOLLOWER");
    expect(remove).toBeTruthy();
    expect(remove.profileIds).toEqual(["ig:6"]);
  });

  test("GET /api/watchtower/digest with a single snapshot returns an empty digest (hasPair false)", async () => {
    const { app, deps } = await makeApp();
    const account = await deps.createAccount.execute({ displayName: "Single" });
    await deps.importExport.execute({
      accountId: account.id,
      sourceFileName: "first.zip",
      export: FIRST_EXPORT,
    });

    const response = await request(app, "GET", `/api/watchtower/digest?accountId=${account.id}`);
    expect(response.status).toBe(200);
    const digest = await readJson(response);
    // The honest signal: no pair to diff — never presented as "no changes".
    expect(digest.hasPair).toBe(false);
    expect(digest.older).toBeNull();
    expect(digest.actions).toHaveLength(0);
  });

  test("GET /api/watchtower/digest for an unknown account is a 404", async () => {
    const { app } = await makeApp();
    const response = await request(app, "GET", "/api/watchtower/digest?accountId=does-not-exist");
    expect(response.status).toBe(404);
  });
});
