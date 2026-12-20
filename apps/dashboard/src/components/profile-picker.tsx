import { useEffect, useMemo, useState } from "react";

import { ApiError, withSessionToken } from "../lib/api";
import { useRelationshipView, useSelectViewSelection } from "../lib/queries";
import { useT } from "../lib/use-t";
import { instagramProfileUrl, usernameInitials } from "../lib/format";
import { VIEWS, type ViewName } from "../lib/types";
import { toast } from "./ui";
import {
  Avatar,
  Badge,
  Button,
  EmptyState,
  ErrorNote,
  Input,
  Select,
  Spinner,
} from "./ui";

/**
 * Display shape of a picker pool row (and, by shape, any member grid row):
 * relationship view rows and saved member profiles both satisfy it, so a
 * grid can render saved members and people the user just added alike.
 */
export interface MemberDisplay {
  id: string;
  username: string;
  displayName: string | null;
  profilePicUrl: string | null;
}

const PICKER_PAGE_SIZE = 25;

/**
 * Picks individual profiles from the relationship views (spec §13.1:
 * "multiple selected profiles") — the pool is exactly the profiles the
 * latest snapshot knows about. Shared by the privacy list editor and the
 * block/unblock screen. The parent owns the selection set (it seeds it and
 * feeds it to the action); this component only edits it. The optional
 * `onRows` reports each pool page the picker loads so the parent can render
 * people whose display data it does not carry yet.
 */
export function ProfilePicker({
  accountId,
  defaultView,
  selectedIds,
  onToggle,
  onClear,
  onRows,
  onSelectAll,
  lockedView = false,
}: {
  accountId: string;
  /** Which view pools the candidates before the user has chosen one. */
  defaultView: ViewName;
  selectedIds: string[];
  onToggle: (profileId: string, checked: boolean) => void;
  onClear: () => void;
  onRows?: (rows: MemberDisplay[]) => void;
  /**
   * Receives every profile the current view + search match (spec §13.5.3's
   * "select all"): the parent merges them into the working selection and
   * enforces the action's cap. Omit it to hide the button (the button is only
   * offered where the parent can act on the result).
   */
  onSelectAll?: (profileIds: string[]) => void;
  /**
   * Lock the pool to `defaultView` (hide the view switch): the Close
   * Friends picker does this, because the page's committable pool is exactly
   * the people the account follows (census 2026-11-22) — people who only
   * follow the account can never be checked there.
   */
  lockedView?: boolean;
}) {
  const t = useT();
  const [view, setView] = useState<ViewName | null>(null);
  // `null` = "use the kind-derived default until the user picks one", so the
  // default can wait for the list to load (a kind-based default).
  const effectiveView = view ?? defaultView;
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedTerm, setDebouncedTerm] = useState("");
  const [page, setPage] = useState(1);

  // 300ms debounce, same pattern as the Relationships screen.
  useEffect(() => {
    const handle = setTimeout(() => setDebouncedTerm(searchTerm), 300);
    return () => clearTimeout(handle);
  }, [searchTerm]);

  // Any filter change resets to the first page (adjust state during render —
  // not an effect — so the query never fires for the stale page first).
  const filterKey = `${effectiveView}|${debouncedTerm}`;
  const [prevFilterKey, setPrevFilterKey] = useState(filterKey);
  if (prevFilterKey !== filterKey) {
    setPrevFilterKey(filterKey);
    setPage(1);
  }

  const picker = useRelationshipView({
    accountId,
    view: effectiveView,
    searchTerm: debouncedTerm || undefined,
    sort: "username",
    order: "asc",
    page,
    pageSize: PICKER_PAGE_SIZE,
  });

  // Memoized (and the `?? []` kept inside) so the onRows effect below sees a
  // stable identity instead of a fresh empty array on every render.
  const rows = useMemo(() => picker.data?.rows ?? [], [picker.data]);
  const total = picker.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PICKER_PAGE_SIZE));

  // "Select all" resolves the pool server-side (view + current search),
  // without paging (spec §13.5.3); the parent owns the merge and the cap.
  const selectAll = useSelectViewSelection();

  // Report the loaded pool rows upward (see the onRows prop); the parent
  // accumulates them so its member grid can render additions.
  useEffect(() => {
    if (onRows) {
      onRows(
        rows.map((row) => ({
          id: row.profileId,
          username: row.username,
          displayName: row.displayName,
          profilePicUrl: row.profilePicUrl,
        })),
      );
    }
  }, [rows, onRows]);

  return (
    <div className="stack">
      <div className="row wrap">
        {lockedView ? null : (
          <Select
            value={effectiveView}
            onChange={(e) => setView(e.target.value as ViewName)}
            aria-label={t("priv.picker.view")}
          >
            {VIEWS.map((v) => (
              <option key={v} value={v}>
                {t(`rel.view.${v}` as never)}
              </option>
            ))}
          </Select>
        )}
        {/* aria-label: a persistent accessible name — the placeholder alone
            vanishes once the user types (WCAG 3.3.2, forms guide). */}
        <Input
          placeholder={t("rel.searchPlaceholder")}
          aria-label={t("rel.searchPlaceholder")}
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          style={{ minWidth: 180, flex: 1 }}
        />
        <span className="faint small">{t("common.selected", { count: selectedIds.length })}</span>
        {onSelectAll ? (
          <Button
            small
            variant="ghost"
            disabled={total === 0 || selectAll.isPending}
            onClick={() =>
              selectAll.mutate(
                { accountId, view: effectiveView, searchTerm: debouncedTerm || undefined },
                {
                  onSuccess: (result) => onSelectAll(result.profileIds),
                  onError: (error) =>
                    toast("danger", error instanceof ApiError ? error.message : t("common.error")),
                },
              )
            }
          >
            {selectAll.isPending
              ? t("common.loading")
              : t("priv.picker.selectAll", { count: total })}
          </Button>
        ) : null}
        <Button small variant="ghost" disabled={selectedIds.length === 0} onClick={onClear}>
          {t("rel.deselectAll")}
        </Button>
      </div>

      <div className="picker-list">
        {picker.isLoading ? (
          <Spinner label={t("common.loading")} />
        ) : picker.error ? (
          <ErrorNote
            message={picker.error instanceof ApiError ? picker.error.message : t("common.error")}
            onRetry={() => picker.refetch()}
          />
        ) : rows.length === 0 ? (
          <EmptyState glyph="◌" title={t("priv.picker.empty")} />
        ) : (
          rows.map((row) => {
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
                <Avatar src={withSessionToken(row.profilePicUrl)} fallback={usernameInitials(row.username)} />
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
                {/* The CF pool is the following set: badge the one-way follows
                    so their consequence is in sight before a pick (ADR 0015). */}
                {lockedView && row.relationship === "not-following-back" ? (
                  <Badge tone="warning">{t("priv.picker.oneWay")}</Badge>
                ) : null}
              </label>
            );
          })
        )}
      </div>

      <div className="row spread">
        <Button
          small
          variant="ghost"
          disabled={page <= 1 || picker.isLoading}
          onClick={() => setPage((p) => Math.max(1, p - 1))}
        >
          {t("common.previous")}
        </Button>
        <span className="faint small">{t("common.pageOf", { page, pages })}</span>
        <Button
          small
          variant="ghost"
          disabled={page >= pages || picker.isLoading}
          onClick={() => setPage((p) => Math.min(pages, p + 1))}
        >
          {t("common.next")}
        </Button>
      </div>
    </div>
  );
}

