import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

import type { MovementTrendPointDto } from "@instaanalyzer/api";

import type { Language } from "../i18n";
import { formatCount, formatDateTime, formatShortDate } from "../lib/format";
import { useT } from "../lib/use-t";

/**
 * Follower-count trend across snapshots (spec §11.5.3, ADR 0016).
 *
 * Emphasis form: followers is the series the story is about (the app's accent
 * teal, `--trend-primary`); following is context (the app's violet,
 * `--trend-secondary`). One shared y-axis - never a dual-axis. Hand-rolled SVG,
 * no charting dependency (ADR 0001); the series colors are validated against
 * the app's light/dark surfaces and live in styles.css. Emphasis is carried by
 * the area fill and endpoint labels, not saturation.
 *
 * The tooltip never gates: endpoint values are direct-labeled, and the movement
 * list plus the snapshots screen are the table twins.
 */

/** Plot margins; the bottom band holds the x-axis tick labels. */
const MARGIN = { top: 14, right: 18, bottom: 26, left: 44 };

/** Round a rough step to the nearest 1/2/5 x 10^n so ticks land on clean values. */
function niceStep(rough: number): number {
  if (rough <= 0) return 1;
  const exp = Math.floor(Math.log10(rough));
  const base = 10 ** exp;
  const frac = rough / base;
  const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10;
  return nice * base;
}

/** Evenly spaced tick indices; every point is a tick when there are few. */
function pickTickIndices(count: number, maxTicks: number): number[] {
  if (count <= maxTicks) return Array.from({ length: count }, (_, i) => i);
  const step = (count - 1) / (maxTicks - 1);
  return Array.from({ length: maxTicks }, (_, i) => Math.round(i * step));
}

export function TrendChart({
  points,
  language,
  compact = false,
  dimmed = false,
}: {
  points: MovementTrendPointDto[];
  language: Language;
  compact?: boolean;
  dimmed?: boolean;
}) {
  const t = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (el === null) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // The API returns snapshots oldest -> newest; sort defensively so the
  // geometry below can assume time order.
  const pts = useMemo(
    () =>
      [...points]
        .map((point) => ({ ...point, time: Date.parse(point.capturedAt) }))
        .filter((point) => !Number.isNaN(point.time))
        .sort((a, b) => a.time - b.time),
    [points],
  );

  const height = compact ? 160 : 256;

  const plot = useMemo(() => {
    if (width <= 0 || pts.length === 0) return null;
    const plotW = width - MARGIN.left - MARGIN.right;
    const plotH = height - MARGIN.top - MARGIN.bottom;
    if (plotW < 20 || plotH < 20) return null;

    const times = pts.map((p) => p.time);
    const t0 = Math.min(...times);
    const t1 = Math.max(...times);
    const span = t1 - t0;
    const x = (time: number) =>
      MARGIN.left + (span === 0 ? plotW / 2 : ((time - t0) / span) * plotW);

    // One axis for both series, 0-based, so the two counts stay comparable.
    const maxV = Math.max(
      1,
      ...pts.map((p) => Math.max(p.followerCount, p.followingCount)),
    );
    const step = niceStep(maxV / 4);
    const yMax = Math.ceil(maxV / step) * step;
    const y = (v: number) => MARGIN.top + plotH - (v / yMax) * plotH;
    const yTicks = Array.from({ length: Math.round(yMax / step) + 1 }, (_, i) => i * step);

    const xs = pts.map((p) => x(p.time));
    const followerYs = pts.map((p) => y(p.followerCount));
    const followingYs = pts.map((p) => y(p.followingCount));
    const line = (ys: number[]) =>
      xs.map((px, i) => `${i === 0 ? "M" : "L"}${px.toFixed(1)},${ys[i]!.toFixed(1)}`).join(" ");

    const last = pts.length - 1;
    return {
      plotW,
      plotH,
      xs,
      followerYs,
      followingYs,
      y,
      yTicks,
      xTickIdx: pickTickIndices(pts.length, width < 420 ? 3 : 5),
      followerPath: pts.length > 1 ? line(followerYs) : null,
      followingPath: pts.length > 1 ? line(followingYs) : null,
      area:
        pts.length > 1
          ? `${line(followerYs)} L${xs[last]!.toFixed(1)},${y(0).toFixed(1)} L${xs[0]!.toFixed(1)},${y(0).toFixed(1)} Z`
          : null,
      fEnd: { x: xs[last]!, y: followerYs[last]! },
      sEnd: { x: xs[last]!, y: followingYs[last]! },
      // Converged endpoints: labeling both would stack the labels - the legend
      // + tooltip carry the secondary value instead.
      labelBoth: Math.abs(followerYs[last]! - followingYs[last]!) >= 16,
    };
  }, [pts, width, height]);

  if (pts.length === 0) return null;

  const last = pts[pts.length - 1]!;

  const onKeyDown = (event: KeyboardEvent) => {
    if (plot === null) return;
    const lastIdx = pts.length - 1;
    let next: number | null;
    switch (event.key) {
      case "ArrowRight":
        next = active === null ? 0 : Math.min(lastIdx, active + 1);
        break;
      case "ArrowLeft":
        next = active === null ? lastIdx : Math.max(0, active - 1);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = lastIdx;
        break;
      case "Escape":
        next = null;
        break;
      default:
        return;
    }
    event.preventDefault();
    setActive(next);
  };

  // The crosshair finds the X: the pointer aims at a date, never at a 2px
  // line - the whole plot is the hit target and snaps to the nearest point.
  const onPointerMove = (event: PointerEvent<SVGRectElement>) => {
    if (plot === null) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const px = event.clientX - rect.left;
    let best = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < plot.xs.length; i++) {
      const dist = Math.abs(plot.xs[i]! - px);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    setActive(best);
  };

  const tooltip =
    plot !== null && active !== null && active < pts.length ? (
      <div
        className="trend-tooltip"
        style={{
          left: plot.xs[active]! + (plot.xs[active]! > width / 2 ? -12 : 12),
          top: Math.min(
            Math.max(Math.min(plot.followerYs[active]!, plot.followingYs[active]!) - 12, 4),
            height - 64,
          ),
          transform: plot.xs[active]! > width / 2 ? "translateX(-100%)" : undefined,
        }}
      >
        <div className="trend-tooltip-date">
          {formatDateTime(pts[active]!.capturedAt, language)}
        </div>
        <div className="trend-tooltip-row">
          <span className="trend-tooltip-key" style={{ background: "var(--trend-primary)" }} />
          <strong>{formatCount(pts[active]!.followerCount)}</strong>
          <span className="trend-tooltip-name">{t("movement.trend.followers")}</span>
        </div>
        <div className="trend-tooltip-row">
          <span className="trend-tooltip-key" style={{ background: "var(--trend-secondary)" }} />
          <strong>{formatCount(pts[active]!.followingCount)}</strong>
          <span className="trend-tooltip-name">{t("movement.trend.following")}</span>
        </div>
      </div>
    ) : null;

  return (
    <div
      className="trend-chart"
      ref={wrapRef}
      role="group"
      aria-label={t("movement.trendTitle")}
      tabIndex={0}
      onKeyDown={onKeyDown}
      style={dimmed ? { opacity: 0.5 } : undefined}
    >
      <div className="trend-legend">
        <span className="trend-legend-item">
          <svg width="16" height="8" aria-hidden="true">
            <line
              x1="1"
              y1="4"
              x2="15"
              y2="4"
              strokeWidth={2}
              strokeLinecap="round"
              style={{ stroke: "var(--trend-primary)" }}
            />
          </svg>
          {t("movement.trend.followers")}
        </span>
        <span className="trend-legend-item">
          <svg width="16" height="8" aria-hidden="true">
            <line
              x1="1"
              y1="4"
              x2="15"
              y2="4"
              strokeWidth={2}
              strokeLinecap="round"
              style={{ stroke: "var(--trend-secondary)" }}
            />
          </svg>
          {t("movement.trend.following")}
        </span>
      </div>
      <div className="trend-plot">
        {plot !== null ? (
          <>
            <svg
              width={width}
              height={height}
              role="img"
              aria-label={`${t("movement.trend.followers")}: ${formatCount(last.followerCount)} · ${t(
                "movement.trend.following",
              )}: ${formatCount(last.followingCount)}`}
            >
              {plot.yTicks.map((tick) => {
                const gy = Math.round(plot.y(tick)) + 0.5;
                return (
                  <line
                    key={tick}
                    x1={MARGIN.left}
                    x2={MARGIN.left + plot.plotW}
                    y1={gy}
                    y2={gy}
                    strokeWidth={1}
                    style={{ stroke: tick === 0 ? "var(--border-strong)" : "var(--border)" }}
                  />
                );
              })}
              {plot.area !== null ? (
                <path d={plot.area} fill="var(--trend-primary)" fillOpacity={0.1} />
              ) : null}
              {plot.followingPath !== null ? (
                <path
                  d={plot.followingPath}
                  fill="none"
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  style={{ stroke: "var(--trend-secondary)" }}
                />
              ) : null}
              {plot.followerPath !== null ? (
                <path
                  d={plot.followerPath}
                  fill="none"
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  style={{ stroke: "var(--trend-primary)" }}
                />
              ) : null}

              {/* End markers: series fill with a 2px surface ring so they stay
                  legible where the lines cross. */}
              <circle
                cx={plot.sEnd.x}
                cy={plot.sEnd.y}
                r={4}
                fill="var(--trend-secondary)"
                stroke="var(--surface)"
                strokeWidth={2}
              />
              <circle
                cx={plot.fEnd.x}
                cy={plot.fEnd.y}
                r={4}
                fill="var(--trend-primary)"
                stroke="var(--surface)"
                strokeWidth={2}
              />

              {/* Selective direct labels: the endpoints, in text ink (text never
                  wears the series color). */}
              <text
                x={plot.fEnd.x - 8}
                y={plot.fEnd.y + 4}
                textAnchor="end"
                className="trend-label"
                style={{ fill: "var(--text-muted)" }}
              >
                {formatCount(last.followerCount)}
              </text>
              {plot.labelBoth ? (
                <text
                  x={plot.sEnd.x - 8}
                  y={plot.sEnd.y + 4}
                  textAnchor="end"
                  className="trend-label"
                  style={{ fill: "var(--text-muted)" }}
                >
                  {formatCount(last.followingCount)}
                </text>
              ) : null}

              {plot.yTicks.map((tick) => (
                <text
                  key={tick}
                  x={MARGIN.left - 8}
                  y={Math.round(plot.y(tick)) + 4}
                  textAnchor="end"
                  className="trend-axis"
                  style={{ fill: "var(--text-faint)" }}
                >
                  {formatCount(tick)}
                </text>
              ))}

              {plot.xTickIdx.map((idx, i) => {
                const point = pts[idx]!;
                const anchor =
                  i === 0 ? "start" : i === plot.xTickIdx.length - 1 ? "end" : "middle";
                return (
                  <text
                    key={idx}
                    x={plot.xs[idx]!}
                    y={MARGIN.top + plot.plotH + 18}
                    textAnchor={anchor}
                    className="trend-axis"
                    style={{ fill: "var(--text-faint)" }}
                  >
                    {formatShortDate(point.capturedAt, language)}
                  </text>
                );
              })}

              {active !== null && active < pts.length ? (
                <line
                  x1={Math.round(plot.xs[active]!) + 0.5}
                  x2={Math.round(plot.xs[active]!) + 0.5}
                  y1={MARGIN.top}
                  y2={MARGIN.top + plot.plotH}
                  strokeWidth={1}
                  style={{ stroke: "var(--border-strong)" }}
                />
              ) : null}
              {active !== null && active < pts.length ? (
                <>
                  <circle
                    cx={plot.xs[active]!}
                    cy={plot.followingYs[active]!}
                    r={4}
                    fill="var(--trend-secondary)"
                    stroke="var(--surface)"
                    strokeWidth={2}
                  />
                  <circle
                    cx={plot.xs[active]!}
                    cy={plot.followerYs[active]!}
                    r={4}
                    fill="var(--trend-primary)"
                    stroke="var(--surface)"
                    strokeWidth={2}
                  />
                </>
              ) : null}

              <rect
                x={MARGIN.left}
                y={MARGIN.top}
                width={plot.plotW}
                height={plot.plotH}
                fill="transparent"
                onPointerMove={onPointerMove}
                onPointerLeave={() => setActive(null)}
              />
            </svg>
            {tooltip}
          </>
        ) : null}
      </div>
    </div>
  );
}
