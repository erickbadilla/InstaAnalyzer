import {
  LLM_ACTION_SCOPES,
  LLM_READ_SCOPES,
  LLM_SENSITIVE_READ_SCOPES,
  type LlmPermissionScope,
} from "@instaanalyzer/domain";

import { ApiError } from "../lib/api";
import { useApplyLlmPermissionPreset, useLlmPermissions, useSetLlmPermission } from "../lib/queries";
import { useT } from "../lib/use-t";
import type { MsgKey } from "../i18n";
import { Button, Card, Spinner, toast } from "./ui";

/**
 * The assistant permission editor (spec `ai-permissions`, task 8.2): presets
 * that populate the scope toggles, granular per-scope toggles grouped into
 * read data / sensitive reads / actions, and the effective-permission view.
 * The editor works on the global layer; the effective map shows what the
 * assistant actually gets (provider > surface > global > defaults, design D3).
 * Enforcement is server-side — these toggles only shape what the model may
 * reach; a denied scope is refused at the point of tool execution regardless.
 */

/** The scope catalog in its three groups (design D3). */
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

export function LlmPermissionsCard() {
  const t = useT();
  const permissions = useLlmPermissions();
  const setPermission = useSetLlmPermission();
  const applyPreset = useApplyLlmPermissionPreset();

  // The effective grant per scope (the assistant's actual access). Absent
  // while loading; the toggles fall back to the conservative defaults.
  const effective = permissions.data?.effective ?? {};

  async function toggleScope(scope: LlmPermissionScope, granted: boolean) {
    try {
      await setPermission.mutateAsync({ scope, granted });
    } catch (error) {
      toast("danger", error instanceof ApiError ? error.message : t("common.error"));
    }
  }

  async function runPreset(preset: "read_only" | "read_and_scans" | "full") {
    try {
      await applyPreset.mutateAsync({ preset });
      toast("success", t(presetLabel(preset)));
    } catch (error) {
      toast("danger", error instanceof ApiError ? error.message : t("common.error"));
    }
  }

  return (
    <Card title={t("set.llmPermissions")}>
      <p className="muted small" style={{ marginTop: 0 }}>
        {t("set.llmPermissionsBody")}
      </p>

      {permissions.isLoading ? (
        <Spinner label={t("common.loading")} />
      ) : (
        <>
          <div className="row" style={{ gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
            {PRESETS.map((preset) => (
              <Button
                key={preset.id}
                small
                disabled={applyPreset.isPending}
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
                    const granted = effective[scope] ?? false;
                    return (
                      <label key={scope} className="row" style={{ gap: 8, cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          className="checkbox"
                          checked={granted}
                          disabled={setPermission.isPending}
                          onChange={(e) => void toggleScope(scope, e.target.checked)}
                          aria-label={t(scopeKey(scope))}
                        />
                        <span className="small">{t(scopeKey(scope))}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <p className="faint small" style={{ marginTop: 14, marginBottom: 0 }}>
            {t("set.llmPermissionsNote")}
          </p>
        </>
      )}
    </Card>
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