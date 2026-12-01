import { en, type MsgKey } from "./en";
import { es } from "./es";

export type Language = "en" | "es";
export type { MsgKey };

/**
 * Message catalogs. `en` is the source of truth; `es` is typed against its
 * keys (see es.ts) so a missing translation fails the typecheck.
 */
export const catalogs: Record<Language, Record<MsgKey, string>> = {
  en: { ...en },
  es,
};

/**
 * Builds a `t(key, vars?)` translator. Variables use `{name}` placeholders
 * in the catalog text; unknown keys fall back to the key itself so a
 * typo is visible rather than silent.
 */
export function makeT(language: Language) {
  const catalog = catalogs[language];
  return (key: MsgKey, vars?: Record<string, string | number>): string => {
    let text = catalog[key] ?? key;
    if (vars) {
      for (const [name, value] of Object.entries(vars)) {
        text = text.replaceAll(`{${name}}`, String(value));
      }
    }
    return text;
  };
}

export type T = ReturnType<typeof makeT>;
