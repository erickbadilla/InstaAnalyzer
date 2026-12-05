import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { navigate } from "../app/router";
import { ApiError, api, call } from "../lib/api";
import {
  useConfirmOperation,
  useCreatePrivacyList,
  useDeletePrivacyList,
  useExecuteOperation,
  usePrepareOperation,
  usePrivacyListDetail,
  usePrivacyLists,
  usePrivacySelection,
  useRelationshipView,
  useReplacePrivacyListMembers,
  useSelectViewSelection,
} from "../lib/queries";
import { useT } from "../lib/use-t";
import { formatDateTime, initials, instagramProfileUrl, usernameInitials } from "../lib/format";
import {
  CLOSE_FRIENDS_MAX_MEMBERS,
  PRIVACY_LIST_KINDS,
  VIEWS,
  type PrivacyListKind,
  type ViewName,
} from "../lib/types";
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
  Select,
  Spinner,
  type BadgeTone,
} from "../components/ui";

const KIND_TONE: Record<PrivacyListKind, BadgeTone> = {
  story_exclusion: "violet",
  story_inclusion: "info",
  post_audience: "accent",
  close_friends: "warning",
};

/**
 * The apply flow (ADR 0013): prepare an operation from the list's members,
 * confirm it, start the supervised browser run — and land on the operation,
 * where the live run is visible and stoppable. The Apply click is the
 * explicit per-run consent; the run itself is user-initiated, visible and
 * paced, never autonomous.
 */
function useApplyFlow() {
  const prepare = usePrepareOperation();
  const confirm = useConfirmOperation();
  const execute = useExecuteOperation();

  const apply = async (input: {
    accountId: string;
    privacyListId: string;
    profileIds: readonly string[];
    kind: PrivacyListKind;
    title: string;
  }) => {
    if (input.kind === "post_audience") {
      throw new Error("Post-audience lists are planning-only and cannot be applied.");
    }
    const { kind, ...rest } = input;
    const type =
      kind === "story_inclusion"
        ? "SHOW_STORY_TO_SELECTION"
        : kind === "close_friends"
          ? "APPLY_CLOSE_FRIENDS_SELECTION"
          : "HIDE_STORY_FROM_SELECTION";
    const op = await prepare.mutateAsync({ ...rest, type });
    const confirmed = await confirm.mutateAsync({
      id: op.id,
      decision: "confirmed",
      activeAccountId: input.accountId,
    });
    await execute.mutateAsync({ id: confirmed.id, activeAccountId: input.accountId });
    navigate(`/operations/${op.id}`);
  };

  return { apply, isPending: prepare.isPending || confirm.isPending || execute.isPending };
}

/**
 * Story privacy & audiences (spec §13).
 *
 * Lists and selection previews are strictly local. Both story list kinds
 * can be applied (the screen says so explicitly — the run is visible,
 * paced, and stoppable): exclusion starts a supervised run on Instagram's
 * "Hide story from" settings page, one person at a time; inclusion
 * reconciles that same page (Instagram only offers a hidden list), hiding
 * every follower and unchecking the listed people. Post-audience lists
 * remain planning-only.
 */
export function Privacy() {
  const t = useT();
  const { activeAccountId, language } = useUiStore();
  const lists = usePrivacyLists(activeAccountId);
  const del = useDeletePrivacyList();
  const apply = useApplyFlow();
  const [creating, setCreating] = useState(false);
  const [openListId, setOpenListId] = useState<string | null>(null);

  const list = lists.data ?? [];

  const toastError = (error: unknown) =>
    toast("danger", error instanceof ApiError ? error.message : t("common.error"));

  /**
   * Apply from the table row: the row does not carry the member ids, so the
   * list is fetched once, then the same flow as the detail modal runs.
   */
  const applyEntry = async (entry: { id: string; kind: PrivacyListKind; name: string }) => {
    if (activeAccountId === null) return;
    try {
      const detail = await call(
        api("/api/privacy/lists/:id", {
          method: "GET",
          params: { id: entry.id },
          query: { accountId: activeAccountId },
        }),
      );
      const profileIds = detail.members.map((m) => m.id);
      // A Close Friends list may be applied EMPTY (it clears the platform's
      // list — ADR 0015); the other kinds need at least one member.
      if (profileIds.length === 0 && entry.kind !== "close_friends") {
        toast("warning", t("priv.applyNoMembers"));
        return;
      }
      await apply.apply({
        accountId: activeAccountId,
        privacyListId: entry.id,
        profileIds,
        kind: entry.kind,
        title: t(
          entry.kind === "story_inclusion"
            ? "priv.applyInclusionOpTitle"
            : entry.kind === "close_friends"
              ? profileIds.length === 0
                ? "priv.applyCfClearOpTitle"
                : "priv.applyCfOpTitle"
              : "priv.applyOpTitle",
          { name: entry.name },
        ),
      });
      toast("success", t("priv.applyStarted"));
    } catch (error) {
      toastError(error);
    }
  };

  return (
    <div className="stack">
      <div className="row spread">
        <h1>{t("priv.title")}</h1>
        <Button
          variant="primary"
          disabled={activeAccountId === null}
          onClick={() => setCreating(true)}
        >
          {t("priv.newList")}
        </Button>
      </div>

      <div className="stale" style={{ color: "var(--info)" }}>
        {t("priv.guidedNote")}
      </div>

      {lists.error ? (
        <ErrorNote
          message={lists.error instanceof ApiError ? lists.error.message : t("common.error")}
          onRetry={() => lists.refetch()}
        />
      ) : null}

      {lists.isLoading ? (
        <Spinner label={t("common.loading")} />
      ) : list.length === 0 ? (
        <Card>
          <EmptyState glyph="◑" title={t("priv.empty")} body={t("priv.emptyBody")} />
        </Card>
      ) : (
        <div className="table-wrap">
          <table className="grid-table">
            <thead>
              <tr>
                <th>{t("priv.column.name")}</th>
                <th>{t("priv.column.kind")}</th>
                <th>{t("priv.column.updated")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((entry) => (
                <tr
                  key={entry.id}
                  style={{ cursor: "pointer" }}
                  onClick={() => setOpenListId(entry.id)}
                >
                  <td>
                    <button
                      type="button"
                      className="row-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenListId(entry.id);
                      }}
                    >
                      <strong>{entry.name}</strong>
                      {entry.description ? (
                        /* span, not div: button content is phrasing-only */
                        <span className="faint small" style={{ display: "block" }}>
                          {entry.description}
                        </span>
                      ) : null}
                    </button>
                  </td>
                  <td>
                    <Badge tone={KIND_TONE[entry.kind]}>
                      {t(`priv.kind.${entry.kind}` as never)}
                    </Badge>
                  </td>
                  <td className="muted">{formatDateTime(entry.updatedAt, language)}</td>
                  <td>
                    <span className="row" style={{ justifyContent: "flex-end" }}>
                      {entry.kind !== "post_audience" ? (
                        <Button
                          small
                          variant="primary"
                          disabled={activeAccountId === null || apply.isPending}
                          onClick={(e) => {
                            e.stopPropagation();
                            void applyEntry(entry);
                          }}
                        >
                          {apply.isPending ? t("priv.applying") : t("priv.apply")}
                        </Button>
                      ) : null}
                      <Button
                        small
                        variant="danger"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (activeAccountId === null) return;
                          del.mutate(
                            { id: entry.id, accountId: activeAccountId },
                            {
                              onSuccess: () => toast("success", entry.name),
                              onError: (error) =>
                                toast(
                                  "danger",
                                  error instanceof ApiError ? error.message : t("common.error"),
                                ),
                            },
                          );
                        }}
                      >
                        {t("common.delete")}
                      </Button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {creating ? (
        <CreateListModal accountId={activeAccountId ?? ""} onClose={() => setCreating(false)} />
      ) : null}

      {openListId !== null ? (
        <ListDetailModal
          id={openListId}
          accountId={activeAccountId}
          onClose={() => setOpenListId(null)}
        />
      ) : null}
    </div>
  );
}

function CreateListModal({ accountId, onClose }: { accountId: string; onClose: () => void }) {
  const t = useT();
  const create = useCreatePrivacyList();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<PrivacyListKind>("story_exclusion");
  const [description, setDescription] = useState("");
  /** The profiles picked in the modal (saved as the list's members on create). */
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // The platform's Close Friends cap, refused client-side (the server also
  // refuses — this is the early, friendly signal, not the guard).
  const overLimit = kind === "close_friends" && selectedIds.length > CLOSE_FRIENDS_MAX_MEMBERS;

  return (
    <Modal
      open
      onClose={onClose}
      title={t("priv.newList")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={name.trim().length === 0 || create.isPending || overLimit}
            onClick={async () => {
              try {
                await create.mutateAsync({
                  accountId,
                  name: name.trim(),
                  kind,
                  description: description.trim() === "" ? null : description.trim(),
                  profileIds: selectedIds,
                });
                toast("success", name.trim());
                onClose();
              } catch (error) {
                toast("danger", error instanceof ApiError ? error.message : t("common.error"));
              }
            }}
          >
            {t("common.create")}
          </Button>
        </>
      }
    >
      <div className="stack">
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
        <Field label={t("priv.description")}>
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={500}
          />
        </Field>
        {/* The modal only opens with an active account; the guard keeps the
            picker from querying a nonexistent account if that ever changes. */}
        {accountId !== "" ? (
          <Field
            label={t("priv.members")}
            hint={
              kind === "close_friends" ? t("priv.cfPoolNote") : t("priv.picker.hint")
            }
          >
            <ProfilePicker
              accountId={accountId}
              defaultView={
                kind === "story_exclusion" || kind === "story_inclusion" ? "followers" : "following"
              }
              lockedView={kind === "close_friends"}
              selectedIds={selectedIds}
              onToggle={(profileId, checked) =>
                setSelectedIds((ids) =>
                  checked
                    ? ids.includes(profileId)
                      ? ids
                      : [...ids, profileId]
                    : ids.filter((x) => x !== profileId),
                )
              }
              onClear={() => setSelectedIds([])}
              onSelectAll={(ids) => {
                const merged = [...new Set([...selectedIds, ...ids])];
                if (kind === "close_friends" && merged.length > CLOSE_FRIENDS_MAX_MEMBERS) {
                  toast("danger", t("priv.cfLimit", {
                    max: CLOSE_FRIENDS_MAX_MEMBERS,
                    count: merged.length,
                    over: merged.length - CLOSE_FRIENDS_MAX_MEMBERS,
                  }));
                  return;
                }
                setSelectedIds(merged);
              }}
            />
          </Field>
        ) : null}
        {kind === "close_friends" && selectedIds.length > CLOSE_FRIENDS_MAX_MEMBERS ? (
          <div className="stale" style={{ color: "var(--warning)" }}>
            {t("priv.cfLimit", {
              max: CLOSE_FRIENDS_MAX_MEMBERS,
              count: selectedIds.length,
              over: selectedIds.length - CLOSE_FRIENDS_MAX_MEMBERS,
            })}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

type PreviewSource =
  | { kind: "profiles"; profileIds: string[] }
  | { kind: "privacy_list"; privacyListId: string }
  | { kind: "all_followers"; snapshotId?: string | null }
  | { kind: "all_following"; snapshotId?: string | null }
  | { kind: "close_friends"; snapshotId?: string | null };

/** The bulk-import sources the editor offers (individual edits use the picker). */
type BulkSourceKind =
  | "all_followers"
  | "all_following"
  | "close_friends"
  | "privacy_list";

/**
 * Display shape of a member-grid row. Both the detail's member profiles and
 * the picker's pool rows satisfy it, so the grid can render saved members
 * and people the user just added alike.
 */
interface MemberDisplay {
  id: string;
  username: string;
  displayName: string | null;
  profilePicUrl: string | null;
}

/**
 * Cap on rendered member rows. Curated lists are small; a bulk "all
 * followers" import can be thousands, and the modal must stay usable. Only
 * the rendering is capped — the whole selection is counted and saved.
 */
const MEMBER_GRID_CAP = 30;

/**
 * The list editor (spec §13.1). Members are directly editable in one
 * working selection shared by the grid and the picker: rows can be removed
 * from the grid, people added (or removed again) in the picker, and the
 * footer's Save changes persists the working set as the list's members. A
 * bulk source (all followers / another list) previews, then replaces the
 * working selection and saves at once — no unsaved intermediate state.
 */
function ListDetailModal({
  id,
  accountId,
  onClose,
}: {
  id: string;
  accountId: string | null;
  onClose: () => void;
}) {
  const t = useT();
  const detail = usePrivacyListDetail(id, accountId);
  const lists = usePrivacyLists(accountId);
  const preview = usePrivacySelection();
  const replace = useReplacePrivacyListMembers();
  const apply = useApplyFlow();

  const [sourceKind, setSourceKind] = useState<BulkSourceKind>("all_followers");
  const [otherListId, setOtherListId] = useState<string>("");

  /**
   * The working membership. Pre-selected with the list's saved members (once,
   * on first load) and then freely edited; the ref guard keeps a detail
   * refetch from resetting in-progress edits.
   */
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const preselected = useRef(false);
  useEffect(() => {
    if (preselected.current || !detail.data) return;
    preselected.current = true;
    setSelectedIds(detail.data.members.map((m) => m.id));
  }, [detail.data]);

  /**
   * Display data for picker pool rows — people added in the picker are not
   * saved members yet, so the detail does not carry them. The picker
   * reports each page it loads; the map accumulates across pages/views.
   */
  const [pickerInfo, setPickerInfo] = useState<ReadonlyMap<string, MemberDisplay>>(new Map());
  const handlePickerRows = useCallback((rows: MemberDisplay[]) => {
    setPickerInfo((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const row of rows) {
        if (!next.has(row.id)) {
          next.set(row.id, row);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const list = detail.data?.list;
  // Memoized (and the `?? []` kept inside) so hook dependencies below see a
  // stable identity instead of a fresh empty array on every render.
  const members = useMemo(() => detail.data?.members ?? [], [detail.data]);
  const otherLists = (lists.data ?? []).filter((l) => l.id !== id);

  const isCfList = list?.kind === "close_friends";
  /**
   * A `close_friends` list cannot import the follower pool: the platform's
   * Close Friends list only holds people the account *follows* (ADR 0015), so
   * a one-way follower imported there would never land. The source control
   * therefore offers one bulk pool per kind — following for Close Friends,
   * followers for the story kinds — plus other lists (and, for Close Friends
   * lists, the export's current Close Friends list as a seed source); the
   * *effective* source snaps the stored choice to what the control offers.
   * The select and the preview both read that derived value, so no effect
   * sync is needed.
   */
  const effectiveSourceKind: BulkSourceKind =
    sourceKind === "privacy_list"
      ? "privacy_list"
      : sourceKind === "close_friends" && isCfList
        ? "close_friends"
        : isCfList
          ? "all_following"
          : "all_followers";

  const savedIds = useMemo(() => new Set(members.map((m) => m.id)), [members]);
  const hasChanges =
    selectedIds.length !== savedIds.size || selectedIds.some((id) => !savedIds.has(id));

  /**
   * The working selection as member-grid rows: saved members first (in saved
   * order, with the detail's profile data) plus additions resolved from the
   * picker data the pool has loaded.
   */
  const memberById = useMemo(() => new Map(members.map((m) => [m.id, m] as const)), [members]);
  const gridRows = selectedIds
    .map((id) => ({ id, display: memberById.get(id) ?? pickerInfo.get(id) }))
    .filter((row): row is { id: string; display: MemberDisplay } => row.display !== undefined);

  const toggleSelected = (profileId: string, checked: boolean) =>
    setSelectedIds((ids) =>
      checked
        ? ids.includes(profileId)
          ? ids
          : [...ids, profileId]
        : ids.filter((x) => x !== profileId),
    );

  const buildSource = (): PreviewSource | null => {
    if (accountId === null) return null;
    if (effectiveSourceKind === "privacy_list") {
      if (otherListId === "") return null;
      return { kind: "privacy_list", privacyListId: otherListId };
    }
    if (effectiveSourceKind === "all_following") return { kind: "all_following" };
    if (effectiveSourceKind === "close_friends") return { kind: "close_friends" };
    return { kind: "all_followers" };
  };

  const doPreview = () => {
    const source = buildSource();
    if (source === null || accountId === null) return;
    preview.mutate({ accountId, source });
  };

  const toastError = (error: unknown) =>
    toast("danger", error instanceof ApiError ? error.message : t("common.error"));

  /** Persists the working selection as the list's members. */
  const saveSelection = async () => {
    if (accountId === null) return;
    try {
      await replace.mutateAsync({ id, accountId, profileIds: selectedIds });
      toast("success", t("common.save"));
    } catch (error) {
      toastError(error);
    }
  };

  /**
   * A bulk source import saves the previewed set at once and syncs the
   * working selection with it; the refetched detail then renders the
   * imported members with their profile data.
   */
  const importSource = async (profileIds: string[]) => {
    if (accountId === null) return;
    try {
      await replace.mutateAsync({ id, accountId, profileIds });
      setSelectedIds(profileIds);
      toast("success", t("common.save"));
    } catch (error) {
      toastError(error);
    }
  };

  const language = useUiStore.getState().language;

  return (
    <Modal
      open
      onClose={onClose}
      title={list?.name ?? t("priv.title")}
      footer={
        <>
          {hasChanges ? (
            <span className="faint small">{t("priv.unsavedChanges")}</span>
          ) : null}
          <div className="grow" />
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={accountId === null || replace.isPending || !hasChanges}
            onClick={() => void saveSelection()}
          >
            {t("priv.saveChanges")}
          </Button>
        </>
      }
    >
      <div className="stack">
        {list ? (
          <div className="row">
            <Badge tone={KIND_TONE[list.kind]}>{t(`priv.kind.${list.kind}` as never)}</Badge>
            {list.description ? <span className="muted small">{list.description}</span> : null}
          </div>
        ) : null}

        {detail.isLoading ? (
          <Spinner label={t("common.loading")} />
        ) : (
          <>
            <div>
              <h3 style={{ marginBottom: 8 }}>
                {t("priv.members")} ({selectedIds.length})
              </h3>
              {gridRows.length === 0 ? (
                <EmptyState glyph="◑" title={t("priv.noMembers")} />
              ) : (
                <>
                  <div className="grid grid-3 members-grid">
                    {gridRows.slice(0, MEMBER_GRID_CAP).map(({ id: rowId, display }) => (
                      <div key={rowId} className="row">
                        <a
                          className="ig-link"
                          href={instagramProfileUrl(display.username)}
                          target="_blank"
                          rel="noreferrer"
                          title={t("rel.openOnInstagram")}
                        >
                          <Avatar
                            src={display.profilePicUrl}
                            fallback={initials(display.displayName ?? display.username)}
                          />
                        </a>
                        <a
                          className="row-name small"
                          href={instagramProfileUrl(display.username)}
                          target="_blank"
                          rel="noreferrer"
                          title={t("rel.openOnInstagram")}
                        >
                          <strong>{display.displayName ?? `@${display.username}`}</strong>
                          {display.displayName ? (
                            <span className="faint"> @{display.username}</span>
                          ) : null}
                          <span className="ig-ext" aria-hidden="true">
                            ↗
                          </span>
                        </a>
                        <button
                          className="icon-btn"
                          aria-label={t("priv.removeMember", {
                            name: display.displayName ?? display.username,
                          })}
                          title={t("priv.removeMember", {
                            name: display.displayName ?? display.username,
                          })}
                          onClick={() => toggleSelected(rowId, false)}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                  {gridRows.length > MEMBER_GRID_CAP ? (
                    <div className="faint small">
                      {t("priv.membersMore", { count: gridRows.length - MEMBER_GRID_CAP })}
                    </div>
                  ) : null}
                </>
              )}
            </div>

            {list && list.kind !== "post_audience" ? (
              <div className="stack">
                <div className="stale" style={{ color: "var(--info)" }}>
                  {t(
                    list.kind === "story_inclusion"
                      ? "priv.applyInclusionNote"
                      : list.kind === "close_friends"
                        ? "priv.applyCfNote"
                        : "priv.applyNote",
                  )}
                </div>
                <Button
                  variant="primary"
                  disabled={
                    accountId === null ||
                    apply.isPending ||
                    hasChanges ||
                    (list.kind !== "close_friends" && members.length === 0) ||
                    (list.kind === "close_friends" &&
                      members.length > CLOSE_FRIENDS_MAX_MEMBERS)
                  }
                  onClick={async () => {
                    if (accountId === null || list === null) return;
                    try {
                      await apply.apply({
                        accountId,
                        privacyListId: id,
                        profileIds: members.map((m) => m.id),
                        kind: list.kind,
                        title: t(
                          list.kind === "story_inclusion"
                            ? "priv.applyInclusionOpTitle"
                            : list.kind === "close_friends"
                              ? members.length === 0
                                ? "priv.applyCfClearOpTitle"
                                : "priv.applyCfOpTitle"
                              : "priv.applyOpTitle",
                          { name: list.name },
                        ),
                      });
                      toast("success", t("priv.applyStarted"));
                    } catch (error) {
                      toast(
                        "danger",
                        error instanceof ApiError ? error.message : t("common.error"),
                      );
                    }
                  }}
                >
                  {apply.isPending ? t("priv.applying") : t("priv.apply")}
                </Button>
                {members.length === 0 && list.kind === "close_friends" ? (
                  <div className="stale" style={{ color: "var(--warning)" }}>
                    {t("priv.applyCfEmptyNote")}
                  </div>
                ) : members.length === 0 ? (
                  <div className="stale" style={{ color: "var(--warning)" }}>
                    {t("priv.applyNoMembers")}
                  </div>
                ) : null}
                {list.kind === "close_friends" &&
                members.length > CLOSE_FRIENDS_MAX_MEMBERS ? (
                  <div className="stale" style={{ color: "var(--warning)" }}>
                    {t("priv.cfLimit", {
                      max: CLOSE_FRIENDS_MAX_MEMBERS,
                      count: members.length,
                      over: members.length - CLOSE_FRIENDS_MAX_MEMBERS,
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="divider" />

            <Field
              label={t("priv.addMembers")}
              hint={isCfList ? t("priv.cfPoolNote") : t("priv.picker.editHint")}
            >
              {accountId !== null ? (
                <ProfilePicker
                  accountId={accountId}
                  defaultView={
                    list &&
                    (list.kind === "story_exclusion" || list.kind === "story_inclusion")
                      ? "followers"
                      : "following"
                  }
                  lockedView={isCfList}
                  selectedIds={selectedIds}
                  onToggle={toggleSelected}
                  onClear={() => setSelectedIds([])}
                  onRows={handlePickerRows}
                  onSelectAll={(ids) => {
                    // Select all (spec §13.5.3): merge the pool in, subject
                    // to the platform cap — refused with both numbers, never
                    // truncated.
                    const merged = [...new Set([...selectedIds, ...ids])];
                    if (isCfList && merged.length > CLOSE_FRIENDS_MAX_MEMBERS) {
                      toast("danger", t("priv.cfLimit", {
                        max: CLOSE_FRIENDS_MAX_MEMBERS,
                        count: merged.length,
                        over: merged.length - CLOSE_FRIENDS_MAX_MEMBERS,
                      }));
                      return;
                    }
                    setSelectedIds(merged);
                  }}
                />
              ) : null}
            </Field>

            <Field label={t("priv.source")}>
              {/* Wraps: a list name can be long, and the select sizes to its
                  longest option — wrapping keeps the row inside the modal. */}
              <div className="row wrap">
                <Select
                  value={effectiveSourceKind}
                  onChange={(e) => setSourceKind(e.target.value as BulkSourceKind)}
                  aria-label={t("priv.source")}
                >
                  {isCfList ? (
                    <>
                      <option value="all_following">{t("priv.source.all_following")}</option>
                      <option value="close_friends">
                        {t("priv.source.close_friends")}
                      </option>
                    </>
                  ) : (
                    <option value="all_followers">{t("priv.source.all_followers")}</option>
                  )}
                  <option value="privacy_list">{t("priv.source.privacy_list")}</option>
                </Select>
                {effectiveSourceKind === "privacy_list" ? (
                  <Select
                    value={otherListId}
                    onChange={(e) => setOtherListId(e.target.value)}
                    aria-label={t("priv.sourceList")}
                  >
                    <option value="">{t("priv.sourceList")}…</option>
                    {otherLists.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </Select>
                ) : null}
                <Button
                  variant="ghost"
                  disabled={
                    preview.isPending || (effectiveSourceKind === "privacy_list" && otherListId === "")
                  }
                  onClick={doPreview}
                >
                  {t("priv.preview")}
                </Button>
              </div>
            </Field>

            {preview.error ? (
              <ErrorNote
                message={
                  preview.error instanceof ApiError
                    ? preview.error.message
                    : preview.error instanceof Error
                      ? preview.error.message
                      : t("common.error")
                }
              />
            ) : null}

            {preview.data ? (
              <div className="stale" style={{ color: "var(--info)" }}>
                {t("priv.previewResult", { count: preview.data.total })}
                {preview.data.capturedAt !== null ? (
                  <span className="faint">
                    {" · "}
                    {t("common.capturedAt", {
                      when: formatDateTime(preview.data.capturedAt, language),
                    })}
                  </span>
                ) : null}
              </div>
            ) : null}

            {preview.data ? (
              <div className="row">
                <Button
                  variant="primary"
                  disabled={accountId === null || replace.isPending}
                  onClick={() => void importSource(preview.data!.profileIds)}
                >
                  {t("priv.useAsMembers")}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Individual profile picker (the "profiles" source)
// ---------------------------------------------------------------------------

const PICKER_PAGE_SIZE = 25;

/**
 * Picks individual profiles for a privacy list (spec §13.1: "multiple
 * selected profiles"). Candidates come from the relationship views, so the
 * pool is exactly the profiles the latest snapshot knows about. The parent
 * owns the selection set (it seeds it with the list's current members and
 * feeds it to the editor's save flow); this component only edits it. The
 * optional `onRows` reports each pool page the picker loads so the parent's
 * member grid can render people the user added (ids the detail does not
 * carry yet).
 */
function ProfilePicker({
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
   * enforces the kind's cap. Omit it to hide the button (the button is only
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
                <Avatar src={row.profilePicUrl} fallback={usernameInitials(row.username)} />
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
