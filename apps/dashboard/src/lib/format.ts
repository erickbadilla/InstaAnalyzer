import type { Language } from "../i18n";

/** 1234 → "1.2k", 1234567 → "1.2m". */
export function formatCount(n: number): string {
  const abs = Math.abs(n);
  const trim = (x: number): string => x.toFixed(1).replace(/\.0$/, "");
  if (abs >= 1_000_000) return `${trim(n / 1_000_000)}m`;
  if (abs >= 1_000) return `${trim(n / 1_000)}k`;
  return String(n);
}

const DATE_LOCALES: Record<Language, string> = { en: "en", es: "es" };

/** Full local date + time for snapshot/operation timestamps. */
export function formatDateTime(iso: string, language: Language): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(DATE_LOCALES[language], {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

/** Short local date for chart axis ticks (e.g. "11/23/26"). */
export function formatShortDate(iso: string, language: Language): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(DATE_LOCALES[language], { dateStyle: "short" }).format(date);
}

/** Explicit keys (not an index signature) so noUncheckedIndexedAccess stays happy. */
type RelativeUnits = {
  second: [string, string];
  minute: [string, string];
  hour: [string, string];
  day: [string, string];
  month: [string, string];
  year: [string, string];
};

const RELATIVE_UNITS: Record<Language, RelativeUnits> = {
  en: {
    second: ["second", "seconds"],
    minute: ["minute", "minutes"],
    hour: ["hour", "hours"],
    day: ["day", "days"],
    month: ["month", "months"],
    year: ["year", "years"],
  },
  es: {
    second: ["segundo", "segundos"],
    minute: ["minuto", "minutos"],
    hour: ["hora", "horas"],
    day: ["día", "días"],
    month: ["mes", "meses"],
    year: ["año", "años"],
  },
};

/** "3 days ago" style relative time for freshness signals. */
export function timeAgo(iso: string, language: Language): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const seconds = Math.max(0, (Date.now() - then) / 1000);
  const units = RELATIVE_UNITS[language];
  const candidates: [number, [string, string]][] = [
    [3600, units.hour],
    [24 * 3600, units.day],
    [30 * 24 * 3600, units.month],
    [365 * 24 * 3600, units.year],
  ];
  let value = Math.floor(seconds / 60);
  let label = units.minute;
  for (const [unitSeconds, unitLabel] of candidates) {
    if (seconds >= unitSeconds) {
      value = Math.floor(seconds / unitSeconds);
      label = unitLabel;
      break;
    }
  }
  const [singular, plural] = label;
  const noun = value === 1 ? singular : plural;
  if (value <= 1 && seconds < 60) {
    return language === "es" ? "ahora mismo" : "just now";
  }
  // Spanish relative time uses numerals ("hace 1 hora"), never the word
  // "un/una" before the unit.
  return language === "es" ? `hace ${value} ${noun}` : `${value} ${noun} ago`;
}

/** Initials for the avatar fallback (from a display name or username). */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]!.charAt(0) + parts[parts.length - 1]!.charAt(0)).toUpperCase();
}

/**
 * First characters of a username for the avatar fallback when no display
 * name exists.
 */
export function usernameInitials(username: string): string {
  return username.slice(0, 2).toUpperCase();
}

/**
 * The public Instagram profile page, for external navigation. Links to it
 * open a new tab in the user's own browser — where their normal Instagram
 * session applies; this tool never proxies or opens it on their behalf.
 */
export function instagramProfileUrl(username: string): string {
  return `https://www.instagram.com/${encodeURIComponent(username)}/`;
}
