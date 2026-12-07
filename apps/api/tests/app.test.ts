import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "bun:test";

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
  UpdateAccountUseCase,
} from "@instaanalyzer/application";

import { createApp, type App, type AppDependencies } from "@instaanalyzer/api";
import {
  createDatabaseContext,
  LocalSessionGuard,
  SupervisedBrowserManagement,
  UnavailableBrowserSession,
} from "@instaanalyzer/infrastructure";

// ---------------------------------------------------------------------------
// Fixtures and helpers
// ---------------------------------------------------------------------------

const TOKEN = "test-token-123";
const BASE = "http://127.0.0.1:4321";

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
 * The deps behind each created app, so tests can drive a use case directly
 * (the ingest path) instead of an HTTP round trip.
 */
const testDeps = new WeakMap<App, AppDependencies>();

async function makeApp(overrides: Partial<AppDependencies> = {}) {
  const db = createDatabaseContext(":memory:");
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
    ...overrides,
  };
  const app = createApp(deps);
  testDeps.set(app, deps);
  return { app, deps };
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
    // 5 migrations: base schema, story operation types, close friends (ADR 0015),
    // post-audience removal (ADR 0022), block/unblock (ADR 0023).
    expect(body.schemaVersion).toBe(5);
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
        people: [{ username: "alice", displayName: null, following: true }],
      },
      following: {
        count: 1,
        people: [{ username: "bob", displayName: null, following: false }],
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
