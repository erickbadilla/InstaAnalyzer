import {
  ASSISTANT_SURFACE,
  LLM_ACTION_SCOPES,
  LLM_READ_SCOPES,
  LLM_SENSITIVE_READ_SCOPES,
  type LlmPermissionScope,
} from "@instaanalyzer/domain";

import { ApiError } from "../lib/api";
import {
  useApplyLlmPermissionPreset,
  useDeleteLlmPermission,
  useLlmPermissions,
  useSetLlmPermission,
} from "../lib/queries";
import { useT } from "../lib/use-t";
import type { MsgKey } from "../i18n";
import { Badge, Button, Modal, Spinner, toast } from "./ui";

/**
 * The per-provider permission editor (spec `ai-permissions`: per-provider
 * overrides; design D3). Opens from a provider row and shows what that
 * provider (model) actually gets — the effective grant resolved
 * provider > surface > global — plus which scopes carry a provider-level
 * override. Toggling a scope writes a provider override row (expanding or
 * restricting relative to the global baseline); the ↺ control clears the row
 * so the scope falls back to the less specific layer. Enforcement stays
 * server-side — these toggles only shape what the model may reach.
 */

/** The scope catalog in its three groups (design D3; shared with the global editor). */
const SCOPE_GROUPS: ReadonlyArray<{ labelKey: MsgKey; scopes: readonly LlmPermissionScope[] }> = [
  { labelKey: "set.scopeGroup.read", scopes: LLM_READ_SCOPES },
  { labelKey: "set.scopeGroup.sensitive", scopes: LLM_SENSITIVE_READ_SCOPES },
  { labelKey: "set.scopeGroup.actions", scopes: LLM_ACTION_SCOPES },
];

const PRESETS: ReadonlyArray<{ id: "read_only" | "read_and_scans" | "full"; labelKey: MsgKey }> = [
  { id: "read_only", labelKey: "set.preset.readOnly" },
  { id: "read_and_scans", labelKey: "set.preset.readAndScans" },
  { id: "full", labelKey: "set.preset.full" },
];

export function LlmProviderPermissionsModal({
  provider,
  onClose,
}: {
  /** The provider whose access is being edited (id keys the override rows). */
  provider: { id: string; name: string; model: string };
  onClose: () => void;
}) {
  const t = useT();
  // The effective map for the assistant running against THIS provider, plus
  // the raw rows (to find which scopes carry a provider-level override).
  const permissions = useLlmPermissions({ surface: ASSISTANT_SURFACE, providerId: provider.id });
  const setPermission = useSetLlmPermission();
  const applyPreset = useApplyLlmPermissionPreset();
  const deletePermission = useDeleteLlmPermission();

  const effective = permissions.data?.effective ?? {};
  const rows = permissions.data?.rows ?? [];
  const busy =
    setPermission.isPending || applyPreset.isPending || deletePermission.isPending;

  /** The provider-level override row for a scope (surface === null), if any. */
  function overrideFor(scope: LlmPermissionScope) {
    return rows.find(
      (row) => row.providerId === provider.id && row.surface === null && row.scope === scope,
    );
  }

  async function toggleScope(scope: LlmPermissionScope, granted: boolean) {
    try {
      await setPermission.mutateAsync({ scope, granted, providerId: provider.id });
    } catch (error) {
      toast("danger", error instanceof ApiError ? error.message : t("common.error"));
    }
  }

  async function clearOverride(rowId: string) {
    try {
      await deletePermission.mutateAsync(rowId);
    } catch (error) {
      toast("danger", error instanceof ApiError ? error.message : t("common.error"));
    }
  }

  async function runPreset(preset: "read_only" | "read_and_scans" | "full") {
    try {
      await applyPreset.mutateAsync({ preset, providerId: provider.id });
      toast("success", t(presetLabel(preset)));
    } catch (error) {
      toast("danger", error instanceof ApiError ? error.message : t("common.error"));
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t("set.providerPermissionsTitle", { name: provider.name })}
      footer={
        <Button variant="ghost" onClick={onClose}>
          {t("common.close")}
        </Button>
      }
    >
      <p className="muted small" style={{ marginTop: 0 }}>
        {t("set.providerPermissionsBody", { name: provider.name, model: provider.model })}
      </p>

      {permissions.isLoading ? (
        <Spinner label={t("common.loading")} />
      ) : (
        <>
          <div className="row" style={{ gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
            <span className="faint small" style={{ fontWeight: 600 }}>
              {t("set.providerPermissionsPresets")}
            </span>
            {PRESETS.map((preset) => (
              <Button
                key={preset.id}
                small
                disabled={busy}
                onClick={() => void runPreset(preset.id)}
              >
                {t(preset.labelKey)}
              </Button>
            ))}
          </div>

          <div className="stack">
            {SCOPE_GROUPS.map((group) => (
              <div key={group.labelKey}>
                <div className="faint small" style={{ fontWeight: 600, marginBottom: 6 }}>
                  {t(group.labelKey)}
                </div>
                <div className="stack" style={{ gap: 6 }}>
                  {group.scopes.map((scope) => {
                    // The checkbox shows the effective grant (what this provider
                    // actually gets); toggling it writes a provider override.
                    const granted = effective[scope] ?? false;
                    const override = overrideFor(scope);
                    return (
                      <div key={scope} className="row" style={{ gap: 8 }}>
                        <label
                          className="row"
                          style={{ gap: 8, cursor: "pointer", flex: 1, minWidth: 0 }}
                        >
                          <input
                            type="checkbox"
                            className="checkbox"
                            checked={granted}
                            disabled={busy}
                            onChange={(e) => void toggleScope(scope, e.target.checked)}
                            aria-label={t(scopeKey(scope))}
                          />
                          <span className="small">{t(scopeKey(scope))}</span>
                        </label>
                        {override !== undefined ? (
                          <span className="row" style={{ gap: 6, flexShrink: 0 }}>
                            <Badge tone="info">{t("set.providerPermissionsOverride")}</Badge>
                            <button
                              type="button"
                              className="icon-btn"
                              title={t("set.providerPermissionsClear")}
                              aria-label={t("set.providerPermissionsClear")}
                              disabled={busy}
                              onClick={() => void clearOverride(override.id)}
                            >
                              ↺
                            </button>
                          </span>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <p className="faint small" style={{ marginTop: 14, marginBottom: 0 }}>
            {t("set.providerPermissionsNote")}
          </p>
        </>
      )}
    </Modal>
  );
}

/** The i18n key for a scope's human-readable label. */
function scopeKey(scope: LlmPermissionScope): MsgKey {
  return `set.scope.${scope}` as MsgKey;
}

/** The i18n key for a preset's label. */
function presetLabel(preset: "read_only" | "read_and_scans" | "full"): MsgKey {
  const found = PRESETS.find((p) => p.id === preset);
  return found?.labelKey ?? "set.preset.full";
}