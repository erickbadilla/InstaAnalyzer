import type { FollowerMovementDto } from "@instaanalyzer/api";

import type { Language } from "../i18n";
import { formatDateTime, timeAgo } from "../lib/format";
import { useT } from "../lib/use-t";
import { useStale } from "../lib/use-stale";

/** A snapshot older than this is labelled as possibly stale (spec §11.4). */
const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The movement headline shared by the dashboard card and the movement screen
 * (spec §11.5.2): the follower delta since the previous snapshot, both
 * snapshots named, and a staleness label for the newer one.
 */
export function MovementSummary({ movement, language }: { movement: FollowerMovementDto; language: Language }) {
  const t = useT();
  // Hook before the early return below.
  const stale = useStale(movement.newer?.capturedAt, STALE_AFTER_MS);

  const newer = movement.newer;
  const older = movement.older;
  if (newer === null || older === null) return null; // parent renders the no-pair state

  const gained = movement.followers.gained.length;
  const lost = movement.followers.lost.length;
  const when = timeAgo(newer.capturedAt, language);
  const headline =
    lost > 0 && gained > 0
      ? t("movement.headlineBoth", { when, lost, gained })
      : lost > 0
        ? t("movement.headlineLost", { when, lost })
        : gained > 0
          ? t("movement.headlineGained", { when, gained })
          : t("movement.headlineNeutral", { when });

  return (
    <div className="stack">
      <strong>{headline}</strong>
      <div className="row">
        <span className="faint small">
          {t("movement.olderSnapshot", {
            source: t(`snap.source.${older.source}` as never),
            when: formatDateTime(older.capturedAt, language),
          })}
        </span>
        <span className="faint small">
          {t("movement.newerSnapshot", {
            source: t(`snap.source.${newer.source}` as never),
            when: formatDateTime(newer.capturedAt, language),
          })}
        </span>
      </div>
      {stale ? (
        <div className="stale" style={{ color: "var(--warning)" }}>
          {t("common.dataStale", { when })}
        </div>
      ) : null}
    </div>
  );
}
