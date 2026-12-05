import { useState } from "react";
import type { AccountDto } from "@instaanalyzer/api";

import { ApiError } from "../lib/api";
import { useAccounts, useCreateAccount, useDeleteAccount, useUpdateAccount } from "../lib/queries";
import { useT } from "../lib/use-t";
import { formatDateTime, initials } from "../lib/format";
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
  Spinner,
} from "../components/ui";

type EditorMode = "create" | { id: string; displayName: string; username: string };

export function Accounts() {
  const t = useT();
  const accounts = useAccounts();
  const create = useCreateAccount();
  const update = useUpdateAccount();
  const del = useDeleteAccount();
  const { activeAccountId, setActiveAccount, language } = useUiStore();

  const [editor, setEditor] = useState<EditorMode | null>(null);
  const [pendingDelete, setPendingDelete] = useState<AccountDto | null>(null);
  const [blockersSummary, setBlockersSummary] = useState<string | null>(null);
  const [deleteForced, setDeleteForced] = useState(false);

  const list = accounts.data ?? [];

  const closeModal = () => {
    setPendingDelete(null);
    setBlockersSummary(null);
    setDeleteForced(false);
  };

  return (
    <div className="stack">
      <div className="row spread">
        <h1>{t("acc.title")}</h1>
        <Button variant="primary" onClick={() => setEditor("create")}>
          {t("acc.new")}
        </Button>
      </div>

      {accounts.error ? (
        <ErrorNote
          message={accounts.error instanceof ApiError ? accounts.error.message : t("common.error")}
          onRetry={() => accounts.refetch()}
        />
      ) : null}

      {accounts.isLoading ? (
        <Spinner label={t("common.loading")} />
      ) : list.length === 0 ? (
        <Card>
          <EmptyState glyph="◉" title={t("acc.empty")} body={t("acc.emptyBody")} />
        </Card>
      ) : (
        <div className="table-wrap">
          <table className="grid-table">
            <thead>
              <tr>
                <th>{t("acc.column.name")}</th>
                <th>{t("acc.column.username")}</th>
                <th>{t("acc.column.created")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((account) => (
                <tr
                  key={account.id}
                  style={{ cursor: "pointer" }}
                  onClick={() => setActiveAccount(account.id)}
                >
                  <td>
                    <button
                      type="button"
                      className="row-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveAccount(account.id);
                      }}
                    >
                      <span className="row">
                        <Avatar src={null} fallback={initials(account.displayName)} />
                        <strong>{account.displayName}</strong>
                        {account.id === activeAccountId ? (
                          <Badge tone="accent">{t("acc.active")}</Badge>
                        ) : null}
                      </span>
                    </button>
                  </td>
                  <td className="muted">
                    {account.instagramUsername ? `@${account.instagramUsername}` : "—"}
                  </td>
                  <td className="muted">{formatDateTime(account.createdAt, language)}</td>
                  <td>
                    <span className="row" style={{ justifyContent: "flex-end" }}>
                      <Button
                        small
                        variant="ghost"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditor({
                            id: account.id,
                            displayName: account.displayName,
                            username: account.instagramUsername ?? "",
                          });
                        }}
                      >
                        {t("common.edit")}
                      </Button>
                      <Button
                        small
                        variant="danger"
                        onClick={(e) => {
                          e.stopPropagation();
                          setBlockersSummary(null);
                          setDeleteForced(false);
                          setPendingDelete(account);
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

      {editor !== null ? (
        <AccountEditor
          mode={editor}
          onClose={() => setEditor(null)}
          onSubmit={async (input) => {
            if (editor === "create") {
              const created = await create.mutateAsync(input);
              setActiveAccount(created.id);
              toast("success", created.displayName);
            } else {
              await update.mutateAsync({ id: editor.id, ...input });
              toast("success", t("common.save"));
            }
            setEditor(null);
          }}
          submitLabel={editor === "create" ? t("common.create") : t("common.save")}
        />
      ) : null}

      <Modal
        open={pendingDelete !== null}
        onClose={closeModal}
        title={t("acc.deleteConfirm")}
        footer={
          <>
            {/* autoFocus on the safe action (dialog guide): the destructive
                button must never take focus by default. */}
            <Button autoFocus variant="ghost" onClick={closeModal}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              disabled={del.isPending}
              onClick={async () => {
                if (pendingDelete === null) return;
                try {
                  await del.mutateAsync({ id: pendingDelete.id, force: deleteForced });
                  if (activeAccountId === pendingDelete.id) setActiveAccount(null);
                  toast("success", pendingDelete.displayName);
                  closeModal();
                } catch (error) {
                  // ACCOUNT_IN_USE: surface the exact blockers, then offer a
                  // deliberate forced delete instead of silently refusing.
                  if (error instanceof ApiError && error.code === "ACCOUNT_IN_USE") {
                    const blockers = error.details?.blockers;
                    const summary =
                      blockers !== null && typeof blockers === "object"
                        ? Object.entries(blockers as Record<string, unknown>)
                            .map(([kind, count]) => `${String(count)} ${kind}`)
                            .join(", ")
                        : error.message;
                    setBlockersSummary(summary);
                    setDeleteForced(true);
                  }
                }
              }}
            >
              {deleteForced ? `${t("common.delete")}!` : t("common.confirm")}
            </Button>
          </>
        }
      >
        {blockersSummary !== null ? (
          <p className="small" style={{ color: "var(--warning)" }}>
            {t("acc.inUse", { details: blockersSummary })}
          </p>
        ) : null}
        <p className="muted small" style={{ marginTop: 0 }}>
          {t("acc.deleteBody")}
        </p>
        {del.error ? (
          <ErrorNote
            message={
              del.error instanceof ApiError
                ? del.error.message
                : del.error instanceof Error
                  ? del.error.message
                  : t("common.error")
            }
          />
        ) : null}
      </Modal>
    </div>
  );
}

function AccountEditor({
  mode,
  onClose,
  onSubmit,
  submitLabel,
}: {
  mode: EditorMode;
  onClose: () => void;
  onSubmit: (input: { displayName: string; instagramUsername?: string | null }) => Promise<void>;
  submitLabel: string;
}) {
  const t = useT();
  const [displayName, setDisplayName] = useState(mode === "create" ? "" : mode.displayName);
  const [username, setUsername] = useState(mode === "create" ? "" : mode.username);

  const isEdit = mode !== "create";
  const canSave = displayName.trim().length > 0;

  return (
    <Modal
      open
      onClose={onClose}
      title={isEdit ? t("common.edit") : t("acc.new")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={!canSave}
            onClick={() =>
              void onSubmit({
                displayName: displayName.trim(),
                // Empty string means "no username" — an explicit clear.
                instagramUsername: username.trim() === "" ? null : username.trim(),
              })
            }
          >
            {submitLabel}
          </Button>
        </>
      }
    >
      <div className="stack">
        <Field label={t("acc.displayName")}>
          <Input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            maxLength={64}
            autoFocus
          />
        </Field>
        <Field label={t("acc.username")} hint={t("acc.usernameHint")}>
          <Input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="your.handle"
            maxLength={30}
          />
        </Field>
      </div>
    </Modal>
  );
}
