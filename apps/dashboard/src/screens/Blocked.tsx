import { useCallback, useEffect, useMemo, useState } from "react";

import { ApiError, withSessionToken } from "../lib/api";
import {
  useBlockedList,
  useCapabilities,
  useCollectFromBrowser,
  useCollectStatus,
  useSnapshots,
} from "../lib/queries";
import { useOperationFlow } from "../lib/use-operation-flow";
import { useT } from "../lib/use-t";
import { useRequireBrowser } from "../lib/use-require-browser";
import { formatDateTime, instagramProfileUrl, usernameInitials } from "../lib/format";
import { useUiStore } from "../state/ui-store";
import { ProfilePicker } from "../components/profile-picker";
import {
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Input,
  Pagination,
  Spinner,
  toast,
} from "../components/ui";

/** Row page size for the stored blocked-list picker. */
const BLOCKED_PAGE_SIZE = 25;

/** Username chip normalization: trim, drop a leading "@", collapse repeats. */
function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@+/, "");
}

/**
 * Block / Unblock screen (spec §12.6/§12.7, ADR 0023).
 *
 * Block picks people from the collected relationship lists **or** accepts
 * free-text usernames (the profile ⋯ menu works on any account, collected or
 * not). Unblock works against the **live** blocked-accounts page; the stored
 * list (the third channel of the full collect) is only this picker's cache.
 * Both are supervised, visible, paced runs on the ADR 0013 pattern — the
 * buttons here are the explicit per-run consent, and the consent wording is
 * the server's capability description (single source of truth).
 */
export function Blocked() {
  const t = useT();
  const { activeAccountId, language } = useUiStore();

  const snapshots = useSnapshots(activeAccountId);
  const latestSnapshot = snapshots.data?.[0] ?? null;

  const collect = useCollectFromBrowser();
  const collectStatus = useCollectStatus(activeAccountId, collect.isPending).data ?? null;
  const capabilities = useCapabilities();
  const flow = useOperationFlow();
  const { requireBrowser } = useRequireBrowser();

  // Block selection: picked profile ids + free-text username chips.
  const [pickedIds, setPickedIds] = useState<string[]>([]);
  const [usernames, setUsernames] = useState<string[]>([]);
  const [draft, setDraft] = useState("");

  // Unblock selection: profile ids from the stored blocked list.
  const [unblockIds, setUnblockIds] = useState<string[]>([]);

  const addUsername = useCallback(() => {
    const name = normalizeUsername(draft);
    setDraft("");
    if (name.length === 0) return;
    setUsernames((prev) => (prev.some((u) => u.toLowerCase() === name.toLowerCase()) ? prev : [...prev, name]));
  }, [draft]);

  const blockTargets = pickedIds.length + usernames.length;

  const runBlock = async () => {
    if (activeAccountId === null || blockTargets === 0) return;
    try {
      await flow.run({
        accountId: activeAccountId,
        type: "BLOCK_ACCOUNT",
        profileIds: pickedIds,
        usernames,
        title: t("blocked.blockTitle"),
      });
      setPickedIds([]);
      setUsernames([]);
    } catch (error) {
      toast("danger", error instanceof ApiError ? error.message : t("common.error"));
    }
  };

  const runUnblock = async () => {
    if (activeAccountId === null || unblockIds.length === 0) return;
    try {
      await flow.run({
        accountId: activeAccountId,
        type: "UNBLOCK_ACCOUNT",
        profileIds: unblockIds,
        title: t("blocked.unblockTitle"),
      });
      setUnblockIds([]);
    } catch (error) {
      toast("danger", error instanceof ApiError ? error.message : t("common.error"));
    }
  };

  if (activeAccountId === null) {
    return (
      <div className="stack">
        <h1>{t("blocked.title")}</h1>
        <Card>
          <EmptyState glyph="◉" title={t("acc.empty")} body={t("acc.emptyBody")} />
        </Card>
      </div>
    );
  }

  const blockConsent = capabilities.data?.blockAccount.description ?? null;
  const unblockConsent = capabilities.data?.unblockAccount.description ?? null;

  return (
    <div className="stack">
      <div className="row spread wrap">
        <h1>{t("blocked.title")}</h1>
        <div className="row">
          {latestSnapshot ? (
            <span className="faint small">
              {t("blocked.lastCollected", {
                date: formatDateTime(latestSnapshot.capturedAt, language),
              })}
            </span>
          ) : null}
          <Button
            variant="primary"
            disabled={collect.isPending}
            onClick={async () => {
              // The browser gate (same hook + reason as the Browser screen):
              // a not-ready session shows the gate prompt instead of a raw error.
              const ok = await requireBrowser("collect");
              if (!ok) return;
              collect.mutate({ accountId: activeAccountId, force: true });
            }}
          >
            {collect.isPending
              ? t("blocked.syncing")
              : snapshots.isLoading
                ? t("common.loading")
                : t("blocked.sync")}
          </Button>
        </div>
      </div>
      <p className="muted small">{t("blocked.intro")}</p>

      {collect.isPending ? (
        <Card>
          <Spinner label={t("blocked.syncing")} />
          {collectStatus ? (
            <p className="muted small">
              {t("blocked.syncProgress", {
                followers: collectStatus.followers ?? 0,
                following: collectStatus.following ?? 0,
                blocked: collectStatus.blocked ?? 0,
              })}
            </p>
          ) : null}
        </Card>
      ) : null}
      {collect.error ? (
        <ErrorNote
          message={collect.error instanceof ApiError ? collect.error.message : t("common.error")}
        />
      ) : null}

      {/* ------------------------------------------------------------- block */}
      <Card title={t("blocked.blockTitle")}>
        <p className="muted small">{t("blocked.blockBody")}</p>
        {blockConsent ? (
          <p className="small consent-danger">{blockConsent}</p>
        ) : null}

        <ProfilePicker
          accountId={activeAccountId}
          defaultView="followers"
          selectedIds={pickedIds}
          onToggle={(id, checked) =>
            setPickedIds((prev) => (checked ? [...prev, id] : prev.filter((x) => x !== id)))
          }
          onClear={() => setPickedIds([])}
        />

        <div className="stack" style={{ marginTop: 12 }}>
          <label className="small muted" htmlFor="blocked-username-draft">
            {t("blocked.usernamesLabel")}
          </label>
          <div className="row">
            <Input
              id="blocked-username-draft"
              placeholder={t("blocked.usernamesPlaceholder")}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addUsername();
                }
              }}
              style={{ flex: 1 }}
            />
            <Button variant="ghost" disabled={normalizeUsername(draft).length === 0} onClick={addUsername}>
              {t("blocked.usernamesAdd")}
            </Button>
          </div>
          {usernames.length > 0 ? (
            <div className="row wrap">
              {usernames.map((name) => (
                <span key={name.toLowerCase()} className="chip">
                  @{name}
                  <button
                    type="button"
                    className="chip-remove"
                    aria-label={t("blocked.usernamesRemove", { name })}
                    onClick={() => setUsernames((prev) => prev.filter((u) => u !== name))}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          ) : null}
        </div>

        <div className="row" style={{ marginTop: 12 }}>
          <Button
            variant="danger"
            disabled={blockTargets === 0 || flow.isPending}
            onClick={runBlock}
          >
            {flow.isPending ? t("common.loading") : t("blocked.blockSelected", { count: blockTargets })}
          </Button>
          <span className="faint small">{t("blocked.blockHint")}</span>
        </div>
      </Card>

      {/* ----------------------------------------------------------- unblock */}
      <Card title={t("blocked.unblockTitle")}>
        <p className="muted small">{t("blocked.unblockBody")}</p>
        {unblockConsent ? (
          <p className="small muted">{unblockConsent}</p>
        ) : null}
        <BlockedPicker
          accountId={activeAccountId}
          selectedIds={unblockIds}
          onToggle={(id, checked) =>
            setUnblockIds((prev) => (checked ? [...prev, id] : prev.filter((x) => x !== id)))
          }
          onClear={() => setUnblockIds([])}
        />
        <div className="row" style={{ marginTop: 12 }}>
          <Button
            variant="primary"
            disabled={unblockIds.length === 0 || flow.isPending}
            onClick={runUnblock}
          >
            {flow.isPending
              ? t("common.loading")
              : t("blocked.unblockSelected", { count: unblockIds.length })}
          </Button>
        </div>
      </Card>
    </div>
  );
}

/**
 * Checkbox picker over the **stored** blocked list (the picker's cache —
 * execution is against the live page). Same interaction shape as
 * ProfilePicker: debounced search, paged rows, parent-owned selection.
 */
function BlockedPicker({
  accountId,
  selectedIds,
  onToggle,
  onClear,
}: {
  accountId: string;
  selectedIds: string[];
  onToggle: (profileId: string, checked: boolean) => void;
  onClear: () => void;
}) {
  const t = useT();
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedTerm, setDebouncedTerm] = useState("");
  const [page, setPage] = useState(1);

  useEffect(() => {
    const handle = setTimeout(() => setDebouncedTerm(searchTerm), 300);
    return () => clearTimeout(handle);
  }, [searchTerm]);

  const filterKey = debouncedTerm;
  const [prevFilterKey, setPrevFilterKey] = useState(filterKey);
  if (prevFilterKey !== filterKey) {
    setPrevFilterKey(filterKey);
    setPage(1);
  }

  const blocked = useBlockedList({
    accountId,
    searchTerm: debouncedTerm || undefined,
    page,
    pageSize: BLOCKED_PAGE_SIZE,
  });

  const rows = useMemo(() => blocked.data?.rows ?? [], [blocked.data]);
  const total = blocked.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / BLOCKED_PAGE_SIZE));

  if (blocked.isLoading) {
    return <Spinner label={t("common.loading")} />;
  }
  if (blocked.error) {
    return (
      <ErrorNote
        message={blocked.error instanceof ApiError ? blocked.error.message : t("common.error")}
        onRetry={() => blocked.refetch()}
      />
    );
  }
  if (total === 0) {
    return (
      <EmptyState
        glyph="◌"
        title={t("blocked.emptyStored")}
        body={t("blocked.emptyStoredBody")}
      />
    );
  }

  return (
    <div className="stack">
      <div className="row wrap">
        <Input
          placeholder={t("rel.searchPlaceholder")}
          aria-label={t("rel.searchPlaceholder")}
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          style={{ minWidth: 180, flex: 1 }}
        />
        <span className="faint small">{t("common.selected", { count: selectedIds.length })}</span>
        <Button small variant="ghost" disabled={selectedIds.length === 0} onClick={onClear}>
          {t("rel.deselectAll")}
        </Button>
      </div>

      <div className="picker-list">
        {rows.map((row) => {
          const checked = selectedIds.includes(row.profileId);
          return (
            <label key={row.profileId} className="picker-row">
              <input
                type="checkbox"
                className="checkbox"
                checked={checked}
                onChange={() => onToggle(row.profileId, !checked)}
                aria-label={row.username}
              />
              <Avatar
                src={withSessionToken(row.profilePicUrl)}
                fallback={usernameInitials(row.username)}
              />
              <a
                className="row-name small"
                href={instagramProfileUrl(row.username)}
                target="_blank"
                rel="noreferrer"
                title={t("rel.openOnInstagram")}
              >
                <strong>@{row.username}</strong>
                {row.displayName ? <span className="muted"> {row.displayName}</span> : null}
              </a>
              {row.isPrivate ? <Badge tone="violet">private</Badge> : null}
            </label>
          );
        })}
      </div>

      <Pagination page={page} pages={pages} onPage={setPage} />
    </div>
  );
}