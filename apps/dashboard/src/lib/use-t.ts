import { useUiStore } from "../state/ui-store";
import { makeT, type T } from "../i18n";

/**
 * The translation function for the active language. Components call this
 * once and use the returned `t` everywhere; the React Compiler memoizes
 * the result against the language, so switching languages re-renders.
 */
export function useT(): T {
  const language = useUiStore((state) => state.language);
  return makeT(language);
}
