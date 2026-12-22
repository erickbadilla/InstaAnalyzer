import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { ProfileViewRowDto, RelationshipCountsDto } from "@instaanalyzer/api";

import { ApiError, withSessionToken } from "../lib/api";
import {
  useAnalysis,
  useCollectFromBrowser,
  useCollectStatus,
  useCreatePrivacyList,
  usePrepareOperation,
  useRelationshipView,
  useSelectViewSelection,
} from "../lib/queries";
import { useT } from "../lib/use-t";
import { useRequireBrowser } from "../lib/use-require-browser";
import { useStale } from "../lib/use-stale";
import { instagramProfileUrl, timeAgo, usernameInitials } from "../lib/format";
import type { PrivacyListKind, RowRelationship, ViewName } from "../lib/types";
import { PRIVACY_LIST_KINDS, VIEWS } from "../lib/types";
import { navigate } from "../app/router";
import { useSelectionStore } from "../state/selection-store";
import { useUiStore } from "../state/ui-store";
import { toast } from "../components/ui";
import {
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Field,
  Input,
  Modal,
  Pagination,
  Select,
  Spinner,
  Tabs,
  tabId,
  type BadgeTone,
} from "../components/ui";

const PAGE_SIZE = 50;
const ROW_HEIGHT = 56;
const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

const REL_TONE: Record<RowRelationship, BadgeTone> = {
  mutual: "success",
  fan: "info",
  "not-following-back": "warning",
  none: "neutral",
};

/** Which user-guided operation a given view's selection can be prepared for. */
const PREPARE_FOR_VIEW: Record<
  ViewName,
  {
    type: "UNFOLLOW_ACCOUNT" | "REMOVE_FOLLOWER";
    label: "rel.prepareUnfollow" | "rel.prepareRemoveFollower";
  } | null
> = {
  following: { type: "UNFOLLOW_ACCOUNT", label: "rel.prepareUnfollow" },
  mutual: { type: "UNFOLLOW_ACCOUNT", label: "rel.prepareUnfollow" },
  notFollowingBack: { type: "UNFOLLOW_ACCOUNT", label: "rel.prepareUnfollow" },
  followers: { type: "REMOVE_FOLLOWER", label: "rel.prepareRemoveFollower" },
  fans: { type: "REMOVE_FOLLOWER", label: "rel.prepareRemoveFollower" },
};

/** i18n key per relationship value (the value uses a dash, the key a camelCase). */
const REL_KEY: Record<
  RowRelationship,
  "rel.rel.mutual" | "rel.rel.fan" | "rel.rel.notFollowingBack" | "rel.rel.none"
> = {
  mutual: "rel.rel.mutual",
  fan: "rel.rel.fan",
  "not-following-back": "rel.rel.notFollowingBack",
  none: "rel.rel.none",
};

/** Per-row: what can be prepared for this profile, from its relationship. */
const PREPARE_FOR_REL: Record<
  RowRelationship,
  {
    type: "UNFOLLOW_ACCOUNT" | "REMOVE_FOLLOWER";
    label: "rel.prepareUnfollow" | "rel.prepareRemoveFollower";
  } | null
> = {
  mutual: { type: "UNFOLLOW_ACCOUNT", label: "rel.prepareUnfollow" },
  "not-following-back": { type: "UNFOLLOW_ACCOUNT", label: "rel.prepareUnfollow" },
  fan: { type: "REMOVE_FOLLOWER", label: "rel.prepareRemoveFollower" },
  none: null,
};

/**
 * Relationship views (spec §8.4 / §12.3).
 *
 * Selection rules honored here:
 *  - selections are keyed `accountId:view` — one account's selection never
 *    bleeds into another's;
 *  - the action bar always shows the *exact* selected count;
 *  - nothing is auto-selected: "select all" is an explicit action resolved
 *    server-side against the active filter — the toolbar button selects the
 *    whole view (every page), the action bar offers it on a partial selection;
 *  - rows are virtualized so a 100k-follower view stays smooth.
 */
export function Relationships({ initialView }: { initialView?: ViewName }) {
  const t = useT();
  const { activeAccountId, language } = useUiStore();

  const [view, setView] = useState<ViewName>(initialView ?? "followers");
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedTerm, setDebouncedTerm] = useState("");
  const [sort, setSort] = useState<"username" | "profileId">("username");
  const [order, setOrder] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(1);
  const [listModal, setListModal] = useState<{ name: string; kind: PrivacyListKind } | null>(null);

  // A deep link always wins: the tab bar never writes the hash, so
  // `initialView` only changes on real navigation (e.g. back/forward between
  // two /relationships/:view URLs). Adjusted during render (the file's
  // existing idiom) — an effect would cascade renders and trip the lint rule.
  const [prevInitialView, setPrevInitialView] = useState(initialView);
  if (initialView !== undefined && initialView !== prevInitialView) {
    setPrevInitialView(initialView);
    setView(initialView);
  }

  // 300ms debounce on the search box before hitting the API.
  useEffect(() => {
    const handle = setTimeout(() => setDebouncedTerm(searchTerm), 300);
    return () => clearTimeout(handle);
  }, [searchTerm]);

  // Any filter change resets to the first page. "Adjust state during render"
  // (not an effect) so the query never fires for the stale page first.
  const filterKey = `${view}|${debouncedTerm}|${sort}|${order}`;
  const [prevFilterKey, setPrevFilterKey] = useState(filterKey);
  if (prevFilterKey !== filterKey) {
    setPrevFilterKey(filterKey);
    setPage(1);
  }

  const analysis = useAnalysis(activeAccountId);
  const viewData = useRelationshipView({
    accountId: activeAccountId,
    view,
    searchTerm: debouncedTerm || undefined,
    sort,
    order,
    page,
    pageSize: PAGE_SIZE,
  });

  const selectAll = useSelectViewSelection();
  const prepare = usePrepareOperation();
  const createList = useCreatePrivacyList();

  // In-place refresh (quick-list-refresh): the same full collect as the
  // Browser menu — gated like every browser-dependent action. The mutation's
  // onSuccess invalidation refreshes the relationship views when it lands.
  const collect = useCollectFromBrowser();
  const { requireBrowser } = useRequireBrowser();
  const collectStatus = useCollectStatus(activeAccountId, collect.isPending).data ?? null;

  const startCollect = async () => {
    if (activeAccountId === null) return;
    const ok = await requireBrowser("collect");
    if (!ok) return;
    collect.mutate({ accountId: activeAccountId, force: true });
  };

  /**
   * Select every row of the current view (all pages, honoring the active
   * search) via the server-side resolution; shared by the toolbar button
   * and the action bar.
   */
  const handleSelectAll = () => {
    if (activeAccountId === null) return;
    selectAll.mutate(
      {
        accountId: activeAccountId,
        view,
        searchTerm: debouncedTerm || undefined,
      },
      {
        onSuccess: (result) => {
          useSelectionStore.getState().replace(activeAccountId, view, result.profileIds);
          toast("success", t("rel.selected", { count: result.total }));
        },
        onError: (error) =>
          toast("danger", error instanceof ApiError ? error.message : t("common.error")),
      },
    );
  };

  // `byKey` is referentially stable between real changes, so subscribing to
  // it (and deriving the id list) is safe for useSyncExternalStore.
  const byKey = useSelectionStore((s) => s.byKey);
  const selected = useMemo(
    () => (activeAccountId === null ? [] : (byKey[`${activeAccountId}:${view}`] ?? [])),
    [byKey, activeAccountId, view],
  );

  const counts = analysis.data?.counts;
  const rows = viewData.data?.rows ?? [];
  const total = viewData.data?.total ?? 0;
  const snapshot = viewData.data?.snapshot;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const stale = useStale(snapshot?.capturedAt, STALE_AFTER_MS);

  const tabs = VIEWS.map((v) => ({
    id: v,
    label: t(`rel.view.${v}`),
    count: counts?.[v as keyof RelationshipCountsDto],
  }));

  return (
    <div className="stack">
      <div className="row spread wrap">
        <h1>{t("rel.title")}</h1>
        <div className="row" style={{ gap: 12 }}>
          {collect.isPending ? (
            <>
              <Spinner label={t("brw.collect.progress")} />
              {collectStatus &&
              (collectStatus.followers !== null ||
                collectStatus.following !== null ||
                collectStatus.blocked !== null) ? (
                <span className="muted small">
                  {collectStatus.followersTotal !== null &&
                  collectStatus.followingTotal !== null ? (
                    t("brw.collect.countsOf", {
                      followers: collectStatus.followers ?? 0,
                      following: collectStatus.following ?? 0,
                      blocked: collectStatus.blocked ?? 0,
                      followersTotal: collectStatus.followersTotal,
                      followingTotal: collectStatus.followingTotal,
                    })
                  ) : (
                    t("brw.collect.counts", {
                      followers: collectStatus.followers ?? 0,
                      following: collectStatus.following ?? 0,
                      blocked: collectStatus.blocked ?? 0,
                    })
                  )}
                </span>
              ) : null}
            </>
          ) : null}
          <Button
            variant="primary"
            disabled={activeAccountId === null || collect.isPending}
            onClick={startCollect}
          >
            {t("rel.fetchButton")}
          </Button>
        </div>
      </div>

      {analysis.error ? (
        <ErrorNote
          message={analysis.error instanceof ApiError ? analysis.error.message : t("common.error")}
          onRetry={() => analysis.refetch()}
        />
      ) : null}

      <Tabs
        tabs={tabs}
        active={view}
        onChange={(id) => setView(id as ViewName)}
        label={t("rel.viewLabel")}
        idPrefix="rel"
      />

      {/* One persistent panel labelled by the active tab (tabs guide); no
          tabIndex — the content always includes the focusable search row. */}
      <div className="stack" role="tabpanel" aria-labelledby={tabId("rel", view)}>
        <div className="row wrap">
          {/* aria-label: a persistent accessible name — the placeholder alone
              vanishes once the user types (WCAG 3.3.2, forms guide). */}
          <Input
            placeholder={t("rel.searchPlaceholder")}
            aria-label={t("rel.searchPlaceholder")}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            style={{ minWidth: 240 }}
          />
          <Select value={sort} onChange={(e) => setSort(e.target.value as "username" | "profileId")}>
            <option value="username">{t("rel.sort.username")}</option>
            <option value="profileId">{t("rel.sort.profileId")}</option>
          </Select>
          <Select value={order} onChange={(e) => setOrder(e.target.value as "asc" | "desc")}>
            <option value="asc">{t("rel.order.asc")}</option>
            <option value="desc">{t("rel.order.desc")}</option>
          </Select>
          {activeAccountId !== null ? (
            <Button
              small
              variant="ghost"
              disabled={total === 0 || selectAll.isPending}
              onClick={handleSelectAll}
            >
              {selectAll.isPending
                ? t("common.loading")
                : t("rel.selectAll", { count: total })}
            </Button>
          ) : null}
          <div className="grow" />
          <span className="faint small">{t("common.selected", { count: selected.length })}</span>
        </div>

        {stale ? (
          <div className="stale" style={{ color: "var(--warning)" }}>
            {t("common.dataStale", { when: timeAgo(snapshot!.capturedAt, language) })}
          </div>
        ) : null}

        {activeAccountId === null ? (
          <Card>
            <EmptyState glyph="◉" title={t("acc.empty")} body={t("acc.emptyBody")} />
          </Card>
        ) : viewData.error ? (
          <ErrorNote
            message={viewData.error instanceof ApiError ? viewData.error.message : t("common.error")}
            onRetry={() => viewData.refetch()}
          />
        ) : rows.length === 0 && !viewData.isLoading ? (
          <Card>
            <EmptyState glyph="◌" title={t("rel.empty")} body={t("rel.emptyBody")} />
          </Card>
        ) : (
          <>
            <RowList
              key={`${activeAccountId ?? ""}:${view}`}
              accountId={activeAccountId ?? ""}
              view={view}
              rows={rows}
              onPrepare={(type, profileIds) => {
                if (activeAccountId === null) return;
                prepare.mutate(
                  { accountId: activeAccountId, type, profileIds },
                  {
                    onSuccess: (op) => {
                      toast("success", `${op.title} · ${profileIds.length}`);
                      navigate(`/operations/${op.id}`);
                    },
                    onError: (error) =>
                      toast("danger", error instanceof ApiError ? error.message : t("common.error")),
                  },
                );
              }}
            />
            <Pagination page={page} pages={pages} onPage={setPage} />
          </>
        )}

        {viewData.isLoading ? <Spinner label={t("common.loading")} /> : null}

        {selected.length > 0 && activeAccountId !== null ? (
          <ActionBar
            count={selected.length}
            total={total}
            prepareSpec={PREPARE_FOR_VIEW[view]}
            onPrepare={(type) => {
              prepare.mutate(
                { accountId: activeAccountId, type, profileIds: selected },
                {
                  onSuccess: (op) => {
                    toast("success", `${op.title} · ${selected.length}`);
                    navigate(`/operations/${op.id}`);
                  },
                  onError: (error) =>
                    toast("danger", error instanceof ApiError ? error.message : t("common.error")),
                },
              );
            }}
            onSelectAll={handleSelectAll}
            onClear={() => useSelectionStore.getState().clear(activeAccountId, view)}
            onSaveAsList={() => setListModal({ name: "", kind: "story_exclusion" })}
          />
        ) : null}
      </div>

      {listModal !== null && activeAccountId !== null ? (
        <SaveListModal
          key={`${activeAccountId}:${view}:${selected.length}`}
          initialKind={listModal.kind}
          count={selected.length}
          onSubmit={async (name, kind) => {
            await createList.mutateAsync({
              accountId: activeAccountId,
              name,
              kind,
              profileIds: selected,
            });
            toast("success", name);
            setListModal(null);
          }}
          onClose={() => setListModal(null)}
        />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Virtualized row list
// ---------------------------------------------------------------------------

function RowList({
  accountId,
  view,
  rows,
  onPrepare,
}: {
  accountId: string;
  view: ViewName;
  rows: ProfileViewRowDto[];
  onPrepare: (type: "UNFOLLOW_ACCOUNT" | "REMOVE_FOLLOWER", profileIds: string[]) => void;
}) {
  const t = useT();
  const byKey = useSelectionStore((s) => s.byKey);
  const selected = byKey[`${accountId}:${view}`] ?? [];
  const toggle = useSelectionStore((s) => s.toggle);
  const selectMany = useSelectionStore((s) => s.selectMany);
  const replace = useSelectionStore((s) => s.replace);

  const parentRef = useRef<HTMLDivElement>(null);
  // React Compiler skips memoizing components that call TanStack Virtual —
  // documented and expected; the virtualizer manages its own subscriptions.
  // eslint-disable-next-line react-hooks/incompatible-library -- see above
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  });

  const visibleIds = rows.map((r) => r.profileId);
  const allVisibleSelected =
    visibleIds.length > 0 && visibleIds.every((id) => selected.includes(id));

  const onHeaderToggle = () => {
    if (allVisibleSelected) {
      replace(
        accountId,
        view,
        selected.filter((id) => !visibleIds.includes(id)),
      );
    } else {
      selectMany(accountId, view, visibleIds);
    }
  };

  return (
    <div className="stack">
      <div
        className="vlist-row"
        style={{
          position: "static",
          transform: "none",
          height: 34,
          background: "var(--surface-2)",
          borderTop: "1px solid var(--border)",
          borderBottom: "none",
          borderRadius: "var(--radius) var(--radius) 0 0",
        }}
      >
        <input
          type="checkbox"
          className="checkbox"
          checked={allVisibleSelected}
          onChange={onHeaderToggle}
          aria-label={t("rel.selectVisible")}
        />
        <span className="faint small">{t("rel.selectVisible")}</span>
        <div className="grow" />
        <span className="faint small">{t("rel.column.relationship")}</span>
      </div>

      <div
        className="vlist"
        ref={parentRef}
        style={{ height: 560, borderTopLeftRadius: 0, borderTopRightRadius: 0 }}
      >
        <div
          style={{
            height: virtualizer.getTotalSize(),
            position: "relative",
          }}
        >
          {virtualizer.getVirtualItems().map((vi) => {
            const row = rows[vi.index];
            if (row === undefined) return null;
            return (
              <div
                key={vi.key}
                ref={virtualizer.measureElement}
                data-index={vi.key}
                className="vlist-row"
                style={{ transform: `translateY(${vi.start}px)`, height: ROW_HEIGHT }}
              >
                <RowContent
                  row={row}
                  checked={selected.includes(row.profileId)}
                  onToggle={() => toggle(accountId, view, row.profileId)}
                  onPrepare={onPrepare}
                />
              </div>
            );
          })}
        </div>
        {rows.length === 0 ? (
          <div className="faint small" style={{ position: "absolute", top: 12, left: 12 }}>
            {t("rel.empty")}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function RowContent({
  row,
  checked,
  onToggle,
  onPrepare,
}: {
  row: ProfileViewRowDto;
  checked: boolean;
  onToggle: () => void;
  onPrepare: (type: "UNFOLLOW_ACCOUNT" | "REMOVE_FOLLOWER", profileIds: string[]) => void;
}) {
  const t = useT();
  const prepare = PREPARE_FOR_REL[row.relationship];

  return (
    <>
      <input
        type="checkbox"
        className="checkbox"
        checked={checked}
        onChange={onToggle}
        aria-label={row.username}
      />
      <a
        className="ig-link"
        href={instagramProfileUrl(row.username)}
        target="_blank"
        rel="noreferrer"
        title={t("rel.openOnInstagram")}
      >
        <Avatar
          src={withSessionToken(row.profilePicUrl)}
          fallback={usernameInitials(row.username)}
          title={`@${row.username}`}
        />
      </a>
      <span className="small vlist-name">
        <a
          className="ig-link"
          href={instagramProfileUrl(row.username)}
          target="_blank"
          rel="noreferrer"
          title={t("rel.openOnInstagram")}
        >
          <strong>@{row.username}</strong>
        </a>
        {row.displayName ? <span className="muted"> {row.displayName}</span> : null}
        {row.usernameAtCapture !== row.username ? (
          <span className="faint" style={{ marginLeft: 8 }}>
            was @{row.usernameAtCapture}
          </span>
        ) : null}
      </span>
      {row.isPrivate ? <Badge tone="violet">private</Badge> : null}
      <div className="grow" />
      <Badge tone={REL_TONE[row.relationship]}>{t(REL_KEY[row.relationship])}</Badge>
      {prepare !== null ? (
        <Button
          small
          variant="ghost"
          className="vlist-prepare"
          onClick={() => onPrepare(prepare.type, [row.profileId])}
        >
          {t(prepare.label)}
        </Button>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Action bar (shown only with a non-empty selection)
// ---------------------------------------------------------------------------

function ActionBar({
  count,
  total,
  prepareSpec,
  onPrepare,
  onSelectAll,
  onClear,
  onSaveAsList,
}: {
  count: number;
  total: number;
  prepareSpec: {
    type: "UNFOLLOW_ACCOUNT" | "REMOVE_FOLLOWER";
    label: "rel.prepareUnfollow" | "rel.prepareRemoveFollower";
  } | null;
  onPrepare: (type: "UNFOLLOW_ACCOUNT" | "REMOVE_FOLLOWER") => void;
  onSelectAll: () => void;
  onClear: () => void;
  onSaveAsList: () => void;
}) {
  const t = useT();
  return (
    <div className="card" style={{ position: "sticky", bottom: 12 }}>
      <div className="row wrap">
        <Badge tone="accent">{t("common.selected", { count })}</Badge>
        {total > count ? (
          <Button small variant="ghost" onClick={onSelectAll}>
            {t("rel.selectAllMatching", { count: total })}
          </Button>
        ) : null}
        {prepareSpec !== null ? (
          <Button small variant="primary" onClick={() => onPrepare(prepareSpec.type)}>
            {t(prepareSpec.label)}
          </Button>
        ) : null}
        <Button small variant="ghost" onClick={onSaveAsList}>
          {t("rel.saveAsList")}
        </Button>
        <Button small variant="danger" onClick={onClear}>
          {t("rel.deselectAll")}
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Save selection as a privacy list
// ---------------------------------------------------------------------------

function SaveListModal({
  initialKind,
  count,
  onSubmit,
  onClose,
}: {
  initialKind: PrivacyListKind;
  count: number;
  onSubmit: (name: string, kind: PrivacyListKind) => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<PrivacyListKind>(initialKind);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <Modal
      open
      onClose={onClose}
      title={t("rel.saveAsList")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={name.trim().length === 0 || pending}
            onClick={async () => {
              setPending(true);
              setError(null);
              try {
                await onSubmit(name.trim(), kind);
              } catch (e) {
                setError(e instanceof Error ? e.message : t("common.error"));
              } finally {
                setPending(false);
              }
            }}
          >
            {t("common.save")}
          </Button>
        </>
      }
    >
      <div className="stack">
        <p className="muted small" style={{ margin: 0 }}>
          {t("common.selected", { count })}
        </p>
        <Field label={t("priv.name")}>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus />
        </Field>
        <Field label={t("priv.kind")}>
          <Select value={kind} onChange={(e) => setKind(e.target.value as PrivacyListKind)}>
            {PRIVACY_LIST_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`priv.kind.${k}` as never)}
              </option>
            ))}
          </Select>
        </Field>
        {error !== null ? <ErrorNote message={error} /> : null}
      </div>
    </Modal>
  );
}
